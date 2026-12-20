# ARCHITECTURE — Record Seal 컨트랙트 설계 + DB/Monitor (P2·P4)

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

## 8. P4 — DB 스키마 (database/)

계획서 §5.3의 구현. 러너: `database/migrate.ts`(D-022 — 파일당 트랜잭션·sha256 체크섬 가드·idempotent), 서비스: compose `postgres`(postgres:16-alpine, 호스트 포트 미노출 — D-023), 테스트 DB: `record_seal_test`(D-024). 스키마는 **복구 가능한 오프체인 인덱스**이며 진실 공급원은 온체인 상태다.

### 8.1 테이블 (계획서 §5.3의 7종 + 러너용 1종)

| 테이블 | 목적 | 주요 키·제약 |
|---|---|---|
| `schema_migrations` | 러너 관리(마이그레이션 파일 아님) — version pk, checksum(sha256), applied_at | — |
| `chain_configs` | 체인 메타데이터(Monitor/API `/api/v1/networks`), mode는 확인 정책(provisional/safe/finalized) | chain_id pk |
| `vaults` | 감시 대상 Vault 등록 + 인덱스 시작 블록(from_block), 정책 스냅샷 | pk (chain_id, address) |
| `events` | 온체인 이벤트 원장(append-only, getLogs 수집 결과) | **uq (chain_id, contract_address, block_hash, tx_hash, log_index)** — §5.1 5항 중복 제거 키 |
| `requests_projection` | 이벤트로 재구축 가능한 요청 상태 뷰 | request_id char(66) pk, status CHECK |
| `indexer_checkpoints` | 재시작·복구 스캔 지점, contract_address NULL=전역 | uq **NULLS NOT DISTINCT** (chain_id, contract_address) |
| `notification_outbox` | 트랜잭션 outbox — 이벤트 처리와 함께 기록되는 발송 대기열 | notification_id unique(결정론적 파생), event_id fk, status CHECK |
| `notification_delivery` | 발송 시도 이력(성공/실패/지연 로그) | outbox_id fk |

보조 인덱스: events (chain_id, contract_address, block_number)·(event_name), requests_projection (chain_id, vault)·(status), notification_outbox (status, available_at).

### 8.2 정규화·제약 규약 (D-025)

- 주소는 **0x 소문자 hex**로 저장(비교·조인 안정성, 표시 시 재계산). bytes32/해시는 char(66). 금액은 numeric(78,0) — uint256 최대치 정확 저장.
- 상태 열은 CHECK로 고정: projection `pending/acknowledged/vetoed/executed`, outbox `pending/delivered/failed`. **Expired는 파생 상태라 저장하지 않는다**(컨트랙트와 동일 — ts >= expires_at).
- events 수집은 `INSERT ... ON CONFLICT DO NOTHING`. reorg로 다른 block_hash면 새 행 — canonical 여부는 projection 재계산으로 판단(§5.1 6항).
- 민감한 값(개인키·토큰·개인정보·알림 시드)은 어떤 테이블에도 저장하지 않는다(§5.3).

### 8.3 projection 규칙 (P4-b 구현 완료 — monitor/src/projection.ts)

- `RequestCreated` → 행 생성(status=pending, requester/recipient/amount/nonce/expires_at/action_hash는 이벤트 args 기준). **주의: 이 이벤트는 Registry가 emit**하므로 로그 주소는 registry고, vault 컬럼·vaults 조인에는 args의 vault 주소를 사용한다.
- `RequestAcknowledged` → status=acknowledged + ack_at 기록(COALESCE — 최초 ACK 고정)
- `RequestVetoed` → status=vetoed (비가역)
- `RequestConsumed`·`VaultTransferExecuted` → status=executed (비가역)
- **비가역 가드**: 상태 순위 pending(0) < acknowledged(1) < vetoed/executed(2) — 재스캔·순서 역전으로도 후퇴하지 않는다(`STATUS_RANK`).
- `last_event_block` = 해당 요청에 반영된 마지막 이벤트 블록 — 재시작/재스캔 경계
- 실제 실행 검증은 컨트랙트 재읽기(getRequest/canExecute) — 캐시로 자금 실행을 승인하지 않는다(§5.1 8항). `monitor/scripts/verify-requests.ts`가 이 원칙의 검증 도구다.
- 알림 ID: 이벤트 키(chain_id, contract_address, block_hash, tx_hash, log_index)에서 결정론적 파생 — 중복 전달에도 논리적 발송 1회(§5.1 7항). 수식: `"0x" + sha256("record-seal:v1:" + chainId|contract|blockHash|txHash|logIndex)`.

---

## 9. P4-b — Monitor (monitor/)

계획서 §5.1의 구현. **읽기 전용 서비스**다: 프로덕션 코드에 개인키 import와 트랜잭션 전송 경로가 물리적으로 존재하지 않으며(의존성이 viem+pg뿐 — D-026), 감사 확인·거부는 지갑에서 직접 서명한다. 결정 근거: DECISIONS D-026~D-031.

### 9.1 구성 요소

| 모듈 | 책임 |
|---|---|
| `src/index.ts` | 상시 폴링 루프 — 기동 시 체크포인트 복원·reorg 검사, SIGINT/SIGTERM 우아 종료, 오류 시 지수 백오프 재시도 |
| `src/indexer.ts` | `runOnce`(증분 스캔 1회) — 스캔 범위 `checkpoint.last_block+1−overlap` ~ `head−confirmations`, 5000블록 청크 `getLogs`, decode → events `ON CONFLICT DO NOTHING` → **신규 삽입 행만** projection/outbox 적용 → 체크포인트 저장(전부 단일 트랜잭션) |
| `src/projection.ts` | §8.3 규칙 + `STATUS_RANK` 비가역 가드 |
| `src/outbox.ts` | `drainOutbox` — pending & available_at≤now(LIMIT 100), 채널 `log`(stdout JSON 1줄) 발송, 실패 시 attempts+1·백오프, 10회 초과 `failed`, 시도는 `notification_delivery`에 기록 |
| `src/backoff.ts` | `computeBackoffDelay`(base 1s, 상한 60s)·`splitBlockRange` — 순수함수, 단위 테스트 |
| `src/notificationId.ts` | 결정론적 알림 ID 파생(§8.3 수식) |
| `src/config.ts` | RS_* 환경 변수 — 어떤 경로로도 개인키를 읽지 않는다 |

체크포인트는 체인당 단일 전역 행(`contract_address NULL`)이고, 이벤트·프로젝션·outbox·체크포인트 저장이 한 트랜잭션으로 커밋된다 — "체크포인트는 진행됐는데 이벤트가 유실"되는 중간 상태가 없다.

### 9.2 재시작·reorg·복구 (M01/M03)

- **재시작(M01)**: 체크포인트가 DB에 있으므로 프로세스 재기동은 같은 시작점 재계산으로 귀착된다 — overlap(기본 10블록) 재스캔 후 UNIQUE 키가 중복을 흡수한다. 애플리케이션 로직이 아니라 스키마 제약이 "0 중복"을 보장한다.
- **reorg(D-030)**: 체크포인트 블록 해시 대조 → 불일치 시 reorg 이후 events 삭제, 체크포인트 리셋, 전체 이벤트 재생으로 projection 재구축(M03의 rebuild와 동일 경로).
- **DB 초기화 복구(M03)**: 테이블 TRUNCATE 후 `vaults.from_block`부터 재인덱싱하면 동일한 projection 재구축 — 테스트는 `record_seal_test` 가드(`monitor/test/guard.ts`) 안에서만 수행(D-024).

### 9.3 운영 스크립트 (scripts/)

| 스크립트 | 용도 |
|---|---|
| `register-vault.ts` | 온체인에서 정책(vault/policyId/reviewDelay/maxValidity)을 읽어 매니페스트와 교차검증 후 `chain_configs`+`vaults` UPSERT. from_block은 기존 값을 낮추지 않는다 |
| `run-once.ts` | 시작 점검 → 체크포인트/reorg 검사 → runOnce → outbox 드레인 → 요약 1회 수행 후 종료(데모·점검용. 상시 폴링은 `src/index.ts`) |
| `verify-requests.ts` | projection ↔ 온체인 `getRequest` 전 필드 + actionHash 재검증, PASS/FAIL 리포트, 실패 시 exit 1 |
| `demo-scenario.ts` | 데모 하니스 — chainId 31337 가드 + 공개 테스트 계정만 사용(프로덕션 경로 아님) |

### 9.4 compose 서비스

`compose.dev.yaml`의 `monitor`: hardhat과 동일 이미지·볼륨, `command: node src/index.ts`, postgres `service_healthy` 의존, **포트 미노출**(HTTP 서버가 아님), `restart: unless-stopped`. 환경 변수(RS_*)는 .env.example «P4» 섹션과 동기화되어 있다.

---

## 10. Read API (`backend/`)

P4-c에서 추가. 계획서 §5.2의 조회 API를 **읽기 전용**으로 구현한다 — SELECT만 실행하며 쓰기 경로가 소스에 물리적으로 존재하지 않는 것을 src 스캔 테스트로 강제한다(D-039). 감사 확인·거부는 지갑에서 직접 서명하므로 API에는 쓰기 엔드포인트가 없다(계획서 §5.3).

### 10.1 라우트 (전부 GET)

| 라우트 | 소스 | 비고 |
|---|---|---|
| `/health/live` | — | 프로세스 alive + uptime. rate limit 예외(프로브 대상) |
| `/health/ready` | DB + RPC | `schema_migrations` 적용 여부 + `eth_blockNumber`. RPC 미설정 시 `skipped`. 실패 시 503 + 항목별 상세 |
| `/api/v1/networks` | `chain_configs` | chainId·name·mode·explorerUrl 목록 |
| `/api/v1/vaults/:address` | `vaults` + `requests_projection` + RPC | 정책 + 요청 상태별 요약 + live `balanceWei`(실패 시 null) |
| `/api/v1/requests` | `requests_projection` | chainId/vault/status 필터, offset 페이지네이션(limit 기본 50·상한 200), `total` 반환 |
| `/api/v1/requests/:id` | `requests_projection` ⋈ `events` | char(66)=0x+64hex 검증, 이벤트 이력은 블록·log_index 순 |
| `/api/v1/monitor/status` | `indexer_checkpoints` + `notification_outbox`/`notification_delivery` + RPC | lag(head−last_block), pending/failed/delivered, 최근 발송 5건 |
| `/api/v1/events` | `events` | chainId/contract/블록 범위 필터, 동일 페이지네이션 |
| `/api/v1/events/stream` | `events` | **SSE(P5, D-049)** — hijack + 1초 폴링, no-replay(`ready.lastEventId`), 15초 heartbeat, rate limit은 연결 1건으로 카운트 |

오류는 전부 `{error:{code,message}}` 구조화(JSON), 거부 이벤트는 WARN 로그(개인키·토큰 절대 출력 안 함). rate limit은 per-IP 고정 창(분당 120, D-035)으로 `/api/*`에만 적용 — 초과 시 429 + `RateLimit-Limit/Remaining/Reset` 헤더. URL 길이 상한 초과 시 414.

### 10.2 구현 파일

| 파일 | 역할 |
|---|---|
| `src/app.ts` | `buildApp()` — 라우트·오류 핸들러·CORS(D-037)·URL 길이 상한 등록. P5 SSE 라우트가 여기에 구현됐다(D-049) |
| `src/index.ts` | 부팅: DB 연결·RPC 점검 로그 → listen(`API_HOST:API_PORT`). SIGINT/SIGTERM 우아 종료 |
| `src/config.ts` | `DATABASE_URL`·`RS_RPC_URL`·`RS_CHAIN_ID`·`API_PORT`·`RS_RATE_LIMIT_PER_MIN`·`RS_API_CORS_ORIGIN` 파싱(.env.example «P4-c» 동기화) |
| `src/rateLimit.ts` | 고정 창 카운터(메모리 Map, 10,000버킷 초과 시 스윕) — 순수 로직, 단위 검증은 api.test.ts |
| `src/errors.ts` | 오류 코드 상수 + `sendError` 헬퍼 |
| `src/log.ts` | 모니터 포맷 복사(D-034) — JSON 1줄 stdout |
| `test/api.test.ts` | inject 기반 18건 — 전 라우트 + 가드 동작. **`record_seal_test` 가드 필수**(`test/guard.ts`) |
| `test/sse.test.ts` | SSE 2건(P5) — 실 listen 포트 + fetch reader: `ready.lastEventId` no-replay + 라이브 push. 테스트 스크립트는 `--test-concurrency=1`(같은 테이블 TRUNCATE/시드, D-053) |
| `test/readonly.test.ts` | src 스캔 가드 2건 — 쓰기 SQL 문·개인키 env 읽기 부재 단정 |

### 10.3 배포 구성

- compose `backend` 서비스: hardhat과 동일 이미지(Dockerfile에 `COPY backend/package.json` 레이어 추가), `command: node src/index.ts`, postgres·hardhat 의존, `"127.0.0.1:3000:3000"` loopback 한정 노출(D-038), healthcheck는 node fetch one-liner(D-040), `restart: unless-stopped`.
- **복구 절차와 결합**: DB가 초기화된 상태에서도 API는 `/health/ready`가 503으로 이를 정확히 드러내고, monitor의 재인덱싱(from_block 0)만으로 데이터가 복원된다 — P4 인수 데모에서 실측(§«P4-c» 데모 표). API 재기동은 선택 사항이고 데이터 복원과 독립적이다.

### 10.4 한계 (의도된 범위 축소)

- ~~SSE 스트림 없음~~ — P5에서 `/api/v1/events/stream`으로 추가(D-032→D-049). JSON 폴링 엔드포인트는 그대로 유지.
- rate limit은 단일 인스턴스 메모리(D-035), DB 계정 권한 분리는 P7 과제(현재는 소스 스캔으로 강제). SSE 장수명 연결도 연결 수립 시 1회만 카운트되는 동일 정책.
- 인증 없음 — 공개 읽기 전용. 쓰기(감사 확인·거부)는 지갑 경계에만 존재.

---

## 11. P5 — Portal (`portal/`)

P5에서 추가. 감사 기회·거부권을 실증하는 감사 포털이다 — 지갑 서명(ack/veto/execute)은 지갑에서 직접 하고 API는 읽기 전용이다(§10 원칙 계승). UI 텍스트는 영문, 블랙 테마, 모바일은 media query(D-043).

### 11.1 화면·라우트 (해시 라우터, D-044)

| 라우트 | 화면 | 내용 |
|---|---|---|
| `#/` | Dashboard | 요약 카드(vault·상태별 요청 수) + SSE 라이브 이벤트 피드 + 30초 폴링 폴백 |
| `#/audit[/:status]` | Audit | 상태 필터 목록(pending/acknowledged/vetoed/executed) |
| `#/requests/:id` | RequestDetail | 요청 상세·이벤트 타임라인·행위 해시 교차검증 + ack/veto/execute 지갑 액션 |
| `#/demo` | Interactive Demo | 데모 지갑으로 생성→감사→거부/실행 전 과정 재현, SIMULATION 배지 상시 표시(D-050) |

### 11.2 지갑·체인 가드

- 지갑 소스 2종(D-048): window.ethereum(viem `custom()` 트랜스포트) + 데모 지갑(`VITE_DEMO_MNEMONIC` env 주입, chainId 31337 전용, 역할 선택). 기본값은 Hardhat 공개 기본 mnemonic(로컬 전용).
- `src/chainGuard.ts` — **모든 쓰기 경로의 관문**: chainId ≠ 31337이면 제출 차단(E02 단위 테스트, D-055).
- 쓰기 흐름: 지갑 서명 → 전송 → receipt 대기 → Read API로 상태 동기화. 쓰기 코드는 지갑 경계에만 존재한다(계획서 §5.3).

### 11.3 SSE 클라이언트 (Dashboard)

`EventSource`로 `/api/v1/events/stream`(same-origin 프록시, D-045)에 접속한다 — `ready`의 `lastEventId` 이후 `event` 메시지만 추가하고, 연결 끊김 시 30초 폴링이 폴백이다. no-replay·heartbeat 상세는 D-049.

### 11.4 E2E (`portal/e2e/`)

| 파일 | 내용 |
|---|---|
| `e01-happy-path.ts` | 9단계: 생성→ACK→검토시간 경과→실행 + 거부 경로 + 이중 실행 차단 + API 동기화 + actionHash 교차검증 |
| `e02-guards.ts` | 9단계: chainGuard 단위(31337/1/11155111/137/8453) + NotRequester/NotAuditor/NotExecutable/WrongStatus + actionHash 교차검증 |
| `helpers.ts` | 공통 하니스 — chain:hardhat 클라이언트, `evmMine`, `pollUntil(mineEachTick)`(D-052), 커스텀 에러 선언 ABI(D-054), `expectRevert`(오류 사슬 매칭) |

실행: `npm run e2e:e01` / `npm run e2e:e02`(Node 24 type-stripping, 상대 import는 `.ts` 확장자 필수). 브라우저 자동화 의존 없음 — UI는 수동 체크리스트로 보완(D-051, 제한 사항: README «P5»).

### 11.5 배포 구성 (dev)

- compose.dev.yaml `portal` 서비스: hardhat 이미지 재사용(D-047), `command: npx vite --host`, working_dir `/app/portal`, 호스트 `127.0.0.1:5173` 한정(D-038 계승), backend `service_healthy` 의존.
- env: `VITE_DEMO_MNEMONIC`(공개 기본값, D-048)·`VITE_RPC_URL=http://127.0.0.1:8545`·`RS_PROXY_TARGET=http://backend:3000`.
- Vite: dev 프록시 `/api`·`/health` → backend(D-045), HMR 폴링 워치(D-046), `allowedHosts: ["portal", "localhost"]`(Vite 7 Host 헤더 검증).

### 11.6 한계 (의도된 범위 축소)

- 브라우저 자동화 없음 — UI 레이어는 수동 체크리스트 + typecheck/build 가드(D-051).
- E01/E02는 메인 DB·체인에 행을 추가한다(개발 산출물 — PROGRESS «P5»에 내역 기록).
- 데모 모드에는 공개 Hardhat mnemonic이 번들에 인라인된다 — 31337 로컬 체인일 때만 무해(D-048).
- SSE는 단일 인스턴스·no-replay·무인증(공개 읽기 전용) — P7 운영 배포에서 재평가.