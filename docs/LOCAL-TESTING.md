# 로컬 테스트 절차 (사용자 가이드)

> 로컬 스택(Hardhat 31337 + PostgreSQL + Monitor + Read API + Portal)을
> 직접 기동하고 전체 감사 흐름을 테스트하는 절차 모음이다.
> 모든 명령은 저장소 루트(`C:\works\localLLM\sas`)의 PowerShell에서 실행한다.
>
> 작성: 2026-12-21 (P6 완료 시점 기준). 명령 원본: [README «빠른 시작»](../README.md).

## 0. 전제 조건

| 항목 | 확인 명령 | 비고 |
|---|---|---|
| Docker Desktop 실행 중 | `docker version` | Hyper-V Linux 컨테이너 모드, WSL 불필요 |
| compose 설정 | `docker compose -f compose.yaml -f compose.dev.yaml config` | 오류 없으면 정상 |
| 서비스 상태 | `docker compose -f compose.yaml -f compose.dev.yaml ps` | 아래 §1 |

호스트에는 Node.js·node_modules가 **필요 없다** — 모든 빌드/테스트는 컨테이너에서 실행된다.

로컬 정책 값(고정): **reviewDelay=120초, maxValidity=3600초** (계획서 §3.2 로컬 컬럼).
역할 계정(Hardhat 공개 기본 mnemonic 파생): Deployer/Executor=account[0], **Auditor=account[1]**, **Requester=account[2]**, Recipient=account[3].

## 1. 스택 기동

### 1-1. 이미 켜져 있는 경우

이 저장소에서 작업 직후라면 5개 컨테이너가 이미 up일 수 있다:

```powershell
docker compose -f compose.yaml -f compose.dev.yaml ps
```

기대 출력(요약): `hardhat`·`postgres`·`backend`가 `(healthy)`, `monitor`·`portal`은 `Up`.
`Up`이 아니면:

```powershell
docker compose -f compose.yaml -f compose.dev.yaml up -d
```

### 1-2. 완전 처음부터 (체인이 비어 있는 경우)

이미지 빌드는 최초 1회(외부 네트워크 필요, 수 분):

```powershell
docker compose -f compose.yaml -f compose.dev.yaml build hardhat
docker compose -f compose.yaml -f compose.dev.yaml up -d
```

그 후 §4(전체 데모 흐름)의 **배포 단계부터** 시작한다 — 체인이 비어 있으므로 컨트랙트 배포가 선행된다.

### 1-3. 서비스 확인

```powershell
# RPC (31337)
$b = '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}'
(Invoke-RestMethod -Uri http://127.0.0.1:8545 -Method Post -ContentType 'application/json' -Body $b).result
# → 0x7a69

# Read API
curl.exe http://127.0.0.1:3000/health/ready
# → {"status":"ready",...}  (DB 마이그레이션 전이면 503 — §4-3 참조)

# Portal
curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:5173/
# → 200
```

## 2. 자동 테스트 한눈에 (명령 → 기대 결과)

| # | 테스트 | 명령 | 기대 결과 |
|---|---|---|---|
| 1 | 컨트랙트 (C01~C11 + actionHash 벡터) | `docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat test` | **26 passing**, exit 0 |
| 2 | typecheck (전 워크스페이스) | `docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx tsc --noEmit` | exit 0, 출력 없음 |
| 3 | SDK 시나리오 CLI (감사 흐름 5스텝) | `docker compose -f compose.yaml -f compose.dev.yaml run --rm -e RS_RPC_URL=http://hardhat:8545 hardhat node ../packages/sdk/src/scenario.ts` | 5스텝 `[PASS]`, exit 0 |
| 4 | Monitor (M01~M03 + 단위) | `docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal_test -e RS_RPC_URL=http://hardhat:8545 hardhat npm test` | **23 pass / 0 fail** |
| 5 | Read API (라우트 + SSE + 읽기 전용 가드) | `docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/backend -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal_test hardhat npm test` | **22 pass / 0 fail** |
| 6 | E01 E2E (정상·거부 전 경로) | `docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/portal -e RS_RPC_URL=http://hardhat:8545 -e RS_API_BASE=http://backend:3000 hardhat node e2e/e01-happy-path.ts` | **ALL 9 STEPS PASSED**, exit 0 |
| 7 | E02 E2E (체인·계정·상태 가드) | `docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/portal -e RS_RPC_URL=http://hardhat:8545 -e RS_API_BASE=http://backend:3000 hardhat node e2e/e02-guards.ts` | **ALL 9 STEPS PASSED**, exit 0 |

주의:
- 테스트 4·5는 `record_seal_test` DB를 사용(메인 DB 무영향). **E01/E02(6·7)는 메인 DB·체인에 요청 행을 추가한다** (의도된 데모 데이터).
- E01/E02는 hardhat·backend 컨테이너가 떠 있어야 하며, 컨테이너 내부에서는 `RS_API_BASE=http://backend:3000`이 필수다 (`127.0.0.1:3000`으로는 접근 불가).
- PS 5.1에서 docker 진행 메시지로 빨간 `NativeCommandError`가 떠도 **성공 판정은 출력 내용과 exit code로** 한다.

## 3. 수동 UI 테스트 (Portal, http://127.0.0.1:5173)

브라우저에서 portal을 열고 직접 감사 흐름을 조작한다.
지갑 확장 없이 **데모 지갑 모드**가 동작한다(`VITE_DEMO_MNEMONIC` = Hardhat 공개
기본 mnemonic, chainId 31337 전용 — compose.dev.yaml에 설정됨, D-048).
데모 모드는 헤더에서 역할(Deployer/Executor·Auditor·Requester·Recipient)을
고르는 드롭다운으로 전환된다.

### 3-1. 화면 둘러보기 (지갑 없이)

| 화면 | 경로 | 확인할 것 |
|---|---|---|
| Dashboard | `http://127.0.0.1:5173/#/` | Vault 잔액·정책(120초/3600초), 요청 목록(SSE 실시간 + 30초 폴링), Monitor 상태(lag) |
| Audit | `#/audit` | 상태별 요청 목록, 필터·페이지 |
| Request 상세 | 목록에서 행 클릭 | projection ↔ 온체인 상태 나란히 비교, 행위 필드(ETH+wei), actionHash·검증 결과, 이벤트 타임라인, 「실행가능」 시각 |
| Interactive Demo | `#/demo` | **로컬 31337 체인 위 전체 라이프사이클 안내 흐름** — SIMULATION 배지는 «테스트 ETH 전용» 뜻이다 (아래 3-2) |
| Flow | `#/flow` | 전체 흐름 안내 — 역할·키 분리, **mermaid 시퀀스 다이어그램(CDN 11.17.2 실렌더링)**, 6스텝 흐름(거부 분기 포함), 5개 권리 매핑 표, mermaid 원본(접이식 복사) |

### 3-2. 데모 지갑으로 전체 라이프사이클 (권장 — `#/demo`)

Demo 화면은 **실제 서명·실제 트랜잭션**으로 로컬 체인에서 전체 흐름을 진행한다
(요청 생성 → 인덱싱 대기 → ACK → 검토시간 카운트다운 → 실행 → 영수증).
SIMULATION 배지는 «로컬 테스트 체인의 테스트 ETH»임을 표시하지 메인넷/실자산이 아니다.

1. `#/demo` 이동 → **Start with demo wallet (Requester)** 클릭 (기본 역할 Requester=account[2]).
2. **Vault 잔고가 0이면** 화면의 fund 버튼으로 0.01 ETH 예치 (신규 체인에서는 필수 — 로컬 배포 모듈은 초기 예치를 하지 않는다).
3. **요청 생성**: 수취인(기본값 Recipient=account[3])·금액(기본 0.001 ETH)·유효기간(기본 600초) 입력 → Create → 트랜잭션 해시 확인.
4. **인덱싱 대기**: Monitor가 1~2초 내 수집 — 화면이 자동으로 다음 단계(감사 확인)로 넘어가는지 확인. Dashboard `#/`에서도 status=pending으로 실시간 반영 확인.
5. **Auditor로 전환**: «Act as» 드롭다운에서 Auditor(account[1]) 선택 → **Acknowledge** → 상태 `acknowledged`, 「실행가능」 시각 = ackAt + **120초**로 갱신, 카운트다운 표시 확인.
6. **검토시간 경과 전** Requester로 **Execute** 시도 → 컨트랙트 revert(ReviewPending) — UI에 오류가 표시되는지 확인 (거부 가능한 설계의 핵심, E02가 자동 검증).
7. 카운트다운 종료 후 **Execute** → 상태 `executed`, Vault 잔고 감소, 수취인 잔고 증가 확인.
8. 거부 경로: 새 요청 생성 → Auditor 전환 → **Veto** → 상태 `vetoed` → Execute 시도 시 revert 확인.

### 3-3. RequestDetail 화면에서의 감사 조작 (선택)

목록에서 요청을 열어 상세 화면에서도 Acknowledge/Veto/Execute 버튼으로 조작할 수
있다 — 단, **요청 생성(requestTransfer)은 Demo 화면에서만** 제공한다.
감사 버튼은 연결 계정이 Registry의 auditor(account[1])일 때만 활성화된다
(아니면 비활성 + 안내 문구 표시).

### 3-4. 체인 가드 확인 (선택)

MetaMask 등을 켠 상태에서 데모 지갑 모드로 연결하면 지갑의 chainId가 31337이
아니면 모든 쓰기 버튼이 차단된다(chainGuard, D-048). 데모 지갑 모드는 31337 전용이다.

## 4. 전체 데모 흐름 (체인이 비어 있을 때 — CLI 재현)

§1-2처럼 빌드 후 서비스를 띄운 상태(체인 신규)에서 순서대로 실행한다.
**체인에 이미 데이터가 있다면 이 절의 배포~등록 단계는 건너뛴다**
(재배포하면 주소가 바뀌고 기존 인덱스와 어긋난다).

```powershell
# 4-1) 컨트랙트 배포 (Registry → Vault → one-shot setVault, 정책 120/3600)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/blockchain `
  hardhat npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network localhost

# 4-2) 배포 매니페스트 생성 (deployments/local.json)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/blockchain hardhat npm run export-manifest

# 4-3) DB 마이그레이션 + 테스트 DB 준비 (최초 1회)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  hardhat node migrate.ts
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  hardhat node scripts/ensure-test-db.ts --migrate

# 4-4) Monitor에 감시 vault 등록
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/register-vault.ts /app/deployments/local.json

# 4-5) 데모 시나리오 (vault 예치 + 요청→ACK→검토시간→실행/거부 하니스, 31337 가드)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor `
  -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/demo-scenario.ts

# 4-6) 1회 수집 (monitor 상시 서비스가 켜져 있으면 자동 수행되므로 선택)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/run-once.ts

# 4-7) projection ↔ 온체인 전 필드 검증 (실패 시 exit 1)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/verify-requests.ts
# → 요청별 PASS (전 필드 + actionHash 대조)
```

이후 §3(Portal UI)로 이어지면 전체 흐름을 눈으로 확인할 수 있다.

## 5. 독립 기록 복원 테스트 (P4 인수 기준 재현)

«API 중단 및 DB 초기화 후에도 온체인 기록만으로 복원되는가»를 직접 본다.
**이 테스트는 메인 DB(record_seal)의 데이터를 모두 지운다** — 로컬 전용이므로
무해하지만, 데모 데이터를 아낀다면 §4로 재생성하면 된다.

```powershell
# 5-1) DB만 초기화 (체인·컨테이너는 유지 — down -v는 체인까지 초기화하므로 사용 금지, D-041)
docker compose -f compose.yaml -f compose.dev.yaml exec -T postgres `
  psql -U record_seal -d postgres -c "DROP DATABASE record_seal WITH (FORCE);"
docker compose -f compose.yaml -f compose.dev.yaml exec -T postgres `
  psql -U record_seal -d postgres -c "CREATE DATABASE record_seal OWNER record_seal;"

# 5-2) 초기화 직후 API는 503 (마이그레이션 미적용) — 정상 동작 확인
curl.exe -i http://127.0.0.1:3000/health/ready
# → HTTP 503, "Migrations not applied"

# 5-3) 독립 복원: 마이그레이션 → vault 재등록 → Monitor 재수집 (온체인이 진실 공급원)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  hardhat node migrate.ts
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/register-vault.ts /app/deployments/local.json
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/run-once.ts

# 5-4) 복원 검증
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/verify-requests.ts
curl.exe http://127.0.0.1:3000/health/ready   # → 200 ready
curl.exe "http://127.0.0.1:3000/api/v1/requests?limit=5"
```

기대: 배포 블록부터 전체 재스캔으로 이벤트·projection이 전량 복원되고
verify-requests가 전부 PASS한다. 참고 기록: [docs/PROGRESS.md](./PROGRESS.md) «P4-c».
주의: DROP 중 monitor가 한 번 크래시할 수 있으나 `restart: unless-stopped`가
자동 복구한다 (D-042).

## 6. 중지·재기동·주의사항

```powershell
# 중지 (데이터 보존 — 재기동하면 그대로 이어감)
docker compose -f compose.yaml -f compose.dev.yaml down

# 재기동
docker compose -f compose.yaml -f compose.dev.yaml up -d
```

| 주의 | 설명 |
|---|---|
| `down -v` 사용 금지(기본) | named volume까지 삭제 — **체인·DB·의존성 볼륨 전체 초기화**. package-lock.json을 바꾼 경우에만 필요하며, 이 경우 §4 전체(배포~등록)를 다시 해야 한다 |
| 이미지 재빌드 후 `up -d` | hardhat 컨테이너가 재생성되며 **in-memory 체인이 소실**된다. 복구: ignition 재배치 → vault 재예치 → 인덱스 테이블 TRUNCATE → monitor 재시작 (상세: docs/PROGRESS.md «P5» 인시던트) |
| postgres는 호스트 미노출 | 접속은 `docker compose ... exec -T postgres psql -U record_seal -d record_seal` (계획서 §9) |
| 파괴적 테스트는 record_seal_test | 복구·삭제·통합 테스트는 테스트 DB에서만 수행 (AGENTS.md). 테스트 4·5의 가드가 이를 강제 |

## 7. 트러블슈팅

| 증상 | 원인·해결 |
|---|---|
| PS에서 `npm`/`npx` 실행 정책 오류 | `npm.cmd`/`npx.cmd` 사용 (또는 컨테이너 실행으로 대체 — 표준 workflow) |
| docker 명령 후 빨간 `NativeCommandError` | PS 5.1이 stderr 진행 메시지를 오류로 표시 — 출력 내용·exit code로 판정 |
| `/health/ready` 503 | DB 마이그레이션 미적용(§4-3) 또는 postgres 미기동 — `ps` 확인 후 `up -d postgres` |
| Portal 목록이 비어 있음 | monitor 미기동(수집 안 됨) 또는 체인 미배포(§4 선행) — `logs monitor --tail 10` 확인 |
| Portal에서 쓰기 버튼 비활성 | 지갑 chainId ≠ 31337 — 데모 지갑 모드 사용(§3-2) 또는 메타마스크를 31337에 추가 |
| Demo에서 Execute가 ReviewPending 오류 | 검토시간(ackAt + 120초) 미경과 — **설계된 동작** (카운트다운 확인 후 재시도) |
| Demo 3단계 Acknowledge 버튼이 안 보임 | ① 요청 생성 직후 **인덱싱 대기**(통상 <2초, 3초 폴링) — 완료 후 버튼 표시(대기 중 안내 문구 표시됨). 수초 이상 정지면 아래 «스텝 2 정지» 행 참조 ② **페이지 새로고침은 세션을 초기화** — 3스텝에 «No request in this page session yet» 안내가 뜨면 1단계에서 요청 재생성(기존 요청은 Audit에 보관) |
| Demo가 스텝 2(인덱싱 대기)에서 영구 정지 | **수정됨(D-068)**: 과거 원인은 confirmations=1 + Hardhat 온디맨드 채굴 — 마지막 블록이 «미확정»으로 보류되어 인덱싱되지 않음 → `compose.dev.yaml`의 `RS_CONFIRMATIONS=0`으로 해결(monitor 컨테이너 재생성 필요). 재발 시: `logs monitor`의 스캔 상한(`head − confirmations`)과 체크포인트 진행 여부 확인 |
| 요청 실행 시 이체 실패(잔고 부족) | 신규 체인은 Vault 잔고 0 — Demo 화면의 fund 버튼(0.01 ETH) 또는 §4-5 demo-scenario로 예치 |
| E01/E02가 API 연결 단계에서 실패 | `RS_API_BASE=http://backend:3000` 누락 — 컨테이너에서는 `127.0.0.1:3000`으로 backend에 접근할 수 없다 |
| 체인 head와 DB 체크포인트 차이가 큼 | monitor 재시작 후 catch-up 중 — `logs monitor`에서 스캔 진행 확인 |

## 관련 문서

- 전체 빠른 시작(20단계): [README «빠른 시작»](../README.md)
- 아키텍처·컴포넌트: [docs/ARCHITECTURE.md](./ARCHITECTURE.md)
- 단계별 실행 기록·인시던트: [docs/PROGRESS.md](./PROGRESS.md)
- Sepolia(테스트넷) 배포·실증: [docs/SEPOLIA.md](./SEPOLIA.md)
- 의사결정 이력: [docs/DECISIONS.md](./DECISIONS.md)