import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import { getAddress, isAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

// Record Seal — Sepolia 배포 모듈 (P6)
//
// 로컬 모듈(RecordSeal.ts)과의 차이 — docs/SEPOLIA.md §4.1:
//   - 정책 값: reviewDelay=300초, maxValidity=86400초 (PLAN §3.2 Sepolia 시연 컬럼).
//     로컬 모듈의 120/3600과 다르므로 전용 모듈로 분리한다 (로컬 모듈은 재현성 보존을 위해 변경하지 않는다).
//   - 역할 주소는 Hardhat 계정 인덱스가 아닌 명시적 값:
//       deployer/requester = sepolia 네트워크 계정(SEPOLIA_PRIVATE_KEY) — m.getAccount(0).
//         HTTP 네트워크에는 계정 1개만 있으므로 인덱스 0만 유효하다 (런북 §4.1).
//         런북 §3: "deployer + requester: 키 1개로 충분". requester≠auditor 제약은
//         Vault constructor가 온체인에서 검증한다(SameAsAuditor).
//       auditor = SEPOLIA_AUDITOR_PRIVATE_KEY 파생 주소(별도 키 — PLAN §3.1 키 분리,
//         ACK/거부 서명에 키가 필요하므로 파생이 기본) 또는 SEPOLIA_AUDITOR_ADDRESS
//         환경 변수(주소만 — 배포 전용; 이 경우 ACK/거부 서명 불가).
//   - 배포 순서와 1회성 setVault 패턴은 로컬 모듈과 동일하다 (D-019 계승).
//
// 실행 (컨테이너 — 키는 --env-from-file로만 주입, 명령줄에 키 인자 금지):
//   npx hardhat ignition deploy ignition/modules/RecordSealSepolia.ts --network sepolia --deployment-id sepolia-p6
// 산출물: ignition/deployments/chain-11155111/sepolia-p6/ (상주 HTTP 네트워크에만 생성 — D-019)

// PLAN §3.2 Sepolia 시연 컬럼 — 고정 정책 (deployments/sepolia.example.json의 policyId와 동일 소스)
const REVIEW_DELAY = 300n;
const MAX_VALIDITY = 86400n;

// .env의 개인키는 0x 접두 없이 저장될 수 있다 — 파생 전에 정규화한다 (값은 어떤 출력에도 사용하지 않는다).
function normalizePrivateKey(raw: string): Hex {
  const trimmed = raw.trim();
  return (trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`) as Hex;
}

// 감사자 주소 결정 — 키 파생 우선, SEPOLIA_AUDITOR_ADDRESS는 주소만 아는 경우의 대체 경로.
// 둘 다 설정된 경우 일관성을 검증한다. 임의 주소 대체 금지 (PLAN §3.1, AGENTS.md).
function resolveAuditorAddress(): Hex {
  const rawKey = process.env.SEPOLIA_AUDITOR_PRIVATE_KEY;
  const rawAddress = process.env.SEPOLIA_AUDITOR_ADDRESS;

  if (rawKey !== undefined && rawKey.trim() !== "") {
    const derived = privateKeyToAccount(normalizePrivateKey(rawKey)).address;
    if (rawAddress !== undefined && rawAddress.trim() !== "") {
      if (!isAddress(rawAddress) || getAddress(rawAddress) !== derived) {
        throw new Error(
          "SEPOLIA_AUDITOR_ADDRESS가 SEPOLIA_AUDITOR_PRIVATE_KEY 파생 주소와 불일치한다 — 하나만 설정하거나 값을 수정한다",
        );
      }
    }
    return derived;
  }

  if (rawAddress !== undefined && rawAddress.trim() !== "") {
    if (!isAddress(rawAddress)) {
      throw new Error(`SEPOLIA_AUDITOR_ADDRESS가 유효한 주소가 아니다: ${rawAddress}`);
    }
    return getAddress(rawAddress);
  }

  throw new Error(
    "감사자 주소가 없다 — .env에 SEPOLIA_AUDITOR_PRIVATE_KEY(키에서 주소 파생) 또는 SEPOLIA_AUDITOR_ADDRESS(주소만)를 설정한다",
  );
}

export default buildModule("RecordSealSepoliaModule", (m) => {
  const auditor = resolveAuditorAddress();
  // deployer = requester = sepolia 네트워크 계정(SEPOLIA_PRIVATE_KEY) — 배포 시 네트워크 계정으로 해석된다
  const deployer = m.getAccount(0);

  const registry = m.contract("RecordSealRegistry", [auditor, REVIEW_DELAY, MAX_VALIDITY]);
  const vault = m.contract("RecordSealVault", [registry, deployer]);

  // Vault 바인딩 — 배포자만 호출 가능, 1회 확정 (로컬 모듈과 동일)
  m.call(registry, "setVault", [vault]);

  return { registry, vault };
});