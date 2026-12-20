// Record Seal E03 — Sepolia 5개 권리 근거 수집 스크립트 (P6)
//
// docs/SEPOLIA.md §7 체크리스트를 자동 수행한다. 로컬 E2E(portal/e2e/)는 evm_increaseTime 등
// 로컬 전용 가정(D-052)이라 Sepolia에 쓸 수 없으므로, 실체인 polling 방식의 별도 스크립트다.
//
// 실행 (컨테이너 일회성 — 키는 --env-from-file로만 주입, 명령줄에 키 인자 금지):
//   docker compose -f compose.yaml -f compose.dev.yaml run --rm --env-from-file .env hardhat node scripts/e03-sepolia.ts [매니페스트경로]
//   기본 매니페스트: /app/deployments/sepolia.json (registry/vault/roles 주소 — 배포 후 §5 절차로 수동 작성)
// 환경 변수: SEPOLIA_RPC_URL, SEPOLIA_PRIVATE_KEY(요청자=배포자), SEPOLIA_AUDITOR_PRIVATE_KEY(감사자)
//   키 값은 어떤 출력에도 포함하지 않는다 — 주소·해시만 출력한다.
//
// 수행 흐름 (런북 §7 "실행 순서 (요청 2건)"):
//   R1 정상 경로: requestTransfer → auditor acknowledge → 즉시 execute 시도(gas 명시 전송으로
//     온체인 revert 기록 — 검토시간 미경과 증빙) → ackAt+300초 경과 대기(polling) → execute 성공.
//   R2 거부 경로: requestTransfer → auditor veto → execute 시도(온체인 revert 기록).
// 각 트랜잭션의 해시·블록·상태·Explorer URL, actionHash 검증(verifyActionHash), 수취인 잔고 변화를 출력한다.

import { readFileSync } from "node:fs";

import {
  createPublicClient,
  createWalletClient,
  formatEther,
  http,
  parseAbi,
  parseEther,
  parseEventLogs,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

// ---- 상수 (고정 규약 — deployments/sepolia.example.json, PLAN §3.2와 동일 소스) ----

const EXPECTED_CHAIN_ID = 11155111; // Sepolia
const EXPECTED_POLICY_ID: Hex =
  "0x33d49c9df32764a96536557bb8421831ee7e421d99f727fddd064b57dc04dce2"; // keccak256(abi.encode(POLICY_TYPE, 300, 86400))
const EXPLORER_TX = "https://sepolia.etherscan.io/tx/";

const REASON_NAMES = [
  "None",
  "NotFound",
  "NotAcknowledged",
  "ReviewPending",
  "Expired",
  "Vetoed",
  "Executed",
] as const;
const STATUS_NAMES = ["Pending", "Acknowledged", "Vetoed", "Executed"] as const;

// ---- ABI 최소 정의 (portal/e2e/helpers.ts 관례 — 이 스크립트가 쓰는 표면만 고정) ----
// 커스텀 에러 선언 포함 — viem이 revert 데이터를 선언한 ABI로 디코딩한다.

const registryAbi = parseAbi([
  "event RequestCreated(bytes32 indexed requestId, address indexed vault, address requester, address recipient, uint256 amount, uint256 nonce, uint64 expiresAt, bytes32 actionHash)",
  "event RequestAcknowledged(bytes32 indexed requestId, address indexed vault, address auditor, uint64 ackAt)",
  "event RequestVetoed(bytes32 indexed requestId, address indexed vault, address auditor)",
  "event RequestConsumed(bytes32 indexed requestId, address indexed vault)",
  "function auditor() view returns (address)",
  "function reviewDelay() view returns (uint64)",
  "function maxValidity() view returns (uint64)",
  "function policyId() view returns (bytes32)",
  "function vault() view returns (address)",
  "function getRequest(bytes32 requestId) view returns ((address vault, address requester, address recipient, uint256 amount, uint256 nonce, bytes32 actionHash, bytes32 policyId, uint64 createdAt, uint64 ackAt, uint64 expiresAt, uint8 status))",
  "function verifyActionHash(bytes32 requestId) view returns (bool)",
  "function canExecute(bytes32 requestId) view returns (bool, uint8)",
  "function acknowledge(bytes32 requestId)",
  "function veto(bytes32 requestId)",
  "error NotAuditor()",
  "error NotExecutable(uint8)",
  "error RequestNotFound()",
]);

const vaultAbi = parseAbi([
  "event VaultTransferExecuted(bytes32 indexed requestId, address indexed vault, address recipient, uint256 amount)",
  "function requester() view returns (address)",
  "function nonce() view returns (uint256)",
  "function deposit() payable",
  "function requestTransfer(address recipient, uint256 amount, uint64 validity) returns (bytes32)",
  "function execute(bytes32 requestId)",
  "error NotRequester()",
  // Vault.execute가 Registry를 경유해 전파하는 에러 — Explorer가 실패 tx의 사유를 디코딩할 수 있다.
  "error NotExecutable(uint8)",
  "error RequestNotFound()",
]);

// ---- 환경·매니페스트 ----

function requireEnv(name: string): string {
  const v = process.env[name];
  if (v === undefined || v.trim() === "") {
    throw new Error(`${name} 환경 변수가 없다 — .env에 설정하고 --env-from-file로 컨테이너에 주입한다`);
  }
  return v.trim();
}

function normalizePrivateKey(raw: string): Hex {
  const trimmed = raw.trim();
  return (trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`) as Hex;
}

interface Manifest {
  contracts?: { registry?: string; vault?: string };
}

function loadManifest(path: string): { registry: Hex; vault: Hex } {
  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8")) as Manifest;
  } catch (e) {
    throw new Error(`매니페스트를 읽을 수 없다 (${path}): ${String(e)} — 배포 후 런북 §5 절차로 생성한다`);
  }
  const registry = manifest.contracts?.registry;
  const vault = manifest.contracts?.vault;
  if (!registry || !vault) {
    throw new Error(`매니페스트에 contracts.registry/vault 주소가 없다 (${path})`);
  }
  return { registry: registry as Hex, vault: vault as Hex };
}

// ---- 출력 헬퍼 (키 금지 — 주소·해시만) ----

interface TxEvidence {
  label: string;
  hash: Hex;
  blockNumber: number | null;
  status: "success" | "reverted";
  explorer: string;
}

const txEvidence: TxEvidence[] = [];

function recordTx(
  label: string,
  hash: Hex,
  receipt: { blockNumber: bigint | null; status: string } | null,
): void {
  const ev: TxEvidence = {
    label,
    hash,
    blockNumber: receipt?.blockNumber == null ? null : Number(receipt.blockNumber),
    status: receipt?.status === "success" ? "success" : "reverted",
    explorer: EXPLORER_TX + hash,
  };
  txEvidence.push(ev);
  console.log(`[tx] ${label}: ${ev.status} block=${ev.blockNumber ?? "?"} ${ev.explorer}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// RequestCreated 로그에서 requestId 추출 (portal/e2e/helpers.ts 패턴 미러).
function extractRequestId(receiptLogs: Parameters<typeof parseEventLogs>[0]["logs"]): Hex {
  const parsed = parseEventLogs({ abi: registryAbi, logs: receiptLogs, strict: false });
  const created = parsed.find((l) => l.eventName === "RequestCreated");
  if (created === undefined) throw new Error("RequestCreated 이벤트를 찾지 못했다");
  return created.args.requestId as Hex;
}

// ---- 본문 ----

async function main(): Promise<void> {
  const manifestPath = process.argv[2] ?? "/app/deployments/sepolia.json";
  const { registry: registryAddr, vault: vaultAddr } = loadManifest(manifestPath);

  const rpcUrl = requireEnv("SEPOLIA_RPC_URL");
  const requesterAccount = privateKeyToAccount(normalizePrivateKey(requireEnv("SEPOLIA_PRIVATE_KEY")));
  const auditorAccount = privateKeyToAccount(normalizePrivateKey(requireEnv("SEPOLIA_AUDITOR_PRIVATE_KEY")));

  const pub = createPublicClient({ transport: http(rpcUrl) });
  const requesterWc = createWalletClient({ account: requesterAccount, chain: sepolia, transport: http(rpcUrl) });
  const auditorWc = createWalletClient({ account: auditorAccount, chain: sepolia, transport: http(rpcUrl) });

  // ---- 사전 점검 (런북 §4.3·§4.4 — 불일치면 중단) ----

  const chainId = await pub.getChainId();
  if (chainId !== EXPECTED_CHAIN_ID) {
    throw new Error(`체인 ID 불일치: ${chainId} !== ${EXPECTED_CHAIN_ID} — RPC가 Sepolia(11155111)를 가리키는지 확인한다`);
  }
  if (requesterAccount.address === auditorAccount.address) {
    throw new Error("요청자와 감사자 주소가 동일하다 — 키 분리가 필요하다 (PLAN §3.1)");
  }

  const [onchainAuditor, reviewDelay, maxValidity, policyId, boundVault, vaultRequester] =
    await Promise.all([
      pub.readContract({ address: registryAddr, abi: registryAbi, functionName: "auditor" }),
      pub.readContract({ address: registryAddr, abi: registryAbi, functionName: "reviewDelay" }),
      pub.readContract({ address: registryAddr, abi: registryAbi, functionName: "maxValidity" }),
      pub.readContract({ address: registryAddr, abi: registryAbi, functionName: "policyId" }),
      pub.readContract({ address: registryAddr, abi: registryAbi, functionName: "vault" }),
      pub.readContract({ address: vaultAddr, abi: vaultAbi, functionName: "requester" }),
    ]);

  const checks: Array<[string, boolean, string]> = [
    ["registry.auditor == 감사자 키 파생 주소", onchainAuditor === auditorAccount.address, onchainAuditor],
    ["registry.vault == 매니페스트 vault", boundVault === vaultAddr, boundVault],
    ["reviewDelay == 300", reviewDelay === 300n, String(reviewDelay)],
    ["maxValidity == 86400", maxValidity === 86400n, String(maxValidity)],
    ["policyId == 고정값", policyId === EXPECTED_POLICY_ID, policyId],
    ["vault.requester == 요청자 키 파생 주소", vaultRequester === requesterAccount.address, vaultRequester],
  ];
  console.log("== 사전 점검 ==");
  for (const [name, ok, actual] of checks) {
    console.log(`  ${ok ? "OK  " : "FAIL"} ${name} (온체인: ${actual})`);
    if (!ok) throw new Error(`사전 점검 실패: ${name}`);
  }
  console.log(`  요청자(deployer): ${requesterAccount.address}`);
  console.log(`  감사자:           ${auditorAccount.address}`);

  // ---- 데모 파라미터 (런북 §7 — 수취인은 감사자 주소: 역할 교차로 잔고 변화가 명확) ----

  const amount = parseEther("0.001");
  const validity = 3600n; // 300 < validity <= 86400 (InvalidValidity 회피), ACK 후 검토시간 여유 확보
  const recipient = auditorAccount.address;

  // vault 잔고 확인 — 부족하면 요청자 키로 예치 (§4.4, faucet 잔고에서)
  let vaultBalance = await pub.getBalance({ address: vaultAddr });
  if (vaultBalance < amount) {
    const depositAmount = parseEther("0.01");
    console.log(`vault 잔고 부족(${formatEther(vaultBalance)} ETH) — 요청자로 ${formatEther(depositAmount)} ETH 예치`);
    const depositHash = await requesterWc.writeContract({
      address: vaultAddr,
      abi: vaultAbi,
      functionName: "deposit",
      value: depositAmount,
    });
    const depositReceipt = await pub.waitForTransactionReceipt({ hash: depositHash });
    if (depositReceipt.status !== "success") throw new Error("vault 예치 트랜잭션이 실패했다");
    recordTx("vault deposit (재원)", depositHash, depositReceipt);
    vaultBalance = await pub.getBalance({ address: vaultAddr });
  }
  console.log(`vault 잔고: ${formatEther(vaultBalance)} ETH`);

  // auditor 가스 재원 — ACK/거부 서명은 감사자 키가 가스비를 내므로 잔고가 필요하다 (런북 §4.4).
  // 부족하면 요청자(faucet 잔고)가 전송한다 — 실패 시 스크립트가 중단되므로 faucet 수동 입금 경로로 폴백.
  const auditorBalance = await pub.getBalance({ address: auditorAccount.address });
  if (auditorBalance < parseEther("0.003")) {
    const fundAmount = parseEther("0.005");
    console.log(`auditor 잔고 부족(${formatEther(auditorBalance)} ETH) — 요청자로 ${formatEther(fundAmount)} ETH 전송`);
    const fundHash = await requesterWc.sendTransaction({ to: auditorAccount.address, value: fundAmount });
    const fundReceipt = await pub.waitForTransactionReceipt({ hash: fundHash });
    if (fundReceipt.status !== "success") throw new Error("auditor 가스 재원 전송이 실패했다");
    recordTx("auditor 가스 재원 전송", fundHash, fundReceipt);
  } else {
    console.log(`auditor 잔고: ${formatEther(auditorBalance)} ETH`);
  }

  // ------------------------------------------------------------------
  // R1 정상 경로 — 인지권·감사권·검토시간·개입권 근거
  // ------------------------------------------------------------------
  console.log("\n== R1 정상 경로 ==");

  // 1) 요청 생성 (requester 전용)
  const requestHashR1 = await requesterWc.writeContract({
    address: vaultAddr,
    abi: vaultAbi,
    functionName: "requestTransfer",
    args: [recipient, amount, validity],
  });
  const receiptR1 = await pub.waitForTransactionReceipt({ hash: requestHashR1 });
  if (receiptR1.status !== "success") throw new Error(`R1 requestTransfer가 실패했다: ${requestHashR1}`);
  recordTx("R1 requestTransfer", requestHashR1, receiptR1);

  const requestIdR1 = extractRequestId(receiptR1.logs);
  const reqR1 = await pub.readContract({
    address: registryAddr,
    abi: registryAbi,
    functionName: "getRequest",
    args: [requestIdR1],
  });
  const ahOkR1 = await pub.readContract({
    address: registryAddr,
    abi: registryAbi,
    functionName: "verifyActionHash",
    args: [requestIdR1],
  });
  console.log(`  requestId:  ${requestIdR1}`);
  console.log(`  actionHash: ${reqR1.actionHash}`);
  console.log(`  verifyActionHash: ${ahOkR1} (저장 필드로부터 온체인 재계산 일치 — C10)`);
  if (!ahOkR1) throw new Error("R1 verifyActionHash 실패");
  console.log(`  상태: ${STATUS_NAMES[reqR1.status]} (expiresAt=${reqR1.expiresAt})`);

  // 2) 감사 확인 (auditor 전용 키 — 개입권 근거)
  const ackHash = await auditorWc.writeContract({
    address: registryAddr,
    abi: registryAbi,
    functionName: "acknowledge",
    args: [requestIdR1],
  });
  const ackReceipt = await pub.waitForTransactionReceipt({ hash: ackHash });
  if (ackReceipt.status !== "success") throw new Error(`R1 acknowledge가 실패했다: ${ackHash}`);
  recordTx("R1 acknowledge (감사자 서명)", ackHash, ackReceipt);

  // 3) 검토시간 미경과 상태에서 execute 시도 → 온체인 revert 기록 (검토시간 권리 근거)
  const [canNow, reasonNow] = await pub.readContract({
    address: registryAddr,
    abi: registryAbi,
    functionName: "canExecute",
    args: [requestIdR1],
  });
  console.log(`  ACK 직후 canExecute: ${canNow} (${REASON_NAMES[reasonNow]})`);
  if (canNow) throw new Error("ACK 직후 실행 가능하면 안 된다 — 검토시간 검증 실패");
  const earlyFailHash = await requesterWc.writeContract({
    address: vaultAddr,
    abi: vaultAbi,
    functionName: "execute",
    args: [requestIdR1],
    gas: 300_000n, // 명시 gas — revert해도 채굴되어 Explorer에 "Fail" 기록으로 남는다
  });
  const earlyFailReceipt = await pub.waitForTransactionReceipt({ hash: earlyFailHash });
  recordTx("R1 execute 조기 시도 (검토시간 미경과 — revert 기대)", earlyFailHash, earlyFailReceipt);
  if (earlyFailReceipt.status === "success") throw new Error("조기 execute가 성공하면 안 된다 — 검토시간 경계 검증 실패");

  // 4) ackAt + reviewDelay 경과 대기 (실체인 polling — 로컬과 달리 evm_increaseTime 없음)
  const reqAfterAck = await pub.readContract({
    address: registryAddr,
    abi: registryAbi,
    functionName: "getRequest",
    args: [requestIdR1],
  });
  const reviewEndsAt = Number(reqAfterAck.ackAt) + 300;
  console.log(`  검토시간 종료: ackAt(${reqAfterAck.ackAt}) + 300 = ${reviewEndsAt} — 경과 대기 (최대 480초 polling)`);
  const deadline = Date.now() + 480_000;
  let executable = false;
  while (Date.now() < deadline) {
    const [ok] = await pub.readContract({
      address: registryAddr,
      abi: registryAbi,
      functionName: "canExecute",
      args: [requestIdR1],
    });
    if (ok) {
      executable = true;
      break;
    }
    await sleep(10_000);
  }
  if (!executable) throw new Error("검토시간 경과 대기 실패 (480초) — canExecute가 여전히 false");

  // 5) execute 성공 (RequestConsumed + VaultTransferExecuted + 수취인 잔고 증가)
  // 잔고 스냅샷은 execute 직전에 찍는다 — 감사자가 ACK 가스비를 부담하므로 R1 시작 시점의
  // 스냅샷이면 "수취 금액 - ACK 가스"가 되어 정확 일치 검증이 깨진다 (2026-12-21 실측).
  const recipientBeforeExec = await pub.getBalance({ address: recipient });
  const execHashR1 = await requesterWc.writeContract({
    address: vaultAddr,
    abi: vaultAbi,
    functionName: "execute",
    args: [requestIdR1],
  });
  const execReceiptR1 = await pub.waitForTransactionReceipt({ hash: execHashR1 });
  recordTx("R1 execute (성공)", execHashR1, execReceiptR1);
  if (execReceiptR1.status !== "success") throw new Error("R1 execute가 실패했다");

  const consumed = parseEventLogs({ abi: registryAbi, logs: execReceiptR1.logs, strict: false })
    .some((l) => l.eventName === "RequestConsumed");
  const transferred = parseEventLogs({ abi: vaultAbi, logs: execReceiptR1.logs, strict: false })
    .some((l) => l.eventName === "VaultTransferExecuted");
  console.log(`  이벤트: RequestConsumed=${consumed} VaultTransferExecuted=${transferred}`);
  if (!consumed || !transferred) throw new Error("R1 execute 이벤트 누락");

  const recipientAfter = await pub.getBalance({ address: recipient });
  const received = recipientAfter - recipientBeforeExec;
  console.log(`  수취인 잔고: ${formatEther(recipientBeforeExec)} → ${formatEther(recipientAfter)} ETH (+${formatEther(received)})`);
  if (received !== amount) throw new Error(`수취인 잔고 증가 불일치: ${received} !== ${amount}`);

  // ------------------------------------------------------------------
  // R2 거부 경로 — 거부권 근거
  // ------------------------------------------------------------------
  console.log("\n== R2 거부 경로 ==");

  const requestHashR2 = await requesterWc.writeContract({
    address: vaultAddr,
    abi: vaultAbi,
    functionName: "requestTransfer",
    args: [recipient, amount, validity],
  });
  const receiptR2 = await pub.waitForTransactionReceipt({ hash: requestHashR2 });
  if (receiptR2.status !== "success") throw new Error(`R2 requestTransfer가 실패했다: ${requestHashR2}`);
  recordTx("R2 requestTransfer", requestHashR2, receiptR2);

  const requestIdR2 = extractRequestId(receiptR2.logs);
  const ahOkR2 = await pub.readContract({
    address: registryAddr,
    abi: registryAbi,
    functionName: "verifyActionHash",
    args: [requestIdR2],
  });
  console.log(`  requestId:  ${requestIdR2}`);
  console.log(`  verifyActionHash: ${ahOkR2}`);
  if (!ahOkR2) throw new Error("R2 verifyActionHash 실패");

  const vetoHash = await auditorWc.writeContract({
    address: registryAddr,
    abi: registryAbi,
    functionName: "veto",
    args: [requestIdR2],
  });
  const vetoReceipt = await pub.waitForTransactionReceipt({ hash: vetoHash });
  if (vetoReceipt.status !== "success") throw new Error(`R2 veto가 실패했다: ${vetoHash}`);
  recordTx("R2 veto (감사자 거부)", vetoHash, vetoReceipt);

  const [canR2, reasonR2] = await pub.readContract({
    address: registryAddr,
    abi: registryAbi,
    functionName: "canExecute",
    args: [requestIdR2],
  });
  console.log(`  veto 후 canExecute: ${canR2} (${REASON_NAMES[reasonR2]})`);
  if (canR2) throw new Error("veto 후 실행 가능하면 안 된다 — 거부권 검증 실패");
  const vetoFailHash = await requesterWc.writeContract({
    address: vaultAddr,
    abi: vaultAbi,
    functionName: "execute",
    args: [requestIdR2],
    gas: 300_000n,
  });
  const vetoFailReceipt = await pub.waitForTransactionReceipt({ hash: vetoFailHash });
  recordTx("R2 execute 시도 (거부 후 — revert 기대)", vetoFailHash, vetoFailReceipt);
  if (vetoFailReceipt.status === "success") throw new Error("거부 후 execute가 성공하면 안 된다 — 거부권 검증 실패");

  // ------------------------------------------------------------------
  // 근거 요약 (런북 §7 수집 항목)
  // ------------------------------------------------------------------
  const headBlock = await pub.getBlockNumber();
  console.log("\n== E03 근거 요약 ==");
  console.log(`요청자: ${requesterAccount.address} / 감사자: ${auditorAccount.address} / 수취인: ${recipient}`);
  console.log(`R1 requestId: ${requestIdR1}`);
  console.log(`R2 requestId: ${requestIdR2}`);
  for (const ev of txEvidence) {
    const conf = ev.blockNumber === null ? "?" : String(Number(headBlock) - ev.blockNumber);
    console.log(`  [${ev.status}] ${ev.label} block=${ev.blockNumber ?? "?"} 확인수≈${conf} ${ev.explorer}`);
  }
  console.log("\n완료 — 위 tx 링크와 Event 로그로 Explorer에서 5개 권리를 확인한다 (런북 §7 매핑 표).");
}

main().catch((e) => {
  console.error("E03 실패:", e instanceof Error ? e.message : String(e));
  process.exit(1);
});