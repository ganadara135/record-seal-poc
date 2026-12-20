// Record Seal Monitor — 1회 수집 러너 (P4-b)
//
// 시작 점검 → runOnce(증분 수집) → outbox 드레인 → 상태 요약을 1회 수행하고 종료한다.
// 데모/운영 점검용 — 상시 폴링은 src/index.ts(Monitor 서비스)가 담당한다.
// 읽기 전용 원칙 동일: 개인키 없음, 트랜잭션 전송 없음.
//
// 실행 (컨테이너):
//   node scripts/run-once.ts
// 환경 변수: DATABASE_URL, RS_RPC_URL 등 (config.ts 참조)

import { Pool } from "pg";
import { createPublicClient, http } from "viem";

import { loadConfig } from "../src/config.ts";
import { setLogLevel, logInfo, logError } from "../src/log.ts";
import { detectReorg, handleReorg, loadCheckpoint, runOnce, startupCheck } from "../src/indexer.ts";
import { drainOutbox } from "../src/outbox.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  setLogLevel(config.logLevel);

  const pool = new Pool({ connectionString: config.databaseUrl, max: 3 });
  const publicClient = createPublicClient({ transport: http(config.rpcUrl) });

  try {
    await startupCheck(pool, publicClient, config);

    // 재시작과 동일하게: 체크포인트 확인 → reorg 감지 → 수집 → 드레인
    const checkpoint = await loadCheckpoint(pool, config.chainId);
    if (checkpoint) {
      logInfo(`체크포인트: last_block=${checkpoint.lastBlock}`);
      const reorgAt = await detectReorg(publicClient, checkpoint);
      if (reorgAt !== null) await handleReorg(pool, publicClient, config.chainId, reorgAt);
    }

    const run = await runOnce(pool, publicClient, config);
    const drained = await drainOutbox(pool);

    const counts = await pool.query(
      `SELECT (SELECT count(*) FROM events) AS events,
              (SELECT count(*) FROM requests_projection) AS projection,
              (SELECT count(*) FROM notification_outbox WHERE status = 'pending') AS outbox_pending,
              (SELECT count(*) FROM notification_outbox WHERE status = 'delivered') AS outbox_delivered`,
    );
    logInfo(
      `요약: 스캔=${run.scanned}(${run.fromBlock}~${run.toBlock}) 신규=${run.newEvents} ` +
      `발송=${drained.delivered} 재시도=${drained.retried} 실패=${drained.failed} | ` +
      `events=${counts.rows[0].events} projection=${counts.rows[0].projection} ` +
      `outbox(delivered/pending)=${counts.rows[0].outbox_delivered}/${counts.rows[0].outbox_pending}`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  logError("run-once 실패", err);
  process.exit(1);
});
