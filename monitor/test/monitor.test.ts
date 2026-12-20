// Record Seal Monitor — 통합 테스트 (P4-b, M01~M03)
//
// 대상: 테스트 DB record_seal_test (가드 필수) + 로컬 Hardhat 노드.
// 테스트 하니스는 Hardhat 기본 테스트 계정을 사용한다 — 프로덕션 코드에는
// 어떤 개인키도 없고, 이 하니스도 record_seal_test/31337 체인에서만 동작한다.
//
// 검증:
//   M01 재시작 캐치업 0 중복 — runOnce 재실행(체크포인트 overlap 재스캔) 시
//       events/outbox 행 수 불변 + 백오프 순수함수 단위 테스트(unit.test.ts)
//   M02 동일 이벤트 2회 스캔 — events 1행, outbox 1행 (결정론적 notification_id)
//   M03 TRUNCATE 후 배포 블록부터 재인덱싱 — projection 동일 상태 재구축
//       (+ TRUNCATE 가드는 record_seal_test만 허용 — unit.test.ts)
//
// 실행 (컨테이너):
//   docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor \
//     -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal_test \
//     -e RS_RPC_URL=http://hardhat:8545 hardhat node --test test/

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { after, before, describe, it } from "node:test";

import { Pool } from "pg";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";

import type { MonitorConfig } from "../src/config.ts";
import { runOnce, startupCheck } from "../src/indexer.ts";
import { assertTestDatabase, resetMonitorTables } from "./guard.ts";

// ---------------------------------------------------------------------------
// 환경
// ---------------------------------------------------------------------------

const rpcUrl = process.env.RS_RPC_URL ?? "http://127.0.0.1:8545";
const databaseUrl = process.env.DATABASE_URL
  ?? "postgres://record_seal:record_seal@localhost:5432/record_seal_test";
const artifactsDir =
  process.env.RS_ARTIFACTS_DIR ??
  fileURLToPath(new URL("../../blockchain/artifacts", import.meta.url));

// 테스트는 확정 대기를 최소화한다 — head까지 스캔 (운영 기본값은 1)
const config: MonitorConfig = {
  rpcUrl,
  chainId: 31337n,
  databaseUrl,
  pollIntervalMs: 1000,
  fromBlock: 0n,
  confirmations: 0n,
  restartOverlapBlocks: 10n,
  logLevel: "info",
};

// Hardhat 기본 테스트 계정 — 계정0=실행자, 1=감사자, 2=요청자, 3=수취인
const MNEMONIC = "test test test test test test test test test test test junk";
const REVIEW_DELAY = 2n; // 초 — 테스트 단축용
const MAX_VALIDITY = 600n;
const VALIDITY = 120n;
const DEPOSIT = parseEther("1");

const pool = new Pool({ connectionString: databaseUrl, max: 3 });
const publicClient = createPublicClient({ chain: hardhat, transport: http(rpcUrl) });

function loadArtifact(relativePath: string): { abi: Abi; bytecode: string } {
  const path = `${artifactsDir}/${relativePath}`;
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { abi?: Abi; bytecode?: string };
  if (!Array.isArray(parsed.abi) || typeof parsed.bytecode !== "string") {
    throw new Error(`아티팩트 형식이 잘못됐다: ${path}`);
  }
  return { abi: parsed.abi, bytecode: parsed.bytecode };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// 상태 — 테스트 간 공유
// ---------------------------------------------------------------------------

interface Shared {
  deployBlock: bigint;
  registry: Address;
  vault: Address;
  requestA: Hex; // 정상: created → acknowledged
  requestB: Hex; // 거부: created → vetoed
  requestC: Hex; // 실행: created → acknowledged → consumed/executed
  firstRunEvents: number;
  firstRunOutbox: number;
  projectionSnapshot: unknown[];
}
const state = {} as Shared;

async function scalar(sql: string, params?: unknown[]): Promise<string> {
  const res = params ? await pool.query(sql, params) : await pool.query(sql);
  const row = res.rows[0];
  if (row === undefined) return "";
  // 첫 열 값 (count(*) 또는 별칭 컬럼 모두 동일하게 동작)
  return String(Object.values(row)[0]);
}

describe("Monitor 통합 — M01/M02/M03", () => {
  before(async () => {
    // 가드: 테스트 DB가 아니면 여기서 전부 중단 (M03 요건)
    assertTestDatabase(databaseUrl);

    const chainId = await publicClient.getChainId();
    assert.equal(BigInt(chainId), 31337n, "체인 ID 불일치 — 로컬 Hardhat 전용 테스트");

    // 시작 점검 (RPC·chainId·컨트랙트 코드는 배포 후 검사하므로 여기서는 skip 가능한 부분만)
    // — 배포 후 startupCheck를 별도로 호출한다.

    await resetMonitorTables(pool);
    await pool.query(`DELETE FROM vaults WHERE chain_id = $1`, [31337n]);
    await pool.query(`DELETE FROM chain_configs WHERE chain_id = $1`, [31337n]);

    // 1) 배포 + 바인딩 + 예치 (sdk scenario.ts 패턴 재사용 — 테스트 하니스 전용 키)
    const deployer = mnemonicToAccount(MNEMONIC, { addressIndex: 0 });
    const auditor = mnemonicToAccount(MNEMONIC, { addressIndex: 1 });
    const requester = mnemonicToAccount(MNEMONIC, { addressIndex: 2 });
    const recipient = mnemonicToAccount(MNEMONIC, { addressIndex: 3 });
    const deployerClient = createWalletClient({ account: deployer, chain: hardhat, transport: http(rpcUrl) });
    const auditorClient = createWalletClient({ account: auditor, chain: hardhat, transport: http(rpcUrl) });
    const requesterClient = createWalletClient({ account: requester, chain: hardhat, transport: http(rpcUrl) });

    const registryArtifact = loadArtifact("contracts/RecordSealRegistry.sol/RecordSealRegistry.json");
    const vaultArtifact = loadArtifact("contracts/RecordSealVault.sol/RecordSealVault.json");

    const registryHash = await deployerClient.deployContract({
      abi: registryArtifact.abi,
      bytecode: registryArtifact.bytecode as Hex,
      args: [auditor.address, REVIEW_DELAY, MAX_VALIDITY],
    });
    const registryReceipt = await publicClient.waitForTransactionReceipt({ hash: registryHash });
    state.registry = registryReceipt.contractAddress as Address;
    state.deployBlock = registryReceipt.blockNumber;

    const vaultHash = await deployerClient.deployContract({
      abi: vaultArtifact.abi,
      bytecode: vaultArtifact.bytecode as Hex,
      args: [state.registry, requester.address],
    });
    const vaultReceipt = await publicClient.waitForTransactionReceipt({ hash: vaultHash });
    state.vault = vaultReceipt.contractAddress as Address;

    const bindHash = await deployerClient.writeContract({
      abi: registryArtifact.abi,
      address: state.registry,
      functionName: "setVault",
      args: [state.vault],
    });
    await publicClient.waitForTransactionReceipt({ hash: bindHash });

    const depositHash = await deployerClient.writeContract({
      abi: vaultArtifact.abi,
      address: state.vault,
      functionName: "deposit",
      value: DEPOSIT,
    });
    await publicClient.waitForTransactionReceipt({ hash: depositHash });

    // 2) 시작 점검 재실행 (지금 컨트랙트가 있다) + vault 등록 (from_block = 배포 블록)
    await startupCheck(pool, publicClient, config);
    await pool.query(
      `INSERT INTO chain_configs (chain_id, name, mode) VALUES (31337, 'hardhat-local', 'provisional')
       ON CONFLICT (chain_id) DO UPDATE SET name = EXCLUDED.name`,
    );
    await pool.query(
      `INSERT INTO vaults (chain_id, address, registry_address, policy_id, review_delay, max_validity, from_block)
       VALUES (31337, $1, $2, $3, 2, 600, $4)
       ON CONFLICT (chain_id, address) DO UPDATE SET from_block = EXCLUDED.from_block`,
      [state.vault.toLowerCase(), state.registry.toLowerCase(), "0x" + "0".repeat(64), state.deployBlock],
    );

    // 3) 시나리오 트랜잭션 — A(정상), B(거부), C(실행)
    const requestOf = async (): Promise<{ requestId: Hex; nonce: bigint }> => {
      const nonce = ((await publicClient.readContract({
        abi: vaultArtifact.abi,
        address: state.vault,
        functionName: "nonce",
      })) as bigint) + 1n;
      const hash = await requesterClient.writeContract({
        abi: vaultArtifact.abi,
        address: state.vault,
        functionName: "requestTransfer",
        args: [recipient.address, parseEther("0.1"), VALIDITY],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      // RequestCreated는 Registry가 emit — registry ABI로 디코드한다
      const events = parseEventLogs({ abi: registryArtifact.abi, logs: receipt.logs, strict: false });
      const created = (events as unknown as Array<{ eventName: string; args: Record<string, unknown> }>)
        .find((e) => e.eventName === "RequestCreated");
      assert.ok(created, "RequestCreated 이벤트 없음");
      // vault.nonce()는 요청 전 값 — requestId의 nonce는 요청 후 +1된 값과 일치
      void nonce;
      return { requestId: String(created.args.requestId) as Hex, nonce };
    };

    const ack = async (requestId: Hex): Promise<void> => {
      const hash = await auditorClient.writeContract({
        abi: registryArtifact.abi,
        address: state.registry,
        functionName: "acknowledge",
        args: [requestId],
      });
      await publicClient.waitForTransactionReceipt({ hash });
    };

    // A: 생성만 → ACK
    state.requestA = (await requestOf()).requestId;
    await ack(state.requestA);

    // B: 생성 → 거부
    state.requestB = (await requestOf()).requestId;
    {
      const hash = await auditorClient.writeContract({
        abi: registryArtifact.abi,
        address: state.registry,
        functionName: "veto",
        args: [state.requestB],
      });
      await publicClient.waitForTransactionReceipt({ hash });
    }

    // C: 생성 → ACK → 검토시간 경과(더미 tx로 블록 채굴) → 실행
    state.requestC = (await requestOf()).requestId;
    await ack(state.requestC);
    await sleep(Number(REVIEW_DELAY) * 1000 + 1500);
    await deployerClient.sendTransaction({ to: deployer.address, value: 0n });
    {
      const hash = await deployerClient.writeContract({
        abi: vaultArtifact.abi,
        address: state.vault,
        functionName: "execute",
        args: [state.requestC],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      assert.equal(receipt.status, "success", "C execute 실패");
    }
  });

  after(async () => {
    await pool.end();
  });

  it("인덱싱 1회 — 기대한 이벤트/상태가 수집된다", async () => {
    const res = await runOnce(pool, publicClient, config);
    assert.ok(res.scanned, "스캔 실행됨");
    assert.equal(res.fromBlock, state.deployBlock, "시작 블록 = 배포 블록");

    // 기대 이벤트: VaultBound + Created×3 + Acked×2 + Vetoed×1 + Consumed×1 + TransferExecuted×1 = 9
    state.firstRunEvents = Number(await scalar(`SELECT count(*) FROM events`));
    state.firstRunOutbox = Number(await scalar(`SELECT count(*) FROM notification_outbox`));
    assert.equal(state.firstRunEvents, 9, `events 행 수 (실제 ${state.firstRunEvents})`);
    assert.equal(state.firstRunOutbox, 9, "outbox = events 1:1");

    const statusOf = async (requestId: string): Promise<string> =>
      String((await pool.query(`SELECT status FROM requests_projection WHERE request_id = $1`, [requestId.toLowerCase()])).rows[0]?.status);
    assert.equal(await statusOf(state.requestA), "acknowledged", "A 상태");
    assert.equal(await statusOf(state.requestB), "vetoed", "B 상태");
    assert.equal(await statusOf(state.requestC), "executed", "C 상태");
  });

  it("M01 — 재시작(체크포인트 overlap 재스캔) 후에도 중복 0", async () => {
    // 재시작 시뮬레이션: 체크포인트는 DB에 있고, runOnce는 항상 checkpoint.last_block+1-overlap
    // 부터 재스캔한다. 새 이벤트가 없으므로 신규 삽입은 0이어야 한다.
    const res = await runOnce(pool, publicClient, config);
    assert.equal(res.newEvents, 0, "재스캔에서 신규 이벤트 0");
    assert.equal(Number(await scalar(`SELECT count(*) FROM events`)), state.firstRunEvents, "events 행 수 불변");
    assert.equal(Number(await scalar(`SELECT count(*) FROM notification_outbox`)), state.firstRunOutbox, "outbox 행 수 불변");
    // 백오프 순수함수 검증은 unit.test.ts «computeBackoffDelay» 참조
  });

  it("M02 — 동일 이벤트 2회 스캔: events 1행, outbox 1행", async () => {
    // A의 RequestCreated 위치 키로 1행 확인
    const evCount = Number(await scalar(
      `SELECT count(*) FROM events WHERE chain_id = 31337 AND event_name = 'RequestCreated'
         AND (args->>'requestId') = $1`,
      [state.requestA.toLowerCase()],
    ));
    assert.equal(evCount, 1, "RequestCreated(A) events 1행");

    // 그 이벤트에 연결된 outbox 1행 + notification_id 전역 유일
    const outboxCount = Number(await scalar(
      `SELECT count(*) FROM notification_outbox o JOIN events e ON e.id = o.event_id
        WHERE e.event_name = 'RequestCreated' AND (e.args->>'requestId') = $1`,
      [state.requestA.toLowerCase()],
    ));
    assert.equal(outboxCount, 1, "RequestCreated(A) outbox 1행");

    const distinct = Number(await scalar(`SELECT count(DISTINCT notification_id) FROM notification_outbox`));
    const total = Number(await scalar(`SELECT count(*) FROM notification_outbox`));
    assert.equal(distinct, total, "notification_id 전역 유일");

    // 이미 2회 스캔했으므로(M01 테스트) 카운트가 그대로면 2회 스캔 증명 — 재확인
    assert.equal(Number(await scalar(`SELECT count(*) FROM events`)), state.firstRunEvents, "2회 스캔 후 events 불변");
  });

  it("M03 — TRUNCATE 후 배포 블록부터 재인덱싱: projection 동일 재구축", async () => {
    // 스냅샷 (재구성 비교 대상 — updated_at/indexed_at 같은 실행 메타 제외)
    const snap = await pool.query(
      `SELECT request_id, chain_id::text, vault, requester, recipient, amount::text AS amount,
              nonce::text AS nonce, status, created_at_block::text AS created_at_block,
              ack_at::text AS ack_at, expires_at::text AS expires_at, action_hash,
              last_event_block::text AS last_event_block
         FROM requests_projection ORDER BY request_id`,
    );
    state.projectionSnapshot = snap.rows;

    // 가드 확인 후 TRUNCATE (resetMonitorTables는 호출측 가드 전제 — 여기서 재확인)
    assertTestDatabase(databaseUrl);
    await resetMonitorTables(pool);
    assert.equal(Number(await scalar(`SELECT count(*) FROM events`)), 0, "TRUNCATE 후 events 0");
    assert.equal(Number(await scalar(`SELECT count(*) FROM requests_projection`)), 0, "TRUNCATE 후 projection 0");

    // 체크포인트 없음 → vaults.from_block(=배포 블록)부터 재인덱싱
    const res = await runOnce(pool, publicClient, config);
    assert.equal(res.fromBlock, state.deployBlock, "재인덱싱 시작 = 배포 블록");
    assert.equal(Number(await scalar(`SELECT count(*) FROM events`)), state.firstRunEvents, "재수집 이벤트 수 동일");

    const after = await pool.query(
      `SELECT request_id, chain_id::text, vault, requester, recipient, amount::text AS amount,
              nonce::text AS nonce, status, created_at_block::text AS created_at_block,
              ack_at::text AS ack_at, expires_at::text AS expires_at, action_hash,
              last_event_block::text AS last_event_block
         FROM requests_projection ORDER BY request_id`,
    );
    assert.deepEqual(after.rows, state.projectionSnapshot, "TRUNCATE 전후 projection 동일");

    // 체크포인트가 복구되어 이후 폴링이 이어서 동작한다
    const cp = await scalar(`SELECT last_block::text FROM indexer_checkpoints WHERE chain_id = 31337 AND contract_address IS NULL`);
    assert.ok(BigInt(cp) >= state.deployBlock, `체크포인트 복구 (last_block=${cp})`);
  });
});
