// SPDX-License-Identifier: MIT
pragma solidity ^0.8.39;

/// @title ActionHash — Record Seal 행위 해시/요청 식별자 인코딩 규약
/// @notice registry, vault, nonce, 정책, 금액, 수취인, 체인 ID를 모두 포함하는 정규화 해시.
///         인코딩: keccak256(abi.encode(도메인태그, chainId, registry, vault, ...)) — 순서 고정.
///         오프체인(viem encodeAbiParameters)과 동일 결과여야 하며,
///         test/ActionHash.ts의 크로스 언어 벡터 테스트로 검증한다.
library ActionHash {
    /// @notice 행위 타입/버전 태그 — keccak256("RecordSealTransfer:v1"), 인코딩에 고정 포함
    bytes32 internal constant ACTION_TYPE = keccak256("RecordSealTransfer:v1");

    /// @notice 감사 정책 타입 태그
    bytes32 internal constant POLICY_TYPE = keccak256("RecordSealACKPolicy:v1");

    /// @notice 행위 해시 — 실행 시점에도 동일한 값이어야 함 (수취인·금액·nonce·정책·만료 포함)
    function actionHash(
        uint256 chainId,
        address registry,
        address vault,
        address requester,
        address recipient,
        uint256 amount,
        uint256 nonce,
        bytes32 policyId_,
        uint64 expiresAt
    ) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                ACTION_TYPE,
                chainId,
                registry,
                vault,
                requester,
                recipient,
                amount,
                nonce,
                policyId_,
                expiresAt
            )
        );
    }

    /// @notice 요청 식별자 — 체인·Registry·Vault·nonce로 구분 (정책/금액 무관, 중복 기록 방지용)
    function requestId(uint256 chainId, address registry, address vault, uint256 nonce)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(ACTION_TYPE, chainId, registry, vault, nonce));
    }

    /// @notice 적용 정책 식별자 — 검토시간/최대 유효기간으로 결정
    function policyId(uint64 reviewDelay, uint64 maxValidity) internal pure returns (bytes32) {
        return keccak256(abi.encode(POLICY_TYPE, reviewDelay, maxValidity));
    }
}