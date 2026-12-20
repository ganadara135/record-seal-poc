// Record Seal Portal — 온체인 쓰기 동작 (P5)
//
// 감사 확인(ack)·거부(veto)·실행(execute)·요청 생성(requestTransfer)은 모두
// 지갑에서 직접 서명해 제출한다 (API는 조회 전용 — 계획서 §4 권한 표).
// 모든 함수는 제출 전에 guardWriteChain()을 통과한다 (E02: 잘못된 체인 제출 방지).

import { parseEventLogs, type Hash, type PublicClient, type WalletClient } from "viem";
import { REGISTRY_ADDRESS, VAULT_ADDRESS, localChain, registryAbi, vaultAbi } from "./chain.ts";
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
