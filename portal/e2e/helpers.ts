// Record Seal Portal — E2E 공용 하네스 (P5)
//
// 실행: Node 24 type stripping으로 .ts 직접 실행 (backend "api": "node src/index.ts" 선례).
// 상대 import는 명시적 .ts 확장자 필수.
//
// 대상: 로컬 Hardhat(31337) + 실행 중인 Monitor/Read API. E2E는 메인 로컬 DB/체인에
// 새 요청을 추가한다 — Monitor→API 동기화 증빙이 목적이므로 허용 범위다 (PROGRESS 기록).
//
// 개인키: Hardhat 공개 기본 mnemonic 사용 (packages/sdk/src/scenario.ts 선례) —
// 로컬 전용이며 실제 자산을 갖지 않는다. 환경 변수로 다른 mnemonics를 주입하지 않는다.

import { createPublicClient, createWalletClient, http, parseAbi, parseEventLogs, type Address, type Hex, type PublicClient } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";

import { assertLocalChain, WrongChainError } from "../src/chainGuard.ts";

// viem/accounts는 MnemonicAccount 타입을 export하지 않는다 (v2.58 실측) — 파생 결과 타입으로 대체.
type MnemonicAccount = ReturnType<typeof mnemonicToAccount>;

// --- 환경 구성 -------------------------------------------------------------

// Hardhat 공개 기본 mnemonic — 로컬 전용 (실제 자산 없음).
export const MNEMONIC = "test test test test test test test test test test test junk";

export const RPC_URL = process.env.RS_RPC_URL ?? "http://127.0.0.1:8545";
export const API_BASE = process.env.RS_API_BASE ?? "http://127.0.0.1:3000";

// deployments/local.json의 결정론적 주소 (fresh 노드 + 동일 모듈 → 동일 주소).
// 다른 배포는 RS_REGISTRY_ADDRESS / RS_VAULT_ADDRESS로 재정의.
export const REGISTRY = (process.env.RS_REGISTRY_ADDRESS ?? "0x5FbDB2315678afecb367f032d93F642f64180aa3") as `0x${string}`;
export const VAULT = (process.env.RS_VAULT_ADDRESS ?? "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512") as `0x${string}`;
export const EXPECTED_CHAIN_ID = 31337;

export const ONE_ETH = 10n ** 18n;
export const TEST_AMOUNT = ONE_ETH / 1000n; // 0.001 ETH

// E2E가 쓰는 최소 ABI 표면 (portal/src/chain.ts와 동일 원칙 — import.meta.env 비의존).
// 커스텀 에러 선언 포함 — viem은 호출한 ABI로 revert 데이터를 디코딩하므로,
// Registry가 던지는 에러가 Vault 호출(vault.execute) 경로에서도 디코딩되어야 한다.
export const registryAbi = parseAbi([
  "function auditor() view returns (address)",
  "function reviewDelay() view returns (uint64)",
  "function maxValidity() view returns (uint64)",
  "function getRequest(bytes32 requestId) view returns ((address vault, address requester, address recipient, uint256 amount, uint256 nonce, bytes32 actionHash, bytes32 policyId, uint64 createdAt, uint64 ackAt, uint64 expiresAt, uint8 status))",
  "function canExecute(bytes32 requestId) view returns (bool, uint8)",
  "function verifyActionHash(bytes32 requestId) view returns (bool)",
  "function acknowledge(bytes32 requestId)",
  "function veto(bytes32 requestId)",
  "event RequestCreated(bytes32 indexed requestId, address indexed vault, address requester, address recipient, uint256 amount, uint256 nonce, uint64 expiresAt, bytes32 actionHash)",
  "error NotAuditor()",
  "error WrongStatus(uint8)",
  "error NotExecutable(uint8)",
  "error RequestNotFound()",
  "error AlreadyExpired()",
]);

export const vaultAbi = parseAbi([
  "function requester() view returns (address)",
  "function nonce() view returns (uint256)",
  "function requestTransfer(address recipient, uint256 amount, uint64 validity) returns (bytes32)",
  "function execute(bytes32 requestId)",
  "error NotRequester()",
  // Vault.execute가 Registry를 경유해 전파하는 에러 — 같은 ABI로 디코딩되도록 선언한다.
  "error NotExecutable(uint8)",
  "error WrongStatus(uint8)",
  "error RequestNotFound()",
  "error AlreadyExpired()",
]);

// 역할 계정 — scenario.ts와 동일한 파생 순서 (0=deployer/executor, 1=auditor, 2=requester, 3=recipient)
export const deployer: MnemonicAccount = mnemonicToAccount(MNEMONIC, { addressIndex: 0 });
export const auditor: MnemonicAccount = mnemonicToAccount(MNEMONIC, { addressIndex: 1 });
export const requester: MnemonicAccount = mnemonicToAccount(MNEMONIC, { addressIndex: 2 });
export const recipient: MnemonicAccount = mnemonicToAccount(MNEMONIC, { addressIndex: 3 });

export function publicClient(): PublicClient {
  return createPublicClient({ transport: http(RPC_URL) });
}

export function walletClient(account: MnemonicAccount) {
  // chain: hardhat(31337) 고정 — viem writeContract는 chain 없는 클라이언트에서
  // 요청마다 chain을 요구한다. 반환 타입에 chain을 보존해 호출부를 단순하게 유지한다.
  // 로컬 가드는 call 사이트의 requireLocalChain()/chainGuard가 별도로 수행한다.
  return createWalletClient({ account, chain: hardhat, transport: http(RPC_URL) });
}

// --- 스텝 프레임워크 (scenario.ts 패턴 미러) --------------------------------

let stepIndex = 0;
const failures: string[] = [];

export function step(title: string): void {
  stepIndex += 1;
  console.log(`\n[step ${stepIndex}] ${title}`);
}

export function ok(message: string): void {
  console.log(`  PASS  ${message}`);
}

export function bad(message: string, err?: unknown): void {
  failures.push(message);
  console.error(`  FAIL  ${message}`);
  if (err !== undefined) {
    console.error(`        ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function check(condition: boolean, message: string, err?: unknown): void {
  if (condition) ok(message);
  else bad(message, err);
}

export function checkEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual === expected) ok(message);
  else bad(`${message} (expected ${String(expected)}, got ${String(actual)})`);
}

export function summaryAndExit(): never {
  console.log("\n" + "=".repeat(64));
  if (failures.length === 0) {
    console.log(`E2E SUMMARY: ALL ${stepIndex} STEPS PASSED`);
    process.exit(0);
  }
  console.log(`E2E SUMMARY: ${failures.length} FAILURE(S) in ${stepIndex} STEPS`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}

// --- 공통 헬퍼 ---------------------------------------------------------------

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 로컬 Hardhat 노드 전용 — 빈 블록을 채굴한다.
// Monitor는 확인 블록 수(RS_CONFIRMATIONS=1) 때문에 이벤트 블록의 "다음" 블록이
// 있어야 해당 블록을 스캔한다. Hardhat 노드는 tx가 있을 때만 블록을 만들므로
// API 동기화 대기 중 체인을 직접 진행시켜야 한다 (P3의 더미 tx 방식의 RPC 대체).
export async function evmMine(): Promise<void> {
  try {
    await fetch(RPC_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "evm_mine", params: [] }),
    });
  } catch {
    // 마이닝 실패는 다음 폴링 반복이 재시도한다 — 여기서는 무시한다.
  }
}

// 조건부 대기 — timeoutMs 내에 predicate가 true를 반환하면 값 반환, 아니면 throw.
// mineEachTick=true면 매 반복 전에 evm_mine으로 체인을 진행시킨다 (로컬 31337 전용 —
// Monitor 확인 블록 수 때문에 이벤트 블록 뒤에 후속 블록이 있어야 인덱싱된다).
export async function pollUntil<T>(
  fn: () => Promise<T | null>,
  opts: { timeoutMs?: number; intervalMs?: number; label: string; mineEachTick?: boolean },
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const intervalMs = opts.intervalMs ?? 1_000;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (opts.mineEachTick === true) await evmMine();
    const value = await fn();
    if (value !== null) return value;
    if (Date.now() >= deadline) {
      throw new Error(`pollUntil timed out after ${timeoutMs}ms: ${opts.label}`);
    }
    await sleep(intervalMs);
  }
}

// Read API 조회 — 200이면 파싱된 본체, 그 외 null (폴링용)
export async function apiGet(path: string): Promise<Response | null> {
  try {
    const res = await fetch(`${API_BASE}${path}`);
    return res;
  } catch {
    return null;
  }
}

// revert 기대 검증 — 오류 사슬(message/cause)에서 에러 이름을 찾는다.
export async function expectRevert(promise: Promise<unknown>, errorName: string, label: string): Promise<void> {
  try {
    await promise;
    bad(`${label}: '${errorName}' revert 기대했으나 트랜잭션이 성공했다`);
  } catch (err) {
    const text = errorChainText(err);
    if (text.includes(errorName)) {
      ok(`${label}: reverted with '${errorName}'`);
    } else {
      bad(`${label}: '${errorName}' revert 기대했으나 다른 오류 — ${text.slice(0, 200)}`);
    }
  }
}

function errorChainText(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  const seen = new Set<unknown>();
  while (cur instanceof Error && !seen.has(cur)) {
    seen.add(cur);
    parts.push(cur.message);
    cur = (cur as Error & { cause?: unknown }).cause;
  }
  return parts.join(" | ");
}

// 체인 가드 재검증 — E01/E02 모두 실행 전 31337인지 확인 (UI와 동일 모듈).
export function requireLocalChain(): void {
  assertLocalChain(EXPECTED_CHAIN_ID);
}

// Vault.requestTransfer 제출 + receipt 대기 + RequestCreated 로그에서 requestId 추출.
// 실패(revert) 시 throw — E01/E02의 요청 생성 공통 경로.
export async function requestTransferAndReceipt(
  pub: PublicClient,
  wc: ReturnType<typeof walletClient>,
  from: MnemonicAccount,
  to: Address,
  amountWei: bigint,
  validitySec: number,
): Promise<{ txHash: Hex; blockNumber: bigint; requestId: Hex }> {
  const hash = await wc.writeContract({
    address: VAULT,
    abi: vaultAbi,
    functionName: "requestTransfer",
    args: [to, amountWei, BigInt(validitySec)],
    account: from.address,
  });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new Error(`requestTransfer reverted: ${hash}`);
  }
  const parsed = parseEventLogs({ abi: registryAbi, logs: receipt.logs, strict: false });
  const created = parsed.find((l) => l.eventName === "RequestCreated");
  if (created === undefined) {
    throw new Error(`requestTransfer confirmed but no RequestCreated log in ${hash}`);
  }
  return { txHash: hash, blockNumber: receipt.blockNumber, requestId: created.args.requestId as Hex };
}

export { assertLocalChain, WrongChainError };
