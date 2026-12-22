# Record Seal — Ethereum PoC

> **A shared trust layer for the internet.**
>
> 요청용 서명 키가 침해되더라도 독립적인 감사 기회와 거부권이 유지되는지를 Ethereum에서 실증한다.

- 계획서: [Record-Seal-Ethereum-PoC-PLAN.md](./Record-Seal-Ethereum-PoC-PLAN.md)
- 작업 목록: [docs/TASKS.md](./docs/TASKS.md) | 진행 기록: [docs/PROGRESS.md](./docs/PROGRESS.md) | 의사결정: [docs/DECISIONS.md](./docs/DECISIONS.md)
- 로컬 테스트 절차(사용자 가이드): [docs/LOCAL-TESTING.md](./docs/LOCAL-TESTING.md)
- Sepolia 배포 런북: [docs/SEPOLIA.md](./docs/SEPOLIA.md) (P6 완료 — Registry/Vault Etherscan verified, E03 5권리 근거 수집)
- 아키텍처: [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | 위협 모델: [docs/SECURITY.md](./docs/SECURITY.md)
- 에이전트 지침: [AGENTS.md](./AGENTS.md)

**현재 상태: P6 완료 (Sepolia 배포·실증)** — RecordSealRegistry `0x5AAf...8b46` · RecordSealVault `0xaAb5...e106` Sepolia 배포 + Etherscan 소스 검증(Exact Match). E03 5개 권리(인지·감사·검토시간·거부·실행) Explorer 근거 전부 통과 — [docs/SEPOLIA.md](./docs/SEPOLIA.md) · [docs/PROGRESS.md](./docs/PROGRESS.md) «P6». 로컬 스택(P1~P5: 컨트랙트 26 passing, monitor 23, backend 22, E01/E02 E2E PASS) 유지. 다음: P7(운영 배포 — 별도 승인 범위).

## 요구 사항

| 항목 | 버전 | 비고 |
|---|---|---|
| OS | Windows 11 + Docker Desktop | WSL 불필요 (Hyper-V Linux 컨테이너) |
| Docker Engine | 29.x 확인 | `docker version`으로 확인 |
| Docker Compose | v5.6.1 확인 | `docker compose version` |
| git | 2.56.x 확인 | |
| Node (컨테이너) | 24 LTS (`node:24-bookworm-slim`) | 빌드/테스트는 전부 컨테이너에서 실행 |
| Node (호스트) | 선택 | 호스트에는 node_modules를 설치하지 않는다 |

호스트 PowerShell에서 `npm`/`npx` 실행 정책 오류가 나면 `npm.cmd`/`npx.cmd`를 사용한다. 이 프로젝트의 표준 workflow는 컨테이너 실행이다.

## 빠른 시작 (PowerShell)

```powershell
cd C:\works\localLLM\sas

# 1) Compose 설정 검증
docker compose -f compose.yaml -f compose.dev.yaml config

# 2) 이미지 빌드 (npm ci + solc 사전 캐싱 + 샘플 컴파일 — 최초 1회, 외부 네트워크 필요)
docker compose -f compose.yaml -f compose.dev.yaml build hardhat

# 3) 샘플 컨트랙트 테스트 (Solidity forge-std 3건 + viem/node:test 2건)
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat test

# 4) 로컬 RPC 노드 시작 (chain ID 31337)
docker compose -f compose.yaml -f compose.dev.yaml up -d hardhat
docker compose -f compose.yaml -f compose.dev.yaml ps

# 5) RPC 확인 (호스트 → 컨테이너)
$b = '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}'
(Invoke-RestMethod -Uri http://127.0.0.1:8545 -Method Post -ContentType 'application/json' -Body $b).result
# → 0x7a69  (31337)
#   주의: PS 5.1에서 curl.exe -d "..."는 따옴표 깨짐 문제가 있다. Invoke-RestMethod를 사용한다.

# 6) viem 기반 RPC 스모크 (컨테이너 내부)
docker compose -f compose.yaml -f compose.dev.yaml exec -T hardhat node scripts/check-node.ts

# 7) typecheck
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx tsc --noEmit

# 8) 로컬 시나리오 CLI — 감사 흐름 전체 재현·입증 (노드 up 상태에서, 컨테이너 내부 실행)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -e RS_RPC_URL=http://hardhat:8545 hardhat node ../packages/sdk/src/scenario.ts
# → 5스텝 [PASS] + 요약, 실패 시 exit 1 (상세: packages/sdk/README.md)

# 9) PostgreSQL 시작 (P4-a — 호스트 포트 미노출, 컨테이너 네트워크 전용)
docker compose -f compose.yaml -f compose.dev.yaml up -d postgres

# 10) DB 마이그레이션 적용 (컨테이너 내부, DATABASE_URL은 compose 네트워크 기준)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  hardhat node migrate.ts
# → 적용/skip 건수 출력, 재실행 idempotent, 적용된 파일 변경 시 exit 1 (체크섬 가드)

# 11) 테스트 DB(record_seal_test) 준비 + 마이그레이션 (복구/삭제 테스트용, AGENTS.md)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  hardhat node scripts/ensure-test-db.ts --migrate

# 12) DB 확인 (exec만 허용 — 포트 미노출 정책)
docker compose -f compose.yaml -f compose.dev.yaml exec -T postgres psql -U record_seal -d record_seal -c "\dt"

# 13) Monitor (P4-b) — 컨트랙트 배포 후 vault 등록 → 이벤트 수집 → 온체인 검증
#     (체인이 비어 있으면: 배포 + 매니페스트 생성이 선행된다)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/blockchain `
  hardhat npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network localhost
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/blockchain hardhat npm run export-manifest

docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/register-vault.ts /app/deployments/local.json

# 데모 시나리오(요청→ACK/거부/실행) 생성 후 1회 수집 — 신규 이벤트·outbox 발송 요약 출력
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor `
  -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/demo-scenario.ts
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/run-once.ts

# projection ↔ 온체인 검증 (전 필드 + actionHash, 실패 시 exit 1)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal `
  -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/verify-requests.ts

# 14) Monitor 상시 서비스 (읽기 전용 — 포트 미노출, 폴링 루프)
docker compose -f compose.yaml -f compose.dev.yaml up -d monitor
docker compose -f compose.yaml -f compose.dev.yaml logs monitor --tail 10

# 15) Monitor 테스트 (M01~M03 — record_seal_test 전용, 가드 내장)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal_test `
  -e RS_RPC_URL=http://hardhat:8545 hardhat npm test

# 16) Read API (P4-c) — 읽기 전용 Fastify, 호스트 127.0.0.1:3000 한정
docker compose -f compose.yaml -f compose.dev.yaml up -d backend
curl.exe http://127.0.0.1:3000/health/ready
# → {"status":"ready","checks":{...}}  (DB가 비어 있으면 503 not_ready — migrations missing)
curl.exe "http://127.0.0.1:3000/api/v1/requests?limit=5"
curl.exe http://127.0.0.1:3000/api/v1/monitor/status

# 17) Read API 테스트 (record_seal_test 전용 + 읽기 전용 src 스캔 가드)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/backend `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal_test `
  hardhat npm test

# 18) Portal (P5) — 감사 포털: 호스트 127.0.0.1:5173 (Vite dev, /api·/health → backend 프록시, D-045)
docker compose -f compose.yaml -f compose.dev.yaml up -d portal
# → http://127.0.0.1:5173 — Dashboard(#/), Audit(#/audit), RequestDetail(#/requests/:id), Demo(#/demo, SIMULATION 배지)
#   데모 지갑 모드는 VITE_DEMO_MNEMONIC(Hardhat 공개 기본값, chainId 31337 전용 — D-048)으로 동작, 지갑 확장 불필요

# 19) Portal typecheck + 프로덕션 빌드 (컨테이너)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/portal hardhat npx tsc --noEmit
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/portal hardhat npx vite build

# 20) E01/E02 E2E (hardhat + backend가 떠 있어야 함 — 메인 DB·체인에 행이 추가된다)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/portal `
  -e RS_RPC_URL=http://hardhat:8545 -e RS_API_BASE=http://backend:3000 hardhat node e2e/e01-happy-path.ts
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/portal `
  -e RS_RPC_URL=http://hardhat:8545 -e RS_API_BASE=http://backend:3000 hardhat node e2e/e02-guards.ts
# → 각각 "ALL 9 STEPS PASSED" + exit 0. 수동 UI 체크리스트: docs/PROGRESS.md «P5»
#   호스트에 node_modules가 설치된 경우 루트 별칭: npm run portal / portal:check / portal:build / e2e:e01 / e2e:e02

# 주의: 이미지 재빌드 후 `up -d`는 의존 컨테이너를 재생성한다 — hardhat(in-memory 체인)이
# 재생성되면 체인이 소실된다. 전체 복구 절차(ignition 재배치 → vault 재예치 → 인덱스 테이블
# TRUNCATE → monitor 재시작): docs/PROGRESS.md «P5» 인시던트

# 중지
docker compose -f compose.yaml -f compose.dev.yaml down
# package-lock.json을 바꾼 경우 (named volume 재시딩 — pgdata 포함, 로컬 DB 전체 초기화):
docker compose -f compose.yaml -f compose.dev.yaml down -v
```

## 로컬 엔드포인트

| 도구 | 주소 | 비고 |
|---|---|---|
| Hardhat RPC | http://127.0.0.1:8545 | 호스트 localhost 한정, chain ID 31337 |
| RPC (컨테이너 내부) | http://hardhat:8545 | 이후 단계 서비스(Monitor/API)용 |
| PostgreSQL (컨테이너 내부) | postgres://record_seal:record_seal@postgres:5432/record_seal | **호스트 포트 미노출** (계획서 §9) — 접속은 `exec -T postgres psql` |
| Read API | http://127.0.0.1:3000 | 호스트 localhost 한정 (P4-c) — 읽기 전용 GET + SSE 스트림(/api/v1/events/stream, P5), rate limit 분당 120/IP |
| Portal | http://127.0.0.1:5173 | 호스트 localhost 한정 (P5) — Vite dev 서버, /api·/health는 컨테이너 네트워크 backend로 프록시 |

테스트 계정: Hardhat 기본 20개 (account[0] `0xf39f...2266`, 각 10000 ETH). **테스트 전용 계정이며 다른 네트워크에서 사용하면 안 된다.**

PostgreSQL dev creds(record_seal/record_seal)는 로컬 PoC 전용 고정 값이며 실제 기밀이 아니다. 운영(P7)에서는 다른 자격증명 + Compose secrets/서버 파일로 교체한다 (.env.example «P4» 참조). 복구/삭제 테스트는 `record_seal_test` DB에서만 수행 (AGENTS.md).

## 프로젝트 구조

```
record-seal (저장소 루트)
  AGENTS.md                      에이전트 개발 지침
  Record-Seal-Ethereum-PoC-PLAN.md  추진 계획서 (기준 문서)
  compose.yaml                   공통 Compose (hardhat 서비스)
  compose.dev.yaml               개발 오버라이드 (127.0.0.1:8545/3000/5173 노출 + postgres/monitor/backend/portal 서비스)
  compose.prod.yaml              운영 Compose (P7 — GHCR 이미지 전용, ports 없음, 서버 적용 대기)
  docker/                        운영 이미지 Dockerfile (P7)
    Dockerfile.app               hardhat·monitor·backend 공유 런타임 이미지
    Dockerfile.portal            portal 정적 서빙 이미지 (vite build → vite preview)
  .env.example                   환경 변수 예시 (P4 Monitor/API RS_* + P5 Portal VITE_* 변수 문서화)
  package.json                   npm workspaces 루트 (단일 lockfile)
  blockchain/                    컨트랙트 워크스페이스 (@record-seal/blockchain)
    Dockerfile                   node:24-bookworm-slim 개발 이미지
    hardhat.config.ts            Hardhat 3 설정 (solc 0.8.39)
    contracts/RecordSealRegistry.sol  요청 기록·감사 상태 전이·소비 검증
    contracts/RecordSealVault.sol     ETH 예치·요청·원자적 실행
    contracts/libraries/ActionHash.sol  행위 해시 인코딩 규약
    contracts/RecordSeal.t.sol        C01~C11 인수 기준 테스트
    contracts/Counter.sol        샘플 컨트랙트 (회귀 기준, D-017)
    contracts/Counter.t.sol      Solidity 테스트 (forge-std)
    test/ActionHash.ts           크로스 언어 인코딩 벡터 테스트 (viem)
    test/Counter.ts              viem/node:test 테스트
    ignition/modules/RecordSeal.ts   로컬 배포 모듈 (Registry→Vault→bind)
    scripts/check-node.ts        RPC 스모크 (viem)
    scripts/export-manifest.ts   Ignition 산출물 → 배포 매니페스트 생성
    scripts/healthcheck-rpc.mjs  컨테이너 healthcheck
    scripts/boot-prod.ts         운영 부트 스크립트 (P7 — 기동 시 배포·매니페스트·입금 시드, 멱등)
  packages/sdk/                  viem 기반 로컬 시나리오 CLI (@record-seal/sdk, D-018)
    src/scenario.ts              5스텝 감사 흐름 재현·검증 (체인 ID 31337 가드)
    src/actionHash.ts            actionHash 규약 v1 viem 미러
  database/                      DB 스키마·마이그레이션 워크스페이스 (@record-seal/database)
    migrations/001_initial_schema.sql  테이블 7종 (events uq, checkpoint NULLS NOT DISTINCT 등)
    migrate.ts                   커스텀 러너 — 파일당 트랜잭션·sha256 체크섬 가드·idempotent
    scripts/ensure-test-db.ts    record_seal_test 준비 + --migrate (파괴적 문 없음)
  monitor/                       읽기 전용 체인 이벤트 Monitor (@record-seal/monitor, P4-b)
    src/index.ts                 상시 폴링 루프 (재시작 체크포인트 복원·reorg 검사·우아 종료)
    src/indexer.ts               runOnce — 증분 getLogs·events ON CONFLICT·체크포인트 원자 저장
    src/projection.ts            requests_projection 재계산 (§8.3 규칙 + 비가역 가드)
    src/outbox.ts                notification_outbox 드레인 (결정론적 notification_id, 채널 log)
    src/config.ts backoff.ts notificationId.ts abi.ts log.ts  설정·순수함수·유틸
    scripts/register-vault.ts    감시 vault 등록 (온체인 정책 조회·교차검증)
    scripts/run-once.ts          1회 수집 러너 (점검·데모용)
    scripts/verify-requests.ts   projection ↔ 온체인 전 필드 검증
    scripts/demo-scenario.ts     데모 하니스 (31337 가드, 공개 테스트 계정)
    test/                        단위+통합 테스트 (M01~M03, record_seal_test 가드)
  backend/                       읽기 전용 Read API (@record-seal/backend, P4-c)
    src/app.ts                   buildApp() — 9개 라우트(GET 8 + SSE 스트림 1, D-049) + 구조화 오류 + CORS
    src/index.ts                 부팅(DB/RPC 점검 → listen) + 우아 종료
    src/config.ts rateLimit.ts errors.ts log.ts  설정·rate limit·오류·로그
    test/api.test.ts             inject 기반 18건 (record_seal_test 가드)
    test/sse.test.ts             SSE 2건 — ready no-replay + 라이브 push (실 listen 포트)
    test/readonly.test.ts        읽기 전용 src 스캔 가드 (쓰기 SQL·개인키 env 부재)
  portal/                        감사 포털 (@record-seal/portal, P5)
    src/main.tsx App.tsx router.ts        엔트리·레이아웃·해시 라우터 (D-044)
    src/screens/                 Dashboard·Audit·RequestDetail·Demo (SIMULATION 배지)
    src/wallet.ts walletContext.tsx actions.ts   지갑 소스 2종 + ack/veto/execute 지갑 서명
    src/chainGuard.ts            모든 쓰기 경로의 체인 가드 (chainId 31337 전용, D-048)
    src/chain.ts api.ts hooks.ts format.ts styles.css   RPC/API 클라이언트·폴링 훅·포맷·블랙 테마
    e2e/                         E01/E02 결정론적 viem E2E + 공통 하니스 (D-051·D-052)
    vite.config.ts               dev 프록시 (D-045)·HMR 폴링 (D-046)·allowedHosts
  deployments/                   배포 매니페스트 — example만 커밋, 생성물은 무시 (D-020)
    local.example.json           로컬 매니페스트 예시
  .agents/skills/                Hardhat 공식 에이전트 스킬 (참고용)
  .github/workflows/ci.yml       CI smoke (빌드/테스트/RPC)
  docs/                          TASKS / PROGRESS / DECISIONS / ARCHITECTURE / SECURITY
```

P6~P7에서 `nginx/`, `compose.prod.yaml`이 추가된다 (계획서 §7 트리 참조). → P7에서 `compose.prod.yaml`·`docker/`가 추가됨 (아래 «운영 배포» 절).

## 운영 배포 (P7 — 완료, 2026-12-22 가동)

공개 데모: **https://demo.sas-security.site** — AWS Lightsail Sydney 2GB 위 Coolify v4.7.13이 **GHCR 이미지 pull 전용**으로 실행한다 (서버에서 빌드하지 않음). 데모 체인은 스택 내 Hardhat 노드(chainId 31337, 인메모리 — D-074)다. 라우팅: `/`→portal, `/api`·`/health`→backend, `/rpc`→hardhat (Coolify 경로 기반, TLS 자동 — D-075).

포털 페이지 뷰 통계는 **Cloudflare Web Analytics**(비쿠키·익명 집계, `portal/index.html`의 beacon 스크립트)로 수집한다 — 방문자 수 확인 목적이며 개인 식별이나 쿠키 배너 대상(쿠키 미사용)이 아니다.

```powershell
# 배포 절차 (수동 — D-076): main push로 GHCR 이미지가 갱신된 뒤
# Coolify UI(SSH 터널 localhost:8000 경유)에서 앱 «Deploy» 클릭.
# 서버에서 직접 확인:
docker ps                                    # 프로덕션 5개 컨테이너 healthy 확인
curl.exe -fsS https://demo.sas-security.site/health/ready
```

- 이미지는 main push 시 CI가 빌드·push한다 (`ghcr.io/ganadara135/record-seal-poc-app|portal:sha-<short>` + `:latest`). 웹훅 자동 배포는 보류다 — Coolify 웹훅 URL의 8000 포트 HTTP 평문 문제가 방화벽 정책(22/80/443)과 충돌하기 때문이며, Coolify UI «Deploy» 수동 클릭으로 대체한다 (D-076).
- **서버 재시작 시 데모 데이터가 전부 소실된다** (인메모리 체인 — 컨트랙트는 재기동 시 자동재배포·재시드되지만 데모 중 생성된 요청 내역은 복구되지 않음). 공개 자료에 이 한계를 명시한다.
- 상세 실행 결과·위험: [docs/P7-DEPLOY-PLAN.md](./docs/P7-DEPLOY-PLAN.md) §9

## 개발 규칙 요약

- 빌드/테스트/typecheck는 **컨테이너에서** 실행한다. 호스트에는 node_modules를 설치하지 않는다.
- 의존성 변경은 루트 `package-lock.json` 하나로 관리한다. lockfile 변경 시 이미지 재빌드 + `down -v`가 필요하다.
- `.env`, 실제 키, 토큰, DB 덤프는 커밋하지 않는다. `.env.example`에만 예시를 둔다.
- 작업 전후로 `docs/TASKS.md`, `docs/PROGRESS.md`, `docs/DECISIONS.md`를 갱신한다.
- P6(Sepolia 배포) 이전에는 배포 명령을 실행하지 않는다. 온라인 서버 생성도 별도 승인 범위에서만.

## 보안 주의

- 로컬 RPC는 `127.0.0.1`에만 노출한다. 운영 환경에서는 노출하지 않는다.
- Hardhat 테스트 계정 키는 공개된 기본값이다. 로컬/테스트 전용으로만 사용한다.
- Portal 데모 지갑 모드(`VITE_DEMO_MNEMONIC`)는 chainId 31337일 때만 활성화된다 — 기본값은 Hardhat 공개 테스트 mnemonic이고, build 산출물(dist)에 인라인되는 것은 로컬 전용이다. 실제 개인키는 env 주입으로도 Git에 커밋하지 않는다 (D-048).
- PoC는 요청용 키의 단독 침해를 가정하며, 모든 암호분석 위협을 해결한 완성 보안 제품이 아니다.

## 라이선스

[MIT](./LICENSE) © 2026 kcod
