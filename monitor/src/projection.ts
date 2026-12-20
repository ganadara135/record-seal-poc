// Record Seal Monitor — projection 갱신 규칙 (P4-b)
//
// docs/ARCHITECTURE.md §8.3 규칙의 구현. 모든 SQL은 호출측이 제공한
// 트랜잭션 클라이언트 안에서만 실행된다 (이벤트 INSERT와 동일 트랜잭션 — §5.1 4항).
//
// 규칙 요약:
//   RequestCreated        → 행 생성 (status='pending')
//   RequestAcknowledged   → status='acknowledged' + ack_at
//   RequestVetoed         → status='vetoed' (비가역)
//   RequestConsumed / VaultTransferExecuted → status='executed' (비가역)
//   last_event_block = 반영된 마지막 이벤트 블록
//
// 재스캔 안전: 중복 이벤트가 다시 reapplied 되어도 상태가 강등되지 않는다.
// 상태 rank: pending(0) < acknowledged(1) < vetoed/executed(2 — 상호 전이 불가한 최종).
// 갱신은 "새 상태 rank > 현재 상태 rank"일 때만 수행한다.

import type { PoolClient } from "pg";

// 이벤트 1건을 projection에 반영한다.
// - RequestCreated: INSERT ... ON CONFLICT DO NOTHING. policy_id는 온체인 이벤트에
//   없으므로 감시 대상 vaults 테이블의 정책 스냅샷(등록 시 온체인 읽기로 채움)을 사용한다.
//   vault 미등록이면 행을 만들지 않는다 (indexer는 등록된 vault의 로그만 수집한다).
// - 후속 이벤트: 존재하는 행에 대해 rank 단조 갱신만 수행.
export async function applyEventToProjection(client: PoolClient, ev: {
  requestId: string; // 0x 소문자 hex (66자)
  chainId: bigint;
  vault: string; // 0x 소문자
  eventName: string;
  blockNumber: bigint;
  args: Record<string, any>; // parseEventLogs args (bigint/hex 원시값)
}): Promise<void> {
  const args = ev.args;

  if (ev.eventName === "RequestCreated") {
    // 주의: RequestCreated는 Registry가 emit한다 — ev.vault(로그 주소)는 registry다.
    // projection의 vault 컬럼과 vaults 조인에는 이벤트 args의 vault 주소를 쓴다.
    const vaultAddress = String(args.vault).toLowerCase();
    await client.query(
      `INSERT INTO requests_projection
         (request_id, chain_id, vault, requester, recipient, amount, nonce,
          policy_id, status, created_at_block, expires_at, action_hash, last_event_block)
       SELECT $1, $2, $3, $4, $5, $6, $7,
              v.policy_id, 'pending', $8, $9, $10, $8
         FROM vaults v
        WHERE v.chain_id = $2 AND v.address = $3
       ON CONFLICT (request_id) DO NOTHING`,
      [
        ev.requestId,
        ev.chainId,
        vaultAddress,
        String(args.requester).toLowerCase(),
        String(args.recipient).toLowerCase(),
        args.amount.toString(),
        args.nonce.toString(),
        ev.blockNumber,
        BigInt(args.expiresAt).toString(),
        String(args.actionHash).toLowerCase(),
      ],
    );
    return;
  }

  const status = eventNameToStatus(ev.eventName);
  if (!status || status === "pending") return; // 전이 없음 / 생성은 위 분기

  await client.query(
    `UPDATE requests_projection
        SET status = $2,
            ack_at = COALESCE($3, ack_at),
            last_event_block = $4,
            updated_at = now()
      WHERE request_id = $1
        AND $5 > (
          CASE status
            WHEN 'pending' THEN 0
            WHEN 'acknowledged' THEN 1
            ELSE 2
          END
        )`,
    [
      ev.requestId,
      status,
      ev.eventName === "RequestAcknowledged" ? BigInt(args.ackAt).toString() : null,
      ev.blockNumber,
      STATUS_RANK[status],
    ],
  );
}

// 상태 rank — 비가역 강제용 (vetoed/executed는 같은 rank: 서로의 이벤트가
// 상대 상태를 덮어쓰지 못한다. 온체인 상태 머신상 둘 사이 전이는 없다).
export const STATUS_RANK: Record<string, number> = {
  pending: 0,
  acknowledged: 1,
  vetoed: 2,
  executed: 2,
};

// 이벤트명 → projection 상태 (§8.3). 전이가 없으면 undefined.
export function eventNameToStatus(
  eventName: string,
): "pending" | "acknowledged" | "vetoed" | "executed" | undefined {
  switch (eventName) {
    case "RequestCreated":
      return "pending";
    case "RequestAcknowledged":
      return "acknowledged";
    case "RequestVetoed":
      return "vetoed";
    case "RequestConsumed":
    case "VaultTransferExecuted":
      return "executed";
    default:
      return undefined;
  }
}
