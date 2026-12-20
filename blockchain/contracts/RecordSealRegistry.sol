// SPDX-License-Identifier: MIT
pragma solidity ^0.8.39;

import {ActionHash} from "./libraries/ActionHash.sol";

/// @title RecordSealRegistry — 보호 대상 행위의 요청 기록과 감사 상태 전이
/// @notice 계획서 §3~4: ACK Mode. 상태 전이는 Pending → Acknowledged → Executed/Vetoed.
///         Expired는 시간 기반 파생 상태(저장하지 않음).
/// @dev v0.1은 배포 시 확정된 단일 Vault만 Binding 된다. setVault는 1회, 배포자만 호출 가능.
///      감사자(auditor)는 요청자(requester)와 달라야 하며 이 제약은 Vault 생성 시 검증한다.
contract RecordSealRegistry {
    // ------------------------------------------------------------------
    // 상태/사유
    // ------------------------------------------------------------------

    enum Status {
        Pending, // 생성만 된 상태
        Acknowledged, // 감사 확인 완료 — 검토시간 카운트 시작
        Vetoed, // 감사 거부 — 실행 영구 불가
        Executed // 소비됨 — execute 경로로만 도달
    }

    /// @notice canExecute 실패 사유 (None이면 실행 가능)
    enum Reason {
        None,
        NotFound, // 기록 없음 (미등록)
        NotAcknowledged, // ACK 없음
        ReviewPending, // ackAt + reviewDelay 경과 전
        Expired, // expiresAt 도달 (ts >= expiresAt)
        Vetoed,
        Executed
    }

    struct Request {
        address vault;
        address requester;
        address recipient; // 변경 불가
        uint256 amount; // wei, 변경 불가
        uint256 nonce; // Vault 단위 증가
        bytes32 actionHash; // 행위 내용 도메인 해시
        bytes32 policyId;
        uint64 createdAt;
        uint64 ackAt; // 미확인 0
        uint64 expiresAt; // 생성 시 고정
        Status status;
    }

    // ------------------------------------------------------------------
    // 불변 설정
    // ------------------------------------------------------------------

    address public immutable deployer;
    address public auditor;
    uint64 public immutable reviewDelay; // ACK 후 최소 검토시간(초)
    uint64 public immutable maxValidity; // 요청 최대 유효기간(초)
    bytes32 public immutable policyId;

    /// @dev 1회 확정 이후 변경 불가 (Vault↔Registry 연결)
    address public vault;
    bool private vaultSet;

    mapping(bytes32 requestId => Request) private requests;

    // ------------------------------------------------------------------
    // 이벤트 — requestId·vault를 indexed로 사용해 인덱스 재구성 가능 (계획서 §4.2)
    // ------------------------------------------------------------------

    event VaultBound(address indexed vault);
    event RequestCreated(
        bytes32 indexed requestId,
        address indexed vault,
        address requester,
        address recipient,
        uint256 amount,
        uint256 nonce,
        uint64 expiresAt,
        bytes32 actionHash
    );
    event RequestAcknowledged(bytes32 indexed requestId, address indexed vault, address auditor, uint64 ackAt);
    event RequestVetoed(bytes32 indexed requestId, address indexed vault, address auditor);
    event RequestConsumed(bytes32 indexed requestId, address indexed vault);

    // ------------------------------------------------------------------
    // 에러
    // ------------------------------------------------------------------

    error ZeroAddress();
    error InvalidPolicy();
    error NotDeployer();
    error VaultAlreadySet();
    error NotBoundVault();
    error VaultNotBound();
    error RequestNotFound();
    error DuplicateRequest();
    error InvalidRecipient();
    error InvalidAmount();
    error InvalidExpiry();
    error NotAuditor();
    error WrongStatus(Status actual);
    error AckTooLate(); // ack 시점에 남는 검토 시간이 없음 (ackAt + reviewDelay >= expiresAt)
    error AlreadyExpired();
    error NotExecutable(Reason reason);

    // ------------------------------------------------------------------
    // 생성/바인딩
    // ------------------------------------------------------------------

    constructor(address auditor_, uint64 reviewDelay_, uint64 maxValidity_) {
        if (auditor_ == address(0)) revert ZeroAddress();
        // 유효기간은 최소 검토시간보다 커야 함 (계획서 §3.2: 검토시간 초과 유효기간 요구)
        if (reviewDelay_ == 0 || maxValidity_ <= reviewDelay_) revert InvalidPolicy();
        deployer = msg.sender;
        auditor = auditor_;
        reviewDelay = reviewDelay_;
        maxValidity = maxValidity_;
        policyId = ActionHash.policyId(reviewDelay_, maxValidity_);
    }

    /// @notice Vault 바인딩 — 배포자만, 단 1회. 이후 변경 불가.
    function setVault(address vault_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (vaultSet) revert VaultAlreadySet();
        if (vault_ == address(0)) revert ZeroAddress();
        vault = vault_;
        vaultSet = true;
        emit VaultBound(vault_);
    }

    // ------------------------------------------------------------------
    // 요청 기록 — 바인딩된 Vault만 호출 (Vault.requestTransfer에서 위임)
    // ------------------------------------------------------------------

    /// @param requester 요청 권한 보유 주소 (Vault가 검증한 값)
    /// @param nonce Vault 단위 증가 값
    /// @param expiresAt 생성 시 고정되는 만료 시점 (block.timestamp 기준)
    /// @return requestId 체인·Registry·Vault·nonce로 파생된 식별자
    function recordRequest(
        address requester,
        address recipient,
        uint256 amount,
        uint256 nonce,
        uint64 expiresAt
    ) external returns (bytes32 requestId) {
        if (!vaultSet) revert VaultNotBound();
        if (msg.sender != vault) revert NotBoundVault();
        if (requester == address(0)) revert ZeroAddress();
        if (recipient == address(0)) revert InvalidRecipient();
        if (amount == 0) revert InvalidAmount();

        // 만료 경계: expiresAt는 생성now + reviewDelay보다 커야 함(엄격), maxValidity 이내
        uint256 nowTs = block.timestamp;
        if (expiresAt <= nowTs + reviewDelay || expiresAt > nowTs + maxValidity) revert InvalidExpiry();

        requestId = ActionHash.requestId(block.chainid, address(this), vault, nonce);
        if (requests[requestId].createdAt != 0) revert DuplicateRequest();

        bytes32 ah = ActionHash.actionHash(
            block.chainid, address(this), vault, requester, recipient, amount, nonce, policyId, expiresAt
        );

        requests[requestId] = Request({
            vault: vault,
            requester: requester,
            recipient: recipient,
            amount: amount,
            nonce: nonce,
            actionHash: ah,
            policyId: policyId,
            createdAt: uint64(nowTs),
            ackAt: 0,
            expiresAt: expiresAt,
            status: Status.Pending
        });

        emit RequestCreated(requestId, vault, requester, recipient, amount, nonce, expiresAt, ah);
    }

    // ------------------------------------------------------------------
    // 조회
    // ------------------------------------------------------------------

    function getRequest(bytes32 requestId) external view returns (Request memory) {
        Request memory r = requests[requestId];
        if (r.createdAt == 0) revert RequestNotFound();
        return r;
    }

    /// @notice 저장 필드로부터 actionHash를 재계산해 일치 여부 반환 (C10: 저장된 정확한 행위만 실행)
    function verifyActionHash(bytes32 requestId) external view returns (bool) {
        Request memory r = requests[requestId];
        if (r.createdAt == 0) revert RequestNotFound();
        bytes32 recomputed = ActionHash.actionHash(
            block.chainid,
            address(this),
            r.vault,
            r.requester,
            r.recipient,
            r.amount,
            r.nonce,
            r.policyId,
            r.expiresAt
        );
        return recomputed == r.actionHash;
    }

    /// @notice 실행 가능 여부 + 사유. 경계: ts >= ackAt + reviewDelay 이면 검토 경과,
    ///         ts >= expiresAt 이면 만료 (>= 비교, 계획서 §3.2).
    function canExecute(bytes32 requestId) public view returns (bool, Reason) {
        Request storage r = requests[requestId];
        if (r.createdAt == 0) return (false, Reason.NotFound);
        if (r.status == Status.Executed) return (false, Reason.Executed);
        if (r.status == Status.Vetoed) return (false, Reason.Vetoed);
        if (r.status == Status.Pending) return (false, Reason.NotAcknowledged);
        // Acknowledged
        if (block.timestamp < uint256(r.ackAt) + reviewDelay) return (false, Reason.ReviewPending);
        if (block.timestamp >= r.expiresAt) return (false, Reason.Expired);
        return (true, Reason.None);
    }

    // ------------------------------------------------------------------
    // 감사 동작 — auditor 전용 키
    // ------------------------------------------------------------------

    /// @notice 감사 확인 — 검토시간(ackAt) 고정. Pending에서만 가능, 만료 직전 확인 불가.
    function acknowledge(bytes32 requestId) external {
        if (msg.sender != auditor) revert NotAuditor();
        Request storage r = requests[requestId];
        if (r.createdAt == 0) revert RequestNotFound();
        if (r.status != Status.Pending) revert WrongStatus(r.status);
        if (block.timestamp >= r.expiresAt) revert AlreadyExpired();
        // 남는 검토시간 확인: ackAt + reviewDelay < expiresAt (계획서 §3.2)
        if (uint256(block.timestamp) + reviewDelay >= r.expiresAt) revert AckTooLate();
        r.ackAt = uint64(block.timestamp);
        r.status = Status.Acknowledged;
        emit RequestAcknowledged(requestId, r.vault, auditor, r.ackAt);
    }

    /// @notice 거부 — ACK 이전/이후 모두, 실행 전까지 가능. 거부 후 실행 영구 불가.
    function veto(bytes32 requestId) external {
        if (msg.sender != auditor) revert NotAuditor();
        Request storage r = requests[requestId];
        if (r.createdAt == 0) revert RequestNotFound();
        if (r.status != Status.Pending && r.status != Status.Acknowledged) revert WrongStatus(r.status);
        r.status = Status.Vetoed;
        emit RequestVetoed(requestId, r.vault, auditor);
    }

    // ------------------------------------------------------------------
    // 소비 — 해당 Vault 전용. execute 경로에서만 호출된다.
    // ------------------------------------------------------------------

    /// @dev 상태 갱신(Executed) 후 Vault가 전송한다. 전송 실패 시 전체 revert —
    ///      상태와 전송 내역 불일치는 발생하지 않는다 (계획서 §3.3).
    /// @return recipient 저장된 수취인 (실행 인자로 바꿀 수 없음)
    /// @return amount 저장된 금액
    function consume(bytes32 requestId) external returns (address recipient, uint256 amount) {
        Request storage r = requests[requestId];
        if (r.createdAt == 0) revert RequestNotFound();
        if (msg.sender != r.vault) revert NotBoundVault();
        (bool ok, Reason reason) = canExecute(requestId);
        if (!ok) revert NotExecutable(reason);
        r.status = Status.Executed;
        emit RequestConsumed(requestId, r.vault);
        return (r.recipient, r.amount);
    }
}