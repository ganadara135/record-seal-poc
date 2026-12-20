// Record Seal 체인 가드 (P5) — 로컬 PoC는 chain 31337(Hardhat local) 전용이다.
//
// 모든 쓰기 경로(감사 확인·거부·실행)는 제출 전에 이 가드를 통과해야 한다
// (계획서 §5.2 "Portal에서 wallet client로 … 직접 트랜잭션 제출", E02 "잘못된 거래 제출 방지").
//
// 순수 모듈(외부 의존성 0) — 브라우저(Vite)와 E2E(node) 양쪽에서 동일 코드로 검증한다
// (portal/e2e/e02-guards.ts가 이 파일을 직접 import해 단위 검증).
// Node type stripping 호환을 위해 enum/namespace/parameter property를 쓰지 않는다.

export const LOCAL_CHAIN_ID = 31337;

// chainId가 기대값과 다르면 throw — UI는 이 오류를 "WRONG NETWORK" 안내로 표시한다.
export class WrongChainError extends Error {
  actualChainId: number;
  expectedChainId: number;

  constructor(actualChainId: number, expectedChainId: number = LOCAL_CHAIN_ID) {
    super(
      `Wrong network: wallet is on chain ${actualChainId}, but Record Seal PoC only accepts chain ` +
        `${expectedChainId} (Hardhat local). Switch networks before submitting.`,
    );
    this.name = "WrongChainError";
    this.actualChainId = actualChainId;
    this.expectedChainId = expectedChainId;
  }
}

export function assertLocalChain(chainId: number, expected: number = LOCAL_CHAIN_ID): void {
  if (chainId !== expected) {
    throw new WrongChainError(chainId, expected);
  }
}
