// Record Seal Monitor — 이벤트 수집 루프 (P4-b)
//
// 계획서 §5.1 처리 절차의 구현:
//   1항 시작 점검(RPC·chainId·컨트랙트 코드)   → startupCheck()
//   2항 배포 블록부터 getLogs 증분 폴링        → runOnce()
//   4항 이벤트+projection+outbox 원자 기록     → runOnce() 내부 단일 DB 트랜잭션
//   5항 (chain_id, contract, block_hash, tx_hash, log_index) 중복 제거
//                                             → events uq + ON CONFLICT DO NOTHING
//   6항 백오프는 backoff.ts(호출측 index.ts), 최대 조회 범위 분할(5000블록),
//      재시작 overlap(재스캔), reorg 감지 시 canonical 재구성 → detectReorg()/rebuildProjection()
//
// 읽기 전용 원칙: 이 모듈은 개인키를 읽지 않고 어떤 트랜잭션도 전송하지 않는다.
// DB는 복구 가능한 인덱스다 — 진실 공급원은 온체인 상태다.

import type { Pool, PoolClient } from "pg";
import type { PublicClient } from "viem";
import { parseEventLogs } from "viem";

import { monitorAbi, normalizeAddress } from "./abi.ts";
import { splitBlockRange } from "./backoff.ts";
import type { MonitorConfig } from "./config.ts";
import { logDebug, logInfo, logWarn } from "./log.ts";
import { deriveNotificationId } from "./notificationId.ts";
import { applyEventToProjection } from "./projection.ts";

// getLogs 요청 1회당 최대 블록 수 (§5.1 6항 — 초과 시 분할 조회)
export const MAX_BLOCK_RANGE = 5000n;

export interface WatchedVaultRow {
  chainId: bigint;
  address: string; // 0x 소문자
  registryAddress: string; // 0x 소문자
  fromBlock: bigint;
}

export interface CheckpointRow {
  lastBlock: bigint;
  lastBlockHash: string; // 0x 소문자
}

// ---------------------------------------------------------------------------
// 시작 점검 (§5.1 1항)
// ---------------------------------------------------------------------------

// RPC 연결·chainId 일치·감시 vault 컨트랙트 코드 존재를 확인한다.
// chainId 불일치는 종료 조건이다 — 다른 체인의 로그를 섞어 수집하면 안 된다.
// (RS_CHAIN_ID가 31337이 아니면 config 단계에서 이미 경고했다.)
export async function startupCheck(
  pool: Pool,
  publicClient: PublicClient,
  config: MonitorConfig,
): Promise<void> {
  const actualChainId = await publicClient.getChainId();
  if (BigInt(actualChainId) !== config.chainId) {
    throw new Error(
      `chainId 불일치: 설정 ${config.chainId} vs RPC ${actualChainId} — Monitor를 중단한다.`,
    );
  }

  const vaults = await loadWatchedVaults(pool, config.chainId);
  if (vaults.length === 0) {
    logWarn("감시 대상 vault가 없다 — vaults 테이블이 비어 있다 (scripts/register-vault.ts로 등록).");
    return;
  }
  for (const v of vaults) {
    const code = await publicClient.getCode({ address: v.address as `0x${string}` });
    if (!code || code === "0x") {
      throw new Error(`vault ${v.address}에 컨트랙트 코드가 없다 — 배포 주소가 잘못됐거나 체인이 초기화됐다.`);
    }
    const registryCode = await publicClient.getCode({ address: v.registryAddress as `0x${string}` });
    if (!registryCode || registryCode === "0x") {
      throw new Error(`registry ${v.registryAddress}에 컨트랙트 코드가 없다.`);
    }
  }
  logInfo(`시작 점검 완료: chainId=${actualChainId}, 감시 vault ${vaults.length}건`);
}

export async function loadWatchedVaults(pool: Pool, chainId: bigint): Promise<WatchedVaultRow[]> {
  const res = await pool.query(
    `SELECT chain_id, address, registry_address, from_block FROM vaults WHERE chain_id = $1`,
    [chainId],
  );
  return res.rows.map((r) => ({
    chainId: BigInt(r.chain_id),
    address: String(r.address),
    registryAddress: String(r.registry_address),
    fromBlock: BigInt(r.from_block),
  }));
}

// ---------------------------------------------------------------------------
// 체크포인트 (체인 전역, contract_address NULL)
// ---------------------------------------------------------------------------

export async function loadCheckpoint(pool: Pool, chainId: bigint): Promise<CheckpointRow | null> {
  const res = await pool.query(
    `SELECT last_block, last_block_hash FROM indexer_checkpoints
      WHERE chain_id = $1 AND contract_address IS NULL`,
    [chainId],
  );
  if (res.rowCount === 0) return null;
  return { lastBlock: BigInt(res.rows[0].last_block), lastBlockHash: String(res.rows[0].last_block_hash) };
}

export async function saveCheckpoint(
  client: PoolClient,
  chainId: bigint,
  lastBlock: bigint,
  lastBlockHash: string,
): Promise<void> {
  await client.query(
    `INSERT INTO indexer_checkpoints (chain_id, contract_address, last_block, last_block_hash)
     VALUES ($1, NULL, $2, $3)
     ON CONFLICT (chain_id, contract_address)
     DO UPDATE SET last_block = EXCLUDED.last_block,
                   last_block_hash = EXCLUDED.last_block_hash,
                   updated_at = now()`,
    [chainId, lastBlock, lastBlockHash],
  );
}

// ---------------------------------------------------------------------------
// 재시작 overlap / reorg 감지 (§5.1 6항)
// ---------------------------------------------------------------------------

// 체크포인트 블록의 해시를 현재 체인과 비교한다. 다르면 reorg — 그 블록 번호를 반환.
export async function detectReorg(
  publicClient: PublicClient,
  checkpoint: CheckpointRow,
): Promise<bigint | null> {
  const block = await publicClient.getBlock({ blockNumber: checkpoint.lastBlock });
  const canonicalHash = (block.hash as string).toLowerCase();
  if (canonicalHash !== checkpoint.lastBlockHash.toLowerCase()) {
    return block.number;
  }
  return null;
}

// reorg 후 canonical 재구성: 체크포인트 이후 수집된 events를 모두 삭제하고
// (§5.1 6항 — 재구성된 체인의 로그는 새 행으로 다시 수집된다)
// 남은 events 전체로 projection을 재생성한다 (TRUNCATE + 재생 — PoC 규모에서 충분).
export async function handleReorg(
  pool: Pool,
  publicClient: PublicClient,
  chainId: bigint,
  reorgBlock: bigint,
): Promise<void> {
  logWarn(`reorg 감지: 블록 ${reorgBlock} 부근 체인 재구성 — events 삭제 후 projection 재생성`);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM events WHERE chain_id = $1 AND block_number >= $2`, [chainId, reorgBlock]);
    await client.query(`TRUNCATE requests_projection`);
    await client.query(`UPDATE indexer_checkpoints SET last_block = $2 WHERE chain_id = $1 AND contract_address IS NULL`, [chainId, reorgBlock]);
    await client.query("COMMIT");
    await rebuildProjection(pool);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// events 원장 전체를 (block_number, log_index) 순서로 재생해 projection을 재구성한다.
// outbox는 events 삭제 시 CASCADE로 함께 사라지므로 여기서는 건드리지 않는다.
export async function rebuildProjection(pool: Pool): Promise<void> {
  const res = await pool.query(
    `SELECT chain_id, contract_address, event_name, block_number, args
       FROM events ORDER BY block_number ASC, log_index ASC`,
  );
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`TRUNCATE requests_projection`);
    for (const row of res.rows) {
      const eventName = String(row.event_name);
      const requestId = eventRequestId(eventName, row.args);
      if (!requestId) continue; // VaultBound 등 requestId 없는 이벤트는 projection 대상 아님
      await applyEventToProjection(client, {
        requestId,
        chainId: BigInt(row.chain_id),
        vault: String(row.contract_address),
        eventName,
        blockNumber: BigInt(row.block_number),
        args: row.args,
      });
    }
    await client.query("COMMIT");
    logInfo(`projection 재생성 완료: events ${res.rowCount}건 재처리`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// 이벤트에서 requestId 추출 (VaultBound은 requestId가 없다 → null)
function eventRequestId(eventName: string, args: any): string | null {
  if (eventName === "RequestCreated" || eventName === "RequestAcknowledged" ||
      eventName === "RequestVetoed" || eventName === "RequestConsumed" ||
      eventName === "VaultTransferExecuted") {
    return String(args.requestId).toLowerCase();
  }
  return null;
}

// ---------------------------------------------------------------------------
// 증분 수집 1회 (§5.1 2·4·5·7항) — runOnce
// ---------------------------------------------------------------------------

export interface RunOnceResult {
  scanned: boolean; // 새 구간을 스캔했으면 true
  fromBlock: bigint;
  toBlock: bigint;
  newEvents: number; // 이번 실행에 실제 삽입된 events 행 수
}

// 증분 폴링 1회. 절차:
//   1) 감시 vault 로드 → 없으면 종료
//   2) 재시작 overlap 적용해 스캔 시작 블록 결정 (checkpoint.last_block + 1 - overlap)
//   3) head - confirmations = 확정 상한. 시작 > 상시면 스킵
//   4) registry+vault 주소를 [시작, 상한]에서 5000블록 청크로 getLogs
//   5) 단일 DB 트랜잭션: 이벤트 INSERT(ON CONFLICT DO NOTHING) →
//      삽입된 경우에만 projection 갱신 + outbox INSERT (deterministic notification_id)
//   6) 트랜잭션 커밋과 함께 체크포인트를 상한 블록으로 갱신
//
// 재시작 시 checkpoint에서 overlap만큼 되짚어 재스캔하므로 일부 유실이 없고,
// 중복은 events UNIQUE + ON CONFLICT로 흡수된다 (M01). 같은 구간을 두 번
// 스캔해도 outbox는 notification_id UNIQUE로 1행 유지 (M02).
export async function runOnce(pool: Pool, publicClient: PublicClient, config: MonitorConfig): Promise<RunOnceResult> {
  const vaults = await loadWatchedVaults(pool, config.chainId);
  if (vaults.length === 0) {
    return { scanned: false, fromBlock: 0n, toBlock: 0n, newEvents: 0 };
  }

  // 스캔 시작: 체크포인트에서 overlap만큼 되짚기, 없으면 전역 시작 블록
  // 전역 시작 블록 = max(RS_FROM_BLOCK, 감시 vault들의 최소 from_block)
  // — RS_FROM_BLOCK이 vault 등록 블록보다 낮으면 vault 값을 따른다 (config.ts 주석).
  const checkpoint = await loadCheckpoint(pool, config.chainId);
  const vaultMinFrom = vaults.reduce(
    (min, v) => (v.fromBlock < min ? v.fromBlock : min),
    vaults[0].fromBlock,
  );
  const globalMinFrom = vaultMinFrom > config.fromBlock ? vaultMinFrom : config.fromBlock;
  let from: bigint;
  if (checkpoint) {
    // 재시작 캐치업: 체크포인트에서 overlap만큼 되짚어 재스캔 (중복은 ON CONFLICT로 흡수)
    const overlapFrom = checkpoint.lastBlock + 1n - config.restartOverlapBlocks;
    from = overlapFrom > 0n ? overlapFrom : 0n;
  } else {
    from = globalMinFrom;
  }

  // 확정 상한: head - confirmations
  const head = await publicClient.getBlockNumber();
  const to = head + 1n > config.confirmations ? head - config.confirmations : -1n;
  if (to < 0n || from > to) {
    logDebug(`스캔 스킵: from=${from} to=${to} (head=${head}, confirmations=${config.confirmations})`);
    return { scanned: false, fromBlock: from, toBlock: to < 0n ? 0n : to, newEvents: 0 };
  }

  // 수집 대상 주소: 등록 vault의 registry + vault 자신 (체인 전체 공통)
  const addresses = new Set<string>();
  for (const v of vaults) {
    addresses.add(normalizeAddress(v.registryAddress));
    addresses.add(normalizeAddress(v.address));
  }

  const rawLogs: Array<{ address: string; log: any }> = [];
  for (const addr of addresses) {
    for (const [chunkFrom, chunkTo] of splitBlockRange(from, to, MAX_BLOCK_RANGE)) {
      const logs = await publicClient.getLogs({
        address: addr as `0x${string}`,
        fromBlock: chunkFrom,
        toBlock: chunkTo,
      });
      for (const log of logs) rawLogs.push({ address: addr, log });
    }
  }

  // 블록 오름차순, 같은 블록 내 log_index 순서로 정렬 — projection 적용 순서 보장
  rawLogs.sort((a, b) => {
    const ba = BigInt(a.log.blockNumber);
    const bb = BigInt(b.log.blockNumber);
    if (ba !== bb) return ba < bb ? -1 : 1;
    return Number(a.log.index ?? 0) - Number(b.log.index ?? 0);
  });

  let newEvents = 0;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const { address, log } of rawLogs) {
      // viem ParseEventLogsReturnType의 Log 제네릭 조합이 args를 타입에 반영하지
      // 못하는 버전이 있어decode 결과 표면을 명시적으로 캐스팅한다.
      const parsed = parseEventLogs({
        abi: monitorAbi,
        logs: [log],
        strict: true,
      })[0] as unknown as { eventName: string; args: Record<string, any> } | undefined;
      if (!parsed) continue; // 우리 ABI의 이벤트가 아닌 로그는 무시

      const contractAddress = normalizeAddress(address);
      const args = parsed.args as Record<string, any>;
      const argsJson = JSON.stringify(serializeArgs(args));

      // 5항: 위치 키 중복 제거 — 이미 있으면 skip (projection/outbox도 다시 처리하지 않는다)
      const inserted = await client.query(
        `INSERT INTO events
           (chain_id, contract_address, event_name, block_number, block_hash, tx_hash, log_index, args)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
         ON CONFLICT ON CONSTRAINT uq_events_log_position DO NOTHING
         RETURNING id`,
        [
          config.chainId,
          contractAddress,
          parsed.eventName,
          BigInt(log.blockNumber),
          (log.blockHash as string).toLowerCase(),
          (log.transactionHash as string).toLowerCase(),
          Number(log.index ?? log.logIndex ?? 0),
          argsJson,
        ],
      );
      if (inserted.rowCount === 0) continue;
      newEvents += 1;
      const eventId = inserted.rows[0].id as number;

      // projection 갱신 (§8.3) — requestId가 있는 이벤트만
      const requestId = eventRequestId(parsed.eventName, args);
      if (requestId) {
        await applyEventToProjection(client, {
          requestId,
          chainId: config.chainId,
          vault: contractAddress,
          eventName: parsed.eventName,
          blockNumber: BigInt(log.blockNumber),
          args,
        });
      }

      // outbox (§5.1 7항) — 결정론적 notification_id, UNIQUE로 논리적 발송 1회
      const notificationId = deriveNotificationId({
        chainId: config.chainId,
        contractAddress,
        blockHash: (log.blockHash as string).toLowerCase(),
        txHash: (log.transactionHash as string).toLowerCase(),
        logIndex: Number(log.index ?? log.logIndex ?? 0),
      });
      await client.query(
        `INSERT INTO notification_outbox (notification_id, event_id, channel)
         VALUES ($1, $2, 'log')
         ON CONFLICT (notification_id) DO NOTHING`,
        [notificationId, eventId],
      );
    }

    // 6) 체크포인트 갱신 — 같은 트랜잭션 (이 지점까지의 이벤트+outbox가 함께 확정된다)
    const upperBlock = await publicClient.getBlock({ blockNumber: to });
    await saveCheckpoint(client, config.chainId, to, (upperBlock.hash as string).toLowerCase());

    await client.query("COMMIT");
    logInfo(`runOnce 완료: 블록 ${from}~${to} 스캔, 신규 이벤트 ${newEvents}건`);
    return { scanned: true, fromBlock: from, toBlock: to, newEvents };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// jsonb 저장은 bigint를 문자열로 — 읽는 쪽(projection/verify)은 문자열로 다시 파싱한다
function serializeArgs(args: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    out[key] = typeof value === "bigint" ? value.toString() : value;
  }
  return out;
}
