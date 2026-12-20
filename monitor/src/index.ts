// Record Seal Monitor — 진입점 (P4-b)
//
// 실행: node src/index.ts  (컨테이너: docker compose ... run monitor / npm run monitor)
//
// 구조 (§5.1):
//   시작 점검 → [증분 수집(runOnce) + outbox 드레인] 폴링 루프
//   RPC/DB 장애는 지수 백오프(1s→30s)로 재시도하고 성공 시 카운터 리셋 (§5.1 6항).
//   SIGINT/SIGTERM 시 커넥션을 정리하고 종료한다 — 체크포인트는 이미 커밋된 지점부터.
//
// 읽기 전용: 개인키를 읽지 않고 트랜잭션을 전송하지 않는다.

import { Pool } from "pg";
import { createPublicClient, http } from "viem";

import { loadConfig } from "./config.ts";
import { computeBackoffDelay } from "./backoff.ts";
import { setLogLevel, logError, logInfo, logWarn } from "./log.ts";
import { detectReorg, handleReorg, loadCheckpoint, runOnce, startupCheck } from "./indexer.ts";
import { drainOutbox } from "./outbox.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  setLogLevel(config.logLevel);

  const pool = new Pool({ connectionString: config.databaseUrl, max: 5 });
  const publicClient = createPublicClient({
    transport: http(config.rpcUrl),
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logInfo(`${signal} 수신 — 종료한다.`);
    pool.end().finally(() => process.exit(0));
    // 5초 내 종료되지 않으면 강제 종료
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  // 시작 점검 — 실패하면 프로세스를 종료하고 오케스트레이터(compose restart)에 맡긴다
  try {
    await startupCheck(pool, publicClient, config);
  } catch (err) {
    logError("시작 점검 실패", err);
    await pool.end().catch(() => undefined);
    process.exit(1);
  }

  // 재시작 overlap: 재시작 직후 첫 스캔에서 체크포인트 이전 블록을 다시 본다 (M01)
  const checkpoint = await loadCheckpoint(pool, config.chainId);
  if (checkpoint) {
    logInfo(`체크포인트 복원: last_block=${checkpoint.lastBlock} (overlap ${config.restartOverlapBlocks}블록 재스캔)`);
    const reorgAt = await detectReorg(publicClient, checkpoint);
    if (reorgAt !== null) await handleReorg(pool, publicClient, config.chainId, reorgAt);
  }

  let consecutiveFailures = 0;

  while (!shuttingDown) {
    try {
      await runOnce(pool, publicClient, config);
      const drained = await drainOutbox(pool);
      if (drained.delivered > 0 || drained.failed > 0 || drained.retried > 0) {
        logInfo(`outbox: delivered=${drained.delivered} retried=${drained.retried} failed=${drained.failed}`);
      }
      consecutiveFailures = 0; // 성공 시 백오프 카운터 리셋 (§5.1 6항)
    } catch (err) {
      consecutiveFailures += 1;
      const delayMs = computeBackoffDelay(consecutiveFailures - 1);
      logError(`수집 루프 오류 (연속 ${consecutiveFailures}회) — ${delayMs}ms 후 재시도`, err);
      await sleep(delayMs);
      continue;
    }
    await sleep(config.pollIntervalMs);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((err) => {
  logError("Monitor 치명 오류", err);
  process.exit(1);
});
