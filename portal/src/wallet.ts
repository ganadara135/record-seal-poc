// Record Seal Portal — 지갑 연동 (P5)
//
// 두 가지 지갑 경로 (계획서 §5.2 "Portal에서 wallet client로 … 직접 트랜잭션 제출"):
//   1) injected — window.ethereum(MetaMask 등). viem custom() transport.
//   2) demo — VITE_DEMO_MNEMONIC에서 파생 (Hardhat 공개 기본 mnemonic, 로컬 전용).
//      데모 모드는 체인 31337에서만 활성화한다 (compose.dev.yaml portal 서비스 참조).
//
// 보안 경계 (AGENTS.md):
//   - Portal은 읽기 전용 API와 별개로, 서명·제출은 이 모듈을 통과한 지갑에서만 일어난다.
//   - 모든 쓰기 경로는 guardWriteChain()을 통과해야 한다 (E02 — 잘못된 체인 제출 방지).
//   - 개인키는 저장·로깅하지 않는다. 데모 mnemonic은 공개 기본값이며 실제 자산을 못 가진다.

import { createPublicClient, createWalletClient, custom, http, type PublicClient, type WalletClient } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { DEMO_ROLES, localChain, rpcUrl, type DemoRole } from "./chain.ts";
import { assertLocalChain } from "./chainGuard.ts";

// viem/accounts는 MnemonicAccount 타입을 export하지 않는다 (v2.58 실측) — 파생 결과 타입으로 대체.
type MnemonicAccount = ReturnType<typeof mnemonicToAccount>;

// EIP-1193 최소 표면 — 전역 타입 확장은 여기서 로컬로 정의한다 (@types 없이).
interface InjectedProvider {
  request(args: { method: string; params?: unknown[] | Record<string, unknown> }): Promise<unknown>;
  on?(eventName: string, handler: (...args: never[]) => void): void;
  removeListener?(eventName: string, handler: (...args: never[]) => void): void;
}

declare global {
  interface Window {
    ethereum?: InjectedProvider;
  }
}

export function hasInjectedProvider(): boolean {
  return typeof window !== "undefined" && window.ethereum !== undefined;
}

// 데모 mnemonic — 미설정/빈 문자열이면 데모 모드 비활성.
export function demoMnemonic(): string | null {
  const v = import.meta.env.VITE_DEMO_MNEMONIC;
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

export function isDemoEnabled(): boolean {
  return demoMnemonic() !== null;
}

// 데모 계정 파생 — packages/sdk/src/scenario.ts와 동일한 addressIndex 규칙.
export function deriveDemoAccount(index: number): MnemonicAccount {
  const mnemonic = demoMnemonic();
  if (mnemonic === null) {
    throw new Error("Demo wallet is not configured (VITE_DEMO_MNEMONIC is not set).");
  }
  return mnemonicToAccount(mnemonic, { addressIndex: index });
}

export interface DemoAccountOption extends DemoRole {
  address: `0x${string}`;
}

// 데모 계정 옵션 목록 (역할 라벨 + 파생 주소). 데모 비활성으면 빈 배열.
export function demoAccountOptions(): DemoAccountOption[] {
  if (!isDemoEnabled()) return [];
  return DEMO_ROLES.map((role) => ({ ...role, address: deriveDemoAccount(role.index).address }));
}

// 읽기 전용 public client — 지갑 모드와 무관하게 로컬 RPC(31337)를 읽는다.
export function makePublicClient(): PublicClient {
  return createPublicClient({ chain: localChain, transport: http(rpcUrl()) });
}

export function makeInjectedWalletClient(): WalletClient {
  if (!hasInjectedProvider()) {
    throw new Error("No injected wallet found (window.ethereum).");
  }
  return createWalletClient({
    chain: localChain,
    transport: custom(window.ethereum as Parameters<typeof custom>[0]),
  });
}

export function makeDemoWalletClient(index: number): WalletClient {
  return createWalletClient({
    account: deriveDemoAccount(index),
    chain: localChain,
    transport: http(rpcUrl()),
  });
}

// injected 지갑에서 계정 요청 (eth_requestAccounts — 지갑이 동의해야 진행).
export async function requestInjectedAccounts(walletClient: WalletClient): Promise<`0x${string}`> {
  const accounts = (await walletClient.requestAddresses()) as `0x${string}`[];
  if (accounts.length === 0) {
    throw new Error("Wallet returned no accounts. Unlock your wallet and retry.");
  }
  return accounts[0];
}

// 체인 가드 — 모든 쓰기 경로에서 제출 전에 호출한다 (E02).
// WrongChainError가 발생하면 호출측은 "WRONG NETWORK" 안내를 표시하고 제출을 중단한다.
export async function guardWriteChain(client: PublicClient): Promise<number> {
  const chainId = await client.getChainId();
  assertLocalChain(chainId);
  return chainId;
}
