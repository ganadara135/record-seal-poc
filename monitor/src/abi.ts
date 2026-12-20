// Record Seal Monitor — 감시 이벤트 ABI 최소 정의 (P4-b)
//
// 온체인 ABI(RecordSealRegistry.sol / RecordSealVault.sol)의 이벤트와
// Monitor/verify가 읽는 view 함수만 최소한으로 옮긴 것. 전체 ABI는
// blockchain/artifacts(빌드 산출물)가 진실 공급원이며, 여기서는 decode에
// 필요한 최소 표면만 고정한다 — 컨트랙트 이벤트 시그니처 변경 시 이 파일도 갱신한다.
//
// 주소는 D-025 규약대로 0x 소문자 hex로 정규화해 저장·비교한다 (normalizeAddress).

import { parseAbi } from "viem";

// Registry 이벤트 + 조회 (검증·등록용 view 포함)
export const registryAbi = parseAbi([
  "event VaultBound(address indexed vault)",
  "event RequestCreated(bytes32 indexed requestId, address indexed vault, address requester, address recipient, uint256 amount, uint256 nonce, uint64 expiresAt, bytes32 actionHash)",
  "event RequestAcknowledged(bytes32 indexed requestId, address indexed vault, address auditor, uint64 ackAt)",
  "event RequestVetoed(bytes32 indexed requestId, address indexed vault, address auditor)",
  "event RequestConsumed(bytes32 indexed requestId, address indexed vault)",
  "function vault() view returns (address)",
  "function auditor() view returns (address)",
  "function reviewDelay() view returns (uint64)",
  "function maxValidity() view returns (uint64)",
  "function policyId() view returns (bytes32)",
  // 주의: 이 abitype 버전은 human-readable `tuple(...)` 형식을 거부한다 —
  // 괄호 튜플 `( 필드 형식, ... )` 형식을 쓴다 (의미 동일, named components 유지).
  "function getRequest(bytes32 requestId) view returns ((address vault, address requester, address recipient, uint256 amount, uint256 nonce, bytes32 actionHash, bytes32 policyId, uint64 createdAt, uint64 ackAt, uint64 expiresAt, uint8 status))",
  "function canExecute(bytes32 requestId) view returns (bool, uint8)",
  "function verifyActionHash(bytes32 requestId) view returns (bool)",
]);

// Vault 이벤트 (+ nonce 조회 — 등록 검증용)
export const vaultAbi = parseAbi([
  "event VaultTransferExecuted(bytes32 indexed requestId, address indexed vault, address recipient, uint256 amount)",
  "function nonce() view returns (uint256)",
]);

// getLogs → parseEventLogs에 그대로 넘기는 결합 ABI (이 둘 주소의 로그만 수집한다)
export const monitorAbi = [...registryAbi, ...vaultAbi];

// Registry의 Status enum 순서 (RecordSealRegistry.sol 선언 순서 = 값)
export const ONCHAIN_STATUS = { Pending: 0, Acknowledged: 1, Vetoed: 2, Executed: 3 } as const;

// projection 상태(text) ↔ 온체인 Status(uint8) 매핑
export function onchainStatusToProjection(status: number): "pending" | "acknowledged" | "vetoed" | "executed" {
  switch (status) {
    case ONCHAIN_STATUS.Pending:
      return "pending";
    case ONCHAIN_STATUS.Acknowledged:
      return "acknowledged";
    case ONCHAIN_STATUS.Vetoed:
      return "vetoed";
    case ONCHAIN_STATUS.Executed:
      return "executed";
    default:
      throw new Error(`알 수 없는 온체인 상태 값: ${status}`);
  }
}

// D-025: 주소는 0x 소문자 hex로 정규화
export function normalizeAddress(address: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new Error(`잘못된 주소: ${address}`);
  }
  return address.toLowerCase();
}
