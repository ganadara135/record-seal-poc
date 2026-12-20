// Record Seal 체인·컨트랙트 구성 (P5) — 로컬 Hardhat(31337) 전용 포털.
//
// 컨트랙트 주소 기본값: deployments/local.json의 Ignition 결정론적 주소 (chain 31337,
// fresh 노드 + 동일 모듈이면 항상 같은 주소). 로컬 배포가 다르면 VITE_REGISTRY_ADDRESS /
// VITE_VAULT_ADDRESS 환경 변수로 재정의한다 (compose.dev.yaml portal 서비스 참조).
// 상세 화면은 API(/api/v1/vaults/:address)가 반환하는 registryAddress와 대조해 표시한다.
//
// ABI는 monitor/src/abi.ts와 동일한 최소 표면 원칙 — 전체 ABI의 진실 공급원은
// blockchain/artifacts이며, 여기서는 포털이 쓰는 함수·이벤트만 고정한다.
// 주의(D-026 quirk): 이 abitype 버전은 human-readable `tuple(...)` 반환 형식을 거부한다 —
// 괄호 튜플 `( 필드 형식, ... )` 형식을 쓴다.

import { parseAbi, type Chain } from "viem";
import type { Address } from "viem";

import { LOCAL_CHAIN_ID } from "./chainGuard.ts";

// 데모 지갑이 접속하는 RPC — 브라우저(호스트) 기준 노출 포트. compose.dev.yaml에서 고정.
export function rpcUrl(): string {
  const v = import.meta.env.VITE_RPC_URL;
  return typeof v === "string" && v !== "" ? v : "http://127.0.0.1:8545";
}

export const localChain: Chain = {
  id: LOCAL_CHAIN_ID,
  name: "Hardhat Local",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: { http: [rpcUrl()] },
  },
};

function envAddress(name: string, fallback: string): Address {
  const v = import.meta.env[name];
  if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)) return v as Address;
  return fallback as Address;
}

// deployments/local.json의 contracts.registry / contracts.vault와 동일해야 한다.
export const REGISTRY_ADDRESS: Address = envAddress(
  "VITE_REGISTRY_ADDRESS",
  "0x5FbDB2315678afecb367f032d93F642f64180aa3",
);
export const VAULT_ADDRESS: Address = envAddress(
  "VITE_VAULT_ADDRESS",
  "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512",
);

// Registry — 포털이 쓰는 최소 표면 (조회 + 감사 동작)
export const registryAbi = parseAbi([
  "function auditor() view returns (address)",
  "function reviewDelay() view returns (uint64)",
  "function maxValidity() view returns (uint64)",
  "function policyId() view returns (bytes32)",
  "function vault() view returns (address)",
  "function getRequest(bytes32 requestId) view returns ((address vault, address requester, address recipient, uint256 amount, uint256 nonce, bytes32 actionHash, bytes32 policyId, uint64 createdAt, uint64 ackAt, uint64 expiresAt, uint8 status))",
  "function canExecute(bytes32 requestId) view returns (bool, uint8)",
  "function verifyActionHash(bytes32 requestId) view returns (bool)",
  "function acknowledge(bytes32 requestId)",
  "function veto(bytes32 requestId)",
  "event RequestCreated(bytes32 indexed requestId, address indexed vault, address requester, address recipient, uint256 amount, uint256 nonce, uint64 expiresAt, bytes32 actionHash)",
  "event RequestAcknowledged(bytes32 indexed requestId, address indexed vault, address auditor, uint64 ackAt)",
  "event RequestVetoed(bytes32 indexed requestId, address indexed vault, address auditor)",
  "event RequestConsumed(bytes32 indexed requestId, address indexed vault)",
]);

// Vault — 포털이 쓰는 최소 표면 (조회 + 실행 + 데모용 요청/입금)
export const vaultAbi = parseAbi([
  "function registry() view returns (address)",
  "function requester() view returns (address)",
  "function nonce() view returns (uint256)",
  "function requestTransfer(address recipient, uint256 amount, uint64 validity) returns (bytes32)",
  "function execute(bytes32 requestId)",
  "function deposit() payable",
  "event VaultTransferExecuted(bytes32 indexed requestId, address indexed vault, address recipient, uint256 amount)",
]);

// Registry Status enum 순서 (RecordSealRegistry.sol 선언 순서 = 값)
export const ONCHAIN_STATUS = { Pending: 0, Acknowledged: 1, Vetoed: 2, Executed: 3 } as const;
export const STATUS_NAMES = ["Pending", "Acknowledged", "Vetoed", "Executed"] as const;

// canExecute Reason enum 순서 (RecordSealRegistry.sol 선언 순서 = 값)
export const REASON_NAMES = [
  "None",
  "NotFound",
  "NotAcknowledged",
  "ReviewPending",
  "Expired",
  "Vetoed",
  "Executed",
] as const;

// projection 상태(text, API 응답) → 표시 라벨
export const STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  acknowledged: "Acknowledged",
  vetoed: "Vetoed",
  executed: "Executed",
};

// 데모 지갑 계정 역할 — Hardhat 공개 기본 mnemonic 파생 순서 (packages/sdk/src/scenario.ts와 동일)
export interface DemoRole {
  index: number;
  label: string;
}

export const DEMO_ROLES: readonly DemoRole[] = [
  { index: 0, label: "Deployer / Executor" },
  { index: 1, label: "Auditor" },
  { index: 2, label: "Requester" },
  { index: 3, label: "Recipient" },
] as const;
