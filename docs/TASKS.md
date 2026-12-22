# TASKS — Record Seal Ethereum PoC

계획서(Record-Seal-Ethereum-PoC-PLAN.md §8) 기반의 단계별 작업 목록.
상태 표시: `[x]` 완료 / `[~]` 진행 중 / `[ ]` 시작 전

---

## P1 — 개발 환경 구축 (12/21–12/23) ✅ 완료

**인수 기준**: 새 PC에서 빌드/로컬 RPC/샘플 테스트 실행 가능; 문서와 lockfile 존재.

- [x] Git 저장소 초기화 — `.gitignore`, `.gitattributes`(LF 정규화), `.dockerignore`
- [x] 호스트 환경 확인 — Docker Desktop 4.96.3 (Engine 29.9.2), Compose v5.6.1, git 2.56.1, 호스트 Node 26.13.0 (참고용; 빌드는 컨테이너 Node 24)
- [x] Hardhat 3 공식 템플릿(`node-test-runner-viem`) 기반 스캐폴드 — hardhat 3.25.0, hardhat-toolbox-viem 5.0.7, solc 0.8.39, TypeScript 6.0.3, viem 2.58.14, forge-std v1.17.0
- [x] npm workspaces 루트 + `blockchain` 워크스페이스, 단일 lockfile (`package-lock.json`, lockfileVersion 3)
- [x] 샘플 컨트랙트 `Counter.sol` + Solidity 테스트(forge-std) + viem/node:test 테스트
- [x] Dockerfile (`node:24-bookworm-slim`) — npm ci + solc 이미지 사전 캐싱 + 샘플 컴파일
- [x] `compose.yaml`(공통) + `compose.dev.yaml`(개발: 127.0.0.1:8545 한정 노출) — `hardhat` 서비스 dual-purpose (up=RPC 노드, run --rm=일회성 명령)
- [x] `.env.example` — P1 필수 변수 없음, Sepolia 변수는 P6용 주석 플레이스홀더
- [x] RPC 스모크 스크립트 `scripts/check-node.ts` (viem) + healthcheck `scripts/healthcheck-rpc.mjs`
- [x] CI smoke workflow `.github/workflows/ci.yml` 작성 — 로컬 등가 명령은 실행 완료, GitHub 실제 실행은 원격 저장소 생성 후
- [x] 문서 — README, TASKS, PROGRESS, DECISIONS
- [x] 검증 실행 기록 (상세: docs/PROGRESS.md)
  - [x] 컨테이너 테스트: **5 passing** (Solidity 3 + node:test 2)
  - [x] typecheck: `tsc --noEmit` **0 오류**
  - [x] RPC: 컨테이너 healthy, 호스트에서 chainId `0x7a69`(31337), 계정 20개 확인
  - [x] `check-node.ts` OK (exit 0)

**제외 범위 (P1에서 하지 않음)**: Record Seal 컨트랙트 구현(P2), Sepolia 배포(P6), 온라인 서버, compose.prod.yaml(P7).

---

## P2 — Registry/Vault 핵심 (12/24–12/27) ✅ 완료

**인수 기준**: 요청·확인·대기·거부·정상 실행 테스트 통과. → **통과 (24 passing: Solidity 20 + node:test 4)**

- [x] 위협 모델 문서화 — docs/SECURITY.md 초안 (역할/권한, 공격 시나리오 T1~T12, 한계 명시)
- [x] Registry 컨트랙트 — recordRequest/getRequest/acknowledge/veto/canExecute/consume + verifyActionHash
- [x] Vault 컨트랙트 — deposit/receive, requestTransfer, execute (원자적 검증·소비·전송)
- [x] ACK 상태 전이 — Pending → Acknowledged → Executed/Vetoed (+ 파생 Expired), 경계 `>=` 비교 고정
- [x] 이벤트 — RequestCreated/Acknowledged/Vetoed/Consumed, VaultTransferExecuted (requestId·vault indexed)
- [x] actionHash 인코딩 규약 + 테스트 벡터 — docs/ARCHITECTURE.md §4 + 크로스 언어 상수 (Solidity ↔ viem). packages/shared 워크스페이스는 P3 SDK 때로 연기 (D-016)
- [x] Ignition 배포 모듈 (로컬) — RecordSealModule: Registry → Vault → setVault(1회 바인딩)
- [x] C01~C11 해당 단위/통합 테스트 — contracts/RecordSeal.t.sol 17건 + test/ActionHash.ts 2건 + 기존 Counter 5건(Solidity 3 + node:test 2)

**제외 범위**: Veto Mode 비교 Vault(후속), packages/shared SDK·배포 매니페스트(P3).

---

## P3 — 불변 조건·경계 테스트 + viem SDK (12/28–1/3) ✅ (2026-12-20 완료)

**인수 기준**: 금액·수취인 변경 방지, 중복 실행 방지, 원자성 입증; 로컬 시나리오 CLI.

- [x] 경계 시간 테스트 (executableAt/expiresAt >= 경계, C08) — P2에 이미 구현(test_C08_* 4건)
- [x] 실패 수신자/잔고 부족 revert 테스트 (C09), 재진입/동시 요청 (C11) — P2에 이미 구현 + P3 보강 2건 추가(원자성: 실패가 요청을 소비하지 않음/충전 후 동일 요청 성공/재실행 차단, 불변성: Executed 이후 행위 필드·actionHash 불변)
- [x] 배포 매니페스트 (deployments/local.example.json) — export-manifest 스크립트 포함. 컨트랙트 필드명은 용어 일관성 위해 `contracts.registry`
- [x] packages/sdk — viem 기반 로컬 시나리오 CLI (5스텝 5/5 PASS, 12.3s)

---

## P4 — PostgreSQL + Monitor + API (1/4–1/7) ✅ 완료 (2026-12-20)

**인수 기준**: API 중단 및 DB 초기화 후 독립 기록 복원. → **통과 (2026-12-20)** — P4-c 인수 데모에서 API 중단·DB DROP/CREATE 후 migrate + register-vault(from_block 0) + run-once로 events 9/projection 3 완전 복원, verify-requests 3/3 PASS. 상세: docs/PROGRESS.md «P4-c»

- [x] database/migrations 스키마 — P4-a: 테이블 8종(chain_configs, vaults, events, requests_projection, indexer_checkpoints, notification_outbox, notification_delivery + 러너용 schema_migrations), 커스텀 러너 `database/migrate.ts`(파일당 트랜잭션·sha256 체크섬 가드·idempotent), `database/scripts/ensure-test-db.ts`(record_seal_test 격리 + --migrate), compose `postgres` 서비스(postgres:16-alpine, 호스트 포트 미노출, healthcheck) — 상세: docs/PROGRESS.md «P4-a», 의사결정 D-021~D-025
- [x] Monitor — P4-b: `monitor` 워크스페이스(viem+pg, 읽기 전용 — 개인키 없음/트랜잭션 전송 없음), getLogs 증분 폴링(5000블록 청크 분할)·체크포인트(재시작 overlap 10블록 재스캔)·events ON CONFLICT 중복 제거·projection(§8.3 규칙)·outbox(결정론적 notification_id, channel 'log')·reorg 감지/canonical 재구성, 등록/검증/1회수집/데모 스크립트, compose `monitor` 서비스 — M01~M03 테스트 23건 통과, 상세: docs/PROGRESS.md «P4-b», 의사결정 D-026~D-031
- [x] Read API (Fastify) — P4-c: `backend` 워크스페이스(`@record-seal/backend`, fastify+pg+viem, 읽기 전용 — SELECT만 실행, 쓰기 경로 물리 부재를 src 스캔 테스트로 강제), GET /health/live·/health/ready(DB+마이그레이션+RPC, RPC 미설정 시 'skipped')·/api/v1/networks·/vaults/:address(정책+요청 요약+live 잔고)·/requests(필터+offset 페이지네이션, limit≤200)·/requests/:id(이벤트 이력 조인)·/monitor/status(체크포인트 lag+outbox 요약+최근 발송)·/events(JSON 폴링), rate limit(분당 120/IP 고정 창)+URL 길이 상한(414)+구조화 오류 `{error:{code,message}}`, compose `backend` 서비스(127.0.0.1:3000 한정) — inject 테스트 20건 통과, SSE는 P5로 연기(D-032), 상세: docs/PROGRESS.md «P4-c», 의사결정 D-032~D-042

---

## P5 — Portal (1/8–1/10) ✅ 완료 (2026-12-20)

**인수 기준**: E2E 정상/거부, 시뮬레이션 표시, 모바일 UI 검증. → **통과 (2026-12-20)** — E01(정상·거부) 9단계·E02(체인·계정·상태 가드) 9단계 전부 PASS(결정론적 viem 스크립트, exit 0), Demo 화면 SIMULATION 배지 상시 표시, 모바일 media query UI(수동 체크리스트 포함). 상세: docs/PROGRESS.md «P5», 의사결정 D-043~D-055

- [x] React + Vite Dashboard/Audit/Action 화면 — `portal/` 워크스페이스(React 19 + Vite 7 + viem, D-043): Dashboard(SSE 라이브 이벤트 피드 + 30초 폴링 갱신), Audit(상태 필터 목록), RequestDetail(요청 상세·이벤트 타임라인·행위 해시 교차검증), 해시 라우터(D-044), 블랙 테마·모바일 media query, ETH 단위 + wei 툴팁
- [x] 지갑 서명(acknowledge/veto/execute), receipt 확인 — window.ethereum(viem custom) + 데모 지갑 모드(VITE_DEMO_MNEMONIC, 31337 전용 가드 D-048) 역할 선택, 모든 쓰기 경로 chainGuard, receipt 대기 → Read API 상태 동기화
- [x] Interactive Demo (SIMULATION 명시) — `#/demo`: SIMULATION 배지 상시 표시, 데모 지갑으로 요청 생성→감사 확인→거부/실행 전 과정 재현(D-050 예외). 메인 체인·DB에 행이 추가됨을 화면에 고지
- [x] E01/E02 테스트 — 결정론적 viem E2E 스크립트 + 수동 UI 체크리스트(D-051, 브라우저 자동화 의존 없음): E01 9단계 PASS(생성→ACK→검토시간→실행 + 거부 경로 + 이중 실행 차단 + API 동기화), E02 9단계 PASS(chainGuard 단위·NotRequester/NotAuditor/NotExecutable/WrongStatus + actionHash 교차검증). SSE 스트림 병행 추가(D-049)

---

## P6 — Sepolia 배포·실증 (1/11–1/17) ✅

**인수 기준**: 트랜잭션 링크, 주소·ABI·배포 블록 문서, 공개 기록 시연.

**실행 완료 (2026-12-21)** — 상세 근거 표·재현 명령: [docs/PROGRESS.md](./PROGRESS.md) P6 절, 런북: [docs/SEPOLIA.md](./SEPOLIA.md)

- [x] Sepolia 전용 테스트 지갑·RPC 준비 — RPC 실측·지갑/faucet 안내·재현 명령은 docs/SEPOLIA.md §2~§3 참조. 요청자·감사자 키 분리 확인(.env 주입)
- [x] Ignition 배포 + Etherscan 소스 검증 — Registry `0x5AAf315832dcaED8b620C73C52B7Cf836d858b46`(블록 12377080) / Vault `0xaAb5565bee3bf8237BD11369193030bAb3C4e106`(블록 12377085), 양쪽 Etherscan verified. 배포 모듈 `blockchain/ignition/modules/RecordSealSepolia.ts`(정책 300/86400, 감사자 키 파생 D-059)
- [x] 주소 매니페스트 — `deployments/sepolia.json` 생성(gitignore 대상, 배포 tx·블록 포함), example은 placeholder 유지. 온체인 재검증 7/7 통과
- [x] E03: Explorer에서 5개 권리 확인 근거 수집 — 5권리 전부 tx 근거 확보(인지·감사·검토시간 revert·거부 revert·실행+이체), 근거 표: PROGRESS.md P6 §6. 스크립트 `blockchain/scripts/e03-sepolia.ts`(D-061·D-063)

---

## P7 — 운영 배포 (1/18–1/24) ✅ 완료 (2026-12-22)

**인수 기준**: demo.sas-security.site HTTPS + healthcheck, 재시작/롤백.

- [x] compose.prod.yaml (비루트, 읽기 전용 fs, healthcheck, restart, secrets) — hardhat 노드 서비스(31337) 포함, RPC는 동일 origin 프록시·원시 포트 미노출 (D-074) — Coolify «Managed by Coolify»로 서버 적용 완료
- [x] 체인 기동 시 컨트랙트 자동 배포 + 입금 재시드 (인메모리 재시작 복구, 멱등) — `blockchain/scripts/boot-prod.ts`, 서버에서 컨테이너 restart로 재검증(2026-12-22)
- [x] 서버·리버스 프록시·DNS + TLS — Lightsail Sydney 2GB(13.237.186.125) + Coolify v4.7.13(D-075) + Gabia A 레코드 + Let's Encrypt 자동 발급, 방화벽 22/80/443만 개방
- [x] GHCR 이미지 빌드, CI/CD — ci.yml «images» 잡 실제 빌드·push 검증 완료(커밋 65e47d5, CI green). «deploy» 잡은 제거 — 웹훅 자동화 보류, 수동 Deploy 전환(D-076)
- [x] D01/D02 테스트 — D01: 공개 HTTPS(포털 200, /health/ready, /rpc eth_chainId=31337, /api/v1 정상) + 8545/5432/8000 외부 비노출 확인. D02: hardhat 컨테이너 restart → boot-prod 재실행(재배포·매니페스트·시드) 검증 (2026-12-22, 상세: P7-DEPLOY-PLAN.md §9)

---

## P8 — 독립성 실증·공개 (1/25–1/31) 🔄

**인수 기준**: 재현 가능한 공개 패키지, 사용자 직접 검증, 실증 결과표.

- [x] 별도 Monitor/RPC 위치 실증 (M04) — 사용자 PC Docker의 외부 Monitor(자체 DB) + 감사 CLI로 공개 데모의 backend·portal 중지 상태에서 조회·거부·실행 검증 (2026-12-22, 상세: P8-VERIFICATION.md §1)
- [x] 복구·성능·보안 검토 — 성능 실측(인덱싱 반영 ~2–8초, 중복 0건)·전 단계 인수 기준 결과표·제한 사항 정리 (2026-12-22, P8-VERIFICATION.md §2–§4)
- [ ] 공개 자료 (영상, 테스트 결과표, 제한 사항) — 결과표·제한 사항은 P8-VERIFICATION.md 작성 완료. 잔여: 공개 영상(사용자 제작), 사용자 직접 검증, 라이선스 검토 후 공개 범위 확정
- [ ] 후속: Monitor 체인 리셋 대응 보강 — checkpoint가 chain head보다 ahead면 «체인 리셋»으로 판정하고 되돌아가야 함 (2026-12-22 OOM 사건 중 크래시 루프 실측, 상세: PROGRESS «incidents»)

---

### 우선 개발 순서

P1 → P2 → P3 핵심 경로. P1 완료(2026-12-20), P2 완료(2026-12-20), P3 완료(2026-12-20), P4 완료(2026-12-20, P4-a·P4-b·P4-c), P5 완료(2026-12-20), P6 완료(2026-12-21, Sepolia 배포·검증·E03), P7 완료(2026-12-22, Lightsail+Coolify 공개 데모 가동). 다음: **P8 독립성 실증·공개**.
