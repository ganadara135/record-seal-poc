// Record Seal E2E E02 — 잘못된 체인·계정·거절 (계획서 §9 E02)
//
// "오류 안내, 잘못된 거래 제출 방지"를 세 층위에서 검증한다:
//   1) 체인 가드 단위 검증 — portal/src/chainGuard.ts(순수 모듈)를 UI와 동일 코드로 import해
//      31337 외 chainId에서 WrongChainError가 발생하는지 확인한다.
//      (로컬에 두 번째 체인이 없으므로 라이브 wrong-chain 제출은 불가능 — 한계는 아래 주석 참조)
//   2) 계정 가드 (컨트랙트 수준) — 권한 없는 계정의 쓰기가 온체인에서 revert되는지 확인:
//      비감사자 acknowledge/veto → NotAuditor, 비요청자 requestTransfer → NotRequester
//   3) 상태 가드 (거절 경로) — ACK 전 execute → NotExecutable, 중복 ack → WrongStatus,
//      ack 후 veto는 컨트랙트가 허용(감사자 번복) — 거부된 요청의 execute 불가로 검증
//
// 한계 (PROGRESS에 기록): 잘못된 네트워크 지갑으로의 실제 제출 차단(4번 경로)은
// 브라우저 지갑 메타데이터(chainId)에 의존한다 — 컨테이너 E2E로는 재현 불가.
// UI 수동 체크리스트(README «Manual UI checklist»)의 Wrong-network 항목으로 보완한다.
//
// 실행 (컨테이너에서, hardhat/backend 실행 상태 필요):
//   docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/portal hardhat \
//     node e2e/e02-guards.ts
// 호스트 직접 실행: npm run e2e:e02
//
// 주의: 이 스크립트는 메인 로컬 체인에 새 요청을 최대 2건 추가한다 (거부 증빙 목적 — 허용).

import { actionHashOf, requestIdOf } from "../../packages/sdk/src/actionHash.ts";

import {
  EXPECTED_CHAIN_ID,
  REGISTRY,
  TEST_AMOUNT,
  VAULT,
  WrongChainError,
  assertLocalChain,
  auditor,
  bad,
  check,
  checkEqual,
  deployer,
  expectRevert,
  ok,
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

async function main(): Promise<void> {
  console.log("Record Seal E2E E02 — guards (wrong chain / wrong account / wrong status)");
  console.log(`registry=${REGISTRY} vault=${VAULT}`);

  const pub = publicClient();

  // -------------------------------------------------------------------------
  step("체인 가드 단위 검증 — chainGuard.ts 순수 모듈 (UI와 동일 코드)");
  requireLocalChain(); // 실패하면 throw — 아래에서 WrongChainError로 잡아 검증에도 쓴다
  check(true, "requireLocalChain() — 현재 노드가 31337이라 가드 통과");

  checkEqual(assertLocalChain(31337), undefined, "assertLocalChain(31337) — 예외 없음");
  for (const wrongId of [1, 11155111, 137, 8453]) {
    try {
      assertLocalChain(wrongId);
      bad(`assertLocalChain(${wrongId}) — WrongChainError 기대했으나 통과`);
    } catch (err) {
      const isWrongChain = err instanceof WrongChainError;
      const fieldsOk = isWrongChain && (err as WrongChainError).actualChainId === wrongId && (err as WrongChainError).expectedChainId === EXPECTED_CHAIN_ID;
      check(isWrongChain && fieldsOk, `assertLocalChain(${wrongId}) — WrongChainError{actual=${wrongId}, expected=31337}`);
    }
  }
  // 기대 체인을 인자로 받는 경우 (expected 오버라이드)
  try {
    assertLocalChain(1, 1);
    check(true, "assertLocalChain(1, 1) — expected 오버라이드 시 통과");
  } catch {
    bad("assertLocalChain(1, 1) — expected 오버라이드인데 예외 발생");
  }

  // -------------------------------------------------------------------------
  step("라이브 노드 상태 확인 — chainId·역할 계정");
  const chainId = await pub.getChainId();
  checkEqual(chainId, EXPECTED_CHAIN_ID, "RPC chainId is 31337");

  const onchainAuditor = (await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "auditor" })) as string;
  checkEqual(onchainAuditor.toLowerCase(), auditor.address.toLowerCase(), "registry.auditor() == account 1 (Auditor)");
  const onchainRequester = (await pub.readContract({ address: VAULT, abi: vaultAbi, functionName: "requester" })) as string;
  checkEqual(onchainRequester.toLowerCase(), requester.address.toLowerCase(), "vault.requester() == account 2 (Requester)");

  // -------------------------------------------------------------------------
  step("계정 가드 1/3: 비요청자(deployer)의 requestTransfer → NotRequester revert");
  await expectRevert(
    walletClient(deployer).writeContract({
      address: VAULT,
      abi: vaultAbi,
      functionName: "requestTransfer",
      args: [recipient.address, TEST_AMOUNT, BigInt(VALIDITY_SEC)],
      account: deployer.address,
    }),
    "NotRequester",
    "비요청자 requestTransfer",
  );

  step("계정 가드 2/3: 정상 요청 생성 (이후 상태/감사 가드 검증용 fixture)");
  const nonceBefore = await pub.readContract({ address: VAULT, abi: vaultAbi, functionName: "nonce" });
  const reqFixture = await requestTransferAndReceipt(pub, walletClient(requester), requester, recipient.address, TEST_AMOUNT, VALIDITY_SEC);
  const expectedId = requestIdOf(BigInt(EXPECTED_CHAIN_ID), REGISTRY, VAULT, nonceBefore + 1n);
  checkEqual(reqFixture.requestId, expectedId, "fixture 요청 requestId 재계산 일치");
  ok(`fixture 요청 생성 — tx ${reqFixture.txHash}`);

  step("계정 가드 3/3: 비감사자(deployer)의 acknowledge·veto → NotAuditor revert");
  await expectRevert(
    walletClient(deployer).writeContract({
      address: REGISTRY,
      abi: registryAbi,
      functionName: "acknowledge",
      args: [expectedId],
      account: deployer.address,
    }),
    "NotAuditor",
    "비감사자 acknowledge",
  );
  await expectRevert(
    walletClient(deployer).writeContract({
      address: REGISTRY,
      abi: registryAbi,
      functionName: "veto",
      args: [expectedId],
      account: deployer.address,
    }),
    "NotAuditor",
    "비감사자 veto",
  );

  // -------------------------------------------------------------------------
  step("상태 가드 1/3: ACK 전 execute → NotExecutable revert (감사 기회 우회 불가)");
  await expectRevert(
    walletClient(deployer).writeContract({
      address: VAULT,
      abi: vaultAbi,
      functionName: "execute",
      args: [expectedId],
      account: deployer.address,
    }),
    "NotExecutable",
    "ACK 전 execute",
  );

  step("상태 가드 2/3: 중복 acknowledge → WrongStatus revert");
  const ackHash = await walletClient(auditor).writeContract({
    address: REGISTRY,
    abi: registryAbi,
    functionName: "acknowledge",
    args: [expectedId],
    account: auditor.address,
  });
  const ackReceipt = await pub.waitForTransactionReceipt({ hash: ackHash });
  checkEqual(ackReceipt.status, "success", "최초 acknowledge success");
  await expectRevert(
    walletClient(auditor).writeContract({
      address: REGISTRY,
      abi: registryAbi,
      functionName: "acknowledge",
      args: [expectedId],
      account: auditor.address,
    }),
    "WrongStatus",
    "두 번째 acknowledge",
  );

  step("상태 가드 3/3: ack 후 veto는 허용(감사자 확인 번복) + 거부된 요청은 execute 불가");
  // 컨트랙트 설계: veto는 Pending과 Acknowledged 모두에서 허용된다 (RecordSealRegistry.sol —
  // 감사자는 실행 전에 자신의 확인을 번복할 수 있다). 핵심 불변식은 "거부된 요청은
  // 실행할 수 없다"이므로 veto 성공 후 execute의 NotExecutable revert로 검증한다.
  const vetoAfterAckHash = await walletClient(auditor).writeContract({
    address: REGISTRY,
    abi: registryAbi,
    functionName: "veto",
    args: [expectedId],
    account: auditor.address,
  });
  const vetoAfterAckReceipt = await pub.waitForTransactionReceipt({ hash: vetoAfterAckHash });
  checkEqual(vetoAfterAckReceipt.status, "success", "ack 이후 veto success (컨트랙트 허용 상태)");
  await expectRevert(
    walletClient(deployer).writeContract({
      address: VAULT,
      abi: vaultAbi,
      functionName: "execute",
      args: [expectedId],
      account: deployer.address,
    }),
    "NotExecutable",
    "거부된 요청 execute",
  );

  // -------------------------------------------------------------------------
  step("후처리: fixture 요청의 actionHash 규약 일관성 (E01과 동일 검증 — 가드 요청도 위조 불가)");
  const record = (await pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: "getRequest", args: [expectedId] })) as {
    actionHash: `0x${string}`;
    policyId: `0x${string}`;
    expiresAt: bigint;
  };
  const recomputed = actionHashOf({
    chainId: BigInt(EXPECTED_CHAIN_ID),
    registry: REGISTRY,
    vault: VAULT,
    requester: requester.address,
    recipient: recipient.address,
    amount: TEST_AMOUNT,
    nonce: nonceBefore + 1n,
    policyId: record.policyId,
    expiresAt: record.expiresAt,
  });
  checkEqual(recomputed, record.actionHash, "actionHash 규약 v1 오프체인 재계산 == 온체인 저장값");

  summaryAndExit();
}

await main().catch((err: unknown) => {
  bad("E02 예기치 못한 예외로 중단", err);
  summaryAndExit();
});