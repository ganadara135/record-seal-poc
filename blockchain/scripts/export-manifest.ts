// P3 — 로컬 배포 매니페스트 생성 스크립트
//
// Hardhat Ignition 배포 산출물을 읽어 저장소 루트의 deployments/local.json을 생성한다.
// 매니페스트는 오프체인 구성요소(SDK/모니터/API 등)가 로컬 배포를 참조하기 위한
// 복구 가능한 인덱스다 — 온체인 상태가 진실 공급원이다.
//
// 실행 (컨테이너 내부, hardhat 서비스에서):
//   npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network localhost
//   node scripts/export-manifest.ts             # 기본 chain 31337
//   node scripts/export-manifest.ts 11155111    # 인자로 chain ID 지정
// 환경 변수: RS_CHAIN_ID (인자가 우선), RS_MANIFEST_OUT (출력 경로 — P7 부트 스크립트/로컬 검증용)
//
// 입력:  blockchain/ignition/deployments/chain-<chainId>/deployed_addresses.json
//        주의: HH3 Ignition 산출물은 상주 HTTP 네트워크(localhost 등)에만 생성된다.
//        hardhatMainnet 같은 edr in-memory 네트워크에는 생성되지 않는다 — 먼저 localhost에 배포할 것.
// 출력:  deployments/local.json (gitignore 대상 — deployments/*.example.json만 커밋)

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { encodeAbiParameters, getAddress, keccak256, parseAbiParameters } from "viem";

// ignition/modules/RecordSeal.ts의 정책 값과 일치해야 한다
const REVIEW_DELAY = 120n;
const MAX_VALIDITY = 3600n;

// Hardhat 기본 테스트 계정 — mnemonic "test test test test test test test test test test test junk"
//에서 결정적으로 파생된다. deployer=계정0, auditor=계정1, requester=계정2 (ignition 모듈 참조).
const ROLES = {
  deployer: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  auditor: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  requester: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
} as const;

const POLICY_TYPE = keccak256(new TextEncoder().encode("RecordSealACKPolicy:v1"));

// ActionHash.sol의 policyId 규약과 동일: keccak256(abi.encode(POLICY_TYPE, reviewDelay, maxValidity))
function policyIdOf(reviewDelay: bigint, maxValidity: bigint): string {
  return keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, uint64, uint64"), [POLICY_TYPE, reviewDelay, maxValidity]),
  );
}

// chain 선택: 명령행 인자 > RS_CHAIN_ID 환경 변수 > 기본값 31337
const chainIdRaw = process.argv[2] ?? process.env.RS_CHAIN_ID ?? "31337";
if (!/^\d+$/.test(chainIdRaw)) {
  console.error(`FAIL: 잘못된 chain ID: ${chainIdRaw}`);
  process.exit(1);
}
const chainId = Number(chainIdRaw);

// 이 파일 위치 기준: blockchain/scripts/ → ../ignition/... = blockchain/ignition/...
const addressesPath = fileURLToPath(
  new URL(`../ignition/deployments/chain-${chainId}/deployed_addresses.json`, import.meta.url),
);

let deployed: Record<string, string>;
try {
  deployed = JSON.parse(readFileSync(addressesPath, "utf8")) as Record<string, string>;
} catch {
  console.error(`FAIL: 배포 산출물을 찾을 수 없다: ${addressesPath}`);
  console.error(
    "      먼저 실행: npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network localhost",
  );
  process.exit(1);
}

const registry = deployed["RecordSealModule#RecordSealRegistry"];
const vault = deployed["RecordSealModule#RecordSealVault"];
if (!registry || !vault) {
  console.error("FAIL: deployed_addresses.json에 RecordSealModule#RecordSealRegistry/#RecordSealVault 주소가 없다");
  process.exit(1);
}

const manifest = {
  network: "hardhat-local",
  chainId,
  contracts: {
    registry: getAddress(registry),
    vault: getAddress(vault),
  },
  policy: {
    reviewDelay: Number(REVIEW_DELAY),
    maxValidity: Number(MAX_VALIDITY),
    policyId: policyIdOf(REVIEW_DELAY, MAX_VALIDITY),
  },
  roles: {
    deployer: ROLES.deployer,
    auditor: ROLES.auditor,
    requester: ROLES.requester,
    note: "Hardhat 기본 테스트 계정 — 로컬 PoC 전용, 다른 네트워크에서 절대 사용하지 않는다.",
  },
  abiSource: "blockchain/artifacts — npx hardhat build",
  generatedBy: "npm run export-manifest --workspace @record-seal/blockchain",
  note: "Ignition 배포 산출물에서 생성. 온체인 상태가 진실 공급원이며 매니페스트는 로컬 참조용 인덱스다.",
};

// 출력 경로: RS_MANIFEST_OUT 환경 변수로 재지정할 수 있다 (P7 — compose.prod.yaml의 부트
// 스크립트는 기본 경로 /app/deployments/local.json을 쓰고, 로컬 검증에서는 저장소의
// deployments/local.json을 건드리지 않도록 임시 경로로 돌린다).
const outPath =
  process.env.RS_MANIFEST_OUT && process.env.RS_MANIFEST_OUT !== ""
    ? resolve(process.env.RS_MANIFEST_OUT)
    : fileURLToPath(new URL("../../deployments/local.json", import.meta.url));
writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

console.log(`OK: 매니페스트 생성 — ${outPath}`);
console.log(JSON.stringify(manifest, null, 2));
