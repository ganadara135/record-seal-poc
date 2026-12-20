// P3 — Record Seal 로컬 시나리오 CLI (viem)
//
// 로컬 Hardhat 노드(chain ID 31337)에서 감사 흐름 전체를 실행해 입증한다:
//   1) 배포 + Vault 바인딩 + 예치
//   2) 정상 경로: 요청 → ACK → 검토시간 경과 → 실행
//      (잔고 delta/상태/verifyActionHash/오프체인 해시/VaultTransferExecuted 이벤트 검증)
//   3) 거부 경로: 요청 → veto → 실행 영구 불가
//   4) 무ACK 경로: ACK 없이 요청 → 실행 불가
//   5) 불변성: 2단계 기록의 행위 필드가 실행 후에도 불변
//
// 실행 (컨테이너 내부, hardhat 서비스 대상):
//   docker compose -f compose.yaml -f compose.dev.yaml run --rm \
//     -e RS_RPC_URL=http://hardhat:8545 hardhat node ../packages/sdk/src/scenario.ts
// 저장소 루트에서는: npm run scenario
// 환경 변수:
//   RS_RPC_URL        기본 http://127.0.0.1:8545
//   RS_ARTIFACTS_DIR  기본 <저장소>/blockchain/artifacts (npx hardhat build 출력)

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";

import { actionHashOf, requestIdOf } from "./actionHash.ts";

// ---------------------------------------------------------------------------
// 상수
// ---------------------------------------------------------------------------

const EXPECTED_CHAIN_ID = 31337n;
// Hardhat 기본 mnemonic — 계정0=배포자/실행자, 1=감사자, 2=요청자, 3=수취인
const MNEMONIC = "test test test test test test test test test test test junk";
const REVIEW_DELAY = 10n; // 초 — 시나리오 단축용 (로컬 배포 정책은 120)
const MAX_VALIDITY = 600n;
const VALIDITY = 120n; // 요청별 유효기간
const DEPOSIT = parseEther("2");
const NORMAL_AMOUNT = parseEther("0.5");
const VETO_AMOUNT = parseEther("0.25");
const NOACK_AMOUNT = parseEther("0.1");

// RecordSealRegistry.sol의 enum 순서 (Solidity 선언 순서 = 값)
const STATUS = { Pending: 0, Acknowledged: 1, Vetoed: 2, Executed: 3 } as const;
const REASON = {
  None: 0,
  NotFound: 1,
  NotAcknowledged: 2,
  ReviewPending: 3,
  Expired: 4,
  Vetoed: 5,
  Executed: 6,
} as const;

// Registry.getRequest()가 반환하는 Request struct 미러
interface RequestRecord {
  vault: Address;
  requester: Address;
  recipient: Address;
  amount: bigint;
  nonce: bigint;
  actionHash: Hex;
  policyId: Hex;
  createdAt: bigint;
  ackAt: bigint;
  expiresAt: bigint;
  status: number;
}

interface ContractArtifact {
  abi: Abi;
  bytecode: string;
}

// ---------------------------------------------------------------------------
// 스텝 프레임워크 — 스텝별 PASS/FAIL, 실패 시 exit 1
// ---------------------------------------------------------------------------

const startedAt = Date.now();
const results: Array<{ name: string; ok: boolean; error?: string }> = [];

async function step(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`[PASS] ${name}`);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    results.push({ name, ok: false, error: message });
    console.log(`[FAIL] ${name}`);
    console.error(`       ${message.split("\n")[0]}`);
  }
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEq(actual: unknown, expected: unknown, label: string): void {
  if (actual !== expected) {
    throw new Error(`${label} 불일치: 기대 ${String(expected)}, 실제 ${String(actual)}`);
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// revert 여부만 확인한다 (사유 코드는 canExecute view로 별도로 검증)
async function expectRevert(promise: Promise<unknown>, label: string): Promise<void> {
  try {
    await promise;
  } catch {
    return;
  }
  throw new Error(`${label}: revert 기대했는데 실행 성공`);
}

// ---------------------------------------------------------------------------
// 환경 확인 — 원시 JSON-RPC 가드 (viem 체인 캐시 우회, check-node.ts 스타일)
// ---------------------------------------------------------------------------

const rpcUrl = process.env.RS_RPC_URL ?? "http://127.0.0.1:8545";
const artifactsDir =
  process.env.RS_ARTIFACTS_DIR ??
  fileURLToPath(new URL("../../../blockchain/artifacts", import.meta.url));

async function rpcCall<T>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`RPC ${method} 실패: ${body.error.message}`);
  return body.result as T;
}

// 체인 가드 — 테스트용 Hardhat 계정을 다른 네트워크에서 쓰지 않는다
const chainIdHex = await rpcCall<string>("eth_chainId");
if (BigInt(chainIdHex) !== EXPECTED_CHAIN_ID) {
  console.error(
    `FAIL: chain ID 불일치 — ${chainIdHex} (기대 ${EXPECTED_CHAIN_ID}). 이 시나리오는 로컬 Hardhat 전용이다.`,
  );
  process.exit(1);
}

const deployer = mnemonicToAccount(MNEMONIC, { addressIndex: 0 });
const auditor = mnemonicToAccount(MNEMONIC, { addressIndex: 1 });
const requester = mnemonicToAccount(MNEMONIC, { addressIndex: 2 });
const recipient = mnemonicToAccount(MNEMONIC, { addressIndex: 3 });

// mnemonic 파생 계정이 노드가 노출하는 계정과 일치하는지 확인 (네트워크/mnemonic 오류 방지)
const nodeAccounts = await rpcCall<string[]>("eth_accounts");
const derived = [deployer, auditor, requester, recipient].map((a) => a.address.toLowerCase());
for (let i = 0; i < derived.length; i++) {
  if (derived[i] !== (nodeAccounts[i] ?? "").toLowerCase()) {
    console.error(
      `FAIL: 계정 ${i} 불일치 — 파생 ${derived[i]}, 노드 ${nodeAccounts[i]}. mnemonic/네트워크를 확인하라.`,
    );
    process.exit(1);
  }
}

function loadArtifact(relativePath: string): ContractArtifact {
  const path = `${artifactsDir}/${relativePath}`;
  let parsed: { abi?: Abi; bytecode?: string };
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as { abi?: Abi; bytecode?: string };
  } catch {
    throw new Error(`아티팩트를 찾을 수 없다: ${path} — blockchain에서 'npx hardhat build'를 먼저 실행하라`);
  }
  if (!Array.isArray(parsed.abi) || typeof parsed.bytecode !== "string") {
    throw new Error(`아티팩트 형식이 잘못됐다: ${path}`);
  }
  return { abi: parsed.abi, bytecode: parsed.bytecode };
}

const registryArtifact = loadArtifact("contracts/RecordSealRegistry.sol/RecordSealRegistry.json");
const vaultArtifact = loadArtifact("contracts/RecordSealVault.sol/RecordSealVault.json");

const publicClient = createPublicClient({ chain: hardhat, transport: http(rpcUrl) });
const deployerClient = createWalletClient({ account: deployer, chain: hardhat, transport: http(rpcUrl) });
const auditorClient = createWalletClient({ account: auditor, chain: hardhat, transport: http(rpcUrl) });
const requesterClient = createWalletClient({
  account: requester,
  chain: hardhat,
  transport: http(rpcUrl),
});

console.log(`RPC       : ${rpcUrl}`);
console.log(`chainId   : ${chainIdHex}`);
console.log(`아티팩트  : ${artifactsDir}`);
console.log(`역할      : deployer=${deployer.address} auditor=${auditor.address} requester=${requester.address} recipient=${recipient.address}`);
console.log("");

// ---------------------------------------------------------------------------
// 상태 — 스텝 간 공유
// ---------------------------------------------------------------------------

let registryAddress: Address;
let vaultAddress: Address;
let normalRequestId: Hex;
let recordBeforeExec: RequestRecord;

async function getRequest(requestId: Hex): Promise<RequestRecord> {
  return (await publicClient.readContract({
    abi: registryArtifact.abi,
    address: registryAddress,
    functionName: "getRequest",
    args: [requestId],
  })) as RequestRecord;
}

async function canExecute(requestId: Hex): Promise<[boolean, number]> {
  return (await publicClient.readContract({
    abi: registryArtifact.abi,
    address: registryAddress,
    functionName: "canExecute",
    args: [requestId],
  })) as [boolean, number];
}

async function verifyActionHash(requestId: Hex): Promise<boolean> {
  return (await publicClient.readContract({
    abi: registryArtifact.abi,
    address: registryAddress,
    functionName: "verifyActionHash",
    args: [requestId],
  })) as boolean;
}

// requestTransfer가 사용할 nonce (++vault.nonce()) — 오프체인 requestId 파생에 사용
async function nextNonce(): Promise<bigint> {
  const n = (await publicClient.readContract({
    abi: vaultArtifact.abi,
    address: vaultAddress,
    functionName: "nonce",
  })) as bigint;
  return n + 1n;
}

// ---------------------------------------------------------------------------
// 1) 배포 + 바인딩 + 예치
// ---------------------------------------------------------------------------

await step("1. 배포 + setVault + 2 ETH 예치", async () => {
  const registryHash = await deployerClient.deployContract({
    abi: registryArtifact.abi,
    bytecode: registryArtifact.bytecode as Hex,
    args: [auditor.address, REVIEW_DELAY, MAX_VALIDITY],
  });
  const registryReceipt = await publicClient.waitForTransactionReceipt({ hash: registryHash });
  assert(registryReceipt.contractAddress != null, "Registry 배포 실패 (contractAddress 없음)");
  registryAddress = registryReceipt.contractAddress;

  const vaultHash = await deployerClient.deployContract({
    abi: vaultArtifact.abi,
    bytecode: vaultArtifact.bytecode as Hex,
    args: [registryAddress, requester.address],
  });
  const vaultReceipt = await publicClient.waitForTransactionReceipt({ hash: vaultHash });
  assert(vaultReceipt.contractAddress != null, "Vault 배포 실패 (contractAddress 없음)");
  vaultAddress = vaultReceipt.contractAddress;

  const bindHash = await deployerClient.writeContract({
    abi: registryArtifact.abi,
    address: registryAddress,
    functionName: "setVault",
    args: [vaultAddress],
  });
  await publicClient.waitForTransactionReceipt({ hash: bindHash });

  const depositHash = await deployerClient.writeContract({
    abi: vaultArtifact.abi,
    address: vaultAddress,
    functionName: "deposit",
    value: DEPOSIT,
  });
  await publicClient.waitForTransactionReceipt({ hash: depositHash });

  assertEq(await publicClient.getBalance({ address: vaultAddress }), DEPOSIT, "Vault 잔고");
  console.log(`       registry=${registryAddress} vault=${vaultAddress}`);
});

// ---------------------------------------------------------------------------
// 2) 정상 경로
// ---------------------------------------------------------------------------

await step("2. 정상 경로 — 요청 → ACK → 검토 경과 → 실행", async () => {
  const nonce = await nextNonce();

  const requestHash = await requesterClient.writeContract({
    abi: vaultArtifact.abi,
    address: vaultAddress,
    functionName: "requestTransfer",
    args: [recipient.address, NORMAL_AMOUNT, VALIDITY],
  });
  const requestReceipt = await publicClient.waitForTransactionReceipt({ hash: requestHash });
  assertEq(requestReceipt.status, "success", "요청 tx");

  // requestId는 오프체인에서 결정적으로 파생 (체인·registry·vault·nonce)
  normalRequestId = requestIdOf(EXPECTED_CHAIN_ID, registryAddress, vaultAddress, nonce);

  const record = await getRequest(normalRequestId);
  recordBeforeExec = record; // 불변성 비교용 스냅샷 (실행 전)
  assertEq(record.status, STATUS.Pending, "초기 상태");
  assertEq(record.requester.toLowerCase(), requester.address.toLowerCase(), "requester");
  assertEq(record.recipient.toLowerCase(), recipient.address.toLowerCase(), "recipient");
  assertEq(record.amount, NORMAL_AMOUNT, "amount");
  assertEq(record.nonce, nonce, "nonce");

  // 오프체인 재계산 actionHash == 저장본
  assertEq(
    actionHashOf({
      chainId: EXPECTED_CHAIN_ID,
      registry: registryAddress,
      vault: vaultAddress,
      requester: record.requester,
      recipient: record.recipient,
      amount: record.amount,
      nonce: record.nonce,
      policyId: record.policyId,
      expiresAt: record.expiresAt,
    }),
    record.actionHash,
    "오프체인 actionHash == 저장 actionHash",
  );
  assertEq(await verifyActionHash(normalRequestId), true, "verifyActionHash");

  // ACK — 감사자 키만 가능
  const ackHash = await auditorClient.writeContract({
    abi: registryArtifact.abi,
    address: registryAddress,
    functionName: "acknowledge",
    args: [normalRequestId],
  });
  await publicClient.waitForTransactionReceipt({ hash: ackHash });
  assertEq((await getRequest(normalRequestId)).status, STATUS.Acknowledged, "ACK 후 상태");

  // 검토시간 — 실제 대기 (시간 조작 없음). 주의: 노드는 tx가 있을 때만 블록을 생성하므로
  // 대기 중 체인 시계가 동결된다 — 더미 tx로 블록을 채굴해 체인 시계를 실제 시간에 맞춘다.
  await sleep(Number(REVIEW_DELAY) * 1000 + 2000);
  await deployerClient.sendTransaction({ to: deployer.address, value: 0n });

  const [executable, reason] = await canExecute(normalRequestId);
  assert(executable, `검토 경과 후 실행 가능해야 한다 (reason=${reason})`);
  assertEq(reason, REASON.None, "canExecute 사유");

  const recipientBefore = await publicClient.getBalance({ address: recipient.address });
  const executeHash = await deployerClient.writeContract({
    abi: vaultArtifact.abi,
    address: vaultAddress,
    functionName: "execute",
    args: [normalRequestId],
  });
  const executeReceipt = await publicClient.waitForTransactionReceipt({ hash: executeHash });
  assertEq(executeReceipt.status, "success", "실행 tx");

  // VaultTransferExecuted 이벤트 검증
  const events = parseEventLogs({
    abi: vaultArtifact.abi,
    logs: executeReceipt.logs,
    strict: false,
  }) as unknown as Array<{ eventName: string; args: Record<string, unknown> }>;
  const executed = events.find((e) => e.eventName === "VaultTransferExecuted");
  assert(executed !== undefined, "VaultTransferExecuted 이벤트 없음");
  assertEq(String(executed?.args.requestId), normalRequestId, "이벤트 requestId");
  assertEq(String(executed?.args.recipient).toLowerCase(), recipient.address.toLowerCase(), "이벤트 recipient");
  assertEq(executed?.args.amount, NORMAL_AMOUNT, "이벤트 amount");

  // 잔고 delta + 최종 상태
  const recipientAfter = await publicClient.getBalance({ address: recipient.address });
  assertEq(recipientAfter - recipientBefore, NORMAL_AMOUNT, "수취인 잔고 delta");
  assertEq((await getRequest(normalRequestId)).status, STATUS.Executed, "최종 상태");
  assertEq(await verifyActionHash(normalRequestId), true, "실행 후 verifyActionHash");
});

// ---------------------------------------------------------------------------
// 3) 거부 경로
// ---------------------------------------------------------------------------

await step("3. 거부 경로 — 요청 → veto → 실행 영구 불가", async () => {
  const nonce = await nextNonce();

  const requestHash = await requesterClient.writeContract({
    abi: vaultArtifact.abi,
    address: vaultAddress,
    functionName: "requestTransfer",
    args: [recipient.address, VETO_AMOUNT, VALIDITY],
  });
  await publicClient.waitForTransactionReceipt({ hash: requestHash });

  const requestId = requestIdOf(EXPECTED_CHAIN_ID, registryAddress, vaultAddress, nonce);
  const vetoHash = await auditorClient.writeContract({
    abi: registryArtifact.abi,
    address: registryAddress,
    functionName: "veto",
    args: [requestId],
  });
  await publicClient.waitForTransactionReceipt({ hash: vetoHash });

  assertEq((await getRequest(requestId)).status, STATUS.Vetoed, "거부 후 상태");

  const [executable, reason] = await canExecute(requestId);
  assert(!executable, "거부된 요청은 실행 불가해야 한다");
  assertEq(reason, REASON.Vetoed, "canExecute 사유");

  await expectRevert(
    deployerClient.writeContract({
      abi: vaultArtifact.abi,
      address: vaultAddress,
      functionName: "execute",
      args: [requestId],
    }),
    "거부된 요청 execute",
  );

  assertEq(
    await publicClient.getBalance({ address: vaultAddress }),
    DEPOSIT - NORMAL_AMOUNT,
    "Vault 잔고 (거부 경로에서 자금 이동 없음)",
  );
});

// ---------------------------------------------------------------------------
// 4) 무ACK 경로
// ---------------------------------------------------------------------------

await step("4. 무ACK 경로 — ACK 없이 요청 → 실행 불가", async () => {
  const nonce = await nextNonce();

  const requestHash = await requesterClient.writeContract({
    abi: vaultArtifact.abi,
    address: vaultAddress,
    functionName: "requestTransfer",
    args: [recipient.address, NOACK_AMOUNT, VALIDITY],
  });
  await publicClient.waitForTransactionReceipt({ hash: requestHash });

  const requestId = requestIdOf(EXPECTED_CHAIN_ID, registryAddress, vaultAddress, nonce);
  assertEq((await getRequest(requestId)).status, STATUS.Pending, "상태 (ACK 없음)");

  const [executable, reason] = await canExecute(requestId);
  assert(!executable, "무ACK 요청은 실행 불가해야 한다");
  assertEq(reason, REASON.NotAcknowledged, "canExecute 사유");

  await expectRevert(
    deployerClient.writeContract({
      abi: vaultArtifact.abi,
      address: vaultAddress,
      functionName: "execute",
      args: [requestId],
    }),
    "무ACK 요청 execute",
  );
});

// ---------------------------------------------------------------------------
// 5) 불변성 재확인 — 2단계 기록
// ---------------------------------------------------------------------------

await step("5. 불변성 — 2단계 기록의 행위 필드 실행 후 불변", async () => {
  const before = recordBeforeExec;
  assert(before !== undefined, "2단계 스냅샷 없음");

  const after = await getRequest(normalRequestId);

  // (a) 행위 필드는 동일 — 바뀌는 것은 상태 전이(status/ackAt)뿐
  assertEq(after.vault, before.vault, "vault");
  assertEq(after.requester, before.requester, "requester");
  assertEq(after.recipient, before.recipient, "recipient");
  assertEq(after.amount, before.amount, "amount");
  assertEq(after.nonce, before.nonce, "nonce");
  assertEq(after.policyId, before.policyId, "policyId");
  assertEq(after.expiresAt, before.expiresAt, "expiresAt");
  assertEq(after.createdAt, before.createdAt, "createdAt");
  assertEq(after.actionHash, before.actionHash, "actionHash");

  // (b) verifyActionHash 여전히 true
  assertEq(await verifyActionHash(normalRequestId), true, "실행 후 verifyActionHash");

  // (c) 오프체인 규약 재계산 == 저장본 (실행 시점 기준)
  assertEq(
    actionHashOf({
      chainId: EXPECTED_CHAIN_ID,
      registry: registryAddress,
      vault: vaultAddress,
      requester: after.requester,
      recipient: after.recipient,
      amount: after.amount,
      nonce: after.nonce,
      policyId: after.policyId,
      expiresAt: after.expiresAt,
    }),
    after.actionHash,
    "오프체인 actionHash == 저장 actionHash (실행 후)",
  );

  // (d) 자금은 정확히 한 번만 이동 — Vault 잔고
  assertEq(
    await publicClient.getBalance({ address: vaultAddress }),
    DEPOSIT - NORMAL_AMOUNT,
    "Vault 잔고",
  );
});

// ---------------------------------------------------------------------------
// 요약
// ---------------------------------------------------------------------------

const failed = results.filter((r) => !r.ok);
const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
console.log("");
console.log(`요약: ${results.length - failed.length}/${results.length} PASS — 소요 ${elapsed}s`);
if (failed.length > 0) {
  console.error(`FAIL 단계: ${failed.map((f) => f.name).join(", ")}`);
  process.exit(1);
}
console.log("OK: 모든 시나리오 통과");
