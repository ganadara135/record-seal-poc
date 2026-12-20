// Record Seal Monitor — 알림 outbox 발송 워커 (P4-b)
//
// 계획서 §5.1 7항: 이벤트 처리 트랜잭션과 함께 outbox에 기록된 알림을
// 발송하고, 시도 이력을 남긴다. 첫 채널은 'log' (구조화 JSON 한 줄)다.
//
// 동작:
//   - status='pending' AND available_at <= now 인 행을 picks
//   - 채널별 발송 → 성공 시 delivered + delivered_at, 실패 시 attempts+1과
//     지수 백오프(available_at 갱신)로 재시도 예약 (backoff.ts 재사용)
//   - 모든 시도는 notification_delivery에 이력으로 남긴다
//
// 읽기 전용 원칙: 알림 페이로드에는 이벤트 메타만 담는다 (개인키·알림 시드 금지).

import type { Pool } from "pg";

import { computeBackoffDelay } from "./backoff.ts";
import { logError, logWarn, notifyLog } from "./log.ts";

const MAX_ATTEMPTS = 10; // 이 횟수를 넘으면 failed로 표시 (수동 개입 대상)

export interface DrainResult {
  delivered: number;
  failed: number; // 이번 드레인에 failed로 전환된 행 수
  retried: number; // 재시도 예약된 행 수
}

// 만료된 pending 행을 한 배치로 처리한다. 각 행은 독립 트랜잭션.
export async function drainOutbox(pool: Pool): Promise<DrainResult> {
  const result: DrainResult = { delivered: 0, failed: 0, retried: 0 };

  const due = await pool.query(
    `SELECT o.id, o.notification_id, o.attempts, e.event_name, e.chain_id,
            e.contract_address, e.block_number, e.block_hash, e.tx_hash, e.log_index
       FROM notification_outbox o
       JOIN events e ON e.id = o.event_id
      WHERE o.status = 'pending' AND o.available_at <= now()
      ORDER BY o.id ASC
      LIMIT 100`,
  );

  for (const row of due.rows) {
    const attempts = Number(row.attempts) + 1;
    try {
      // 채널 'log' — STRUCTURED JSON 한 줄 (§5.1 7항)
      notifyLog({
        type: "notification",
        channel: "log",
        notification_id: row.notification_id,
        event_id: String(row.id),
        event_name: row.event_name,
        chain_id: String(row.chain_id),
        block_number: String(row.block_number),
      });
      await pool.query(
        `UPDATE notification_outbox
            SET status = 'delivered', attempts = $2, delivered_at = now(), last_error = NULL
          WHERE id = $1 AND status = 'pending'`,
        [row.id, attempts],
      );
      await recordDelivery(pool, row.id, "log", "delivered", null);
      result.delivered += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (attempts >= MAX_ATTEMPTS) {
        await pool.query(
          `UPDATE notification_outbox SET status = 'failed', attempts = $2, last_error = $3 WHERE id = $1`,
          [row.id, attempts, message],
        );
        await recordDelivery(pool, row.id, "log", "failed", message);
        result.failed += 1;
        logWarn(`알림 발송 포기: notification_id=${row.notification_id} (${message})`);
      } else {
        const delayMs = computeBackoffDelay(attempts); // 1s, 2s, 4s, ... 상한 30s
        await pool.query(
          `UPDATE notification_outbox
              SET attempts = $2, available_at = now() + ($3 || ' seconds')::interval, last_error = $4
            WHERE id = $1 AND status = 'pending'`,
          [row.id, attempts, String(Math.ceil(delayMs / 1000)), message],
        );
        await recordDelivery(pool, row.id, "log", "retry", message);
        result.retried += 1;
      }
    }
  }

  return result;
}

async function recordDelivery(pool: Pool, outboxId: unknown, channel: string, status: string, detail: string | null): Promise<void> {
  await pool.query(
    `INSERT INTO notification_delivery (outbox_id, channel, status, detail) VALUES ($1,$2,$3,$4)`,
    [outboxId, channel, status, detail],
  );
}
