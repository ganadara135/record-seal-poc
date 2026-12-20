// Record Seal Read API — 라우트 단위 테스트 (P4-c)
//
// fastify.inject() 기반 — 실제 listen 없이 라우트·미들웨어·오류 형식을 검증한다.
// DB는 record_seal_test만 사용 (guard.ts — 메인 DB 거부, AGENTS.md).
// 고정 fixture: projection 2행 + events 3행 + outbox 1행 + delivery 1행 + 체크포인트 1행.
// RPC는 설정하지 않는다 — /health/ready의 rpc가 'skipped'로 처리되는 경로도 함께 검증.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Pool } from "pg";

import { buildApp } from "../src/app.ts";
import type { ApiConfig } from "../src/config.ts";
import { assertTestDatabase, resetApiTables } from "./guard.ts";

const TEST_DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://record_seal:record_seal@localhost:5432/record_seal_test";

// 고정 fixture 상수
const CHAIN_ID = "31337";
const VAULT = "0xaaaa0000000000000000000000000000000000aa";
const REGISTRY = "0xbbbb0000000000000000000000000000000000bb";
const REQ_A = "0x" + "a1".repeat(32); // pending
const REQ_B = "0x" + "b2".repeat(32); // executed
const POLICY_ID = "0x" + "e5".repeat(32);
const ACTION_HASH_A = "0x" + "f6".repeat(32);
const ACTION_HASH_B = "0x" + "f7".repeat(32);
const BLOCK_HASH = "0x" + "d4".repeat(32);
const TX_HASH = "0x" + "c3".repeat(32);
const NOTIFICATION_ID = "0x" + "c9".repeat(32);

function testConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    port: 0,
    host: "127.0.0.1",
    databaseUrl: TEST_DATABASE_URL,
    rpcUrl: null, // RPC 미설정 — 'skipped' 경로 검증
    corsOrigins: null,
    rateLimitPerMin: 1000, // 기본 테스트는 제한 없게
    maxUrlLength: 2048,
    logLevel: "info",
    ...overrides,
  };
}

describe("Read API (inject)", () => {
  let pool: Pool;
  let app: ReturnType<typeof buildApp>;

  before(async () => {
    assertTestDatabase(TEST_DATABASE_URL);
    pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
    await resetApiTables(pool);

    // chain_configs
    await pool.query(
      `INSERT INTO chain_configs (chain_id, name, mode, explorer_url) VALUES ($1, 'hardhat-local', 'provisional', NULL)`,
      [CHAIN_ID],
    );
    // vaults
    await pool.query(
      `INSERT INTO vaults (chain_id, address, registry_address, policy_id, review_delay, max_validity, from_block)
       VALUES ($1, $2, $3, $4, 120, 3600, 0)`,
      [CHAIN_ID, VAULT, REGISTRY, POLICY_ID],
    );
    // requests_projection 2행
    await pool.query(
      `INSERT INTO requests_projection
         (request_id, chain_id, vault, requester, recipient, amount, nonce, policy_id, status,
          created_at_block, ack_at, expires_at, action_hash, last_event_block)
       VALUES ($1, $2, $3, $4, $5, $6, 1, $7, 'pending', 10, NULL, 1900000000, $8, 10),
              ($9, $2, $3, $4, $5, $10, 2, $7, 'executed', 11, 1800000000, 1900000500, $11, 12)`,
      [REQ_A, CHAIN_ID, VAULT, REGISTRY, "0x" + "11".repeat(20), "500000000000000000", POLICY_ID, ACTION_HASH_A, REQ_B, "100000000000000000", ACTION_HASH_B],
    );
    // events 3행 (A 생성, B 생성, B 소비)
    await pool.query(
      `INSERT INTO events (chain_id, contract_address, event_name, block_number, block_hash, tx_hash, log_index, args)
       VALUES ($1, $2, 'RequestCreated', 10, $3, $4, 0, $5::jsonb),
              ($1, $2, 'RequestCreated', 11, $3, $4, 1, $6::jsonb),
              ($1, $2, 'RequestConsumed', 12, $3, $4, 2, $7::jsonb)`,
      [
        CHAIN_ID,
        REGISTRY,
        BLOCK_HASH,
        TX_HASH,
        JSON.stringify({ requestId: REQ_A, vault: VAULT, amount: "500000000000000000" }),
        JSON.stringify({ requestId: REQ_B, vault: VAULT, amount: "100000000000000000" }),
        JSON.stringify({ requestId: REQ_B, vault: VAULT }),
      ],
    );
    // outbox 1행 + delivery 1행
    await pool.query(
      `INSERT INTO notification_outbox (notification_id, event_id, channel, status, delivered_at)
       VALUES ($1, (SELECT id FROM events WHERE log_index = 0), 'log', 'delivered', now())`,
      [NOTIFICATION_ID],
    );
    await pool.query(
      `INSERT INTO notification_delivery (outbox_id, channel, status, detail)
       VALUES ((SELECT id FROM notification_outbox), 'log', 'delivered', 'test fixture')`,
    );
    // 체크포인트 1행 (전역)
    await pool.query(
      `INSERT INTO indexer_checkpoints (chain_id, contract_address, last_block, last_block_hash)
       VALUES ($1, NULL, 100, $2)`,
      [CHAIN_ID, BLOCK_HASH],
    );

    app = buildApp({ pool, config: testConfig(), publicClient: null });
  });

  after(async () => {
    await app.close();
    await pool.end();
  });

  // -------------------------------------------------------------------------

  it("GET /health/live — 200 + status/uptime", async () => {
    const res = await app.inject({ method: "GET", url: "/health/live" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.status, "ok");
    assert.equal(typeof body.uptime, "number");
  });

  it("GET /health/ready — DB ok + 마이그레이션 적용 + RPC skipped → 200", async () => {
    const res = await app.inject({ method: "GET", url: "/health/ready" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.status, "ready");
    assert.equal(body.checks.database.status, "ok");
    assert.equal(body.checks.database.migrationsApplied, true);
    assert.equal(typeof body.checks.database.latestMigration, "string");
    assert.equal(body.checks.rpc.status, "skipped");
  });

  it("GET /api/v1/networks — chain_configs 조회", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/networks" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.networks.length, 1);
    assert.deepEqual(body.networks[0], {
      chainId: CHAIN_ID,
      name: "hardhat-local",
      mode: "provisional",
      explorerUrl: null,
    });
  });

  it("GET /api/v1/vaults/:address — 행 + 정책 + 요청 요약 + balanceWei null(RPC 없음)", async () => {
    const res = await app.inject({ method: "GET", url: `/api/v1/vaults/${VAULT}` });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.chainId, CHAIN_ID);
    assert.equal(body.address, VAULT);
    assert.equal(body.registryAddress, REGISTRY);
    assert.deepEqual(body.policy, { policyId: POLICY_ID, reviewDelay: "120", maxValidity: "3600" });
    assert.equal(body.balanceWei, null);
    assert.deepEqual(body.requestSummary, { pending: 1, acknowledged: 0, vetoed: 0, executed: 1 });
  });

  it("GET /api/v1/vaults/:address — 혼합 대소문자 주소(EIP-55 스타일)도 정규화되어 조회된다", async () => {
    // EIP-55 관례: '0x' 소문자 접두어 + 대소문자 혼합 hex — 정규화는 소문자로 수행된다
    const mixed = "0x" + VAULT.slice(2).toUpperCase();
    const res = await app.inject({ method: "GET", url: `/api/v1/vaults/${mixed}` });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().address, VAULT);
  });

  it("GET /api/v1/vaults/:address — 미등록 주소 404, 잘못된 형식 400", async () => {
    const missing = await app.inject({ method: "GET", url: `/api/v1/vaults/0x${"00".repeat(20)}` });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, "vault_not_found");

    const bad = await app.inject({ method: "GET", url: "/api/v1/vaults/not-an-address" });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error.code, "invalid_address");
  });

  it("GET /api/v1/requests — 목록 + 금액 10진 문자열 + 정렬(최신 블록 우선)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/requests" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.total, 2);
    assert.equal(body.items.length, 2);
    assert.equal(body.limit, 50); // 기본값
    assert.equal(body.offset, 0);
    assert.equal(body.items[0].requestId, REQ_B); // 블록 11이 먼저
    assert.equal(body.items[1].requestId, REQ_A);
    assert.equal(typeof body.items[0].amount, "string");
    assert.equal(body.items[0].amount, "100000000000000000");
  });

  it("GET /api/v1/requests — status/vault/chainId 필터", async () => {
    const byStatus = await app.inject({ method: "GET", url: "/api/v1/requests?status=pending" });
    assert.equal(byStatus.statusCode, 200);
    assert.equal(byStatus.json().total, 1);
    assert.equal(byStatus.json().items[0].requestId, REQ_A);

    const byVault = await app.inject({ method: "GET", url: `/api/v1/requests?vault=${VAULT}` });
    assert.equal(byVault.json().total, 2);

    const byChain = await app.inject({ method: "GET", url: `/api/v1/requests?chainId=${CHAIN_ID}` });
    assert.equal(byChain.json().total, 2);

    const otherChain = await app.inject({ method: "GET", url: "/api/v1/requests?chainId=1" });
    assert.equal(otherChain.json().total, 0);
  });

  it("GET /api/v1/requests — limit 상한 200 클램프 + offset", async () => {
    const clamped = await app.inject({ method: "GET", url: "/api/v1/requests?limit=1000" });
    assert.equal(clamped.statusCode, 200);
    assert.equal(clamped.json().limit, 200);

    const offset = await app.inject({ method: "GET", url: "/api/v1/requests?offset=1&limit=10" });
    assert.equal(offset.json().items.length, 1);
    assert.equal(offset.json().items[0].requestId, REQ_A);
  });

  it("GET /api/v1/requests — 잘못된 파라미터 400, 알 수 없는 파라미터는 무시", async () => {
    const badStatus = await app.inject({ method: "GET", url: "/api/v1/requests?status=expired" });
    assert.equal(badStatus.statusCode, 400);
    assert.equal(badStatus.json().error.code, "invalid_query");

    const badLimit = await app.inject({ method: "GET", url: "/api/v1/requests?limit=abc" });
    assert.equal(badLimit.statusCode, 400);

    const badVault = await app.inject({ method: "GET", url: "/api/v1/requests?vault=0x123" });
    assert.equal(badVault.statusCode, 400);
    assert.equal(badVault.json().error.code, "invalid_address");

    // 알 수 없는 파라미터는 무시 (D-036)
    const unknown = await app.inject({ method: "GET", url: "/api/v1/requests?foo=bar" });
    assert.equal(unknown.statusCode, 200);
    assert.equal(unknown.json().total, 2);
  });

  it("GET /api/v1/requests/:id — 상세 + 이벤트 이력", async () => {
    const res = await app.inject({ method: "GET", url: `/api/v1/requests/${REQ_A}` });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.request.requestId, REQ_A);
    assert.equal(body.request.status, "pending");
    assert.equal(body.request.ackAt, null);
    assert.equal(body.events.length, 1);
    assert.equal(body.events[0].eventName, "RequestCreated");
    assert.equal(body.events[0].blockNumber, "10");

    const resB = await app.inject({ method: "GET", url: `/api/v1/requests/${REQ_B}` });
    assert.equal(resB.statusCode, 200);
    assert.equal(resB.json().events.length, 2); // 생성 + 소비
    assert.deepEqual(
      resB.json().events.map((e: { eventName: string }) => e.eventName),
      ["RequestCreated", "RequestConsumed"],
    );
  });

  it("GET /api/v1/requests/:id — 없는 id 404, 잘못된 형식 400", async () => {
    const missing = await app.inject({ method: "GET", url: `/api/v1/requests/0x${"00".repeat(32)}` });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, "request_not_found");

    const bad = await app.inject({ method: "GET", url: "/api/v1/requests/0x123" });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error.code, "invalid_request_id");
  });

  it("GET /api/v1/monitor/status — 체크포인트(RPC 없음 → lag null) + outbox 요약 + 최근 발송", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/monitor/status" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.checkpoints.length, 1);
    assert.equal(body.checkpoints[0].chainId, CHAIN_ID);
    assert.equal(body.checkpoints[0].lastBlock, "100");
    assert.equal(body.checkpoints[0].lag, null); // RPC 미설정
    assert.deepEqual(body.outbox, { pending: 0, delivered: 1, failed: 0 });
    assert.equal(body.recentDeliveries.length, 1);
    assert.equal(body.recentDeliveries[0].notificationId, NOTIFICATION_ID);
    assert.equal(body.recentDeliveries[0].channel, "log");
  });

  it("GET /api/v1/events — 목록(최신 블록 우선) + limit 클램프", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/events" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.total, 3);
    assert.equal(body.items[0].blockNumber, "12"); // 최신 우선
    assert.equal(body.items[2].blockNumber, "10");

    const clamped = await app.inject({ method: "GET", url: "/api/v1/events?limit=999" });
    assert.equal(clamped.json().limit, 200);

    const byVault = await app.inject({ method: "GET", url: `/api/v1/events?vault=${VAULT}` });
    assert.equal(byVault.json().total, 3); // args.vault 매칭

    const other = await app.inject({ method: "GET", url: "/api/v1/events?vault=0x" + "11".repeat(20) });
    assert.equal(other.json().total, 0);
  });

  it("알 수 없는 라우트 — 404 구조화 오류", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/nope" });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error.code, "not_found");
  });

  it("rate limit — 초과 시 429 + RateLimit 헤더 (기본 한도 검증은 별도 app)", async () => {
    const limited = buildApp({ pool, config: testConfig({ rateLimitPerMin: 2 }), publicClient: null });
    const r1 = await limited.inject({ method: "GET", url: "/api/v1/networks" });
    assert.equal(r1.statusCode, 200);
    assert.equal(r1.headers["ratelimit-limit"], "2");
    assert.equal(r1.headers["ratelimit-remaining"], "1");

    const r2 = await limited.inject({ method: "GET", url: "/api/v1/networks" });
    assert.equal(r2.statusCode, 200);
    assert.equal(r2.headers["ratelimit-remaining"], "0");

    const r3 = await limited.inject({ method: "GET", url: "/api/v1/networks" });
    assert.equal(r3.statusCode, 429);
    assert.equal(r3.json().error.code, "rate_limited");

    // health는 rate limit 대상 아님
    const live = await limited.inject({ method: "GET", url: "/health/live" });
    assert.equal(live.statusCode, 200);

    await limited.close();
  });

  it("URL 길이 상한 — 초과 시 414 uri_too_long", async () => {
    const small = buildApp({ pool, config: testConfig({ maxUrlLength: 60 }), publicClient: null });
    const res = await small.inject({ method: "GET", url: `/api/v1/requests?vault=${"0x" + "ab".repeat(40)}` });
    assert.equal(res.statusCode, 414);
    assert.equal(res.json().error.code, "uri_too_long");
    await small.close();
  });

  it("CORS — 미설정 시 헤더 없음, 설정 시 허용 origin에만 발급", async () => {
    const none = await app.inject({ method: "GET", url: "/api/v1/networks", headers: { origin: "http://localhost:5173" } });
    assert.equal(none.statusCode, 200);
    assert.equal(none.headers["access-control-allow-origin"], undefined);

    const cors = buildApp({
      pool,
      config: testConfig({ corsOrigins: ["http://localhost:5173"] }),
      publicClient: null,
    });
    const allowed = await cors.inject({ method: "GET", url: "/api/v1/networks", headers: { origin: "http://localhost:5173" } });
    assert.equal(allowed.headers["access-control-allow-origin"], "http://localhost:5173");

    const denied = await cors.inject({ method: "GET", url: "/api/v1/networks", headers: { origin: "http://evil.example" } });
    assert.equal(denied.headers["access-control-allow-origin"], undefined);
    await cors.close();
  });
});
