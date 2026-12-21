// Record Seal Portal — 온체인 쓰기 동작 (P5)
//
// 감사 확인(ack)·거부(veto)·실행(execute)·요청 생성(requestTransfer)은 모두
// 지갑에서 직접 서명해 제출한다 (API는 조회 전용 — 계획서 §4 권한 표).
// 모든 함수는 제출 전에 guardWriteChain()을 통과한다 (E02: 잘못된 체인 제출 방지).

import { parseEventLogs, type Hash, type PublicClient, type WalletClient } from "viem";
import { REGISTRY_ADDRESS, VAULT_ADDRESS, localChain, registryAbi, rpcUrl, vaultAbi } from "./chain.ts";
import { LOCAL_CHAIN_ID } from "./chainGuard.ts";
import { guardWriteChain } from "./wallet.ts";

export interface TxResult {
  hash: Hash;
  blockNumber: bigint;
  gasUsed: bigint;
}

// 트랜잭션 수락 대기 — status !== success면 throw (리버티드 tx를 성공으로 표시하지 않는다).
async function waitForSuccess(publicClient: PublicClient, hash: Hash) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new Error(`Transaction failed (reverted): ${hash}`);
  }
  return receipt;
}

function toTxResult(receipt: Awaited<ReturnType<typeof waitForSuccess>>): TxResult {
  return { hash: receipt.transactionHash, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed };
}

// viem 오류에서 사용자에게 보여줄 핵심 메시지 추출
// (서명 거부, WrongChainError, 컨트랙트 커스텀 오류 등)
export function describeError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "UserRejectedRequestError" || /user rejected|denied/i.test(err.message)) {
      return "Signature rejected in wallet.";
    }
    // ContractFunctionExecutionError는 cause 사슬에 커스텀 오류 이름/디코드를 담는다
    let cur: unknown = err;
    const seen = new Set<unknown>();
    while (cur !== undefined && cur !== null && !seen.has(cur)) {
      seen.add(cur);
      if (cur instanceof Error) {
        const m = cur.message.match(/Error Name:\s*(\w+)|execution reverted with custom error\s*'?(\w+)|function "(\w+)"/i);
        if (m) {
          const name = m[1] ?? m[2] ?? m[3];
          if (name) return `Contract reverted: ${name}`;
        }
      }
      cur = cur instanceof Error ? (cur as Error & { cause?: unknown }).cause : undefined;
    }
    return err.message;
  }
  return String(err);
}

export async function acknowledgeRequest(
  publicClient: PublicClient,
  walletClient: WalletClient,
  account: `0x${string}`,
  requestId: Hash,
): Promise<TxResult> {
  await guardWriteChain(publicClient);
  const hash = await walletClient.writeContract({
    chain: localChain,
    address: REGISTRY_ADDRESS,
    abi: registryAbi,
    functionName: "acknowledge",
    args: [requestId],
    account,
  });
  return toTxResult(await waitForSuccess(publicClient, hash));
}

export async function vetoRequest(
  publicClient: PublicClient,
  walletClient: WalletClient,
  account: `0x${string}`,
  requestId: Hash,
): Promise<TxResult> {
  await guardWriteChain(publicClient);
  const hash = await walletClient.writeContract({
    chain: localChain,
    address: REGISTRY_ADDRESS,
    abi: registryAbi,
    functionName: "veto",
    args: [requestId],
    account,
  });
  return toTxResult(await waitForSuccess(publicClient, hash));
}

export async function executeRequest(
  publicClient: PublicClient,
  walletClient: WalletClient,
  account: `0x${string}`,
  requestId: Hash,
): Promise<TxResult> {
  await guardWriteChain(publicClient);
  const hash = await walletClient.writeContract({
    chain: localChain,
    address: VAULT_ADDRESS,
    abi: vaultAbi,
    functionName: "execute",
    args: [requestId],
    account,
  });
  return toTxResult(await waitForSuccess(publicClient, hash));
}

export interface NewTransferInput {
  recipient: `0x${string}`;
  amountWei: bigint;
  validitySec: number; // reviewDelay < validity <= maxValidity
}

// 데모용 요청 생성 — Vault.requestTransfer (requester 키 전용).
// 반환값: tx 결과 + Registry의 RequestCreated 로그에서 확인한 requestId (온체인이 진실).
export async function createTransferRequest(
  publicClient: PublicClient,
  walletClient: WalletClient,
  account: `0x${string}`,
  input: NewTransferInput,
): Promise<TxResult & { requestId: Hash }> {
  await guardWriteChain(publicClient);
  const hash = await walletClient.writeContract({
    chain: localChain,
    address: VAULT_ADDRESS,
    abi: vaultAbi,
    functionName: "requestTransfer",
    args: [input.recipient, input.amountWei, BigInt(input.validitySec)],
    account,
  });
  const receipt = await waitForSuccess(publicClient, hash);

  const parsed = parseEventLogs({ abi: registryAbi, logs: receipt.logs, strict: false });
  const created = parsed.find((l) => l.eventName === "RequestCreated");
  if (created === undefined) {
    throw new Error(`requestTransfer confirmed but no RequestCreated log found in ${hash}.`);
  }
  return { ...toTxResult(receipt), requestId: created.args.requestId as Hash };
}

// 로컬 유휴 체인 진행 도우미 (D-071): Hardhat은 온디맨드 채굴(D-052)이라 tx가 없으면
// 새 블록이 없다. canExecute의 block.timestamp 조건은 «마지막 블록»의 타임스탬프로
// 평가되므로, 검토시간(120초) 동안 블록이 하나도 채굴되지 않으면 마지막 ACK 블록
// 시점에서 영구히 ReviewPending으로 얼어붙는다 — 데모 4→5단계 전이가 멈춘다.
// 데모 화면이 검토시간 경과 시 이 함수로 블록 1개를 채굴해 온체인 상태를 진행시킨다
// (E2E의 mineEachTick과 동일한 원리). chain 31337에서만 동작 — Sepolia·운영에서는
// getChainId() 가드로 절대 발화하지 않으며, 실패는 무시한다 (다음 폴링에서 재시도).
// evm_mine은 Hardhat 전용 메서드라 viem의 RPC 타입 테이블에 없다 — 같은 RPC로
// JSON-RPC를 직접 POST한다 (브라우저는 이미 이 엔드포인트에 JSON-RPC 접근 중).
export async function mineLocalBlock(publicClient: PublicClient): Promise<boolean> {
  try {
    if ((await publicClient.getChainId()) !== LOCAL_CHAIN_ID) return false;
    const res = await fetch(rpcUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "evm_mine", params: [] }),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { error?: unknown };
    return body.error === undefined;
  } catch {
    return false;
  }
}
