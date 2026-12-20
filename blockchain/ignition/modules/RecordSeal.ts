import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// Record Seal — 로컬 배포 모듈 (P2)
//
// 배포 순서와 권한:
//   1. RecordSealRegistry 배포 (배포자 = 계정 0)
//   2. RecordSealVault 배포 (requester = 계정 2, auditor는 Registry의 계정 1과 달라야 함)
//   3. registry.setVault(vault) — 배포자 전용 1회 바인딩, 이후 변경 불가
//
// 로컬 정책 값: reviewDelay=120초, maxValidity=3600초 (계획서 §3.2 로컬 컬럼).
// Sepolia 배포(P6)에서는 검토시간 300초/유효기간 24시간 등 정책 값을 다시 결정한다.
//
// 실행 (컨테이너):
//   npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network hardhatMainnet
export default buildModule("RecordSealModule", (m) => {
  // 감사용 키 — 요청용 키와 분리 (Hardhat 테스트 계정 #1)
  const auditor = m.getAccount(1);
  // 요청용 키 (Hardhat 테스트 계정 #2)
  const requester = m.getAccount(2);

  const registry = m.contract("RecordSealRegistry", [auditor, 120n, 3600n]);
  const vault = m.contract("RecordSealVault", [registry, requester]);

  // Vault 바인딩 — 배포자(계정 0)만 호출 가능, 1회 확정
  m.call(registry, "setVault", [vault]);

  return { registry, vault };
});