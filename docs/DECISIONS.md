# DECISIONS — Record Seal Ethereum PoC

설계/환경 의사결정 기록. 설계가 바뀌면 이 문서를 갱신한다.

---

## D-001 — 저장소 루트 = 기존 작업 디렉터리

- **결정**: 계획서 §7의 `record-seal/` 트리를 `C:\works\localLLM\sas` 루트에 그대로 적용한다. 별도 하위 디렉터리를 만들지 않는다.
- **이유**: 계획서와 AGENTS.md가 이미 이 디렉터리에 존재하며, 트리 최상위 항목(PLAN 문서, AGENTS.md, compose 파일 등)이 모두 맞기 때문.
- **영향**: 프로젝트 이름은 package.json 기준 `record-seal`, 디렉터리명은 `sas` 유지.

## D-002 — 테스트 러너: node:test + viem (공식 템플릿)

- **결정**: Hardhat 3 공식 템플릿 `node-test-runner-viem` 사용 — `@nomicfoundation/hardhat-toolbox-viem` 5.0.7, node:test 러너, Solidity 테스트는 forge-std.
- **이유**: Hardhat 3 권장 조합(공식 문서). mocha/vitest 대비 의존성이 적고 템플릿과 일치시켜 향후 업그레이드 마찰을 줄인다.
- **대안**: mocha+chai (Hardhat 2 관습) — 템플릿 기본값이 아니므로 기권.

## D-003 — 컨테이너 Node 24 LTS, 호스트 Node는 부차적

- **결정**: 빌드/테스트/typecheck 이미지는 `node:24-bookworm-slim` (Linux/amd64). 호스트 Node 26.13.0은 검증 참고용으로만 사용.
- **이유**: 계획서 요구(Node 24 LTS 기반 이미지). Hardhat 3 요구사항(Node >= 22.13.0) 충족. Windows 호스트와 컨테이너 간 Node 버전 차이를 컨테이너 기준으로 통일.

## D-004 — 호스트에 node_modules 미설치, 단일 lockfile

- **결정**: npm workspaces 루트 + `blockchain` 워크스페이스. lockfile은 호스트에서 `npm install --package-lock-only`로 생성하고, 설치는 컨테이너 `npm ci`로만 수행. 호스트에는 node_modules를 두지 않는다.
- **이유**: 계획서 «빌드/테스트는 컨테이너». Windows/Linux 바이너리(esbuild, solc 등) 혼재 방지.
- **주의**: lockfile 변경 시 → 이미지 재빌드 + `docker compose down -v` (named volume 재시딩). README에 명시.

## D-005 — compose 서비스 구성: `hardhat` dual-purpose

- **결정**: `hardhat` 서비스 1개가 기본 명령으로 RPC 노드를 실행하고(`up -d`), 일회성 명령은 `run --rm hardhat <cmd>`로 오버라이드한다. dev 포트(127.0.0.1:8545)는 compose.dev.yaml에서만 노출.
- **이유**: 계획서의 명령 예시(`run --rm hardhat npx hardhat test`, 로컬 RPC 127.0.0.1:8545, 컨테이너 내부 RPC)를 그대로 충족. 서비스 수를 minimal하게 유지.
- **이름 참조**: 계획서의 "컨테이너 내부 RPC http://hardhat:8545"와 동일하게 유지됨.
- **후속**: P4~P7에서 postgres/api/monitor/portal/nginx, compose.prod.yaml 추가.

## D-006 — node_modules named volume + solc 이미지 사전 캐싱

- **결정**: 소스는 bind mount, `node_modules`는 Linux named volume. Dockerfile 빌드 단계에서 `npm ci` + `hardhat build`(solc 다운로드/컴파일)를 수행해 solc 바이너리를 이미지(`/root/.cache/hardhat-nodejs`)에 캐싱한 뒤 artifacts/cache/types는 제거.
- **이유**: 계획서 «bind mount는 소스만, node_modules는 named volume». 런타임에 solc 재다운로드 불필요 → 테스트 반복 속도 향상 및 런타임 네트워크 의존 감소.
- **트레이드오프**: 이미지 최초 빌드는 외부 네트워크 필요. lockfile 변경 시 volume 재시딩 필요(D-004).

## D-007 — zod advisory (npm audit high) 수용

- **현상**: `npm audit` high 12건 — 전부 `zod <4.6.6` (Hardhat 종속 체인 transitive: hardhat-zod-utils 등). GHSA-mrhx-c7xc-m3w5 (과대 제약 컬렉션 검증 시 메모리 고갈).
- **결정**: P1에서는 수정하지 않고 기록. `npm audit fix --force`의 제안(hardhat 2.30.0 설치)은 **거부** — 핵심 도구 다운그레이드이며 advisory 수정이 아님.
- **이유**: dev 도구 체인(로컬 신뢰 입력 검증)이며 배포 산출물/런타임 서비스 노출 없음. zod 4.6.6+ overrides는 Hardhat 내부 zod 3.x 호환성 미검증 → 위험.
- **후속**: hardhat/zod 업데이트 확인 시 재평가. 운영 단계(P7)에서 재감사.

## D-008 — lockfile git+ssh → git+https 교체

- **현상**: npm이 `forge-std` github 의존성을 `git+ssh://git@github.com/...`로 resolved에 기록 (템플릿 scaffold에서도 동일 재현). SSH 키가 없는 Docker 빌드/CI에서 설치 실패 위험.
- **결정**: lockfile의 resolved URL을 `git+https://github.com/foundry-rs/forge-std.git#f3dae6e...`(동일 커밋)로 교체하고 Docker 빌드로 검증.
- **주의**: 향후 `npm install`(재해소) 시 ssh로 되돌아갈 수 있음 → lockfile은 `npm ci` 기준으로 관리하고, 변경 시 이 결정을 재확인.

## D-009 — .gitattributes LF 정규화

- **결정**: `* text=auto eol=lf` — 저장소 내 개행은 LF. Windows 호스트 + Linux 컨테이너 혼용 환경의 개행 요동 방지 (계획서 «경로/개행 검증» 항목).

## D-010 — 템플릿 부속 파일 처리

- **제거**: `scripts/send-op-tx.ts` (OP 스택 샘플 — P1 범위 밖, 멀티체인은 이후 단계), `CLAUDE.md` (루트 AGENTS.md로 대체).
- **보존**: `.agents/skills/hardhat*` (Hardhat 공식 에이전트 스킬 — 참고 문서로 유용), `hardhatOp` 네트워크 정의 (시뮬레이션만 포함, 비용 없음).
- **보존**: sepolia 네트워크 정의 — `configVariable` 기반이므로 env 없이 참조되지 않으며, P6 이전에는 실행하지 않는다 (TASKS 명시).

## D-011 — 샘플 컨트랙트는 Counter 유지

- **결정**: P1의 "샘플 컨트랙트 테스트"는 템플릿의 `Counter.sol`(Solidity test + viem test)로 검증한다. Record Seal Registry/Vault는 P2에서 구현.
- **이유**: P1 목표는 환경/체인/RPC/테스트 파이프라인 검증이며, 도메인 컨트랙트와 환경 구축을 섞으면 실패 원인 분리가 어려움.

## D-012 — healthcheck/RPC 스모크 스크립트

- **결정**: `scripts/healthcheck-rpc.mjs` (compose healthcheck, eth_blockNumber), `scripts/check-node.ts` (viem 기반 RPC 스모크, chainId 31337 강제).
- **이유**: 컨테이너 상태를 자동 판정하고, 호스트→컨테이너 RPC 경로를 반복 검증 가능한 형태로 고정. CI smoke(workflow)에서도 재사용.

---

# P2 결정 (2026-12-20)

## D-013 — OpenZeppelin ReentrancyGuard 도입

- **결정**: `@openzeppelin/contracts` ^5.6.1을 devDependency로 추가하고 `ReentrancyGuard`만 사용. 수작업 guard는 기권.
- **이유**: 재진입 차단은 P2의 핵심 불변 조건(C11) — 검증된 구현을 쓰는 것이 hand-rolled guard보다 안전. OZ는 solc 0.8.39와 호환(5.x 요구사항 >=0.8.20 충족).
- **파생 작업**: lockfile 변경 → 이미지 재빌드 + `docker compose down -v` (D-004 절차 그대로 수행 완료).
- **제한**: 그 외 OZ 기능(Upgradeable, AccessControl 등)은 사용하지 않음 — PoC는 non-upgradeable 고정 설계.

## D-014 — Registry↔Vault 바인딩: 배포자 전용 1회 setVault

- **문제**: Registry는 Vault 주소를, Vault는 Registry 주소를 생성자에서 필요로 하는 순환 의존.
- **결정**: Registry 생성자는 정책만 받고, `setVault`(배포자 전용, 1회, 이후 영구 고정)를 별도 호출로 분리. Ignition 모듈이 배포 후 `m.call(registry, "setVault", [vault])`로 자동 실행.
- **이유**: 계획서 §4 "초기 배포 과정에서 연결을 단 한 번만 확정하고 이후 변경 불가"를 직접 충족. 임의 주소의 선행 바인딩(프레런) 위험도 배포자 전용으로 차단.
- **대안**: 결정론적 address 사전 계산(복잡도 높음), Vault 생성자 셀프 바인딩(누가 먼저 부르는지 경쟁 조건) — 기권.

## D-015 — 유효기간/검토시간 경계 규칙

- **결정**: 요청 시 `reviewDelay < validity <= maxValidity` (엄격 초과). ACK 시 `ackAt + reviewDelay < expiresAt` 재확인(`AckTooLate`). 실행 가능 판정은 `ts >= ackAt + reviewDelay` ∧ `ts < expiresAt`.
- **이유**: 계획서 §3.2 "최소 검토시간 초과 유효기간 요구", "ACK 시점에 ackAt + reviewDelay < expiresAt인지 확인", ">= 비교로 경계 명시"를 그대로 구현. 경계값은 C08 테스트로 고정.
- **영향**: `validity == reviewDelay` 요청은 거부 — 데모/문서에 명시.

## D-016 — actionHash 크로스 언어 검증 방식 (packages/shared 연기)

- **결정**: 인코딩 규약은 `contracts/libraries/ActionHash.sol`(온체인 단일 진실 공급원) + `docs/ARCHITECTURE.md` §4(스펙)로 관리. 검증은 고정 벡터 상수를 Solidity 테스트와 viem 테스트 양쪽에 박아 상호 대조. `packages/shared` 워크스페이스는 P3 SDK 때 생성.
- **이유**: P2 필수 범위는 "규약 + 테스트 벡터"이며, 독립 패키지 추상화는 P3 CLI에서 실제 사용 패턴이 정해진 뒤 하는 편이 낫다. 벡터 상수 방식은 양측 구현 drift를 즉시 잡는다.
- **규약 요약**: `keccak256(abi.encode(ACTION_TYPE, chainId, registry, vault, requester, recipient, amount, nonce, policyId, expiresAt))` — 필드 변경은 버전 태그 v2로만.

## D-017 — Counter 샘플 유지

- **결정**: P1의 `Counter.sol`/`Counter.t.sol`/`test/Counter.ts`는 삭제하지 않고 유지.
- **이유**: 템플릿 스캐폴딩 회귀 기준(빌드/러너/체인 무결성)으로 유용. Record Seal 테스트(`RecordSeal.t.sol`)와 공존하며 실행 시간 영향 미미. P3 이후 정리 검토.

---

# P3 결정 (2026-12-20)

## D-018 — packages/sdk: 순수 viem 시나리오 CLI (hardhat 의존 없음)

- **결정**: `packages/sdk` 워크스페이스를 추가하고, 로컬 시나리오 CLI(`src/scenario.ts`)는 **viem만 사용**한다(hardhat 없음). 컨트랙트는 `blockchain/artifacts`의 abi+bytecode로 직접 배포하고, 계정은 Hardhat 기본 mnemonic 파생(`addressIndex`)으로 결정론적으로 얻는다.
- **이유**: 계획서 §8 P3 "viem SDK" — P4~P5의 Monitor/API/Portal이 재사용할 오프체인 패턴(read/write/파생 requestId/해시 재계산)을 하드코딩 없는 형태로 확립. hardhat 의존을 피하면 이후 서비스에서 동일 코드가 그대로 쓰인다.
- **안전 가드**: chain ID 31337 아니면 즉시 exit 1, mnemonic 파생 계정이 노드 `eth_accounts`와 불일치하면 즉시 exit 1(테스트 키 오사용 방지 — 계획서 §2).
- **검증 방식**: 스텝별 PASS/FAIL + 요약, 실패 시 exit 1. 검토시간은 시간 조작 RPC 없이 실제 대기(10s 정책) — 노드는 tx 시점에만 블록을 생성하므로 대기 후 더미 tx로 체인 시계를 진행시킨다.
- **파생**: `src/actionHash.ts`는 ActionHash.sol 규약 v1의 viem 미러 — 필드/도메인 상수 변경 시 Solidity·test/ActionHash.ts·sdk 세 곳 동시 갱신 필수.

## D-019 — Ignition 배포는 `localhost` 상주 네트워크 사용

- **결정**: `hardhat.config.ts`에 `localhost` HTTP 네트워크를 추가(RS_LOCALHOST_RPC_URL, 기본 `http://hardhat:8545`)하고, 배포 산출물이 필요한 흐름(Ignition → 매니페스트)은 `--network localhost`로 실행한다.
- **이유**: HH3 Ignition 산출물(`ignition/deployments/chain-<chainId>/`)은 상주 HTTP 네트워크에만 생성되고 edr in-memory(`hardhatMainnet`)에는 생성되지 않는다(공식 문서 + 실측 확인). 매니페스트 생성 스크립트는 이 산출물을 입력으로 한다.
- **주의**: in-memory 네트워크 배포는 시뮬레이션 목적(테스트)에만 사용 — 산출물이 남지 않는다.

## D-020 — 배포 매니페스트: 예시만 커밋, 생성물은 무시

- **결정**: `deployments/local.example.json`만 커밋하고, 실제 생성물 `deployments/local.json`은 `.gitignore`(`deployments/*` + `!deployments/*.example.json`)로 제외한다. 생성은 `blockchain/scripts/export-manifest.ts`(Ignition 산출물 입력, chain ID 인자)가 담당. 온체인 상태가 진실 공급원이며 매니페스트는 복구 가능한 인덱스다(계획서 §3.3).
- **부수 수정**: 기존 `.gitignore`의 `ignition/deployments/` 패턴은 루트 고정(anchored)이라 `blockchain/ignition/deployments/`를 커버하지 못한다(git check-ignore로 실측) → 워크스페이스 경로로 수정.
- **이유**: 매니페스트에 로컬 주소를 커밋하면 노드 재기동(상태 초기화) 후 stale 주소를 참조하는 오류가 생긴다. 예시로 스키마를 문서화하고 생성물은 환경별로 만든다. Sepolia 매니페스트(P6)는 같은 스키마 확장.

---

# P4-a 결정 (2026-12-20)

## D-021 — database 워크스페이스 구성 (SQL + 스크립트 전용)

- **결정**: 루트 npm workspaces에 `database` 추가 (`@record-seal/database`). 의존성은 러너 실행용 `pg` 하나이고 런타임 서비스 코드는 두지 않는다. 루트 package.json에 `migrate`/`ensure-test-db` 스크립트 별칭 추가.
- **이유**: 계획서 §7 트리의 `database/migrations/`는 스키마 중심이고, 런타임 서비스(monitor/backend)의 pg 의존성은 각 서비스가 직접 보유한다(서비스별 버전 결합). 다만 migrate 실행 스크립트가 필요한 위치라 package.json을 가진 워크스페이스가 최소 구성이다. Node 24 type stripping으로 .ts 직접 실행(packages/sdk와 동일 패턴).
- **영향**: blockchain/Dockerfile의 COPY 레이어에 `database/package.json` 추가. lockfile 갱신 → 이미지 재빌드 + `down -v` 재시딩(D-004 절차).

## D-022 — 커스텀 마이그레이션 러너 (외부 도구 기권)

- **결정**: `database/migrate.ts` 자체 구현 — `migrations/*.sql` 파일명 오름차순 적용, 파일당 단일 트랜잭션(PostgreSQL은 트랜잭션 내 DDL 허용), `schema_migrations`(version pk + sha256 checksum + applied_at) 기록, 재실행 idempotent, 적용 파일 checksum 불일치 시 경고 후 중단, 세션 advisory lock으로 동시 실행 직렬화.
- **이유**: P4-a 목적은 "스키마 + 러너 검증"이며 테이블 8종의 순수 DDL에 ORM/추상화 도구가 필요 없다. 약 130줄·의존성 1개(pg). 체크섬 가드로 "적용된 마이그레이션 불변"을 기계적으로 강제한다(변조 시 exit 1 실측 확인).
- **대안**: node-pg-migrate/drizzle/prisma — 의존성 증가와 JS 기반 마이그레이션 관례 불일치. 복잡도 증가 시(P7 이후) 재검토.

## D-023 — postgres:16-alpine, dev creds, 호스트 포트 미노출

- **결정**: compose.dev.yaml에 `postgres` 서비스 추가 — `postgres:16-alpine`(pull 확인: digest sha256:e7642ac3...), `POSTGRES_USER/PASSWORD/DB=record_seal`, `pgdata` named volume, healthcheck `pg_isready -U record_seal -d record_seal`, `restart: unless-stopped`, **호스트 포트 미노출**.
- **이유**: 계획서 §7(서비스명 `postgres`)·§9(PostgreSQL 포트 미노출 — dev도 동일 정책). PG 16은 안정 계열이면서 `UNIQUE NULLS NOT DISTINCT`(15+, indexer_checkpoints에서 사용) 지원. dev creds record_seal/record_seal은 로컬 PoC 전용 고정 값이며 실제 기밀이 아니다 — 운영(P7)에서는 다른 자격증명 + Compose secrets/서버 파일로 교체한다(.env.example «P4» 주석 명시).
- **디버깅**: `docker compose -f compose.yaml -f compose.dev.yaml exec -T postgres psql -U record_seal -d record_seal` (exec만 허용).
- **주의**: `docker compose down -v`는 pgdata도 삭제한다 — 로컬 DB 상태 전체 초기화. 이는 P4 인수 기준 "DB 초기화 후 독립 기록 복원" 테스트와 정합하며, node_modules 재시딩(D-004)과 함께 수행된다.

## D-024 — 테스트 DB 격리 (record_seal_test)

- **결정**: `database/scripts/ensure-test-db.ts` — `record_seal_test` 존재 보장(pg_database 조회 → 없으면 CREATE DATABASE, idempotent) 후 `--migrate` 인자로 마이그레이션 적용(자식 프로세스, 종료 코드 전파). 대상 DB 이름은 `record_seal_test`로 고정, 그 외 인자 거부, DROP/ALTER 등 파괴적 문은 어떤 경로로도 실행하지 않는다.
- **이유**: AGENTS.md "로컬 기록 삭제 및 장애 후 복구 테스트는 생성한 테스트 DB·테스트 계정에서만 수행" (계획서 §9). 복구/삭제 테스트가 주 DB(record_seal)를 accident로 훼손하는 것을 스크립트 수준에서 차단한다.
- **사용**: 컨테이너에서 `run --rm -w /app/database -e DATABASE_URL=... hardhat node scripts/ensure-test-db.ts --migrate`.

## D-025 — 스키마 키·정규화 결정

- **events 중복 제거 키**: `UNIQUE (chain_id, contract_address, block_hash, tx_hash, log_index)` — 계획서 §5.1 5항. 수집은 `INSERT ... ON CONFLICT DO NOTHING` 사용(P4-b). reorg로 같은 log 위치가 다른 block_hash를 가지면 새 행이 되고, canonical 여부는 projection 재계산으로 판단한다(§5.1 6항).
- **indexer_checkpoints**: `contract_address NULL = 체인 전역`, `UNIQUE NULLS NOT DISTINCT` — 기본 UNIQUE는 NULL을 서로 다른 값으로 취급해 전역 행이 중복될 수 있어 PG 15+ 구문으로 고정.
- **정규화**: 주소는 0x 소문자 hex로 저장(비교·조인 안정성, 표시 시 재계산), bytes32/해시는 char(66), 금액은 numeric(78,0) — uint256 최대치(78자리) 정확 저장.
- **상태 열**: CHECK 제약으로 값 집단 고정 — projection: pending/acknowledged/vetoed/executed, outbox: pending/delivered/failed. Expired는 파생 상태라 저장하지 않는다(컨트랙트와 동일).
- **민감정보**: 어떤 테이블에도 개인키·토큰·개인정보·알림 시드를 저장하지 않는다(계획서 §5.3). DB는 복구 가능한 인덱스이며 진실 공급원은 온체인이다.

---

# P4-b 결정 (2026-12-20)

## D-026 — monitor 워크스페이스: 읽기 전용 원칙과 의존성

- **결정**: 루트 npm workspaces에 `monitor` 추가 (`@record-seal/monitor`). 프로덕션 의존성은 `viem`(RPC/이벤트 디코드) + `pg`(저장) 둘뿐이며, **프로덕션 코드(src/, scripts/run-once.ts 등)에 개인키 import와 트랜잭션 전송 경로가 물리적으로 존재하지 않는다** — 지갑 라이브러리를 의존성에 넣지 않는 것 자체가 강제 장치다. 감사 확인·거부 등 쓰기 작업은 지갑(포털/CLI)에서 직접 서명한다(계획서 §5.3).
- **스크립트 예외**: `scripts/demo-scenario.ts`와 `test/monitor.test.ts`는 Hardhat 기본 공개 mnemonic 테스트 계정을 사용한다 — 둘 다 chain ID 31337 가드를 통과하지 못하면 즉시 중단하며, 프로덕션 경로와 디렉터리 수준으로 분리(test는 `monitor/test/`).
- **버전quirk 2건** (주석으로 코드에 명시): ① abitype 1.2.3이 human-readable `tuple(...)` 반환 형식을 거부 — 괄호 튜플 `(필드 형식, ...)` 형식을 사용(`src/abi.ts`). ② 이 viem 버전의 `parseEventLogs` 반환 타입에 `args`/`eventName`이 없다 — 런타임에는 있으므로 cast workaround(`src/indexer.ts`).
- **이유**: AGENTS.md 보안 설계 "Monitor/API는 읽기 권한 중심"을 의존성 수준에서 기계적으로 보장한다.

## D-027 — 수집 모델: 단일 전역 체크포인트 + overlap 재스캔 + 확인 블록

- **결정**: 체크포인트는 체인당 1행(`contract_address NULL`, D-025). 스캔 시작 = `checkpoint.last_block + 1 − restartOverlapBlocks`(기본 10), 끝 = `head − confirmations`(기본 1). `getLogs`는 5000블록 청크로 분할(Provider 한도 초과 방지, `splitBlockRange` 순수함수). 스캔 범위 상한을 `head − confirmations`로 두어 미확정 블록을 인덱싱하지 않는다.
- **재시작 동작**(M01): 체크포인트는 DB에 있으므로 재시작 = 새 프로세스가 같은 시작점을 재계산 — overlap 구간을 재스캔하고 `events`의 UNIQUE(D-025) + `ON CONFLICT DO NOTHING`으로 중복을 흡수한다. 체크포인트 저장은 events/projection/outbox와 **같은 DB 트랜잭션**에서 커밋해 "저장됐는데 수집이 유실"되는 상태를 만든지 않는다.
- **시작 블록**: 체크포인트가 없으면 `max(RS_FROM_BLOCK, min(vaults.from_block))` — vault 추가 등록이 기존 체크포인트를 당기거나 밀지 않는다(데모 중 0으로clamp되는 버그를 발견·제거).
- **백오프**: 폴링/RPC 오류 재시도는 지수 백오프(`computeBackoffDelay`, base 1s·상한 60s, 순수함수로 단위 테스트).
- **이유**: 계획서 §5.1 1·2항(getLogs 폴링·증분 수집). "0 중복"은 애플리케이션 로직이 아니라 DB 제약으로 보장해 테스트가 스키마 불변성에 의존한다.

## D-028 — 중복 제거 경로: events UNIQUE + 결정론적 notification_id (M02)

- **결정**: `notification_id = "0x" + sha256("record-seal:v1:" + chainId|contract|blockHash|txHash|logIndex)` — 이벤트 위치 5-tuple에서 결정론적으로 파생(`deriveNotificationId`). `notification_outbox.notification_id`의 UNIQUE 제약이 1가지 논리적 발송을 보장한다. outbox 워커는 `pending AND available_at <= now`를 LIMIT 100씩 드레인하며, 기본 채널은 `log`(JSON 1줄/알림 — stdout 구조화 로그)다.
- **재시도**: 발송 실패 시 `attempts+1` + 백오프로 `available_at` 지연, `MAX_ATTEMPTS=10` 도달 시 `failed`. 모든 시도는 `notification_delivery`에 기록(감사 추적).
- **이유**: 계획서 §5.1 5항·§5.2. 같은 이벤트를 두 번 스캔해도 events 1행/outbox 1행(M02 테스트) — 알림 ID가 이벤트 위치의 함수이므로 파생 시점·프로세스와 무관하다.

## D-029 — projection 재계산: §8.3 규칙 + STATUS_RANK 비가역 가드

- **결정**: projection은 이벤트 스트림으로부터만 재계산한다. 상태 갱신은 순위 가드(pending 0 < acknowledged 1 < vetoed/executed 2)로 **단조 상승**만 허용 — 재스캔·순서 역전으로도 vetoed/executed가 pending/acknowledged로 되돌아가지 않는다(`STATUS_RANK`, 단위 테스트). ack 시각은 `COALESCE`로 최초 ACK 고정. `RequestCreated`는 Registry가 emit하므로 로그 주소가 registry이며, projection의 vault 컬럼·vaults 조인에는 **이벤트 args의 vault 주소**를 사용한다(통합 테스트에서 이 차이를 발견·수정).
- **이유**: 계획서 §8.3 상태 규칙의 기계적 적용. "체인은 되돌아가지 않는다"는 불변식을 인덱서에도 동일하게 적용 — 컨트랙트 상태와 projection이 재스캔 후에도 어긋나지 않는다(M03이 이를 증명).

## D-030 — reorg 처리: 블록 해시 비교 + TRUNCATE 후 재구축

- **결정**: 시작 시 체크포인트 블록의 해시를 체인과 비교(`detectReorg`) — 다르면 `handleReorg`가 reorg 블록 이후 events를 삭제하고 체크포인트를 리셋한 뒤, 남은 전체 이벤트를 `(block_number, log_index)` 순으로 재생해 `requests_projection`을 TRUNCATE 후 재구축한다.
- **이유**: 계획서 §5.1 6항(정합성: 재구성 가능하면 OK). 로컬 1초 블록 환경에서는 reorg가 사실상 발생하지 않지만(실측 없음), 코드는 mainnet/Sepolia(P6) 전제를 따라야 한다. 전체 재생은 PoC 규모에서 단순하고 M03과 동일한 코드 경로를 재사용한다.

## D-031 — 테스트 전략: record_seal_test 격리 + 자체 배포 하니스 (M01~M03)

- **결정**: 통합 테스트(`monitor/test/monitor.test.ts`)는 ① `assertTestDatabase` 가드로 `record_seal_test`가 아니면 어떤 SQL도 실행하지 않는다(M03 요건 — 메인 DB 거부 단위 테스트 별도), ② 자기 컨트랙트를 viem으로 직접 배포한다(reviewDelay=2n으로 실행 경로 단축, Hardhat 체인 시계는 tx 사이 정지하므로 sleep+더미 tx 필요 — sdk scenario.ts 패턴). 단정값은 요청 tx receipts의 이벤트 args에서 직접 얻는다.
- **커버리지**: M01 = runOnce 재실행(overlap 재스캔) 후 events/outbox 행 수 불변 + 백오프 순수함수 단위 테스트, M02 = events 1행/outbox 1행/notification_id 전역 유일, M03 = TRUNCATE 후 배포 블록부터 재인덱싱 → projection 행 단위 동등 비교. 총 23건(단위 19 + 통합 4) 통과.
- **compose monitor 서비스**: hardhat과 동일 이미지·볼륨 구성 재사용, `command: node src/index.ts`, postgres `service_healthy` 의존, 포트 미노출(HTTP 서버가 아님), `restart: unless-stopped`.
- **이유**: AGENTS.md "복구 테스트는 생성한 테스트 DB에서만" — TRUNCATE 기반 M03이 메인 DB에서 실행되는 것을 가드 2중(스크립트+테스트)으로 차단.

---

# P4-c 결정 (2026-12-20)

## D-032 — SSE 연기: P4는 JSON 폴링, 스트리밍은 P5 (Portal)에서 추가

- **결정**: 계획서 §5.2의 `/api/v1/events`는 P4-c에서 **JSON 폴링 엔드포인트**(필터+페이지네이션)로만 구현한다. SSE(`text/event-stream`) 스트림은 P5(Portal)에서 추가한다 — P5는 outbox 알림 소비 경로(구독→화면 갱신)와 함께 설계하며, 그 때 SSE 엔드포인트(예: `/api/v1/events/stream`)를 병행 추가한다.
- **이유**: P4 인수 기준은 "조회 + 복구"이고 SSE는 Portal UX 최적화다. 폴링 엔드포인트의 쿼리·응답 스키마는 그대로 유지되므로 P5에서 스트림 추가가 호환성 파괴 없이 가능하다.
- **P5 연결 지점**: `buildApp()`의 라우트 등록부에 SSE 핸들러 추가, CORS는 D-037의 `RS_API_CORS_ORIGIN`에 Portal dev origin만 열면 된다.

## D-033 — 페이지네이션: offset 방식 채택 (cursor 연기)

- **결정**: `/api/v1/requests`·`/api/v1/events`는 `limit`(기본 50, 상한 200 클램프)+`offset` 방식. 응답에 `total`을 함께 반환한다.
- **이유**: PoC 데이터 규모(수천 이벤트)에서 offset의 성능 열위는 무의미하고, `total` 기반 페이지 표시가 Portal에 유리하다. 정렬은 결정론적으로 고정했다 — requests: `created_at_block DESC, request_id ASC`, events: `block_number DESC, log_index DESC` — offset 흔들림(중복/유실) 방지. 커서 페이지네이션은 데이터 규모가 커진 P7 이후 재검토.

## D-034 — 워크스페이스 간 코드 중복 허용 (log.ts·guard.ts 복사)

- **결정**: `backend/src/log.ts`는 `monitor/src/log.ts`를, `backend/test/guard.ts`는 `monitor/test/guard.ts`를 **복사**한다. `packages/shared` 공통 패키지는 만들지 않는다.
- **이유**: 공유 패키지 1개 도입을 위해 워크스페이스·빌드·Dockerfile COPY 레이어·lockfile 결합을 추가하는 것은 이 규모에서 과하다. 두 파일은 각자 진화할 수 있고(로그 포맷·가드 대상 테이블이 다름), 동기화 의도는 양쪽 주석에 명시했다. 중복이 부담스러워지는 시점(P7 운영 문서화 때)에 추출을 재검토한다.

## D-035 — rate limit: @fastify/rate-limit 대신 고정 창 자체 구현

- **결정**: `backend/src/rateLimit.ts` — per-IP 고정 창 카운터(분당 기본 120, `RS_RATE_LIMIT_PER_MIN`), `/api/*`에만 적용(health는 무제한 — 프로브 대상), 초과 시 429 + `rate_limited`, 표준 헤더 `RateLimit-Limit/Remaining/Reset` 발급. 버킷은 프로세스 메모리(Map), 10,000개 초과 시 만료 항목 스윕.
- **이유**: 계획서 §5.3의 "rate limit" 요건을 의존성 최소로 충족 — 플러그인 1개(의존 트리 수십 패키지) 대신 약 60줄. 단일 인스턴스 로컬 PoC에서 외부 스토어(Redis)는 불필요. 멀티 인스턴스(P7 이후)에서는 인스턴스별 한도로 동작하므로 그 때 교체한다.
- **한계 명시**: 인스턴스 재시작 시 카운터 리셋, 분 경계가 아닌 "요청 도착 기준 60초 창" — PoC 보호장치 목적에 충분.

## D-036 — 쿼리 파라미터 정책: 알려진 파라미터 검증, 미지 파라미터는 무시

- **결정**: 알려진 쿼리 파라미터(chainId/vault/status/limit/offset)의 값이 잘못되면 400(`invalid_query`/`invalid_address`). **알 수 없는 파라미터는 무시하고 200**을 반환한다.
- **이유**: 클라이언트(Portal)가 future 호환을 위해 임의의 메타데이터 파라미터를 보내도 파괴되지 않는다(관대함 원칙). 반면 알려진 파라미터의 오타는 조용히 빈 결과를 주는 것보다 400이 디버깅에 낫다. 주소는 대소문자 무관 입력받아 소문자로 정규화에 사용(EIP-55 혼합 표기 허용 — `0x` 접두어는 소문자 고정).

## D-037 — CORS: 기본 same-origin, 설정 시 origin 목록 허용

- **결정**: `RS_API_CORS_ORIGIN`(쉼표 목록) 미설정 시 CORS 헤더를 발급하지 않는다(same-origin만). 설정 시 목록 내 origin에만 `Access-Control-Allow-Origin` + `Vary: Origin`을 발급한다. preflight(OPTIONS) 핸들러는 두지 않는다 — P4 API는 GET만 있으므로 simple request로 충분.
- **이유**: 기본 닫힘(보수적). P5 Portal dev(Vite, http://localhost:5173)에서 열 때는 compose의 주석 처리된 env를 해제한다. credentials는 허용하지 않는다(API에 인증 쿠키가 없음).

## D-038 — 포트 정책: 컨테이너 0.0.0.0 바인드, 호스트 127.0.0.1:3000 한정

- **결정**: API 프로세스는 `API_HOST=0.0.0.0`(기본값 — 컨테이너 네트워크 수신), compose.dev.yaml은 `"127.0.0.1:3000:3000"`으로 호스트 loopback에만 노출.
- **이유**: hardhat(8545)·postgres(미노출)와 동일한 dev 노출 정책 계승. P7 운영에서는 nginx 리버스 프록 후면 배포(계획서 §7)이므로 컨테이너 바인드는 유지하고 노출만 프록시가 담당한다.

## D-039 — 읽기 전용 강제: src 스캔 테스트 (test/ 하니스 제외)

- **결정**: `backend/test/readonly.test.ts`가 `backend/src/*.ts`를 스캔해 INSERT/UPDATE...SET/DELETE/TRUNCATE/CREATE|DROP|ALTER TABLE/GRANT|REVOKE 패턴과 개인키 환경 변수 읽기(`env.*PRIVATE_KEY`) 부재를 단정한다. 쓰기 쿼리가 있는 `test/guard.ts`·시드는 하니스이므로 스캔 대상에서 제외.
- **이유**: 계획서 §5.2 "API는 읽기 전용"을 문서가 아닌 기계적 가드로 고정 — future 변경이 쓰기 경로를 추가하면 테스트가 실패한다. D-026(의존성 수준 강제)의 보강: viem은 RPC 읽기만 쓰지만 pg는 임의 SQL이 가능하므로 소스 스캔이 필요하다.

## D-040 — backend healthcheck: node fetch one-liner (curl 부재)

- **결정**: compose `backend` 서비스 healthcheck는 `node -e "fetch('http://127.0.0.1:3000/health/live')..."` one-liner.
- **이유**: 개발 이미지(node:24-bookworm-slim 계열)에 curl/wget이 없다 — 이미 포함된 node의 내장 fetch로 대체한다(의존성 0). hardhat 서비스의 `healthcheck-rpc.mjs` 패턴과 동일한 철학.

## D-041 — 인수 데모의 DB 초기화: down -v 대신 DROP/CREATE DATABASE

- **결정**: P4 인수 데모("API 중단 및 DB 초기화 후 독립 기록 복원")에서 DB 초기화는 `docker compose down -v` 대신 `exec -T postgres psql -c "DROP DATABASE record_seal WITH (FORCE); CREATE DATABASE record_seal;"`로 수행한다.
- **이유**: ① `down -v`는 pgdata 볼륨까지 삭제해 **체인 상태까지 함께 초기화된다**(실측 — down -v 후 eth_blockNumber가 0x0, 컨트랙트 재배포+매니페스트 재생성 필요). 인수 시나리오의 범위는 "DB 초기화"이지 전체 스택 재구성이 아니다. ② DROP/CREATE는 체인·컨트랙트 상태를 보존해 "온체인이 진실 공급원" 증빙에 집중할 수 있다. ③ WITH (FORCE)로 접속 중인 monitor/backend 커넥션을 끊고, 두 서비스는 새 커넥션으로 자동 복구한다.
- **관측 기록**: DROP 시 monitor는 pg의 `terminating connection due to administrator command` 오류로 **프로세스 종료**되었다(미처리 pool error 이벤트) — `restart: unless-stopped`가 자동 재시작해 복구했다(D-042).

## D-042 — monitor의 강제 접속 종료 미처리 오류: P4-c 범위에서 수정하지 않고 기록

- **관측**: D-041의 `DROP DATABASE ... WITH (FORCE)` 중 monitor의 유휴 pool 커넥션이 서버측 강제 종료되면서 pg 클라이언트가 `error` 이벤트를 방출 — monitor는 우아한 백오프 대신 프로세스가 종료됐다(`throw er; // Unhandled 'error' event`). compose의 `restart: unless-stopped`가 수 초 내 자동 재시작해 DB 복구 후 폴링을 재개했고, 데이터 정합성은 영향받지 않았다(체크포인트·UNIQUE 키로 복구, 데모 5단계에서 재확인).
- **결정**: P4-c는 backend 워크스페이스만 수정하는 범위이므로 monitor 코드를 건드리지 않는다. 우아 처리(pool `error` 리스너 추가)는 P5~P8(운영-hardening) 과제 기록으로 남긴다 — 현재 compose 재시작 정책이 실제 복구 경로로 동작함이 실측 확인됐다.
- **영향**: "DB 장애 → monitor 중단 → 자동 재시작 → 복구"가 사실상의 복구 경로다. docs/PROGRESS.md «P4-c» 데모 표에 관측 결과로 기록.

---

# P5 결정 (2026-12-20)

## D-043 — 프런트엔드 스택: React 19 + Vite 7 + plain CSS (Tailwind 미사용)

- **결정**: `portal/` 워크스페이스는 react/react-dom ^19.3.1, viem ^2.58.14, vite ^7.3.8 + @vitejs/plugin-react ^5.2.0. UI 스타일은 프레임워크 없이 plain CSS + media query(모바일)이며 Tailwind·UI 라이브러리는 쓰지 않는다. UI 텍스트는 영문, 테마는 블랙.
- **이유**: vite 7 + plugin-react 5는 호환이 확인된 안정 조합(판단 시점 기준 vite 8 페어링 미검증 — 동작 가정 금지 원칙). Tailwind는 빌드 파이프라인·설정 부담이 있어 4화면 PoC 규모에 과하다 — 단순 CSS가 검토·재현에 유리하고 D-038 계열의 "의존성 최소" 기조와 일치한다. 체인 접근은 P3/P4와 같은 viem으로 통일(ABI·해시 규약 재사용).

## D-044 — 해시 라우터 (react-router 미사용)

- **결정**: `portal/src/router.ts` — 해시 기반(#/) 초경량 라우터. 라우트: `#/`(Dashboard), `#/audit[/:status]`, `#/requests/:id`, `#/demo`.
- **이유**: 4개 라우트에 react-router는 과한 의존성이다. 해시 라우팅은 서버 rewrite 없이 정적 서빙·리버스 프록시 어디서나 동작한다 — P7 nginx 배포(계획서 §7)에서 추가 설정이 없다.

## D-045 — same-origin API 접근: Vite dev 프록시 (CORS는 계속 닫힘)

- **결정**: Portal은 `/api`·`/health` 상대 경로로 API에 접근하고, Vite dev 서버가 컨테이너 네트워크의 backend로 프록시한다(compose: `RS_PROXY_TARGET=http://backend:3000`, 호스트 직접 실행 기본값 `http://127.0.0.1:3000`). `RS_API_CORS_ORIGIN`은 주석 해제하지 않는다. Vite 7의 Host 헤더 검증 때문에 compose 네트워크 이름(`portal`)과 `localhost`를 `server.allowedHosts`에 추가했다.
- **이유**: D-037의 기본 닫힘(보수적)을 유지한다 — same-origin이므로 CORS 헤더 자체가 불필요하고 origin 혼동(호스트 5173 vs 컨테이너 프록시)이 사라진다. D-032의 "P5 연결 지점" 제안(RS_API_CORS_ORIGIN에 Portal dev origin 개방)과 D-037의 "compose env 해제" 안내는 이 결정으로 대체된다.

## D-046 — Vite HMR: 폴링 워치 고정 (Docker Desktop bind mount)

- **결정**: `server.watch.usePolling: true, interval: 500`.
- **이유**: Docker Desktop(Windows)의 bind mount는 파일 변경 이벤트 전달이 신뢰적이지 않을 수 있다(P5 개발 중 관측) — 폴링으로 변경 감지를 보장한다. 폴링 CPU 오버헤드는 감수하되 로컬 dev 한정이다.

## D-047 — Portal은 hardhat 이미지 재사용 (전용 이미지 없음)

- **결정**: compose.dev.yaml `portal` 서비스 = record-seal-hardhat 이미지 재사용, `command: npx vite --host`, working_dir `/app/portal`, 호스트 `127.0.0.1:5173` 한정(D-038 계승). `blockchain/Dockerfile`에 `COPY portal/package.json` 레이어를 추가해 npm ci가 portal 의존성까지 설치한다.
- **이유**: node 24 런타임이 이미 이미지에 포함되어 이미지 추가 없이 스택 단순성을 유지한다. 트레이드오프: dev 전용 구성 — 프로덕션 빌드 산출물(dist) 정적 서빙은 P7 nginx 단계에서 재평가한다.

## D-048 — 데모 지갑 모드: VITE_DEMO_MNEMONIC 주입 + 31337 전용 가드

- **결정**: 지갑 소스 2종 — (a) window.ethereum(viem `custom()` 트랜스포트), (b) 데모 지갑: `VITE_DEMO_MNEMONIC` 환경 변수 주입 + 역할 선택(deployer·executor / auditor / requester / recipient). 데모 모드는 chainId 31337이 아니면 비활성이고, **모든 쓰기 경로(서명·전송)에 `guardWriteChain()`이 적용된다**(`portal/src/chainGuard.ts` — E02가 단위 테스트). 기본값은 Hardhat 공개 기본 mnemonic이며 주석으로만 "로컬 전용"을 명시한다.
- **이유**: E2E·Interactive Demo가 브라우저 지갑 확장 없이 결정론적으로 재현된다. 실제 개인키는 저장소가 아닌 env 주입만으로 처리한다(하드코딩 금지). 공개 mnemonic이 Vite 번들에 인라인되는 것은 31337 로컬 체인일 때만 무해하다 — build 산출물에도 인라인됨을 문서화한다(P6 Sepolia에서는 이 모드를 절대 활성화하지 않는다).

## D-049 — SSE: `/api/v1/events/stream` (hijack + 1s 폴링, no-replay, heartbeat)

- **결정**: `reply.hijack()` 후 1초 간격 `SELECT ... WHERE id > lastId ORDER BY id ASC LIMIT 200` 폴링으로 `event: event` + 이벤트 행 JSON을 보낸다. 연결 확립 시 `event: ready` + `lastEventId`(연결 시점의 max id — **과거 이벤트 재생 없음**)를 보내고, 15초마다 heartbeat(`: ping`), 클라이언트 재시도는 `retry: 3000`. 연결 종료 시 폴링·타이머 정리. SELECT만 실행하므로 읽기 전용 원칙(D-039 src 스캔 가드)을 통과한다. rate limit은 연결 수립 시 1회만 카운트되는 장수명 요청 1건으로 처리 — 별도 예외 없음(D-035 정책 유지).
- **이유**: 계획서 §9의 "요청 이벤트 발생 후 30초 이내 포털 반영" 목표. no-replay는 Dashboard가 이미 폴링으로 보유한 초기 상태를 스트림으로 중복 받지 않게 하기 위함이다(클라이언트는 ready의 lastEventId 이후만 기대). heartbeat는 프록시·브라우저의 유휴 연결 종료를 방지한다. D-032이 예고한 P5 SSE 추가 지점(`buildApp()` 라우트 등록부)에 구현됐다.

## D-050 — Portal 본체에는 요청 생성 화면 없음 (Demo 화면 예외)

- **결정**: 요청 생성은 Portal proper 화면 없이 requester 키로 CLI/E2E에서 발생시킨다. 예외: Interactive Demo 화면(`#/demo`)은 데모 지갑으로 `Vault.requestTransfer`를 호출해 생성까지 재현할 수 있다(화면에 데모 범위임을 명시).
- **이유**: 요청 생성 동작은 이미 컨트랙트 테스트(C01~C11)와 E2E로 검증됐다. Portal의 핵심 증명은 "감사 기회·거부권" — 감사 확인·거부·실행 UI에 집중한다.

## D-051 — E2E: 결정론적 viem 스크립트 + 수동 UI 체크리스트 (브라우저 자동화 없음)

- **결정**: E01/E02는 Node 24 type-stripping으로 직접 실행하는 viem 스크립트(`portal/e2e/e01-happy-path.ts`, `e02-guards.ts`, 공통 하니스 `helpers.ts`)다. Playwright 등 브라우저 자동화 의존성은 없다. UI 레이어 검증은 README/PROGRESS의 수동 체크리스트 + typecheck/build 가드로 보완한다(제한 사항으로 문서화).
- **이유**: 무거운 의존성과 flaky 없는 결정론적 재현 — 재현 명령이 `npm run e2e:e01`/`e2e:e02` 한 줄이다. PLAN E01/E02의 핵심(지갑 제출→receipt→상태 동기화, 잘못된 제출 방지)은 체인·API 수준에서 온전히 검증 가능하다.

## D-052 — E2E 시간 여행: evm_increaseTime + evm_mine, API 동기화 폴링은 매 tick 채굴

- **결정**: 검토시간 경과 시뮬레이션은 `evm_increaseTime(reviewDelay + 30)` 후 `evm_mine`. Monitor 인덱싱 → Read API 동기화 대기 폴링은 매 tick `evm_mine`을 부르는 `mineEachTick` 옵션을 사용한다(E01의 4개 동기화 대기 모두).
- **이유**: Hardhat node는 트랜잭션이 있을 때만 블록을 채굴한다 — 빈 블록이 없으면 Monitor(확정 1블록, `head − confirmations`까지 스캔, D-027)가 볼 블록이 없어 API 동기화가 진행되지 않는다. evm_mine으로 확인용 블록을 강제 생성한다.

## D-053 — backend 테스트 직렬화: `node --test --test-concurrency=1`

- **결정**: backend `npm test`는 `node --test --test-concurrency=1 "test/*.test.ts"`.
- **이유**: `api.test.ts`와 `sse.test.ts`가 같은 테이블을 TRUNCATE/시드한다 — node --test의 기본 병렬 실행은 결정론적 충돌을 만든다(실측). 직렬화는 테스트를 완화하지 않는 결정론적 교정이다.

## D-054 — E2E ABI에 커스텀 에러 선언 포함 (viem revert 디코딩)

- **결정**: E2E의 registry/vault ABI에 `error NotAuditor()`, `WrongStatus(uint8)`, `NotExecutable(uint8)`, `NotRequester()` 등 커스텀 에러 선언을 포함한다 — Vault.execute를 통과해 전파되는 registry 에러까지 양쪽에 선언한다.
- **이유**: viem은 호출에 사용한 ABI로만 revert data를 디코딩한다 — 선언이 없으면 `0xac336ee7` 같은 selector만 보여 "어떤 가드가 revert했는지" 단정할 수 없다. 가드 검증(E02)의 정확성이 이 선언에 의존한다.

## D-055 — E02 잘못된 체인 검증 방식: chainGuard 단위 테스트 + 컨트랙트 가드 + 수동 체크리스트

- **결정**: "잘못된 체인 제출 방지"는 3중으로 검증한다 — ① UI 모든 쓰기 경로의 관문인 순수 함수 `chainGuard.ts`의 단위 테스트(31337 통과, 1·11155111·137·8453 거부, expected 오버라이드), ② 컨트랙트 수준의 계정·상태 가드 E2E(NotRequester/NotAuditor/NotExecutable/WrongStatus), ③ 수동 UI 체크리스트(지갑 네트워크를 다른 체인으로 전환 시 제출 차단). 컨테이너 스택에는 제2 로컬 체인이 없으므로 live wrong-chain 제출 재현은 ③으로 한정한다(제한 사항 문서화).
- **이유**: 제2 RPC 체인을 compose에 상시 추가하는 것은 스택 단순성 대비 이익이 작다. chainGuard는 모든 쓰기 경로의 단일 관문이라 순수 함수 단위 테스트가 핵심 보장을 직접 커버한다.

## D-056 — Sepolia RPC: publicnode 기본 + fallback 체인, blastapi·sepolia.org 제외

- **결정**: P6의 `SEPOLIA_RPC_URL` 기본값은 `https://ethereum-sepolia-rpc.publicnode.com`(API 키 불필요)으로 하고, 장애 시 `rpc.sepolia.ethpandaops.io` → `sepolia.gateway.tenderly.co` → `sepolia.drpc.org` → `1rpc.io/sepolia` 순으로 전환한다. `eth-sepolia.public.blastapi.io`(서비스 종료, HTTP 403)와 `rpc.sepolia.org`(JSON 아님 응답)는 제외 목록에 넣는다. 어떤 엔드포인트로 전환하든 사용 전 `eth_chainId == 0xaa36a7`을 재확인한다(계획서 §10.1).
- **이유**: 2026-12-20 컨테이너에서 7개 엔드포인트를 실측했다(원본 출력: docs/PROGRESS.md «P6 준비»). publicnode는 `eth_getLogs`를 주소 필터 없이 거부하지만(-32701), 주소 필터 포함 호출은 5,000블록 청크에서 정상 동작한다 — Monitor indexer가 registry+vault 주소 필터를 항상 포함하므로(`monitor/src/indexer.ts`) 호환 문제 없다. 공개 RPC의 IP당 요율 제한은 감수하고, 장시간 데모·P8 독립 Monitor 전에는 키 붙은 전용 RPC로 재고한다(런북 §2·§10).

## D-057 — Sepolia 매니페스트: example만 커밋(플레이스홀더) + policyId 공식 고정, 실제 manifest는 수동 생성

- **결정**: `deployments/sepolia.example.json`을 커밋한다 — 주소는 0플레이스홀더, 정책은 PLAN §3.2 Sepolia 컬럼(300초/86400초), `policyId`는 `ActionHash.policyId` 공식으로 계산한 고정값 `0x33d49c9d...04dce2`를 넣는다. 실제 배포 매니페스트 `deployments/sepolia.json`은 gitignore 대상이며 배포 후 example을 복사해 수동 작성한다. `export-manifest.ts`는 Sepolia에 쓰지 않는다.
- **이유**: `export-manifest.ts`는 network "hardhat-local"·정책 120/3600·Hardhat 기본 테스트 계정·출력 `deployments/local.json`이 하드코딩돼 있어 인자(chain ID)만 Sepolia에 맞춰도 나머지 로컬 값이 그대로 생성된다 — 이 준비 작업은 코드 변경이 금지되어 스크립트를 수정하지 않았고(수정 여부는 D-058 승인 항목), 대안으로 example 매니페스트 + 수동 작성 절차를 런북에 문서화했다. policyId 공식은 같은 공식으로 로컬 값(120, 3600)을 재계산해 `local.example.json`의 policyId와 일치함을 2026-12-20 컨테이너에서 검증했다(부록: docs/SEPOLIA.md §5·부록 A).

## D-058 — P6 준비 범위: 코드·배포 금지, 필요한 코드 변경 4건은 승인 후 실행으로 명시

- **결정**: P6 준비는 문서·예시 매니페스트·읽기 전용 실측으로 한정한다 — 배포 실행, git 커밋, 실행 중인 compose 서비스 변경, 기존 코드 수정을 하지 않는다. 배포에 필요한 코드 변경 4건을 런북(docs/SEPOLIA.md)에 항목별로 명시하고 사용자 승인 후 진행하는 것으로 본다: ① `ignition/modules/RecordSealSepolia.ts` 신규 작성(정책 300/86400, 명시적 역할 주소 — 기존 모듈의 `m.getAccount(1|2)`와 120/3600 하드코딩은 HTTP 네트워크에서 사용 불가, 로컬 모듈은 보존), ② `hardhat.config.ts` verify 설정(Etherscan API 키 또는 Sourcify), ③ (선택) `export-manifest.ts` Sepolia 지원, ④ (선택, P7 공개 데모 전) portal 쓰기 경로의 `assertLocalChain` expected 오버라이드 환경 변수 배선.
- **이유**: 계획서 §10.2.2 "Sepolia 컨트랙트 배포는 수동으로 별도 실행", AGENTS.md "스마트 컨트랙트 배포는 승인된 범위에서 실행"을 따른다. portal 쓰기 경로는 현재 기본 31337 기대(31337 이외의 모든 체인에서 chainGuard가 차단)가 **올바른 기본 안전 동작**이다(E02 검증) — Sepolia 쓰기 지원은 D-048의 "데모 모드 금지"와 함께 승인 시점 결정 사항으로 남긴다.

---

# P6 실행 결정 (2026-12-21)

## D-059 — Sepolia 감사자 주소 주입: SEPOLIA_AUDITOR_PRIVATE_KEY 파생 우선, SEPOLIA_AUDITOR_ADDRESS는 대체 경로

- **결정**: `ignition/modules/RecordSealSepolia.ts`는 감사자 주소를 ① `SEPOLIA_AUDITOR_PRIVATE_KEY`의 `privateKeyToAccount` 파생(기본 — ACK/거부 서명에 키가 필요하므로 E03에도 같은 키가 사용된다), ② `SEPOLIA_AUDITOR_ADDRESS` 환경 변수(주소만 아는 경우의 배포 전용 대체 경로) 순으로 결정한다. 둘 다 설정되면 일관성을 검증하고, 둘 다 없으면 **중단**한다(임의 주소·키 대체 금지 — AGENTS.md). 요청자(deployer)는 sepolia 네트워크 계정(`m.getAccount(0)`)이며, HTTP 네트워크에는 계정 1개만 있으므로 인덱스 0만 유효하다(런북 §4.1).
- **이유**: 런북 §4.2는 SEPOLIA_RPC_URL·SEPOLIA_PRIVATE_KEY만 정의하고 감사자 주입 방식을 명시하지 않았다 — 키 파생이 PLAN §3.1 "요청자와 감사자 키 분리"와 E03 서명 요건에 직접 부합하므로 기본으로 하고, 주소만 있는 경우의 대체 경로를 허용한다. requester≠auditor 제약은 Vault constructor의 `SameAsAuditor`이 온체인에서 강제하므로 모듈 수준 검증은 보조적이다.
- **영향**: `.env.example` «Sepolia (P6)» 절에 SEPOLIA_AUDITOR_PRIVATE_KEY·SEPOLIA_AUDITOR_ADDRESS 문서를 추가했다.

## D-060 — verify 설정: Etherscan만 활성화, Sourcify·Blockscout는 폴백용 비활성

- **결정**: `hardhat.config.ts`에 `verify: { etherscan: { apiKey: configVariable("ETHERSCAN_API_KEY") }, sourcify: { enabled: false }, blockscout: { enabled: false } }`를 추가한다.
- **이유**: ① `configVariable`는 **지연 로딩**이다(설치된 hardhat-verify 3.1.6 소스 실측) — 설정 로딩 시점에는 해결되지 않고 `verify` 작업 실행 시(`apiKey.get()`) 해결되므로, ETHERSCAN_API_KEY가 없어도 로컬 build/test/tsc는 영향이 없다(로컬 검증으로 실측). ② verify 태스크는 provider 3개를 기본적으로 모두 활성화한다 — 인자 없는 `verify`는 etherscan·blockscout·sourcify를 모두 시도한다. Etherscan이 1차 경로(런북 §6)이므로 나머지는 명시적으로 꺼두고, 검증 실패 시 `sourcify: { enabled: true }`로 폴백한다(런북 §6 — API 키 불필요 대안). ③ Etherscan apiKey 빈 문자열이면 `EXPLORER_API_KEY_EMPTY` 오류가 나므로 .env의 실제 키가 필요하다.

## D-061 — E03 근거 수집: 독립 polling 스크립트(e03-sepolia.ts) + gas 명시 실패 tx

- **결정**: Sepolia E03은 `blockchain/scripts/e03-sepolia.ts`(신규)로 수집한다. 로컬 E2E(portal/e2e/)의 evm_increaseTime/evm_mine 가정(D-052)은 실체인에 쓸 수 없으므로 검토시간 300초는 `canExecute` 폴링(10초 간격, 상한 480초)으로 대기한다. "실패 tx" 근거(검토시간 미경과 execute, 거부 후 execute)는 **gas를 명시(300,000)해 전송**해 estimation 오류 대신 온체인 "Fail" 기록으로 남긴다(로컬 E2E의 `expectRevert`는 tx가 채굴되지 않아 Explorer 근거로 부족). 수취인은 감사자 주소(역할 교차 — 잔고 변화가 명확), 금액 0.001 ETH, 유효기간 3600초(300 < validity ≤ 86400).
- **이유**: 런북 §7 "Sepolia 근거 수집은 별도 스크립트 작성 또는 지갑+Explorer 수동 수행" 중 전자를 선택 — 감사자 ACK/거부 서명에 원본 키가 필요해 지갑에서 수동으로 수행하는 방식보다 재현성이 높다. 스크립트는 매니페스트(`deployments/sepolia.json`)에서 주소만 읽고, 키는 환경 변수로 받으며, 출력에 키를 포함하지 않는다(주소·해시만). 사전 점검(체인 ID·auditor/reviewDelay/maxValidity/policyId/vault 바인딩·requester 대조)이 모두 통과해야 트랜잭션을 전송한다.

---

## D-062 — Sepolia 배포 비대화형: HARDHAT_IGNITION_CONFIRM_DEPLOYMENT 환경 변수

- **결정**: Sepolia 등 hosted network(Ignition deploy 시 chainId !== 31337) 배포는 `docker compose run`에 `-e HARDHAT_IGNITION_CONFIRM_DEPLOYMENT=1`을 부여해 실행한다. hardhat-ignition 3.x의 deploy 태스크는 이 환경 변수가 정의되지 않은 경우 `prompts` 확인 프롬프트(초기값 false)를 띄우고, 비대화형 환경에서는 배포가 취소된다(설치본 소스 실측: `dist/src/internal/tasks/deploy.js`). `--reset` 실행 시에는 별도 `HARDHAT_IGNITION_CONFIRM_RESET`이 필요하다(이번 실행에서는 미사용).
- **이유**: 컨테이너 `run`은 TTY 없이 실행되므로 프롬프트 응답이 불가하다. 이 환경 변수는 하드하트가 소스에서 확인한 공식 비대화형 경로이며, 로컬(31337) 배포에는 영향이 없다(chainId 분기).

## D-063 — E03 감사자 가스 재원: 요청자가 감사자에게 소액 전송 (런북 §4.4 보완)

- **결정**: 감사자 계정은 ACK/거부 트랜잭션의 가스비를 직접 부담하므로 ETH 잔고가 필요하다. `e03-sepolia.ts`는 실행 시 감사자 잔고가 0.003 ETH 미만이면 요청자 키로 0.005 ETH를 전송하고 그 tx를 근거 표에 기록한다. 수취인 잔고 정확 일치 검증은 execute 직전 스냅샷을 사용한다 — 감사자가 수취인이면 ACK 가스가 잔고 변화에 섞이므로 R1 시작 시점 스냅샷은 "수취 금액 − ACK 가스"가 되어 검증이 깨진다(2026-12-21 실측).
- **이유**: 감사자 faucet 수동 입금은 사용자 개입을 요구해 재현성이 떨어진다. 요청자(faucet 잔고 보유)가 감사 서명용 가스를 대주는 것은 데모 성격상 무해하고, 전송 tx 자체가 온체인에 남아 "감사 개입은 별도 키의 별도 계정"임을 증빙한다.

## D-064 — Flow 페이지(#/flow): mermaid 의존성 없는 네이티브 렌더링 + mermaid 원본 제공

- **결정**: portal에 «Flow» 내비 항목과 `#/flow` 화면을 추가한다. 전체 흐름(요청 → 인덱싱 → ACK → 검토시간 → 실행/거부)은 mermaid 런타임 의존성 없이 기존 스타일 컨벤션(stepper·table·pill) 기반 네이티브 컴포넌트로 렌더링하고, mermaid `sequenceDiagram` 원본은 페이지 하단 접이식(`<details>`)으로 제공해 외부 렌더러(mermaid.live 등)에 복사·붙여넣기로 쓸 수 있게 한다. styles.css에는 `.pill-warn`·`.code-block`·details/summary 스타일만 추가한다.
- **이유**: 사용자 요청은 «대시보드 사이트의 적합한 페이지에 mermaid 전체 흐름 넣기»였다. mermaid npm 패키지(~2.5MB)를 추가하면 package-lock.json 변경 → 이미지 재빌드(D-001) → hardhat 컨테이너 재생성 → **in-memory 체인·데모 요청 소실**(P5 인시던트 패턴)이 따른다. 목적은 «사이트 안에서 흐름 보기»이지 «사이트에서 다이어그램을 편집·렌더링»이 아니므로, 제로 의존·즉시 HMR 반영인 네이티브 렌더링이 목적을 충족한다. 사이트 내 실제 mermaid 렌더링이 필요해지면 재빌드+체인 복구 일정을 계획한 뒤 의존성 추가를 재검토한다.

## D-065 — Flow 페이지 mermaid 실렌더링: jsdelivr CDN 버전 고정 동적 로드 (D-064 렌더링 방식 수정)

- **결정**: `#/flow` «Full flow» 패널 상단에 mermaid `sequenceDiagram`을 **실제 렌더링**한다. mermaid **11.17.2**(2026-12-21 jsdelivr 실측 최신 11.x)를 `import(/* @vite-ignore */ "https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.esm.min.mjs")`로 브라우저가 동적 로드하고, `theme: "base"` + themeVariables로 포털 블랙 팔레트(--panel·--accent·--border)에 맞춘다. `@vite-ignore`+URL 변수로 Vite 번들 해석을 피한다(lockfile·빌드 산출물 불변). CDN 실패 시 영문 폴백 문구 + 아래 네이티브 스테퍼가 동일 정보를 대체 표기한다. 이 결정으로 D-064의 «네이티브 렌더링만» 부분은 수정되며, 스테퍼·역할 표·권리 표·원본 접이식은 그대로 유지한다.
- **이유**: 사용자 확인 질문(«도형이 mermaid로 된 게 아니냐») 후 사용자가 **CDN 로드** 방식을 선택했다. npm 정석 설치는 lockfile 변경 → 이미지 재빌드 → 로컬 in-memory 체인·데모 요청 13건 소실을 초래하므로(D-064) 기각, mermaid.min.js(~2.8MB) 커밋은 공개 저장소 용량 부담으로 기각. 대안 비용: 페이지 열람 시 인터넷 연결 필요(오프라인·CDN 차단 시 폴백 표시 — 스테퍼가 대체), 서드파티 CDN 신뢰(버전 고정 + MIT 라이선스 패키지, 코드 실행 표면은 다이어그램 1건 렌더링으로 한정). 검증: tsc 0 오류, vite build exit 0(번들 +1.7KB — mermaid 미포함 확인), 인앱 브라우저 실렌더링 스크린샷 + console 오류 0건.

## D-066 — Demo 페이지: Guided Lifecycle 안내 패널 + «버튼이 안 보임»UX 수정

- **결정**: ① Demo 화면 상단(SIMULATION 배지 아래)에 접이식 **«Guided lifecycle — how to use this page, step by step»** 패널 추가 — 접속·역할 전환·6스텝·veto 경로(Audit 상세에서 Pending 상태 Veto)·세션 주의사항을 10개 항목으로 안내(영문, D-043 계승). ② 3단계(Auditor acknowledges)에서 Acknowledge 버튼이 «사라진» 것처럼 보이던 두 공백을 안내 문구로 메움: `phase === "indexing"` 구간 «인덱싱 완료 후 버튼 표시(대기 지연 시 Dashboard에서 Monitor 상태 확인)» 문구, `requestId === null`일 때 «이 페이지 세션에 요청 없음 — 1단계에서 생성, 새로고침은 세션 초기화(기존 요청은 Audit 보관)» 문구. styles.css에 `.guide-list` 추가.
- **이유**: 사용자 보고(«1번 요청 생성 후 Auditor 전환했으나 Acknowledge 버튼이 안 보임») 진단 결과 버그가 아닌 두 가지 동작 공백이었다: (a) 버튼은 `phase === "ack"`(Monitor 인덱싱 완료)일 때만 렌더링되는 기존 설계 — 인덱싱 대기 <5초 동안 설명 없이 버튼 자리가 비어 보임, (b) Demo 진행 상태(requestId 등)는 컴포넌트 메모리에만 존재 — 새로고침 시 세션 초기화로 phase가 «create»로 복귀. 실데이터 확인: 사용자가 만든 요청 2건(block 164·165)은 Monitor가 정상 인덱싱 완료(API 조회로 확인). 로직 변경(버튼 조건 완화) 없이 안내 문구만 추가한 이유: 인덱싱 완료 전 ACK는 온체인상 가능하지만 안내형 데모의 스텝 순서(인지 → 감사)를 유지하는 편이 교육적이고, «새로고침 초기화»는 P5 데모 지갑 설계의 의도된 단순함이라 문서+문구로 명확화하는 것이 적절.

## D-067 — Demo 화면 통합: «how to use» 안내를 Guided lifecycle 패널로 흡수 + 단계 진행 바

- **결정**: ① 상단의 접이식 «Guided lifecycle — how to use this page» 안내 패널(10항목)을 **없애고** 하단 스테퍼 패널에 흡수한다 — 패널 제목을 «Guided lifecycle — how to use this page, step by step»로 통합하고, 역할 전환 안내는 «Act as» 패널 아래 문구로, veto 경로·세션 주의사항은 스테퍼 아래 문구 2종으로 배치한다(항목별 내용은 기존 스텝 설명·D-066 안내 문구가 이미 커버). ② 스테퍼 패널 최상단에 **라이프사이클 진행 바**를 추가한다 — 기존 `.progress` 스타일 재사용, «Step N of 6 — &lt;단계명&gt;» 라벨(monospace)과 함께 width=(현재스텝/6)·100%로 채우고, vetoed는 --err·unknown은 --warn 색으로 구분(aria-valuenow 포함). 미사용된 `.guide-list` CSS는 제거.
- **이유**: 사용자 요청 2건 — («how to use» 설명과 하단 GUIDED LIFECYCLE 설명 합치기), («사용자가 무슨 단계인지 확인이 필요해» → 진행 바 형식 표현). 진행 바 신규 CSS 대신 기존 `.progress`(검토시간 카운트다운과 동일 컴포넌트)를 재사용해 스타일 일관성을 유지하고, 두 안내(사용 방법/단계 진행)가 한 화면에 공존하며 중복을 제거했다. 검증: tsc 0 오류, vite build exit 0, 인앱 브라우저 확인(진행 바 16.7% «Step 1 of 6» 라벨, 통합 패널 렌더, 기존 안내 패널 소멸, console 오류 0건 — 스크린샷), 인코딩 스캔 통과.

## D-068 — Demo «스텝 2 정지» 근본 원인: confirmations=1의 마지막 블록 미인덱싱 → 로컬 스택 RS_CONFIRMATIONS=0

- **결정**: 로컬 dev 스택(`compose.dev.yaml`)의 Monitor `RS_CONFIRMATIONS`를 "1"→"0"으로 변경 — head 블록부터 즉시 인덱싱한다. monitor 컨테이너만 `up -d monitor`로 재생성했고 체인(in-memory)·DB(pgdata)·나머지 서비스는 무수정이다. 기본값(config.ts·`.env.example`)은 1 유지 — Sepolia·운영은 reorg 안전정책(docs/SEPOLIA.md «확인 수 상향») 불변.
- **이유**: 사용자 보고(«스텝 2 대기 이후에도 step 3로 못 감 — 변화 없음»)를 인앱 브라우저로 재현해 근본 원인을 확정: Monitor 스캔 상한 `head − confirmations`(D-027)와 Hardhat의 온디맨드 채굴(tx 있을 때만 블록, D-052)의 상호작용 — 마지막 요청 블록이 채굴된 뒤 새 tx가 없으면 head가 오르지 않아 그 블록이 영구히 «미확정»으로 보류되고 **마지막 요청은 절대 인덱싱되지 않는다**. 이전 요청들은 «다음 요청이 도착한 뒤에야» 인덱싱되던 것 — D-066 «Acknowledge 버튼이 안 보임» 보고의 부분적 원인도 이 같은 현상이었다. E2E는 `mineEachTick`(evm_mine)으로 이 quirk를 우회했으나(D-052), 인터랙티브 데모(실제 브라우저)에는 블록을 채굴할 주체가 없어 실제 사용에서만 드러났다. 대안 기각: ① 체인 상시 채굴 플래그 — in-memory 체인 재시작은 컨트랙트·예치·요청 전소실이라 불가, ② Portal 측 evm_mine 호출 — 데모 지갑 책임 범위 훼손, ③ confirmations 의미 자체를 바꾸는 코드 변경 — D-027 설계를 건드리는 반면 환경변수 분기로 충분. 재구성 안전망(detectReorg/handleReorg — 체크포인트 해시 비교)은 confirmations=0에서도 그대로 동작하고, 단위 테스트는 원래 confirmations=0을 사용한다(monitor.test.ts). 검증: block 170 요청 API 404→200, 정지 데모 탭이 «Step 3 of 6 — Auditor acknowledges»로 자동 전진 + Acknowledge 버튼 표시(수정 후 console 오류 0건), 클린 신규 세션에서 요청 생성 → 6초 내 step 3 도달(진행 바 50% — 스크린샷), monitor 테스트 23/23 통과(record_seal_test + hardhat:8545 환경).

## D-069 — Demo 카운트다운: 시간값 크게 표시 + 체인 시각 기준 계산 (EVM 시계 스큐 보정)

- **결정**: ① Demo 4단계(검토시간) 카운트다운을 **크게 표시** — «Execute unlocks in» 캡션 아래 34px 볼드 accent 색 시간값(`.countdown-time`, `role="timer"`), RequestDetail 배너의 «review window ends in» 시간값도 강조(`.countdown-time-inline` 20px). ② 모든 카운트다운을 **체인 시각 기준**으로 계산 — 폴링 주기마다 `최근 블록 타임스탬프 − wall clock`으로 스큐(초)를 측정하고, 카운트다운 = `체인 타임스탬프 − (nowUnix() + 스큐)`. 적용: Demo `reviewRemaining`, RequestDetail `reviewRemaining`·`expiryRemaining`(load()의 Promise.all에 `getBlock()` 추가), Audit 목록 expiresAt 잔여(`RequestRow`에 `skew` prop, 30초 주기 재측정).
- **이유**: 사용자 보고(«'execute unlocks in 9m 31s' — 시간값을 크게, 10분이 아니라 3분으로»). 조사 결과: (a) 온체인 `reviewDelay`는 배포 이후 **immutable 120초** — 10분 검토시간은 존재하지 않으며, 3분으로 바꾸려면 컨트랙트 재배포(체인 초기화)가 필요한데 120초가 이미 3분보다 짧아 변경하지 않음. (b) 검증 중 ACK 후 카운트다운이 **10m 19s로 표시**됨을 재현 — 원인은 **EVM 시계가 wall clock보다 +396초 앞선 상태**(26시간 가동 체인에 이전 시간여행 테스트의 evm_increaseTime 잔영): 카운트다운이 체인 타임스탬프(ackAt)에서 브라우저 wall clock(nowUnix)을 빼므로 스큐만큼 과대 표시되고, 온체인 실제 해제는 ackAt+120(체인시각) ≈ wall 2분 후인데 표시는 10분에 가까워 어긋남. 대안 기각: 체인 재시작으로 시계 리셋 — in-memory 체인 전소실; evm 시계를 되돌리는 수단 없음. 표시 측(체인 시각 기준) 계산이 근본 수정. 검증: tsc 0 오류, vite build exit 0, 인앱 브라우저 — ACK 후 카운트다운 **2m 00s**부터 시작(34px 크게 — 스크린샷), 인코딩 스캔 통과.

## D-070 — 카운트다운 정지 후속 수정: 스큐는 «새 블록 시점»만 재측정 (D-069 파생 버그)

- **결정**: 체인 시계 스큐 재측정 조건을 «마지막으로 본 블록 타임스탬프와 **다를 때만**»으로 변경(Demo·RequestDetail·Audit 3화면, `lastBlockTsRef` 비교). 같은 블록이 지속되면 이전 스큐 유지 — 카운트다운은 wall clock으로 정상 감소.
- **이유**: 사용자 보고(«Execute unlocks in 남은 시간이 움직이지 않음») — D-069의 파생 버그. 유휴 체인(Hardhat은 tx 없으면 미채굴)에서는 검토시간 동안 마지막 블록 타임스탬프가 고정되는데, 매 폴링 `skew = blockTs − nowUnix()`로 재측정하면 wall 경과분이 슐에 그대로 흡수되어 `카운트다운 = ackAt + delay − (now + skew) = ackAt + delay − blockTs` **상수**로 얼어붙고, 폴링 갱신 사이에 상태 변화가 없어 리렌더도 일으키지 않는다. 대안: ① evm_mine으로 블록 강제 채굴해 스큐 갱신 — 체인 상태 변경(빈 블록)이라 기각, ② 1초 tick 타이머 추가 — 얼어붙은 값이 그대로 표시되는 근본 문제 미해결이라 기각. 검증: tsc 0 오류, vite build exit 0, 인앱 브라우저 전체 플로우에서 카운트다운 **2m 00s → (8s) 1m 51s → (6s) 1m 45s** 실시간 감소 확인, 인코딩 스캔 통과.

## D-071 — 데모 step 4→5 영구 정지 수정: 검토시간 경과 시 로컬 체인에서 evm_mine

- **결정**: Demo 화면이 검토시간 카운트다운이 0이 된 후(`reviewRemaining <= 0`, phase=review) `mineLocalBlock()`(actions.ts 신규)을 호출 — **chain 31337 게이트**(getChainId() 확인)를 통과할 때만 JSON-RPC `evm_mine`으로 블록 1개를 채굴하고 refresh한다. 아직 ReviewPending이면 5초 간격 재시도(`mineRetryRef`). viem RPC 타입 테이블에 evm_mine이 없어 같은 RPC로 직접 POST한다.
- **이유**: 사용자 보고(«스텝 4에서 5로 넘어가지 않음 — 사용자가 취해야 할 것이 따로 있나?») — 사용자가 할 일은 없는 버그였다. 근본 원인: `canExecute`는 `block.timestamp >= ackAt + reviewDelay`를 검사하는데 eth_call은 **마지막 블록의 타임스탬프로** 평가된다. Hardhat 온디맨드 채굴(D-052) 때문에 검토시간 120초 동안 tx가 없어 새 블록이 하나도 채굴되지 않으면 마지막 ACK 블록 시점에서 **체인 시각이 얼어** canExec가 영구히 false — 데모가 step 4에서 영구 정지되고 «review window elapsed» 문구만 틀어졌다. E2E는 mineEachTick으로 우회했고(D-052) 인터랙티브 데모에는 그 주체가 없었다 — D-052/D-068과 같은 «유휴 체인» 계열의 세 번째 발현. 대안 기각: ① phase 판정을 표시 시간 기반으로 — 온체인 진실 원칙 훼손, ② Monitor/백엔드가 채굴 — 읽기 전용 설계 위반, ③ 체인 automine 재시작 — in-memory 전소실. Sepolia·운영에서는 블록이 ~12초 간격으로 자동 채굴되어 이 문제가 없고, 게이트 덕에 mineLocalBlock은 31337에서 절대 발화하지 않는다. 검증: tsc 0 오류, vite build exit 0, **인앱 브라우저 전체 라이프사이클** — 생성→ACK→카운트다운 2m 00s→125초 후 **«Step 5 of 6 — Execute the transfer» 자동 전이**→Execute 클릭→**«Step 6 of 6 — Executed — done»**(스크린샷: 요청 생성 #197, ACK #198), 인코딩 스캔 통과.

## D-072 — 데모 페이지 veto 내장: 3단계(ACK 전)·4단계(검토시간 중) «Veto» 버튼

- **결정**: ① Demo 3단계에 «Veto (Auditor key)» 버튼(`btn-danger`, ACK 버튼과 나란히) 추가 — ACK 대신 거부 경로 시연. ② Demo 4단계(검토시간 중)에 «Veto now (Auditor key)» 버튼 추가 — «검토시간이 곧 감사 기회»를 거부권으로 시연. ③ `veto()` 핸들러 + `vetoTx` 상태(startOver 초기화), 거부 배너에 tx 해시·블록 번호 표시, 3단계 제목 «Auditor acknowledges — or vetoes», 하단 «Try the veto path» 안내를 인페이지 버튼 기준으로 갱신. ④ RequestDetail의 `vetoEnabled`을 컨트랙트와 정합 — 기존에는 Pending만 허용했으나 컨트랙트는 `Pending || Acknowledged`까지 허용(`RecordSealRegistry.veto` L243 «ACK 이전/이후 모두, 실행 전까지»).
- **이유**: 사용자 요청(«veto를 데모 페이지 상에서 적용할 수 있을까?») — 기존 안내문은 «데모에 Veto 버튼이 없으니 Audit 상세로 가라»는 번거로운 우회 흐름이었다. 컨트랙트 검증 결과 veto는 ACK 전(Pending)·검토시간 중(Acknowledged) 모두 허용이므로 두 지점에 버튼을 배치하고, 이 정합을 RequestDetail에도 반영했다 — 그렇지 않으면 Demo «Veto now»와 Audit 상세 버튼 상태가 모순된다. 게이트는 기존과 동일 — auditor 계정 + busy 중 비활성. 거부 후 phase=vetoed로 진행 바가 특수 색으로 전환되고 «permanently blocked» 배너가 뜬다(기존 로직 재사용). 검증: tsc 0 오류, vite build exit 0, **인앱 브라우저** — 생성→Auditor 전환(3단계에 «Acknowledge»·«Veto» 버튼 공존 확인)→ACK→4단계 «Veto now (Auditor key)» 클릭→진행 바 «Vetoed — permanently blocked» + 배너 «permanently blocked … tx 0x4dee8bbf…11d530af · block #207 Run another round»(스크린샷), 인코딩 스캔 통과. 비고: execute 단계(검토시간 경과 후)에는 버튼을 두지 않음 — 컨트랙트상 아직 거부 가능하지만 데모 흐름상 5단계에서 곧 실행하며, 이 경로는 Audit 상세 버튼으로 시연 가능.

## D-073 — 데모 요청 생성 게이트: «Act as»가 Requester가 아니면 Create 비활성 (NotRequester 리버트 사전 차단)

- **결정**: Demo가 1회 조회하는 온체인 `Vault.requester()`를 `vaultRequester` 상태로 보관하고, 활성 서명 계정과 다르면 1단계 «Create request» 버튼을 비활성 + 안내 문구 표시 («Only the Vault requester can create requests — on-chain Vault.requester() is 0x…. Switch «Act as» to Requester above.» — 외부 지갑 모드에서는 «Switch to that account in your wallet.»). 조회 전(vaultRequester null)에는 게이트 보류 — 정책 조회 Effect의 Promise.all에 추가만 하고 별도 폴링은 없다.
- **이유**: 사용자 보고(«'Contract reverted: requestTransfer' — 페이지 reload 이외에 방법이 없어?»). 원인: veto 시연(D-072) 후 «Act as»가 **Auditor**로 남아 있는 상태에서 «Create request» 클릭 → `requestTransfer`는 `msg.sender != requester`이면 `NotRequester` 리버트(RecordSealVault.sol L71). 리버트 tx는 체인 상태를 바꾸지 않으므로(nonce도 원복) **reload 없이 역할만 Requester로 돌리면 즉시 재시도 가능**했으나, 이 사실을 알 수 있는 UI 단서가 없어 «페이지가 고장 났다»고 오인했다. 대안 기각: ① 리버트 후 자동 역할 전환 — 컨트랙트 오류를 사전 검증 없이 삼키는 마법적 행동, ② createRequest() 내부 가드만 — 버튼이 눌러야 리버트를 알게 되는 기존 문제 그대로. 게이트는 컨트랙트 진리(`Vault.requester()`)와 대조하므로 배포 구성이 달라도 정확하다. 검증: tsc 0 오류, vite build exit 0, **인앱 브라우저** — Requester에서 Create 활성화 → Auditor 전환 시 **비활성 + 안내 문구**(«Vault.requester() is 0x3C44CdDd…FA4293BC») → Requester 복귀 시 재활성, console 오류 0건, 인코딩 스캔 통과.


## D-074 — 운영 데모 체인: Sepolia 대신 스택 내 Hardhat 노드(31337)

- **결정**: P7 공개 데모(demo.sas-security.site)는 로컬 개발과 동일한 compose 스택을 그대로 가동한다 — 체인은 스택 내 Hardhat 노드(chainId 31337, 인메모리). 포털 브라우저는 리버스 프록시로 중계되는 동일 origin 경로(예: /rpc, VITE_RPC_URL)로 RPC에 접속하고 원시 8545/5432 포트는 외부에 노출하지 않는다(D01 의도 유지). 컨트랙트는 체인 기동 시 자동 배포(Ignition/스크립트)되고 입금도 재시드한다 — 멱등 필수. Sepolia는 운영 런타임 경로에서 제외하고 P6/E03 온체인 실증 근거로만 유지한다.
- **이유**: 사용자 결정(«배포 버전도 Hardhat으로 계획 변경»). ① 인터랙티브 데모 지갑은 31337 전용(D-048) — 공개 데모도 지갑 확장 없이 동작해야 하며 Sepolia 방식에서는 인터랙티브 데모가 사라진다. ② 테스트넷 자금·폴라트·외부 RPC 속도 제한 의존 제거. ③ 스택 5개 서비스 실측 약 550MB RAM — 저가 VPS 1대로 충분. ④ P1~P5 compose 구조 재사용, 코드 변경 0에 수렴.
- **트레이드오프**: 인메모리 체인 상태는 재시작 시 소실 → 데모 데이터가 서버 재시작마다 사라짐. PLAN §11 공개 자료에 한계 명시 필수(«재시작 시 상태 초기화»). 독립 Monitor(M04, P8)는 독립성 검증용으로 다른 RPC/Sepolia를 계속 사용한다. 호스팅 제공자(Lightsail/OVH 등) 선택은 별건 — 이 결정은 체인 구성에 한한다.

## D-075 — 프로덕션 오케스트레이션: Coolify v4.7.13 채택 (Lightsail Sydney)

- **결정**: P7 공개 데모는 AWS Lightsail Sydney(2GB, 13.237.186.125, Ubuntu 24.04) 위에 Coolify v4.7.13을 설치하고, 단일 compose.prod.yaml을 «Managed by Coolify» 앱으로 등록한다. 이미지는 GHCR 공개 패키지 2종(record-seal-poc-app: hardhat·monitor·backend 공용, record-seal-poc-portal)으로 분리하고 배포 시 pull만 한다. 라우팅은 Coolify Domains 경로 기반(Keep paths as-is): / → portal:5173, /api·/health → backend:3000, /rpc → hardhat:8545, 전부 HTTPS + Let's Encrypt + HTTP→HTTPS 리다이렉트. DNS는 Gabia A 레코드(demo → 고정 IP), Cloudflare 미사용. Coolify 대시보드는 방화벽 미개방(22/80/443만 허용) + SSH 터널 경유로만 접근한다. nightly 자동 업데이트는 Disabled.
- **이유**: ① 사용자에게 웹 UI 기반 재기동·로그·롤백(D02)을 제공하면서 무료 자기호스팅으로 TLS·리버스 프록시를 자동화한다. ② 경로 기반 라우팅이면 동일 origin(D-074)을 추가 포트 개방 없이 유지할 수 있다. ③ 4GB 플랜이 신계정에서 차단되어 2GB 13.237.186.125/2GB 실행 — 스택 RAM 실측 ~1.9GB로 한계 이내이나 모니터링 대상.
- **트레이드오프**: Coolify 단일 유지보더 리스크(D-074 조사 결론) — 단일 파일·healthcheck·자동업데이트 off로 완화. «Keep paths as-is»가 필수: backend가 /api/v1/...·/health/ready 전체 경로를 기대하므로 Coolify 기본값(strip)이면 404가 난다. 배포 파일 변경은 Coolify UI 저장과 리포 커밋을 모두 갱신해야 어긋남이 없다. 대시보드 SSH 터널 세션이 끊기면 관리 불가 — 재터널링 절차 문서화 필요.

## D-076 — 배포 트리거: 수동 배포로 전환 (Coolify 웹훅 자동화 보류)

- **결정**: CI의 deploy 잡(웹훅 호출)을 ci.yml에서 제거한다. 배포 절차는 «main push → Actions가 GHCR 이미지 갱신 → Coolify UI에서 Deploy 클릭»의 수동 흐름으로 고정한다. 필요 시점에는 ① Coolify 전용 HTTPS 도메인 + 리버스 프록시 또는 ② CI의 SSH 직접 배포를 재논의한다.
- **이유**: Coolify 웹훅 URL은 http://<고정IP>:8000/api/v1/deploy?uuid=... 뿐이며, 8000 포트를 방화벽에 열면 Coolify 대시보드와 웹훅이 HTTP 평문으로 인터넷에 노출된다. 22/80/443 방화벽 정책(P7 계획 §1)을 유지하려면 대안을 써야 하고, GitHub Actions는 IP가 유동적이라 Coolify API «Allowed IPs» 화이트리스트로도 막을 수 없다. 2026-12-22 사용자 결정(«수동 배포로 전환»). 데모 변경 빈도가 낮아 수동 Deploy의 감수 비용이 낮다.
- **트레이드오프**: push 후 자동 반영이 아니라 사람이 Deploy를 눌러야 한다 — 깜빡하면 데모가 구 버전을 유지한다. GHCR latest 태그 갱신과 Coolify Deploy의 시차가 생길 수 있다. 웹훅 UUID·API 토큰을 GitHub Secrets에 보관할 필요가 없어 시크릿 표면적은 줄었다.
