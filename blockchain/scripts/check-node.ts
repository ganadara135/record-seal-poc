// P1 스모크 스크립트 — viem으로 로컬 Hardhat RPC 노드에 연결해 기본 상태를 확인한다.
//
// 실행 (컨테이너 내부, hardhat 서비스에서):
//   docker compose -f compose.yaml -f compose.dev.yaml exec hardhat node scripts/check-node.ts
// 환경 변수:
//   RPC_URL  기본값 http://127.0.0.1:8545
//
// 컨트랙트 수준 검증은 `hardhat test`(samples)가 담당하고, 이 스크립트는 RPC 서버 자체의
// 상태(chain ID, 블록 번호, 계정 노출)를 확인한다.

import { createPublicClient, formatEther, http, type Hex } from "viem";

const rpcUrl = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const EXPECTED_CHAIN_ID = 31337n; // 로컬 Hardhat 체인 ID (고정)

const client = createPublicClient({ transport: http(rpcUrl) });

const chainId = await client.getChainId();
const blockNumber = await client.getBlockNumber();

// eth_accounts는 viem의 typed request API에 포함되지 않아 원시 JSON-RPC로 호출한다.
const res = await fetch(rpcUrl, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_accounts", params: [] }),
});
const { result: accounts } = (await res.json()) as { result: Hex[] };

const first = accounts[0];
const firstBalance = first ? await client.getBalance({ address: first }) : null;

console.log(`RPC         : ${rpcUrl}`);
console.log(`chainId     : ${chainId} (기대값 ${EXPECTED_CHAIN_ID})`);
console.log(`blockNumber : ${blockNumber}`);
console.log(`accounts    : ${accounts.length}개`);
if (first && firstBalance !== null) {
  console.log(`account[0]   : ${first} (${formatEther(firstBalance)} ETH)`);
}

// viem의 getChainId()는 직렬화 기본값으로 number를 반환한다 — bigint와 비교하려면 변환한다.
if (BigInt(chainId) !== EXPECTED_CHAIN_ID) {
  console.error("FAIL: chain ID 불일치 — 기대한 로컬 Hardhat 네트워크가 아니다.");
  console.error("        테스트용 Hardhat 계정을 다른 네트워크에서 사용하면 안 된다.");
  process.exit(1);
}

console.log("OK: 로컬 RPC 노드 정상");
