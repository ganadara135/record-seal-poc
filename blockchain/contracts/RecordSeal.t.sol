// SPDX-License-Identifier: MIT
pragma solidity ^0.8.39;

import {Test} from "forge-std/Test.sol";
import {RecordSealRegistry} from "./RecordSealRegistry.sol";
import {RecordSealVault} from "./RecordSealVault.sol";
import {ActionHash} from "./libraries/ActionHash.sol";

/// @title RecordSeal — P2 인수 기준 테스트 (계획서 §10 C01~C11)
/// @notice ACK Mode 전 주기: 요청 → 감사 확인 → 검토시간 → 실행/거부/만료.
contract RecordSealTest is Test {
    RecordSealRegistry registry;
    RecordSealVault vault;

    address requester = makeAddr("requester");
    address auditor = makeAddr("auditor");
    address recipient = makeAddr("recipient");
    address outsider = makeAddr("outsider");

    uint64 constant REVIEW_DELAY = 120; // 로컬 정책: ACK 후 최소 검토시간 120초
    uint64 constant MAX_VALIDITY = 3600; // 로컬 정책: 요청 최대 유효기간 1시간
    uint64 constant VALIDITY = 600;

    // expectEmit용 이벤트 사본 (컨트랙트 이벤트와 시그니처 동일)
    event RequestAcknowledged(bytes32 indexed requestId, address indexed vault, address auditor, uint64 ackAt);
    event RequestVetoed(bytes32 indexed requestId, address indexed vault, address auditor);
    event VaultTransferExecuted(
        bytes32 indexed requestId, address indexed vault, address recipient, uint256 amount
    );

    function setUp() public {
        registry = new RecordSealRegistry(auditor, REVIEW_DELAY, MAX_VALIDITY);
        vault = new RecordSealVault(registry, requester);
        registry.setVault(address(vault));
        vm.deal(address(vault), 10 ether);
    }

    // ------------------------------------------------------------------
    // 헬퍼
    // ------------------------------------------------------------------

    function _request() internal returns (bytes32) {
        return _requestTo(recipient, 1 ether, VALIDITY);
    }

    function _requestTo(address to, uint256 amount, uint64 validity) internal returns (bytes32) {
        vm.prank(requester);
        return vault.requestTransfer(to, amount, validity);
    }

    function _ack(bytes32 id) internal {
        vm.prank(auditor);
        registry.acknowledge(id);
    }

    function _reasonOf(bytes32 id) internal view returns (RecordSealRegistry.Reason) {
        (, RecordSealRegistry.Reason reason) = registry.canExecute(id);
        return reason;
    }

    // ------------------------------------------------------------------
    // C01 — 정상 출금: 감사 확인 + 검토시간 경과 후 지정 수취인에게 정확한 금액 한 번 송금
    // ------------------------------------------------------------------

    function test_C01_NormalExecution() public {
        bytes32 id = _request();

        vm.expectEmit(true, true, true, true, address(registry));
        emit RequestAcknowledged(id, address(vault), auditor, uint64(block.timestamp));
        _ack(id);

        // 경계 포함(>=): ts == ackAt + reviewDelay면 실행 가능
        vm.warp(block.timestamp + REVIEW_DELAY);

        vm.expectEmit(true, true, true, true, address(vault));
        emit VaultTransferExecuted(id, address(vault), recipient, 1 ether);
        vm.prank(outsider); // Executor는 누구나 제출 가능
        vault.execute(id);

        assertEq(recipient.balance, 1 ether);
        assertEq(address(vault).balance, 9 ether);
        assertEq(
            uint8(registry.getRequest(id).status), uint8(RecordSealRegistry.Status.Executed)
        );
    }

    // ------------------------------------------------------------------
    // C02 — ACK 없는 요청은 실행 거부
    // ------------------------------------------------------------------

    function test_C02_ExecuteWithoutAck_Reverts() public {
        bytes32 id = _request();
        vm.warp(block.timestamp + MAX_VALIDITY - 1); // 아직 만료 전

        (bool okNoAck,) = registry.canExecute(id);
        assertFalse(okNoAck);
        assertEq(uint8(_reasonOf(id)), uint8(RecordSealRegistry.Reason.NotAcknowledged));

        vm.expectRevert(
            abi.encodeWithSelector(
                RecordSealRegistry.NotExecutable.selector, RecordSealRegistry.Reason.NotAcknowledged
            )
        );
        vault.execute(id);
    }

    // ------------------------------------------------------------------
    // C03 — 대기 중(검토시간 경과 전) 요청은 실행 거부
    // ------------------------------------------------------------------

    function test_C03_ExecuteDuringReviewPeriod_Reverts() public {
        bytes32 id = _request();
        _ack(id);
        vm.warp(block.timestamp + REVIEW_DELAY - 1);

        assertEq(uint8(_reasonOf(id)), uint8(RecordSealRegistry.Reason.ReviewPending));
        vm.expectRevert(
            abi.encodeWithSelector(
                RecordSealRegistry.NotExecutable.selector, RecordSealRegistry.Reason.ReviewPending
            )
        );
        vault.execute(id);
    }

    // ------------------------------------------------------------------
    // C04 — ACK 이전/이후 거부: 거부된 요청은 실행 불가
    // ------------------------------------------------------------------

    function test_C04_VetoBeforeAndAfterAck() public {
        // ACK 이전 거부
        bytes32 a = _request();
        vm.expectEmit(true, true, true, true, address(registry));
        emit RequestVetoed(a, address(vault), auditor);
        vm.prank(auditor);
        registry.veto(a);
        assertEq(uint8(_reasonOf(a)), uint8(RecordSealRegistry.Reason.Vetoed));
        vm.expectRevert(
            abi.encodeWithSelector(RecordSealRegistry.NotExecutable.selector, RecordSealRegistry.Reason.Vetoed)
        );
        vault.execute(a);

        // ACK 이후, 실행 가능 시점 도달 후에도 거부는 유효 (실행 전까지)
        bytes32 b = _request();
        _ack(b);
        vm.warp(block.timestamp + REVIEW_DELAY + 1);
        vm.prank(auditor);
        registry.veto(b);
        vm.expectRevert(
            abi.encodeWithSelector(RecordSealRegistry.NotExecutable.selector, RecordSealRegistry.Reason.Vetoed)
        );
        vault.execute(b);

        // 거부된 요청은 되돌릴 수 없음 (재ACK 불가)
        vm.expectRevert(
            abi.encodeWithSelector(RecordSealRegistry.WrongStatus.selector, RecordSealRegistry.Status.Vetoed)
        );
        vm.prank(auditor);
        registry.acknowledge(b);
    }

    // ------------------------------------------------------------------
    // C05 — 권한 분리: 잘못된 키의 ACK/거부/요청/바인딩 거부
    // ------------------------------------------------------------------

    function test_C05_RoleSeparation() public {
        bytes32 id = _request();

        vm.expectRevert(RecordSealRegistry.NotAuditor.selector);
        vm.prank(outsider);
        registry.acknowledge(id);

        vm.expectRevert(RecordSealRegistry.NotAuditor.selector);
        vm.prank(outsider);
        registry.veto(id);

        vm.expectRevert(RecordSealVault.NotRequester.selector);
        vm.prank(outsider);
        vault.requestTransfer(recipient, 1 ether, VALIDITY);

        vm.expectRevert(RecordSealRegistry.NotDeployer.selector);
        vm.prank(outsider);
        registry.setVault(outsider);

        // 요청자 == 감사자 Vault는 생성 불가
        vm.expectRevert(RecordSealVault.SameAsAuditor.selector);
        new RecordSealVault(registry, auditor);
    }

    // ------------------------------------------------------------------
    // C06 — 잘못된 Vault/권한 없는 소비·기록 거부, 바인딩 1회 고정
    // ------------------------------------------------------------------

    function test_C06_WrongVaultOrUnauthorizedAccess_Reverts() public {
        bytes32 id = _request();

        // 비바인딩 주소의 consume 거부
        vm.expectRevert(RecordSealRegistry.NotBoundVault.selector);
        vm.prank(outsider);
        registry.consume(id);

        // 임의 주소의 recordRequest 거부
        vm.expectRevert(RecordSealRegistry.NotBoundVault.selector);
        vm.prank(outsider);
        registry.recordRequest(requester, recipient, 1 ether, 99, uint64(block.timestamp) + VALIDITY);

        // 바인딩은 1회 확정 — 재설정 불가 (배포자 호출에도)
        vm.expectRevert(RecordSealRegistry.VaultAlreadySet.selector);
        registry.setVault(outsider);
    }

    // ------------------------------------------------------------------
    // C07 — 미등록·중복·만료 요청은 출금 불가
    // ------------------------------------------------------------------

    function test_C07_UnregisteredDuplicateExpired() public {
        // 미등록 requestId
        vm.expectRevert(RecordSealRegistry.RequestNotFound.selector);
        vault.execute(keccak256("not-a-request"));

        // 정상 실행 후 중복 실행 불가
        bytes32 id = _request();
        _ack(id);
        vm.warp(block.timestamp + REVIEW_DELAY + 1);
        vault.execute(id);
        vm.expectRevert(
            abi.encodeWithSelector(RecordSealRegistry.NotExecutable.selector, RecordSealRegistry.Reason.Executed)
        );
        vault.execute(id);

        // 만료된 요청은 실행 불가 (Acknowledged 후 만료)
        bytes32 id2 = _request();
        _ack(id2);
        vm.warp(block.timestamp + VALIDITY + 1);
        vm.expectRevert(
            abi.encodeWithSelector(RecordSealRegistry.NotExecutable.selector, RecordSealRegistry.Reason.Expired)
        );
        vault.execute(id2);

        // 만료 후 ACK도 불가
        bytes32 id3 = _request();
        vm.warp(block.timestamp + VALIDITY);
        vm.expectRevert(RecordSealRegistry.AlreadyExpired.selector);
        vm.prank(auditor);
        registry.acknowledge(id3);
    }

    // ------------------------------------------------------------------
    // C08 — 경계 시간: executableAt(>=)와 expiresAt(>=) 경계, 유효기간 입력 경계
    // ------------------------------------------------------------------

    function test_C08_ExecutableBoundary() public {
        bytes32 id = _request();
        uint64 ackedAt = uint64(block.timestamp);
        _ack(id);
        vm.warp(ackedAt + REVIEW_DELAY - 1);
        (bool ok1,) = registry.canExecute(id);
        assertFalse(ok1); // 경계 1초 전: 불가
        vm.warp(ackedAt + REVIEW_DELAY);
        (bool ok2,) = registry.canExecute(id);
        assertTrue(ok2); // ts == ackAt + reviewDelay: 가능 (>= 비교)
    }

    function test_C08_ExpiryBoundary() public {
        uint64 createdAt = uint64(block.timestamp);
        bytes32 id = _request();
        _ack(id); // createdAt 시점 ACK: createdAt + reviewDelay < expiresAt 확인됨
        uint64 expires = createdAt + VALIDITY;

        vm.warp(expires - 1);
        (bool ok1,) = registry.canExecute(id);
        assertTrue(ok1); // 만료 1초 전: 가능

        vm.warp(expires);
        (bool ok2,) = registry.canExecute(id);
        assertFalse(ok2); // ts == expiresAt: 만료 (>= 비교)
        assertEq(uint8(_reasonOf(id)), uint8(RecordSealRegistry.Reason.Expired));
    }

    function test_C08_ValidityInputBoundaries() public {
        // validity == reviewDelay: 거부 (최소 검토시간 '초과' 요구 — 엄격)
        vm.expectRevert(RecordSealVault.InvalidValidity.selector);
        vm.prank(requester);
        vault.requestTransfer(recipient, 1 ether, REVIEW_DELAY);

        // validity == reviewDelay + 1: 허용
        vm.prank(requester);
        vault.requestTransfer(recipient, 1 ether, REVIEW_DELAY + 1);

        // validity > maxValidity: 거부
        vm.expectRevert(RecordSealVault.InvalidValidity.selector);
        vm.prank(requester);
        vault.requestTransfer(recipient, 1 ether, uint64(MAX_VALIDITY) + 1);

        // 0 금액/0 주소 거부
        vm.expectRevert(RecordSealVault.InvalidAmount.selector);
        vm.prank(requester);
        vault.requestTransfer(recipient, 0, VALIDITY);
        vm.expectRevert(RecordSealVault.InvalidRecipient.selector);
        vm.prank(requester);
        vault.requestTransfer(address(0), 1 ether, VALIDITY);
    }

    function test_C08_AckTooLate_Reverts() public {
        // 남는 검토시간이 reviewDelay 미만인 시점에는 ACK 불가
        bytes32 id = _request();
        vm.warp(block.timestamp + VALIDITY - REVIEW_DELAY); // expiresAt - reviewDelay
        vm.expectRevert(RecordSealRegistry.AckTooLate.selector);
        vm.prank(auditor);
        registry.acknowledge(id);
    }

    // ------------------------------------------------------------------
    // C09 — 실패 수신자/잔고 부족: 전송 실패 시 실행 상태 보존(revert)
    // ------------------------------------------------------------------

    function test_C09_FailingRecipientAndInsufficientBalance() public {
        RevertingRecipient bad = new RevertingRecipient();
        bytes32 id = _requestTo(address(bad), 1 ether, VALIDITY);
        _ack(id);
        vm.warp(block.timestamp + REVIEW_DELAY + 1);

        vm.expectRevert(
            abi.encodeWithSelector(RecordSealVault.TransferFailed.selector, address(bad), 1 ether)
        );
        vault.execute(id);

        // 전송 실패는 전체 revert — 소비(Executed)도Rollback, 상태/잔고 불변
        assertEq(
            uint8(registry.getRequest(id).status), uint8(RecordSealRegistry.Status.Acknowledged)
        );
        assertEq(address(vault).balance, 10 ether);

        // 잔고 부족: 명확한 에러와 함께 revert, 상태 불변
        bytes32 id2 = _requestTo(recipient, 20 ether, VALIDITY);
        _ack(id2);
        vm.warp(block.timestamp + REVIEW_DELAY + 1);
        vm.expectRevert(
            abi.encodeWithSelector(RecordSealVault.InsufficientBalance.selector, 10 ether, 20 ether)
        );
        vault.execute(id2);
        assertEq(
            uint8(registry.getRequest(id2).status), uint8(RecordSealRegistry.Status.Acknowledged)
        );
    }

    // ------------------------------------------------------------------
    // C10 — 수취인/금액·nonce 해시 검증: 저장된 정확한 행위만 수행
    // ------------------------------------------------------------------

    function test_C10_ActionHashIntegrity() public {
        bytes32 id = _request();

        // 저장 필드로 재계산한 actionHash 일치
        assertTrue(registry.verifyActionHash(id));

        RecordSealRegistry.Request memory r = registry.getRequest(id);
        assertEq(r.requester, requester);
        assertEq(r.recipient, recipient);
        assertEq(r.amount, 1 ether);
        assertEq(r.nonce, 1);
        assertEq(r.vault, address(vault));

        // requestId 파생 일치 (체인·Registry·Vault·nonce)
        bytes32 expectedId = ActionHash.requestId(block.chainid, address(registry), address(vault), 1);
        assertEq(id, expectedId);

        // 정책 ID는 검토시간/최대 유효기간에서 결정
        assertEq(registry.policyId(), ActionHash.policyId(REVIEW_DELAY, MAX_VALIDITY));
        assertEq(r.policyId, registry.policyId());
    }

    /// @notice 크로스 언어 벡터 — test/ActionHash.ts(viem encodeAbiParameters)와 동일 상수.
    ///         온체인(Solidity abi.encode)과 오프체인(viem) 인코딩이 일치함을 보장한다.
    function test_ActionHash_CrossLanguageVector() public pure {
        assertEq(ActionHash.policyId(120, 3600), 0x2e1045819177dcfe2ac4114bf9317dac04a68ab485c5718afbe10dbecc366319);

        bytes32 ah = ActionHash.actionHash(
            31337,
            0x1111111111111111111111111111111111111111,
            0x2222222222222222222222222222222222222222,
            0x3333333333333333333333333333333333333333,
            0x4444444444444444444444444444444444444444,
            1234567890,
            7,
            0x2e1045819177dcfe2ac4114bf9317dac04a68ab485c5718afbe10dbecc366319,
            1900000000
        );
        assertEq(ah, 0x0527977c7268376aa0eb47b2060007505aa1956de150cd14a71030fb1c931440);

        bytes32 rid = ActionHash.requestId(
            31337, 0x1111111111111111111111111111111111111111, 0x2222222222222222222222222222222222222222, 7
        );
        assertEq(rid, 0x2d1f977211ea99a3b953eac15d9c75194cbb5a9baaf0825b09227d39f49dbe1a);
    }

    // ------------------------------------------------------------------
    // C11 — 재진입 및 동시 요청 불변 조건
    // ------------------------------------------------------------------

    function test_C11_ReentrancyAttack() public {
        ReentrancyAttack attacker = new ReentrancyAttack(vault);
        bytes32 id = _requestTo(address(attacker), 1 ether, VALIDITY);
        attacker.attack(id);
        _ack(id);
        vm.warp(block.timestamp + REVIEW_DELAY + 1);

        vault.execute(id); // receive()에서 재진입 시도 → inner execute는 guard/consume에 의해 revert, 캡처됨

        assertEq(attacker.reentryAttempts(), 1); // 재진입 시도가 발생했음에도
        assertEq(address(attacker).balance, 1 ether); // 정확히 한 번만 수신됨
        assertEq(address(vault).balance, 9 ether);
        assertEq(
            uint8(registry.getRequest(id).status), uint8(RecordSealRegistry.Status.Executed)
        );

        // 동일 요청 재소비 불가
        vm.expectRevert(
            abi.encodeWithSelector(RecordSealRegistry.NotExecutable.selector, RecordSealRegistry.Reason.Executed)
        );
        vault.execute(id);
    }

    function test_C11_MultiplePendingRequests() public {
        address r1 = makeAddr("r1");
        address r2 = makeAddr("r2");
        address r3 = makeAddr("r3");

        // 동시 대기에 가까운 3건의 요청 — nonce 순차 증가
        bytes32 id1 = _requestTo(r1, 1 ether, VALIDITY);
        bytes32 id2 = _requestTo(r2, 2 ether, VALIDITY);
        bytes32 id3 = _requestTo(r3, 3 ether, VALIDITY);
        assertEq(vault.nonce(), 3);
        assertEq(registry.getRequest(id1).nonce, 1);
        assertEq(registry.getRequest(id2).nonce, 2);
        assertEq(registry.getRequest(id3).nonce, 3);

        _ack(id1);
        _ack(id2);
        _ack(id3);
        vm.warp(block.timestamp + REVIEW_DELAY + 1);

        // 실행 순서는 무관 — 각 요청은 저장된 수취인/금액으로 정확히 한 번
        vault.execute(id3);
        vault.execute(id1);
        vault.execute(id2);
        assertEq(r1.balance, 1 ether);
        assertEq(r2.balance, 2 ether);
        assertEq(r3.balance, 3 ether);
        assertEq(address(vault).balance, 4 ether);
    }

    // ------------------------------------------------------------------
    // P3 보강 1 — 원자성 입증: 실패한 execute가 요청을 소비하지 않음을 증명
    // (C09의 잔고 부족 revert와 연결 — 충전 후 동일 요청이 성공해야 한다)
    // ------------------------------------------------------------------

    function test_P3_Atomicity_InsufficientBalanceDoesNotConsume() public {
        // Vault 잔고(10 ether)를 초과하는 금액으로 요청
        bytes32 id = _requestTo(recipient, 20 ether, VALIDITY);
        _ack(id);
        vm.warp(block.timestamp + REVIEW_DELAY + 1);

        // 잔고 부족 → InsufficientBalance로 revert. 실패는 요청을 소비하지 않는다.
        vm.expectRevert(
            abi.encodeWithSelector(RecordSealVault.InsufficientBalance.selector, 10 ether, 20 ether)
        );
        vault.execute(id);

        // revert 후에도 상태는 Acknowledged 유지 (C09와 동일 불변식)
        assertEq(
            uint8(registry.getRequest(id).status), uint8(RecordSealRegistry.Status.Acknowledged)
        );

        // Vault 잔고를 25 ether로 충전 → 동일 요청이 정상 실행 성공
        vm.deal(address(vault), 25 ether);
        vault.execute(id);

        // 저장된 금액(20 ether)이 정확히 한 번 전송됨 — 실패 후 재시도분 없음
        assertEq(recipient.balance, 20 ether);
        assertEq(address(vault).balance, 5 ether);
        assertEq(
            uint8(registry.getRequest(id).status), uint8(RecordSealRegistry.Status.Executed)
        );

        // 이미 소비된 요청의 재실행은 불가 (중복 실행 방지)
        vm.expectRevert(
            abi.encodeWithSelector(RecordSealRegistry.NotExecutable.selector, RecordSealRegistry.Reason.Executed)
        );
        vault.execute(id);
    }

    // ------------------------------------------------------------------
    // P3 보강 2 — 불변성 입증: 실행(Executed) 이후에도 행위 필드와 actionHash 불변
    // ------------------------------------------------------------------

    function test_P3_RecordImmutableAfterExecution() public {
        bytes32 id = _request(); // requester → recipient, 1 ether

        // 실행 전 스냅샷 (Pending 상태)
        RecordSealRegistry.Request memory beforeExec = registry.getRequest(id);
        assertTrue(registry.verifyActionHash(id));

        _ack(id);
        vm.warp(block.timestamp + REVIEW_DELAY);
        uint256 recipientBefore = recipient.balance;
        vault.execute(id);

        // (a) 행위 필드는 실행 전과 동일 — 달라지는 것은 status 전이뿐
        RecordSealRegistry.Request memory afterExec = registry.getRequest(id);
        assertEq(afterExec.vault, beforeExec.vault);
        assertEq(afterExec.requester, beforeExec.requester);
        assertEq(afterExec.recipient, beforeExec.recipient);
        assertEq(afterExec.amount, beforeExec.amount);
        assertEq(afterExec.nonce, beforeExec.nonce);
        assertEq(afterExec.policyId, beforeExec.policyId);
        assertEq(afterExec.expiresAt, beforeExec.expiresAt);
        assertEq(afterExec.createdAt, beforeExec.createdAt);
        assertEq(afterExec.actionHash, beforeExec.actionHash);
        assertEq(uint8(afterExec.status), uint8(RecordSealRegistry.Status.Executed));

        // (b) verifyActionHash 여전히 true
        assertTrue(registry.verifyActionHash(id));

        // (c) 수취인은 저장된 금액을 정확히 받음 (잔고 delta 검증)
        assertEq(recipient.balance - recipientBefore, 1 ether);
        assertEq(address(vault).balance, 9 ether);

        // (d) 오프체인 규약(Solidity ActionHash 라이브러리)으로 재계산한 actionHash == 저장본
        bytes32 recomputed = ActionHash.actionHash(
            block.chainid,
            address(registry),
            address(vault),
            afterExec.requester,
            afterExec.recipient,
            afterExec.amount,
            afterExec.nonce,
            afterExec.policyId,
            afterExec.expiresAt
        );
        assertEq(recomputed, afterExec.actionHash);
    }

    // ------------------------------------------------------------------
    // 예치 경로 (기본)
    // ------------------------------------------------------------------

    function test_Deposit() public {
        vm.deal(address(this), 5 ether);
        vault.deposit{value: 2 ether}();
        (bool ok,) = address(vault).call{value: 1 ether}(""); // receive() 경로
        assertTrue(ok); // receive()
        assertEq(address(vault).balance, 13 ether);
    }
}

/// @notice 수취인이 ETH 수신을 거부하는 케이스 (C09)
contract RevertingRecipient {
    receive() external payable {
        revert("RecordSeal: no");
    }
}

/// @notice execute 중 재진입을 시도하는 공격 컨트랙트 (C11)
contract ReentrancyAttack {
    RecordSealVault public immutable vault;
    bytes32 private requestId;
    uint256 public reentryAttempts;

    constructor(RecordSealVault v) {
        vault = v;
    }

    function attack(bytes32 id) external {
        requestId = id;
    }

    receive() external payable {
        reentryAttempts++;
        // 재진입 시도: nonReentrant 가드 + consume의 상태 선갱신으로 실패 → 캡처되고 통과
        try vault.execute(requestId) {} catch {}
    }
}