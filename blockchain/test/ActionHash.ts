import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { encodeAbiParameters, getAddress, keccak256, parseAbiParameters, parseEther, type Hex } from "viem";
import { network } from "hardhat";

// ---------------------------------------------------------------------------
// 인코딩 규약 (docs/ARCHITECTURE.md «actionHash 규약»과 동일):
//   actionHash = keccak256(abi.encode(ACTION_TYPE, chainId, registry, vault,
//                  requester, recipient, amount, nonce, policyId, expiresAt))
//   requestId  = keccak256(abi.encode(ACTION_TYPE, chainId, registry, vault, nonce))
//   policyId   = keccak256(abi.encode(POLICY_TYPE, reviewDelay, maxValidity))
// Solidity 측 ActionHash.sol과 크로스 언어로 동일 결과여야 한다.
// ---------------------------------------------------------------------------

const ACTION_TYPE: Hex = keccak256(new TextEncoder().encode("RecordSealTransfer:v1"));
const POLICY_TYPE: Hex = keccak256(new TextEncoder().encode("RecordSealACKPolicy:v1"));

const ACTION_HASH_TYPES = parseAbiParameters(
  "bytes32, uint256, address, address, address, address, uint256, uint256, bytes32, uint64",
);
const REQUEST_ID_TYPES = parseAbiParameters("bytes32, uint256, address, address, uint256");

function policyIdOf(reviewDelay: number, maxValidity: number): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, uint64, uint64"), [
      POLICY_TYPE,
      BigInt(reviewDelay),
      BigInt(maxValidity),
    ]),
  );
}

function actionHashOf(args: {
  chainId: bigint | number;
  registry: Hex;
  vault: Hex;
  requester: Hex;
  recipient: Hex;
  amount: bigint;
  nonce: bigint;
  policyId: Hex;
  expiresAt: bigint | number;
}): Hex {
  return keccak256(encodeAbiParameters(ACTION_HASH_TYPES, [
    ACTION_TYPE,
    BigInt(args.chainId),
    args.registry,
    args.vault,
    args.requester,
    args.recipient,
    args.amount,
    args.nonce,
    args.policyId,
    BigInt(args.expiresAt),
  ]));
}

function requestIdOf(chainId: bigint | number, registry: Hex, vault: Hex, nonce: bigint): Hex {
  return keccak256(encodeAbiParameters(REQUEST_ID_TYPES, [
    ACTION_TYPE,
    BigInt(chainId),
    registry,
    vault,
    nonce,
  ]));
}

describe("ActionHash encoding", () => {
  it("matches the cross-language vector constants (Solidity ActionHash.sol과 동일)", () => {
    assert.equal(
      policyIdOf(120, 3600),
      "0x2e1045819177dcfe2ac4114bf9317dac04a68ab485c5718afbe10dbecc366319",
    );

    assert.equal(
      actionHashOf({
        chainId: 31337,
        registry: "0x1111111111111111111111111111111111111111",
        vault: "0x2222222222222222222222222222222222222222",
        requester: "0x3333333333333333333333333333333333333333",
        recipient: "0x4444444444444444444444444444444444444444",
        amount: 1234567890n,
        nonce: 7n,
        policyId: "0x2e1045819177dcfe2ac4114bf9317dac04a68ab485c5718afbe10dbecc366319",
        expiresAt: 1900000000,
      }),
      "0x0527977c7268376aa0eb47b2060007505aa1956de150cd14a71030fb1c931440",
    );

    assert.equal(
      requestIdOf(31337, "0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222", 7n),
      "0x2d1f977211ea99a3b953eac15d9c75194cbb5a9baaf0825b09227d39f49dbe1a",
    );
  });

  it("온체인 기록 actionHash == 오프체인 재계산 (Registry/Vault 왕복)", async () => {
    const { viem } = await network.create();
    const publicClient = await viem.getPublicClient();
    const [deployer, requester, auditor, recipient] = await viem.getWalletClients();

    const registry = await viem.deployContract("RecordSealRegistry", [auditor.account.address, 120n, 3600n]);
    const vault = await viem.deployContract("RecordSealVault", [
      registry.address,
      requester.account.address,
    ]);
    await registry.write.setVault([vault.address]);
    await deployer.sendTransaction({ to: vault.address, value: parseEther("10") });

    const amount = parseEther("1");
    // 요청은 요청자 키로 서명해야 한다 (vault의 requester와 일치)
    await vault.write.requestTransfer([recipient.account.address, amount, 600n], {
      account: requester.account,
    });

    const chainId = await publicClient.getChainId();
    const requestId = requestIdOf(chainId, registry.address, vault.address, 1n);
    const record = await registry.read.getRequest([requestId]);

    assert.equal(getAddress(record.requester), getAddress(requester.account.address));
    assert.equal(getAddress(record.recipient), getAddress(recipient.account.address));
    assert.equal(record.amount, amount);
    assert.equal(record.nonce, 1n);

    const offchain = actionHashOf({
      chainId,
      registry: registry.address,
      vault: vault.address,
      requester: requester.account.address,
      recipient: recipient.account.address,
      amount,
      nonce: 1n,
      policyId: record.policyId,
      expiresAt: record.expiresAt,
    });
    assert.equal(record.actionHash, offchain);
    assert.equal(await registry.read.verifyActionHash([requestId]), true);
    assert.equal(await registry.read.policyId(), policyIdOf(120, 3600));
  });
});