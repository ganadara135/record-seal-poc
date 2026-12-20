// Record Seal E2E E01 — 로컬 정상 경로 (계획서 §9 E01)
//
// "지갑 제출 → receipt → 상태 동기화"를 지갑 서명·체인 제출·Monitor 인덱싱·Read API
// 반영 전 구간에서 검증한다:
//   1) ACK 경로: 요청 생성(requester 키) → receipt → API 동기화(pending) → 감사 확인(auditor 키)
//      → receipt → API 동기화(acknowledged) + actionHash 검증
//   2) 거부 경로: 두 번째 요청 생성 → 감사 거부(auditor 키) → API 동기화(vetoed) + 실행 불가
//   3) 실행 경로: 체인 시계 진행(evm_increaseTime — 로컬 노드 전용) → 실행(누구나)
//      → receipt → 수취인 잔고 증가 → API 동기화(executed) → 이중 실행 revert
//
// 실행 (컨테이너에서, hardhat/backend/postgres·monitor 실행 상태 필요):
//   docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/portal hardhat \
//     node e2e/e01-happy-path.ts
// 호스트 직접 실행: npm run e2e:e01 (로컬 포트 기본값 사용)
//
// 주의: 이 스크립트는 메인 로컬 체인/DB에 새 요청을 추가한다 (동기화 증빙 목적 — 허용).

import { type Hex } from "viem";
import { actionHashOf, requestIdOf } from "../../packages/sdk/src/actionHash.ts";

import {
  API_BASE,
  EXPECTED_CHAIN_ID,
  REGISTRY,
  RPC_URL,
  TEST_AMOUNT,
  VAULT,
  auditor,
  bad,
  check,
  checkEqual,
  deployer,
  expectRevert,
  ok,
  pollUntil,
  publicClient,
  recipient,
  registryAbi,
  requestTransferAndReceipt,
  requester,
  requireLocalChain,
  step,
  summaryAndExit,
  vaultAbi,
  walletClient,
} from "./helpers.ts";

const VALIDITY_SEC = 600; // reviewDelay(120) < 600 <= maxValidity(3600)

interface ApiRequestView {
  request: {
    requestId: string;
    status: string;
    amount: string;
    recipient: string;
    actionHash: string;
    nonce: string;
  };
}

async function main(): Promise<void> {
  console.log("Record Seal E2E E01 — happy path (ACK / VETO / EXECUTE + status sync)");
  console.log(`RPC=${RPC_URL} API=${API_BASE} registry=${REGISTRY} vault=${VAULT}`);

  const pub = publicClient();

  step("사전 조건: 체인 31337 + 역할 계정 + Vault 잔고");
  requireLocalChain();
  const chainId = await pub.getChainId();
  checkEqual(chainId, EXPECTED_CHAIN_ID, "RPC chainId is 31337");

  const onchainAuditor = (await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "auditor" })) as string;
  checkEqual(onchainAuditor.toLowerCase(), auditor.address.toLowerCase(), "registry.auditor() == account 1 (Auditor)");
  const onchainRequester = (await pub.readContract({ address: VAULT, abi: vaultAbi, functionName: "requester" })) as string;
  checkEqual(onchainRequester.toLowerCase(), requester.address.toLowerCase(), "vault.requester() == account 2 (Requester)");

  const vaultBalance = await pub.getBalance({ address: VAULT });
  check(vaultBalance >= TEST_AMOUNT, `vault balance covers test amount (${vaultBalance} wei >= ${TEST_AMOUNT} wei)`);
  if (vaultBalance < TEST_AMOUNT) {
    bad("Vault 잔고 부족 — E01을 계속할 수 없다 (demo 화면의 Fund 버튼이나 CLI로 예치 필요)");
    summaryAndExit();
  }

  // -------------------------------------------------------------------------
  step("ACK 경로 1/3: Requester가 요청 생성 (지갑 서명 → receipt)");
  const nonceBefore = await pub.readContract({ address: VAULT, abi: vaultAbi, functionName: "nonce" });
  const requestA = await requestTransferAndReceipt(pub, walletClient(requester), requester, recipient.address, TEST_AMOUNT, VALIDITY_SEC);
  ok(`requestTransfer confirmed — tx ${requestA.txHash} block #${requestA.blockNumber}`);

  const expectedIdA = requestIdOf(BigInt(EXPECTED_CHAIN_ID), REGISTRY, VAULT, nonceBefore + 1n);
  checkEqual(requestA.requestId, expectedIdA, "RequestCreated 로그의 requestId == requestIdOf(chain, registry, vault, nonce) 오프체인 재계산");

  const verifiedA = await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "verifyActionHash", args: [expectedIdA] });
  checkEqual(verifiedA, true, "Registry.verifyActionHash(A) == true");

  const recordA = (await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "getRequest", args: [expectedIdA] })) as {
    actionHash: Hex;
    policyId: Hex;
    expiresAt: bigint;
  };
  const recomputedA = actionHashOf({
    chainId: BigInt(EXPECTED_CHAIN_ID),
    registry: REGISTRY,
    vault: VAULT,
    requester: requester.address,
    recipient: recipient.address,
    amount: TEST_AMOUNT,
    nonce: nonceBefore + 1n,
    policyId: recordA.policyId,
    expiresAt: recordA.expiresAt,
  });
  checkEqual(recomputedA, recordA.actionHash, "actionHash 규약 v1 오프체인 재계산 == 온체인 저장값");

  step("ACK 경로 2/3: Monitor 인덱싱 → Read API 동기화 (status=pending)");
  const apiA = await pollUntil(async () => {
    const res = await fetch(`${API_BASE}/api/v1/requests/${expectedIdA}`).catch(() => null);
    if (res === null || res.status !== 200) return null;
    return (await res.json()) as ApiRequestView;
  }, { label: `API에 요청 A 반영 (${expectedIdA})`, mineEachTick: true });
  checkEqual(apiA.request.status, "pending", "API projection status == pending");
  checkEqual(apiA.request.amount, TEST_AMOUNT.toString(), "API amount(wei) == 온체인 금액");
  checkEqual(apiA.request.recipient, recipient.address.toLowerCase(), "API recipient == 수취인 계정");
  ok(`API 동기화 확인 — GET /api/v1/requests/${expectedIdA.slice(0, 18)}…`);

  step("ACK 경로 3/3: Auditor가 감사 확인 (지갑 서명 → receipt → 동기화)");
  const ackHash = await walletClient(auditor).writeContract({
    address: REGISTRY,
    abi: registryAbi,
    functionName: "acknowledge",
    args: [expectedIdA],
    account: auditor.address,
  });
  const ackReceipt = await pub.waitForTransactionReceipt({ hash: ackHash });
  checkEqual(ackReceipt.status, "success", "acknowledge tx success");
  ok(`acknowledge confirmed — tx ${ackHash} block #${ackReceipt.blockNumber}`);

  const canAfterAck = (await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "canExecute", args: [expectedIdA] })) as [boolean, number];
  checkEqual(canAfterAck[0], false, "ACK 직후 canExecute == false (검토시간 미경과)");
  checkEqual(canAfterAck[1], 3, "canExecute reason == ReviewPending(3)");

  const apiA2 = await pollUntil(async () => {
    const res = await fetch(`${API_BASE}/api/v1/requests/${expectedIdA}`).catch(() => null);
    if (res === null || res.status !== 200) return null;
    const body = (await res.json()) as ApiRequestView;
    return body.request.status === "acknowledged" ? body : null;
  }, { label: "API status == acknowledged", mineEachTick: true });
  checkEqual(apiA2.request.status, "acknowledged", "API projection status == acknowledged (동기화 완료)");

  // -------------------------------------------------------------------------
  step("거부 경로 1/2: 두 번째 요청 생성 (Requester 키)");
  const nonceBefore2 = await pub.readContract({ address: VAULT, abi: vaultAbi, functionName: "nonce" });
  const requestB = await requestTransferAndReceipt(pub, walletClient(requester), requester, recipient.address, TEST_AMOUNT, VALIDITY_SEC);
  const expectedIdB = requestIdOf(BigInt(EXPECTED_CHAIN_ID), REGISTRY, VAULT, nonceBefore2 + 1n);
  checkEqual(requestB.requestId, expectedIdB, "요청 B requestId 재계산 일치");
  ok(`요청 B 생성 — tx ${requestB.txHash}`);

  step("거부 경로 2/2: Auditor가 거부 → 실행 영구 불가 + API 동기화(vetoed)");
  const vetoHash = await walletClient(auditor).writeContract({
    address: REGISTRY,
    abi: registryAbi,
    functionName: "veto",
    args: [expectedIdB],
    account: auditor.address,
  });
  const vetoReceipt = await pub.waitForTransactionReceipt({ hash: vetoHash });
  checkEqual(vetoReceipt.status, "success", "veto tx success");
  ok(`veto confirmed — tx ${vetoHash} block #${vetoReceipt.blockNumber}`);

  const canB = (await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "canExecute", args: [expectedIdB] })) as [boolean, number];
  checkEqual(canB[0], false, "거부 후 canExecute == false");
  checkEqual(canB[1], 5, "canExecute reason == Vetoed(5)");

  await expectRevert(
    walletClient(deployer).writeContract({
      address: VAULT,
      abi: vaultAbi,
      functionName: "execute",
      args: [expectedIdB],
      account: deployer.address,
    }),
    "NotExecutable",
    "거부된 요청 execute",
  );

  const apiB = await pollUntil(async () => {
    const res = await fetch(`${API_BASE}/api/v1/requests/${expectedIdB}`).catch(() => null);
    if (res === null || res.status !== 200) return null;
    const body = (await res.json()) as ApiRequestView;
    return body.request.status === "vetoed" ? body : null;
  }, { label: "API status == vetoed", mineEachTick: true });
  checkEqual(apiB.request.status, "vetoed", "API projection status == vetoed (동기화 완료)");

  // -------------------------------------------------------------------------
  step("실행 경로 1/3: 체인 시계 진행 (로컬 노드 evm_increaseTime) + 실행 가능 확인");
  const reviewDelay = Number(await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "reviewDelay" }));
  const rpc = async (method: string, params: unknown[]): Promise<unknown> => {
    const res = await fetch(RPC_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const body = (await res.json()) as { result?: unknown };
    return body.result;
  };
  await rpc("evm_increaseTime", [reviewDelay + 30]);
  await rpc("evm_mine", []);
  ok(`체인 시계를 ${reviewDelay + 30}초 진행 (evm_increaseTime + evm_mine — 로컬 전용)`);

  const canA = (await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "canExecute", args: [expectedIdA] })) as [boolean, number];
  checkEqual(canA[0], true, "검토시간 경과 후 canExecute == true");
  checkEqual(canA[1], 0, "canExecute reason == None(0)");

  step("실행 경로 2/3: execute (누구나 제출) → receipt → 수취인 잔고 증가");
  const balanceBefore = await pub.getBalance({ address: recipient.address });
  const execHash = await walletClient(deployer).writeContract({
    address: VAULT,
    abi: vaultAbi,
    functionName: "execute",
    args: [expectedIdA],
    account: deployer.address,
  });
  const execReceipt = await pub.waitForTransactionReceipt({ hash: execHash });
  checkEqual(execReceipt.status, "success", "execute tx success");
  ok(`execute confirmed — tx ${execHash} block #${execReceipt.blockNumber}`);

  const balanceAfter = await pub.getBalance({ address: recipient.address });
  checkEqual(balanceAfter - balanceBefore, TEST_AMOUNT, "수취인 잔고 증가 == 요청 금액 (0.001 ETH)");

  const canAfterExec = (await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "canExecute", args: [expectedIdA] })) as [boolean, number];
  checkEqual(canAfterExec[0], false, "실행 후 canExecute == false");
  checkEqual(canAfterExec[1], 6, "canExecute reason == Executed(6)");

  step("실행 경로 3/3: 이중 실행 차단 + API 동기화(executed)");
  await expectRevert(
    walletClient(deployer).writeContract({
      address: VAULT,
      abi: vaultAbi,
      functionName: "execute",
      args: [expectedIdA],
      account: deployer.address,
    }),
    "NotExecutable",
    "이중 실행 execute",
  );

  const apiA3 = await pollUntil(async () => {
    const res = await fetch(`${API_BASE}/api/v1/requests/${expectedIdA}`).catch(() => null);
    if (res === null || res.status !== 200) return null;
    const body = (await res.json()) as ApiRequestView;
    return body.request.status === "executed" ? body : null;
  }, { label: "API status == executed", mineEachTick: true });
  checkEqual(apiA3.request.status, "executed", "API projection status == executed (동기화 완료)");

  summaryAndExit();
}

await main().catch((err: unknown) => {
  bad("E01 예기치 못한 예외로 중단", err);
  summaryAndExit();
});
