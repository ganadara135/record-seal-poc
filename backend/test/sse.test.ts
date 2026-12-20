// Record Seal Read API — SSE 라이브 스트림 테스트 (P5, D-032)
//
// api.test.ts(inject)와 달리 실제 listen(port 0) + fetch 스트림 리더로 검증한다 —
// inject는 청크 스트리밍을 지원하지 않는다.
// DB는 record_seal_test만 사용 (guard.ts — 메인 DB 거부, AGENTS.md).
// 시드/정리 쓰기 쿼리는 테스트 하니스에만 존재하며 src 스캔의 대상이 아니다 (D-039).
// 검증 범위: ① 연결 즉시 ready 이벤트 + 시작 지점(기존 이벤트 재전송 없음),
//            ② 연결 이후 삽입된 이벤트 행이 `event: event` 메시지로 push된다.
// heartbeat(15s)는 시간 비용 때문에 자동화하지 않는다 — 수동 데모 체크리스트에서 확인.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Pool } from "pg";

import { buildApp } from "../src/app.ts";
import type { ApiConfig } from "../src/config.ts";
import { assertTestDatabase, resetApiTables } from "./guard.ts";

const TEST_DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://record_seal:record_seal@localhost:5432/record_seal_test";

const CHAIN_ID = "31337";
const VAULT = "0xaaaa0000000000000000000000000000000000aa";
const REGISTRY = "0xbbbb0000000000000000000000000000000000bb";
const REQ_A = "0x" + "a1".repeat(32);
const BLOCK_HASH = "0x" + "d4".repeat(32);
const TX_HASH_SEED = "0x" + "c3".repeat(32); // before() 시드 행
const TX_HASH_LIVE = "0x" + "c5".repeat(32); // 테스트 중 삽입 행 (유니크 제약 분리용)

function testConfig(): ApiConfig {
  return {
    port: 0,
    host: "127.0.0.1",
    databaseUrl: TEST_DATABASE_URL,
    rpcUrl: null,
    corsOrigins: null,
    rateLimitPerMin: 1000, // 테스트는 제한 없게
    maxUrlLength: 2048,
    logLevel: "info",
  };
}

// SSE 스트림에서 특정 이벤트 이름을 가진 다음 data 라인을 읽는다.
// watchdog(ms) 이내에도 오지 않으면 null을 반환한다 (abort로 read 종료).
async function readEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  eventName: string,
  watchdogMs: number,
): Promise<Record<string, unknown> | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), watchdogMs);
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return null;
      buf += decoder.decode(value, { stream: true });
      const re = new RegExp(`event: ${eventName}\\ndata: (.+)\\n\\n`);
      const m = re.exec(buf);
      if (m !== null) return JSON.parse(m[1]) as Record<string, unknown>;
    }
  } catch {
    return null; // watchdog abort — 호출부가 null로 실패 처리
  } finally {
    clearTimeout(timer);
  }
}

describe("Read API (SSE 스트림)", () => {
  let pool: Pool;
  let app: ReturnType<typeof buildApp>;
  let base: string;
  let seededEventId: string;

  before(async () => {
    assertTestDatabase(TEST_DATABASE_URL);
    pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 4 });
    await resetApiTables(pool);

    // 연결 이전 기존 이벤트 1행 — ready의 시작 지점 검증용 (재전송되면 안 됨)
    const seedRes = await pool.query(
      `INSERT INTO events (chain_id, contract_address, event_name, block_number, block_hash, tx_hash, log_index, args)
       VALUES ($1, $2, 'RequestCreated', 20, $3, $4, 0, $5::jsonb)
       RETURNING id`,
      [
        CHAIN_ID,
        REGISTRY,
        BLOCK_HASH,
        TX_HASH_SEED,
        JSON.stringify({ requestId: REQ_A, vault: VAULT, amount: "400000000000000000" }),
      ],
    );
    seededEventId = String(seedRes.rows[0].id);

    app = buildApp({ pool, config: testConfig(), publicClient: null });
    base = await app.listen({ port: 0, host: "127.0.0.1" });
  });

  after(async () => {
    await app.close();
    await pool.end();
  });

  it("GET /api/v1/events/stream — 연결 즉시 ready 이벤트, 시작 지점은 기존 최대 id", async () => {
    const res = await fetch(`${base}/api/v1/events/stream`, { headers: { Accept: "text/event-stream" } });
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("content-type")?.includes("text/event-stream"));
    assert.ok(res.body !== null);
    const reader = res.body.getReader();

    const ready = await readEvent(reader, "ready", 5_000);
    assert.ok(ready !== null, "ready 이벤트를 받지 못했다");
    // 연결 이전 시드 행은 다시 보내지 않는다 — 시작 지점 = 시드 행 id
    assert.equal(ready.lastEventId, seededEventId);

    await reader.cancel().catch(() => {});
  });

  it("GET /api/v1/events/stream — 연결 이후 삽입된 이벤트가 event 메시지로 push된다", async () => {
    const res = await fetch(`${base}/api/v1/events/stream`, { headers: { Accept: "text/event-stream" } });
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();

    const ready = await readEvent(reader, "ready", 5_000);
    assert.ok(ready !== null, "ready 이벤트를 받지 못했다");

    // 연결 수립 후 하니스가 events에 새 행을 삽입한다 (Monitor가 인덱싱한 것을 흉내냄)
    const liveRes = await pool.query(
      `INSERT INTO events (chain_id, contract_address, event_name, block_number, block_hash, tx_hash, log_index, args)
       VALUES ($1, $2, 'RequestAcknowledged', 21, $3, $4, 0, $5::jsonb)
       RETURNING id`,
      [
        CHAIN_ID,
        REGISTRY,
        BLOCK_HASH,
        TX_HASH_LIVE,
        JSON.stringify({ requestId: REQ_A, vault: VAULT }),
      ],
    );
    const liveId = String(liveRes.rows[0].id);

    const evt = await readEvent(reader, "event", 10_000);
    assert.ok(evt !== null, "이벤트 push를 기다리지 못했다 (10초 초과)");
    assert.equal(evt.id, liveId);
    assert.equal(Number(evt.id) > Number(ready.lastEventId), true, "push된 이벤트는 시작 지점 이후여야 한다");
    assert.equal(evt.eventName, "RequestAcknowledged");
    assert.deepEqual(evt.args, { requestId: REQ_A, vault: VAULT });

    await reader.cancel().catch(() => {});
  });
});