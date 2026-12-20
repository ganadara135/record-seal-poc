// SPDX-License-Identifier: MIT
pragma solidity ^0.8.39;

import {RecordSealRegistry} from "./RecordSealRegistry.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title RecordSealVault — 테스트 ETH 예치와 감사 확인 후 전송 실행
/// @notice 계획서 §3.3: 외부로 ETH를 내보내는 경로는 유효한 요청을 소비하는 execute 하나뿐이다.
/// @dev 요청자/감사자 주소는 배포 시 고정. 관리자 우회 출금, delegatecall, 임의 호출, 업그레이드 경로 없음.
///      재진입 방지(OZ ReentrancyGuard) + consume의 상태 우선 갱신으로 중복 실행(이중 지출)을 차단한다.
contract RecordSealVault is ReentrancyGuard {
    RecordSealRegistry public immutable registry;
    /// @notice 출금 요청 권한 보유 주소 (요청용 키)
    address public immutable requester;
    /// @notice Vault 단위 증가 nonce
    uint256 public nonce;

    // ------------------------------------------------------------------
    // 이벤트
    // ------------------------------------------------------------------

    event VaultTransferExecuted(
        bytes32 indexed requestId, address indexed vault, address recipient, uint256 amount
    );

    // ------------------------------------------------------------------
    // 에러
    // ------------------------------------------------------------------

    error ZeroAddress();
    error SameAsAuditor();
    error NotRequester();
    error InvalidRecipient();
    error InvalidAmount();
    error InvalidValidity();
    error InsufficientBalance(uint256 available, uint256 needed);
    error TransferFailed(address recipient, uint256 amount);

    // ------------------------------------------------------------------
    // 생성
    // ------------------------------------------------------------------

    constructor(RecordSealRegistry registry_, address requester_) {
        if (address(registry_) == address(0)) revert ZeroAddress();
        if (requester_ == address(0)) revert ZeroAddress();
        // 요청자와 감사자는 서로 달라야 함 (계획서 §3.1 권한 분리)
        if (registry_.auditor() == requester_) revert SameAsAuditor();
        registry = registry_;
        requester = requester_;
    }

    // ------------------------------------------------------------------
    // 예치 — receive()/deposit() 모두 허용 (테스트 ETH)
    // ------------------------------------------------------------------

    receive() external payable {}

    function deposit() external payable {}

    // ------------------------------------------------------------------
    // 요청 — 요청자 전용. Registry에 기록 위임, requestId 반환
    // ------------------------------------------------------------------

    /// @param recipient 변경 불가능한 수취인
    /// @param amount wei 단위, 0 불가
    /// @param validity 유효기간(초) — reviewDelay < validity <= maxValidity
    function requestTransfer(address recipient, uint256 amount, uint64 validity)
        external
        returns (bytes32 requestId)
    {
        if (msg.sender != requester) revert NotRequester();
        if (recipient == address(0)) revert InvalidRecipient();
        if (amount == 0) revert InvalidAmount();
        // 만료 여유: 최소 검토시간보다 엄격하게 길어야 ACK 후 검토시간이 남음 (계획서 §3.2)
        if (validity <= registry.reviewDelay() || validity > registry.maxValidity()) revert InvalidValidity();
        uint256 n = ++nonce;
        requestId = registry.recordRequest(requester, recipient, amount, n, uint64(block.timestamp) + validity);
    }

    // ------------------------------------------------------------------
    // 실행 — 누구나 제출 가능(Executor 역할). 조건 검사·소비·전송은 원자적.
    // ------------------------------------------------------------------

    /// @dev consume이 상태(Executed)를 선갱신했다가 전송한다. 전송 실패 시 전체 revert —
    ///      상태와 전송 내역의 불일치는 발생하지 않는다. 재진입 시 두 번째 consume이 revert한다.
    function execute(bytes32 requestId) external nonReentrant {
        (address recipient, uint256 amount) = registry.consume(requestId);
        uint256 bal = address(this).balance;
        if (bal < amount) revert InsufficientBalance(bal, amount);
        (bool ok,) = recipient.call{value: amount}("");
        if (!ok) revert TransferFailed(recipient, amount);
        emit VaultTransferExecuted(requestId, address(this), recipient, amount);
    }
}