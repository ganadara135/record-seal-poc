# SECURITY — 위협 모델 (초안, P2)

계획서 §3.1(역할/권한), §3.3(불변 조건) 기반. P2 시점 초안이며 P3 경계 테스트·P8 공개 검토에서 갱신한다.

## 1. 보호 대상과 자산

- **자산**: Vault에 예치된 테스트 ETH (로컬/Sepolia 테스트 자금만 — 실제 자산 금지).
- **보호 대상 행위**: Vault에서의 ETH 전송(출금).
- **입증 목표**: 요청용 키가 침해되더라도 독립 감사인(auditor)의 확인·거부권과 검토시간이 실행 전에 행사되면 자금 이동이 차단된다.

## 2. 역할과 권한 (계획서 §3.1)

| 역할 | 할 수 있는 것 | 할 수 없는 것 |
|---|---|---|
| 요청자 (Requester 키) | 출금 요청 `requestTransfer` | 거부, 감사 확인, 설정 변경, 직접 출금 |
| 감사자 (Auditor 키) | 검토 확인 `acknowledge`, 거부 `veto` | 자금 이동, 수취인 변경 |
| 실행자 (Executor) | 등록된 요청의 `execute` 제출(누구나) | 수취인/금액 변경, 미등록 출금 |
| Monitor | 조회·알림·검증 | 자동 서명, 출금, 감사자 사칭 |
| 배포자 | 초기 배포, Vault 바인딩(1회) | 배포 후 임의 출금/정책 변경 |

구현 반영:
- 요청자/감사자 주소는 배포 시 고정(immutable). `requester == auditor`면 Vault 생성 자체가 거부(`SameAsAuditor`).
- 감사자 검증은 Registry(`NotAuditor`), 요청자 검증은 Vault(`NotRequester`)에서 수행.
- 바인딩은 배포자 전용 `setVault` 1회 (`NotDeployer`/`VaultAlreadySet`). 이후 Registry↔Vault 연결 변경 경로 없음.
- 관리자 우회 출금, delegatecall, 임의 컨트랙트 호출, 업그레이드 경로: **컨트랙트에 존재하지 않음**.

## 3. 주요 공격 시나리오와 완화

| # | 시나리오 | 완화 | 테스트 |
|---|---|---|---|
| T1 | 요청 키 침해 후 즉시 출금 | ACK Mode: 감사 확인 없이는 실행 불가(`NotAcknowledged`), 확인 후에도 검토시간(`ReviewPending`) 경과 전 불가 | C02, C03 |
| T2 | 감사 미확인 상태로 자금 인출 | `execute`는 반드시 `consume`를 통과 — 상태 전이 없이는 전송 불가 | C02 |
| T3 | 감사자 사칭 ACK/거부 | `acknowledge`/`veto`는 고정 auditor 주소만 (`NotAuditor`) | C05 |
| T4 | 수취인·금액 변조 실행 | `execute(requestId)`는 requestId만 받음. 수취인/금액은 Registry 저장본에서 반환. actionHash로 내용 고정 | C10 |
| T5 | 중복 실행(이중 지출) | `consume` 후 `Executed` — 재소비 시 `NotExecutable(Executed)` | C07, C11 |
| T6 | 재진입 공격(수취인 fallback 재진입) | OZ `nonReentrant` + 상태 우선 갱신 후 전송. 재진입 `execute`는 무조건 revert | C11 |
| T7 | 전송 실패 후 상태 불일치 | 소비·전송은 동일 트랜잭션 — 전송 실패 시 전체 revert, 상태 보존 | C09 |
| T8 | 만료된 요청의 지연 실행 | `expiresAt` 생성 시 고정, `ts >= expiresAt`면 실행 불가. 만료 후 ACK도 불가 | C07, C08 |
| T9 | 검토시간 우회(만료 직전 ACK 등) | ACK 시 `ackAt + reviewDelay < expiresAt` 확인(`AckTooLate`). 유효기간 입력도 `> reviewDelay` 엄격 검증 | C08 |
| T10 | 가짜 Vault의 요청 위조/오인 | `recordRequest`는 바인딩된 Vault만 가능(`NotBoundVault`). 바인딩은 1회 고정 | C06 |
| T11 | 거부·실행 동일 블록 경쟁 | 체인이 먼저 확정한 상태 전이가 우선. 실행 가능 시점 여유(유효기간 > 검토시간)로 거부 트랜잭션 삽입 시간 확보 | C04, C08 |
| T12 | 잔고 부족 시 상태만 소비되고 전송 실패 | 잔고 사전 확인 + 전송 실패 revert — 상태와 전송 내역 불일치 없음 | C09 |

## 4. 한계 (PoC 범위 — 과장 없는 진술)

- **키 관리 미포함**: 요청자/감사자 키 교체·복구 정책은 없음. 실제 운영 전 추가 설계 필요 (계획서 §3.1).
- **해시는 인증 수단이 아님**: actionHash는 행위 무결성 검증용. 원문 데이터 공개 시 개인정보 노출 위험은 별도 설계(P2 범위 밖).
- **감사 확인의 의미 제한**: `acknowledge`는 인간 검토의 증명이 아니라 키 서명 이벤트.
- **잔고 예약 없음**: Vault 잔고 부족은 명확히 revert. 예약 잔고 보장 모형 아님.
- **단일 Vault/단일 체인**: v0.1은 배포 시 확정된 단일 Vault. 멀티체인·Vault 로테이션은 후속.
- **MEV/프론트런 심층 대응 없음**: 동일 블록 경쟁은 체인 확정 순서로 해소되며(위 T11), 전용 보호는 범위 밖.
- 이 문서는 PoC의 위협 모델을 기록한 것이며, **모든 암호분석 위협을 해결한 완성 보안 제품을 주장하지 않는다.**

## 5. 테스트 키·환경 주의

- Hardhat 기본 20개 계정과 키는 공개 값이다. 로컬/테스트 전용으로만 사용.
- `.env`, 실제 키, 토큰은 Git에 커밋하지 않는다 (`.env.example`만 예시).
- 로컬 RPC는 `127.0.0.1` 한정 노출. 운영 노출 금지.