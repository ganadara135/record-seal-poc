# ARCHITECTURE — Record Seal 컨트랙트 설계 (P2)

계획서 §3(실행 정책/불변 조건), §4(인터페이스)의 구현 문서. 코드가 기준이며, 변경 시 이 문서를 갱신한다.

## 1. 구성

```
blockchain/contracts/
  RecordSealRegistry.sol   요청 기록·감사 상태 전이·소비 검증
  RecordSealVault.sol      ETH 예치·요청 위임·원자적 실행
  libraries/ActionHash.sol 행위 해시/요청 식별자 인코딩 규약 (단일 진실 공급원)
```

의존성: `@openzeppelin/contracts` 5.6.1 — `ReentrancyGuard`만 사용 (D-013).

## 2. 상태 전이 (ACK Mode)

```
                 acknowledge(auditor)          execute → consume(vault)
  Pending ────────────────────────► Acknowledged ────────────────────► Executed
     │                                  │
     │ veto(auditor)                   │ veto(auditor)  (실행 전까지 가능)
     ▼                                  ▼
   Vetoed                            Vetoed

  Expired: 저장하지 않는 파생 상태 — block.timestamp >= expiresAt
  실행 가능: status == Acknowledged ∧ ts >= ackAt + reviewDelay ∧ ts < expiresAt
```

- 경계 비교는 모두 `>=`(검토 경과) / `>=`(만료) — 계획서 §3.2 명시. C08 테스트로 고정.
- 거부(Vetoed)와 실행(Executed)은 비가역. Expired 후에도 거부는 가능하나 실행은 시간 조건으로 차단.
- `acknowledge`는 만료 직전 확인 불가: `ackAt + reviewDelay < expiresAt` 확인(`AckTooLate`).

## 3. 인터페이스 (구현 반영)

### RecordSealRegistry

| 함수 | 권한 | 설명 |
|---|---|---|
| `constructor(auditor, reviewDelay, maxValidity)` | 배포자 | 정책 고정(immutable). `policyId` 파생 |
| `setVault(vault)` | 배포자, 1회 | Vault 바인딩 — 이후 변경 불가 |
| `recordRequest(requester, recipient, amount, nonce, expiresAt) → requestId` | 바인딩된 Vault만 | 기록 생성, actionHash 계산·저장 |
| `getRequest(requestId) → Request` | 조회 | 정규화된 상태 반환 |
| `acknowledge(requestId)` | auditor | `ackAt` 고정, Pending → Acknowledged |
| `veto(requestId)` | auditor | Pending/Acknowledged → Vetoed |
| `canExecute(requestId) → (bool, Reason)` | 조회 | 실행 가능 여부 + 사유(None/NotFound/NotAcknowledged/ReviewPending/Expired/Vetoed/Executed) |
| `consume(requestId) → (recipient, amount)` | 해당 Vault만 | 조건 검사 + Executed 갱신 + 저장본 반환 |
| `verifyActionHash(requestId) → bool` | 조회 | 저장 필드로 재계산 일치 확인 (C10) |

이벤트: `VaultBound`, `RequestCreated`, `RequestAcknowledged`, `RequestVetoed`, `RequestConsumed` — `requestId`·`vault` indexed, 생성 이벤트로 인덱스 재구성 가능.

### RecordSealVault

| 함수 | 권한 | 설명 |
|---|---|---|
| `constructor(registry, requester)` | 배포자 | `requester != auditor` 검증 |
| `deposit()` / `receive()` | 누구나 | 테스트 ETH 예치 |
| `requestTransfer(recipient, amount, validity) → requestId` | requester | 입력 검증 → nonce 증가 → Registry 기록 위임 |
| `execute(requestId)` | 누구나(Executor) | `consume` → 잔고 확인 → 전송. `nonReentrant` |

이벤트: `VaultTransferExecuted(requestId, vault, recipient, amount)`.

ETH 유출 경로는 `execute` 하나뿐이며, 전송 실패 시 전체 revert(상태·전송 내역 불일치 없음).

## 4. actionHash 인코딩 규약 (버전 v1)

고정 도메인 태그:

```
ACTION_TYPE = keccak256("RecordSealTransfer:v1")
POLICY_TYPE = keccak256("RecordSealACKPolicy:v1")
```

인코딩은 `abi.encode`(정규화, 파싱 고정). 필드 순서·타입 변경은 버전 갱신(태그 v2)으로만 한다.

```
policyId   = keccak256(abi.encode(POLICY_TYPE, reviewDelay:uint64, maxValidity:uint64))

requestId  = keccak256(abi.encode(ACTION_TYPE, chainId:uint256, registry, vault, nonce:uint256))

actionHash = keccak256(abi.encode(
               ACTION_TYPE, chainId:uint256, registry, vault,
               requester, recipient,            // address
               amount:uint256, nonce:uint256,
               policyId:bytes32, expiresAt:uint64))
```

- 체인·Registry·Vault·nonce로 requestId가 구분되므로 타 체인/타 Registry의 동일 nonce와 충돌하지 않는다.
- actionHash에 chainId·registry·vault·requester·recipient·amount·nonce·policyId·expiresAt·행위 버전이 모두 포함 — 실행 시점 변경 불가 (C10).
- 오프체인(viem) 동일 구현: `blockchain/test/ActionHash.ts`.

### 크로스 언어 테스트 벡터 (고정 상수)

입력: chainId=31337, registry=`0x1111111111111111111111111111111111111111`, vault=`0x2222222222222222222222222222222222222222`, requester=`0x3333333333333333333333333333333333333333`, recipient=`0x4444444444444444444444444444444444444444`, amount=1234567890, nonce=7, reviewDelay=120, maxValidity=3600, expiresAt=1900000000

```
policyId   = 0x2e1045819177dcfe2ac4114bf9317dac04a68ab485c5718afbe10dbecc366319
actionHash = 0x0527977c7268376aa0eb47b2060007505aa1956de150cd14a71030fb1c931440
requestId  = 0x2d1f977211ea99a3b953eac15d9c75194cbb5a9baaf0825b09227d39f49dbe1a
```

검증 위치: `contracts/RecordSeal.t.sol`(`test_ActionHash_CrossLanguageVector`), `test/ActionHash.ts`(동일 상수 + 온체인 기록 대 오프체인 재계산).

## 5. 배포 순서 (Ignition 모듈 `RecordSealModule`)

1. `RecordSealRegistry` 배포 (배포자=계정0, auditor=계정1, reviewDelay=120, maxValidity=3600)
2. `RecordSealVault` 배포 (registry 참조, requester=계정2)
3. `registry.setVault(vault)` — 배포자 전용 1회 바인딩 (모듈 내 `m.call`로 자동 실행)

로컬 실행: `npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network hardhatMainnet`
배포 산출물 매니페스트는 P3에 추가됨 — `deployments/local.example.json`(스키마 예시, 커밋) + `blockchain/scripts/export-manifest.ts`(Ignition 산출물 → `deployments/local.json` 생성, 생성물은 gitignore). Ignition 산출물은 상주 HTTP 네트워크(`--network localhost`)에서만 생성된다(D-019, D-020).

## 6. 정책 파라미터

| 파라미터 | 로컬 (현재) | Sepolia (P6 예정) |
|---|---:|---:|
| reviewDelay (ACK 후 최소 검토시간) | 120초 | 300초 |
| maxValidity (요청 최대 유효기간) | 3600초 | 86400초 |
| 유효기간 조건 | `reviewDelay < validity <= maxValidity` | 동일 |
| 시계 기준 | `block.timestamp` | 동일 |

## 7. 테스트 대응 (계획서 §10)

| 케이스 | 구현 테스트 |
|---|---|
| C01 정상 출금 | `test_C01_NormalExecution` |
| C02 ACK 없는 요청 | `test_C02_ExecuteWithoutAck_Reverts` |
| C03 대기 중 요청 | `test_C03_ExecuteDuringReviewPeriod_Reverts` |
| C04 ACK 전/후 거부 | `test_C04_VetoBeforeAndAfterAck` |
| C05 권한 분리 | `test_C05_RoleSeparation` |
| C06 잘못된 Vault/소비 | `test_C06_WrongVaultOrUnauthorizedAccess_Reverts` |
| C07 미등록·중복·만료 | `test_C07_UnregisteredDuplicateExpired` |
| C08 경계 시간 | `test_C08_ExecutableBoundary` 외 4건 |
| C09 실패 수신자·잔고 부족 | `test_C09_FailingRecipientAndInsufficientBalance` |
| C10 해시 검증 | `test_C10_ActionHashIntegrity`, `test_ActionHash_CrossLanguageVector`, `test/ActionHash.ts` |
| C11 재진입·동시 요청 | `test_C11_ReentrancyAttack`, `test_C11_MultiplePendingRequests` |