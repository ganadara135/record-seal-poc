// Record Seal actionHash 규약 v1 — 오프체인(viem) 구현
//
// 단일 진실 공급원: blockchain/contracts/libraries/ActionHash.sol
// 규약 문서: docs/ARCHITECTURE.md «actionHash 규약»
//
//   policyId   = keccak256(abi.encode(POLICY_TYPE, reviewDelay, maxValidity))
//   actionHash = keccak256(abi.encode(ACTION_TYPE, chainId, registry, vault,
//                  requester, recipient, amount, nonce, policyId, expiresAt))
//   requestId  = keccak256(abi.encode(ACTION_TYPE, chainId, registry, vault, nonce))
//
// 크로스 언어 테스트 벡터 — Solidity/viem이 동일 결과를 내야 한다
// (고정 벡터: blockchain/test/ActionHash.ts, ActionHash.sol의 CrossLanguageVector 테스트):
//   policyId(120, 3600) =
//     0x2e1045819177dcfe2ac4114bf9317dac04a68ab485c5718afbe10dbecc366319
//   actionHash(chainId=31337, registry=0x1111111111111111111111111111111111111111,
//              vault=0x2222222222222222222222222222222222222222,
//              requester=0x3333333333333333333333333333333333333333,
//              recipient=0x4444444444444444444444444444444444444444,
//              amount=1234567890, nonce=7,
//              policyId=0x2e10...6319, expiresAt=1900000000) =
//     0x0527977c7268376aa0eb47b2060007505aa1956de150cd14a71030fb1c931440
//   requestId(31337, 0x1111...1111, 0x2222...2222, 7) =
//     0x2d1f977211ea99a3b953eac15d9c75194cbb5a9baaf0825b09227d39f49dbe1a

import { encodeAbiParameters, keccak256, parseAbiParameters, type Hex } from "viem";

export const ACTION_TYPE: Hex = keccak256(new TextEncoder().encode("RecordSealTransfer:v1"));
export const POLICY_TYPE: Hex = keccak256(new TextEncoder().encode("RecordSealACKPolicy:v1"));

// abi.encode 필드 순서는 고정이다 — Solidity ActionHash.sol과 동일해야 한다
const ACTION_HASH_TYPES = parseAbiParameters(
  "bytes32, uint256, address, address, address, address, uint256, uint256, bytes32, uint64",
);
const REQUEST_ID_TYPES = parseAbiParameters("bytes32, uint256, address, address, uint256");

export function policyIdOf(reviewDelay: bigint, maxValidity: bigint): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, uint64, uint64"), [
      POLICY_TYPE,
      reviewDelay,
      maxValidity,
    ]),
  );
}

export interface ActionHashArgs {
  chainId: bigint;
  registry: Hex;
  vault: Hex;
  requester: Hex;
  recipient: Hex;
  amount: bigint;
  nonce: bigint;
  policyId: Hex;
  expiresAt: bigint;
}

export function actionHashOf(args: ActionHashArgs): Hex {
  return keccak256(
    encodeAbiParameters(ACTION_HASH_TYPES, [
      ACTION_TYPE,
      args.chainId,
      args.registry,
      args.vault,
      args.requester,
      args.recipient,
      args.amount,
      args.nonce,
      args.policyId,
      args.expiresAt,
    ]),
  );
}

export function requestIdOf(chainId: bigint, registry: Hex, vault: Hex, nonce: bigint): Hex {
  return keccak256(
    encodeAbiParameters(REQUEST_ID_TYPES, [ACTION_TYPE, chainId, registry, vault, nonce]),
  );
}
