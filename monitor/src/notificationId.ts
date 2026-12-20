// Record Seal Monitor — 결정론적 알림 ID 파생 (P4-b)
//
// 계획서 §5.1 7항: "네트워크 상황에 따라 중복 전달 가능하므로 논리적 알림 ID 제공."
// notification_id = "0x" + sha256("record-seal:v1:" + 5-tuple) hex
//   5-tuple = (chain_id, contract_address, block_hash, tx_hash, log_index)
//            — events 테이블의 중복 제거 키와 동일한 축 (D-025).
//
// 같은 온체인 로그 위치는 항상 같은 notification_id → outbox UNIQUE로
// 논리적 발송 1회 보장. 버전 태그 v1 포함 — 파생 규약 변경은 v2로만.

import { createHash } from "node:crypto";

const NOTIFICATION_ID_DOMAIN = "record-seal:v1:";

export function deriveNotificationId(params: {
  chainId: bigint | number;
  contractAddress: string; // 0x 소문자 hex (정규화 전제)
  blockHash: string; // 0x + 64hex
  txHash: string; // 0x + 64hex
  logIndex: number;
}): string {
  const material = [
    NOTIFICATION_ID_DOMAIN,
    String(params.chainId),
    params.contractAddress.toLowerCase(),
    params.blockHash.toLowerCase(),
    params.txHash.toLowerCase(),
    String(params.logIndex),
  ].join("|");
  return `0x${createHash("sha256").update(material, "utf8").digest("hex")}`;
}
