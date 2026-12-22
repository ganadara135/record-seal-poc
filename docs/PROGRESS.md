# PROGRESS — Record Seal Ethereum PoC

실제 실행한 명령과 결과, 통과/실패, 남은 위험, 다음 작업을 기록한다.
(이 문서는 완료 상태의 근거다. 이전 대화만으로 완료 상태를 추정하지 않는다.)

---

## 2026-12-20 — P1 개발 환경 구축 완료

### 0. 호스트 환경 확인

| 확인 항목 | 명령 | 결과 |
|---|---|---|
| Docker | `docker version` | Desktop 4.96.3, Engine 29.9.2 (linux/amd64) ✅ |
| Compose | `docker compose version` | v5.6.1 ✅ |
| git | `git --version` | 2.56.1.windows.1 ✅ |
| 호스트 Node | `node --version` | v26.13.0 (참고용 — 빌드/테스트는 컨테이너 Node 24 사용) |
| npm | `npm.cmd --version` | 동작 확인. 단, PS 실행 정책으로 `npm.ps1` 차단 → 호스트에서는 `npm.cmd` 사용 |

WSL 미사용 (Docker Desktop Hyper-V Linux 컨테이너).

### 1. Hardhat 3 사양 확인 및 템플릿 검증

- 공식 문서 확인: hardhat 3.25.0 (최신), Node >= 22.13.0 요구, 비대화형 초기화 `hardhat --init --template node-test-runner-viem`, 플러그인 `@nomicfoundation/hardhat-toolbox-viem` 5.x.
- 임시 디렉터리에서 템플릿 생성 후 호스트에서 검증: `npx hardhat test` → **5 passing** (Solidity 3 + node:test 2). solc 0.8.39 다운로드/컴파일 성공.
- 생성 의존성: hardhat ^3.25.0, @nomicfoundation/hardhat-toolbox-viem ^5.0.7, @nomicfoundation/hardhat-ignition ^3.1.11, typescript ~6.0.3, viem ^2.58.14, @types/node ^22.20.8, forge-std github v1.17.0.
- solc 캐시 위치 확인: Windows `%LOCALAPPDATA%\hardhat-nodejs\Cache\compilers-v3\...`, Linux(컨테이너) `/root/.cache/hardhat-nodejs` → Dockerfile 빌드 단계에서 사전 캐싱하기로 결정.

### 2. 프로젝트 스캐폴딩

계획된 구조(계획서 §7)를 저장소 루트(C:\works\localLLM\sas)에 적용:

- 생성: `AGENTS.md`(사용자 작성, 보존), `README.md`, `.gitignore`, `.gitattributes`, `.dockerignore`, `.env.example`, `compose.yaml`, `compose.dev.yaml`, `package.json`(workspaces), `blockchain/*`(package.json, hardhat.config.ts, tsconfig.json, Dockerfile), `blockchain/contracts/Counter.sol`, `blockchain/contracts/Counter.t.sol`, `blockchain/test/Counter.ts`, `blockchain/ignition/modules/Counter.ts`, `blockchain/scripts/check-node.ts`, `blockchain/scripts/healthcheck-rpc.mjs`, `.github/workflows/ci.yml`, `.agents/skills/hardhat*`(템플릿 스킬), `docs/TASKS.md`, `docs/PROGRESS.md`, `docs/DECISIONS.md`.
- 템플릿의 `scripts/send-op-tx.ts`(OP 샘플)는 P1 범위에서 제외하고 제거 (DECISIONS D-010). 템플릿 `CLAUDE.md`는 루트 AGENTS.md로 대체.
- `Record-Seal-OpenCode-Planning.zip`: 계획서+AGENTS.md 백업 사본. 추척 제외(state 미정 — 사용자 확인 필요).

### 3. lockfile 생성 및 git+ssh 문제 해결

- `npm.cmd install --package-lock-only`로 루트 lockfile 생성 (호스트에 node_modules 미설치 — 빌드는 컨테이너 전용).
- **발견**: `forge-std` 의존성이 `"resolved": "git+ssh://git@github.com/..."`로 기록됨 (npm의 github 의존성 기본 해석). SSH 키가 없는 Docker 빌드/CI에서 실패할 위험.
- **수정**: lockfile의 resolved를 `git+https://github.com/foundry-rs/forge-std.git#f3dae6e...`로 교체 (동일 커밋 해시). 이후 Docker 빌드에서 https_fetch 성공 확인.
- JSON 유효성: Node로 파싱 검증 OK (PS 5.1 `ConvertFrom-Json`은 대용량 lockfile에서 오판 — Node 사용 권장).

### 4. Docker 이미지 빌드

```
docker compose -f compose.yaml -f compose.dev.yaml build hardhat
```

- 결과: **성공** — 이미지 `record-seal-hardhat:latest` (content size 232MB).
- `npm ci` 성공 (forge-std https fetch), solc 0.8.39 다운로드 후 `hardhat build`로 샘플 컴파일 → solc 바이너리 이미지 캐싱 (`/root/.cache/hardhat-nodejs`).
- 런타임 테스트에서 solc 재다운로드 없음 확인 (사전 캐싱 유효).
- 참고: 컨테이너 npm은 install-script 승인 경고(esbuild postinstall)를 출력하지만 esbuild는 정상 동작 (컴파일 성공).

### 5. 컨트랙트 테스트 (컨테이너)

```
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat test
```

```
Compiled 2 Solidity files with solc 0.8.39 (evm target: osaka)

Running Solidity tests
  contracts/Counter.t.sol:CounterTest
    ✔ test_InitialValue()
    ✔ test_IncByZero()
    ✔ testFuzz_Inc(uint8) (runs: 256)

Running node:test tests
  Counter
    ✔ Should emit the Increment event when calling the inc() function
    ✔ The sum of the Increment events should match the current value

5 passing (3 solidity, 2 nodejs)
```

**통과**. named volume `record-seal_node_modules`가 이미지에서 최초 시드됨.

### 6. typecheck (컨테이너)

```
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx tsc --noEmit
```

- 첫 실행: `scripts/check-node.ts` 9개 오류 — `eth_accounts`가 viem typed request union에 없고, 반환 타입 유니온으로 인해 인덱싱 타입 오류.
- **수정**: `eth_accounts` 호출을 원시 JSON-RPC fetch로 교체 + `BigInt(chainId)` 비교 (viem `getChainId()`는 number 반환).
- 재실행: **0 오류 (exit 0)**. 템플릿 테스트 파일은 최초부터 통과.

### 7. 로컬 RPC 노드 검증

```
docker compose -f compose.yaml -f compose.dev.yaml up -d hardhat
docker compose -f compose.yaml -f compose.dev.yaml ps
# record-seal-hardhat-1   Up (healthy)   127.0.0.1:8545->8545/tcp
```

호스트 → RPC 확인 (`Invoke-RestMethod`; PS 5.1에서 curl.exe -d 따옴표 깨짐 문제 있음):

| 메서드 | 결과 |
|---|---|
| `eth_chainId` | `0x7a69` = **31337** ✅ (계획서 요구 체인 ID) |
| `eth_blockNumber` | `0x0` ( genesis, 트랜잭션 없음) ✅ |
| `eth_accounts` | 20개, account[0] `0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266` ✅ |

컨테이너 내부 viem 스모크:

```
docker compose -f compose.yaml -f compose.dev.yaml exec -T hardhat node scripts/check-node.ts
# RPC         : http://127.0.0.1:8545
# chainId     : 31337 (기대값 31337)
# blockNumber : 0
# accounts    : 20개
# account[0]  : 0xf39f...2266 (10000 ETH)
# OK: 로컬 RPC 노드 정상   (exit 0)
```

healthcheck(`scripts/healthcheck-rpc.mjs`)가 컨테이너를 healthy 상태로 판정함 확인 (logs에서 eth_blockNumber 폴링 확인).

### 8. P1 인수 기준 대조

| 기준 | 상태 |
|---|---|
| 새 PC에서 빌드 실행 | ✅ Docker 이미지 빌드 성공 (재현 명령: README «빠른 시작») |
| 로컬 RPC | ✅ 127.0.0.1:8545, chain ID 31337, healthy |
| 샘플 테스트 실행 | ✅ 5 passing (컨테이너) |
| 문서 | ✅ README + docs/TASKS·PROGRESS·DECISIONS |
| lockfile | ✅ package-lock.json (lockfileVersion 3, git+https resolved) |

### 9. 남은 위험 / 참고 사항

- **npm audit high 12건**: 전부 `zod <4.6.6`(Hardhat 종속 체인의 transitive) 관련. `npm audit fix --force`는 Hardhat 2로의 **다운그레이드**를 제안하므로 거부 (DECISIONS D-007). dev 도구 체인이며 런타임 노출 없음. hardhat 업데이트 시 재확인.
- **CI workflow는 GitHub에서 미실행**: 원격 저장소가 아직 없음. 로컬 등가 명령(빌드/테스트/typecheck/RPC)은 전부 실행 완료. P7에서 실제 Actions 연결.
- **이미지 빌드는 외부 네트워크 필요**: npm 레지스트리 + solc 다운로드 (빌드 1회분).
- **호스트 Node 26 vs 컨테이너 Node 24**: 컨테이너가 기준. 호스트 Node는 부차적.
- **PS 5.1 quirks**: `npm.ps1`/`npx.ps1` 실행 정책 차단(`npm.cmd` 사용), curl.exe JSON 따옴표 깨짐(Invoke-RestMethod 사용), `ConvertFrom-Json` 대용량 파일 오판(Node 사용).
- `Record-Seal-OpenCode-Planning.zip` 추적 여부 미정 (사용자 확인).
- RPC 노드는 이 시점에 컨테이너에서 실행 중 (`record-seal-hardhat-1`, healthy). 중지: `docker compose -f compose.yaml -f compose.dev.yaml down`.

### 10. 다음 작업 (P2)

- Registry/Vault 컨트랙트 구현 (계획서 §3~4): 위협 모델 → Registry → Vault → ACK 상태 전이 → 이벤트 → actionHash 규약 → Ignition 배포 모듈 → C01~C11 테스트.
- 상세: docs/TASKS.md «P2».

---

## 재현 명령 (P1 전체)

```powershell
cd C:\works\localLLM\sas
docker compose -f compose.yaml -f compose.dev.yaml config
docker compose -f compose.yaml -f compose.dev.yaml build hardhat
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat test
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx tsc --noEmit
docker compose -f compose.yaml -f compose.dev.yaml up -d hardhat
docker compose -f compose.yaml -f compose.dev.yaml exec -T hardhat node scripts/check-node.ts
docker compose -f compose.yaml -f compose.dev.yaml down
```

---

## 2026-12-20 — P2 Registry/Vault 핵심 완료

### 1. 구현 범위

- `contracts/libraries/ActionHash.sol` — 행위 해시/requestId/policyId 인코딩 규약(단일 진실 공급원). 스펙: docs/ARCHITECTURE.md §4.
- `contracts/RecordSealRegistry.sol` — recordRequest/getRequest/acknowledge/veto/canExecute/consume/verifyActionHash, 이벤트 5종(requestId·vault indexed), 배포자 전용 1회 `setVault` 바인딩.
- `contracts/RecordSealVault.sol` — deposit/receive, requestTransfer(requester 전용, validity 범위 검증), execute(nonReentrant, consume→잔고 확인→전송 원자적).
- 의존성 추가: `@openzeppelin/contracts` ^5.6.1 (ReentrancyGuard만 사용, D-013) → lockfile 갱신, 이미지 재빌드 + `down -v` 재시딩 수행.
- Ignition 모듈 `ignition/modules/RecordSeal.ts` — Registry → Vault → `m.call(registry, setVault)` 3스텝.
- 테스트: `contracts/RecordSeal.t.sol` (C01~C11 + 벡터 + 예치), `test/ActionHash.ts` (크로스 언어 벡터 + 온체인 기록 대 오프체인 재계산).
- 문서: docs/SECURITY.md (위협 모델 초안, T1~T12), docs/ARCHITECTURE.md (설계·actionHash 규약·벡터), DECISIONS D-013~D-017.

### 2. 정책 파라미터 (로컬)

reviewDelay=120초, maxValidity=3600초. 요청 유효기간은 `reviewDelay < validity <= maxValidity` (엄격, D-015). 경계 비교: 검토 경과 `ts >= ackAt + reviewDelay`, 만료 `ts >= expiresAt`.

### 3. 검증 실행 기록 (컨테이너)

이미지 재빌드 후:

```
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat test
→ 24 passing (20 solidity, 4 nodejs)   exit=0
  - Solidity 20건: RecordSeal.t.sol 17건(C01~C11, 크로스 언어 벡터, 예치) + Counter.t.sol 3건
  - node:test 4건: test/ActionHash.ts 2건 + test/Counter.ts 2건

docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx tsc --noEmit
→ 0 오류 (exit 0)

docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network hardhatMainnet
→ RecordSealModule successfully deployed (Registry 0x5FbD...aa3, Vault 0xe7f1...512, setVault Executed)  exit=0
```

**처음 실행에서 실패 → 수정한 항목 (실측 기록):**

1. `assertFalse(registry.canExecute(id))` — 튜플 반환 직접 전달 불가 → 구조 분해 수정 (컴파일 오류).
2. `test_Deposit` — 자기 자신을 호출하는 버그 → `address(vault).call`로 수정.
3. `test_C05` — `setVault`가 배포자(테스트 컨트랙트)에서 호출돼 `NotDeployer` 미발생 → `vm.prank(outsider)` 추가.
4. `test/ActionHash.ts` — `requestTransfer` sender가 deployer 기본값 → `{ account: requester.account }` 지정.
5. `viem.getChainId` 없음(HH3 컨텍스트) → `publicClient.getChainId()` 사용.
6. 체크섬 대소문자 불일치 → `getAddress()` 정규화.
7. constructor uint64 인자 number → bigint(120n) 타입 수정.

### 4. 크로스 언어 벡터 (고정 상수)

입력과 값은 docs/ARCHITECTURE.md §4 참조. Solidity(`test_ActionHash_CrossLanguageVector`)와 viem(`test/ActionHash.ts`)이 동일 상수로 상호 검증 — 인코딩 drift 즉시 감지.

### 5. P2 인수 기준 대조

| 기준 | 상태 |
|---|---|
| 요청·확인·대기·거부·정상 실행 테스트 통과 | ✅ 24 passing |
| 위협 모델 문서 | ✅ docs/SECURITY.md 초안 |
| Registry/Vault + ACK 전이 + 이벤트 | ✅ 구현+테스트 |
| actionHash 규약 + 벡터 | ✅ ARCHITECTURE §4 + 크로스 언어 테스트 |
| 배포 모듈 (로컬) | ✅ Ignition 배포 성공 |

### 6. 남은 위험 / 참고

- `Counter` 샘플은 회귀 기준으로 유지 (D-017).
- Veto Mode 비교 Vault는 후속 단계 (계획서 §3.2).
- 잔고 예약 없음 — 잔고 부족 시 revert가 명세된 동작 (C09).
- 키 교체·복구 정책 없음 (SECURITY §4 한계).

### 7. 다음 작업 (P3)

- 경계 시간 보강 테스트, 배포 매니페스트(deployments/local.example.json), packages/sdk(viem 로컬 시나리오 CLI). 상세: docs/TASKS.md «P3».

### 재현 명령 (P2 전체)

```powershell
cd C:\works\localLLM\sas
docker compose -f compose.yaml -f compose.dev.yaml build hardhat   # lockfile 변경 시
docker compose -f compose.yaml -f compose.dev.yaml down -v          # lockfile 변경 시
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat test
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx tsc --noEmit
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network hardhatMainnet
```

---

## 2026-12-20 — P3 불변 조건 보강 + 배포 매니페스트 + viem SDK 완료

### 1. 구현 범위

- `contracts/RecordSeal.t.sol` — P3 보강 테스트 2건 추가 (기존 24건은 무수정):
  - `test_P3_Atomicity_InsufficientBalanceDoesNotConsume` — 잔고 부족 revert가 요청을 소비하지 않음(C09 연결), `vm.deal` 충전 후 동일 요청 성공, 성공 후 재실행 revert(이중 지출 차단).
  - `test_P3_RecordImmutableAfterExecution` — Executed 이후 행위 필드(requester/recipient/amount/nonce/policyId/expiresAt 등) 불변, verifyActionHash 지속 true, 수취인 잔고 delta 정확, 오프체인 ActionHash 재계산 == 저장본.
- 배포 매니페스트: `deployments/local.example.json`(커밋), `blockchain/scripts/export-manifest.ts` + `npm run export-manifest --workspace @record-seal/blockchain` → `deployments/local.json`(gitignore). 컨트랙트 필드명은 저장소 용어에 따라 `contracts.registry` (작업 지시문의 "registrar"는 오기로 확인).
- `.gitignore` 수정: 기존 `ignition/deployments/` 패턴은 루트 고정(anchored)이라 `blockchain/ignition/deployments/`를 커버하지 못한다(실측 git check-ignore exit 1) → 워크스페이스 경로로 수정. `deployments/*` + `!deployments/*.example.json` 추가.
- `packages/sdk` 워크스페이스 신규 추가: `src/actionHash.ts`(ARCHITECTURE §4 규약 v1 viem 미러, 벡터 상수 주석), `src/scenario.ts`(로컬 시나리오 CLI — 배포/정상/거부/무ACK/불변성 5스텝, 체인 ID·계정 가드, 스텝별 PASS/FAIL, 실패 시 exit 1), README. 루트 `npm run scenario` 스크립트.
- `hardhat.config.ts` — `localhost` HTTP 네트워크 추가(RS_LOCALHOST_RPC_URL, 기본 http://hardhat:8545). 이유: HH3 Ignition 산출물(ignition/deployments/chain-\<chainId\>/)은 상주 HTTP 네트워크에만 생성되고 edr in-memory(hardhatMainnet)에는 생성되지 않는다(공식 문서 + 실측).
- Dockerfile에 `COPY packages/sdk/package.json`, 루트 package.json workspaces에 `packages/sdk` → lockfile 갱신, 이미지 재빌드 + `down -v` 재시딩.

### 2. 실측으로 확정한 사실 (가정 아님)

- HH3 아티팩트: `artifacts/contracts/<file>/<Name>.json`, `bytecode`는 0x문자열, abi 배열.
- Ignition 출력: `ignition/deployments/chain-31337/`(하이픈, `chain_` 아님), `deployed_addresses.json` 키는 `RecordSealModule#<Name>`.
- viem mnemonic 파생: 옵션명은 `index`가 아니라 `addressIndex` (m/44'/60'/0'/0/\<i\>). 계정0~3이 노드 eth_accounts와 일치함 실측. acct1 checksum은 `0x70997970C51812dc3A010C7d01b50e0d17dc79C8`.
- Hardhat 노드는 tx가 있을 때만 블록을 생성 → 대기 중 체인 시계 동결. 시나리오는 실제 대기 후 더미 tx로 블록을 채굴해 시계를 실제 시간에 맞춘다(시간 조작 RPC 미사용).
- packages/sdk tsconfig는 blockchain과 동일하되 `.ts` 확장자 import(Node type stripping 필수) 때문에 `allowImportingTsExtensions` + `noEmit` 추가 (의도적 이탈).

### 3. 검증 실행 기록 (컨테이너, 전부 실측)

```
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat test
→ 26 passing (22 solidity, 4 nodejs)   exit=0
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx tsc --noEmit
→ 0 오류 (exit 0)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/packages/sdk hardhat npx tsc --noEmit
→ 0 오류 (exit 0)
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network localhost
→ deployed (Registry 0x5FbD...aa3, Vault 0xe7f1...512)   exit=0
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npm run export-manifest
→ deployments/local.json 생성 (policyId 0x2e10...6319 == 크로스 언어 벡터)   exit=0
docker compose -f compose.yaml -f compose.dev.yaml run --rm -e RS_RPC_URL=http://hardhat:8545 hardhat node ../packages/sdk/src/scenario.ts
→ 5/5 PASS — 소요 12.3s   exit=0
```

시나리오 재현 시 중간 수정 2건: 아티팩트 경로(`../../` → `../../../`), 검토 대기 후 체인 시계 진행(더미 tx). 수정 후 전체 재실행해 5/5 PASS 확인.

### 4. 한계 / 다음 작업 (P4)

- 시나리오는 로컬 노드 전용(chain ID 31337 가드). Sepolia는 P6에서 별도 지갑·정책으로.
- 매니페스트의 roles는 하드코딩된 로컬 테스트 계정 — 네트워크별 매니페스트 분리는 P6(sepolia.example.json)에서.
- packages/shared 통합(모노레포 공통 코드)은 P4 Monitor/API 때 재검토 (D-016 연기 유지).
- 다음: database/migrations, Monitor(getLogs 폴링), Read API. 상세: docs/TASKS.md «P4».

### 재현 명령 (P3 전체)

```powershell
cd C:\works\localLLM\sas
docker compose -f compose.yaml -f compose.dev.yaml build hardhat
docker compose -f compose.yaml -f compose.dev.yaml down -v
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat test
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx tsc --noEmit
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/packages/sdk hardhat npx tsc --noEmit
docker compose -f compose.yaml -f compose.dev.yaml up -d hardhat
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network localhost
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npm run export-manifest
docker compose -f compose.yaml -f compose.dev.yaml run --rm -e RS_RPC_URL=http://hardhat:8545 hardhat node ../packages/sdk/src/scenario.ts
```

---

## 2026-12-20 — P4-a DB 기반 (스키마 + 마이그레이션 러너 + postgres 서비스) 완료

### 1. 구현 범위

- `database/` 워크스페이스 신규 (`@record-seal/database`): SQL + 스크립트 전용, 의존성 `pg` ^8.23.1 하나. 루트 workspaces + Dockerfile COPY 레이어 + 루트 `migrate`/`ensure-test-db` 스크립트 별칭 추가.
- `database/migrations/001_initial_schema.sql` — 테이블 7종 + 제약/인덱스: chain_configs, vaults, events(중복 제거 uq 5열 키), requests_projection(status CHECK), indexer_checkpoints(UNIQUE NULLS NOT DISTINCT), notification_outbox, notification_delivery. 스키마 설계: docs/ARCHITECTURE.md §8, 결정: D-021~D-025.
- `database/migrate.ts` — 커스텀 러너(D-022): 파일명 오름차순, 파일당 단일 트랜잭션, `schema_migrations`(version pk + sha256 checksum) 기록, 재실행 idempotent, 체크섬 불일치 시 exit 1, 세션 advisory lock 직렬화. `schema_migrations` 테이블 자체는 러너가 생성·관리.
- `database/scripts/ensure-test-db.ts` — `record_seal_test` 존재 보장(idempotent CREATE DATABASE) + `--migrate`(자식 프로세스, 종료 코드 전파). 대상 DB명 고정 가드, 파괴적 문 없음(D-024).
- `compose.dev.yaml` — `postgres` 서비스(postgres:16-alpine, dev creds record_seal, `pgdata` 볼륨, healthcheck `pg_isready`, **호스트 포트 미노출**) + `pgdata` 볼륨 선언. hardhat 서비스는 무수정.
- `.env.example` — «P4» 섹션: DATABASE_URL 규칙(컨테이너 네트워크 기준), dev creds 정책, 테스트 DB 안내, Monitor/API 플레이스홀더(RS_RPC_URL 등, P4-b 실제 사용).
- `blockchain/Dockerfile` — `COPY database/package.json ./database/` 추가(npm ci용).
- 문서: TASKS «P4» 첫 항목 체크, DECISIONS D-021~D-025, ARCHITECTURE §8, README.

### 2. 검증 실행 기록 (컨테이너, 전부 실측)

환경: git 트리 clean(시작 시점), `postgres:16-alpine` pull 성공(digest sha256:e7642ac3e515...).

```
npm.cmd install --package-lock-only
→ package-lock.json 갱신: database 워크스페이스 + pg 8.23.1/@types/pg/pg-protocol/pg-types 외 트리 추가 (exit 코드는 PS 5.1의 esbuild install-script stderr 경고로 1 — lockfile 변경은 git diff로 확인: +176줄)

docker compose -f compose.yaml -f compose.dev.yaml build hardhat
→ Image record-seal-hardhat Built (npm ci가 git+https resolved로 성공 — D-008 교체 유효)

docker compose -f compose.yaml -f compose.dev.yaml down -v
docker compose -f compose.yaml -f compose.dev.yaml up -d postgres hardhat
→ record-seal-hardhat-1   Up (healthy)   127.0.0.1:8545->8545/tcp
→ record-seal-postgres-1  Up (healthy)   5432/tcp   ← 호스트 미노출 확인

docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database \
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal hardhat node migrate.ts
→ apply: 001_initial_schema.sql ... / ok / OK: 적용 1건, skip 0건 (전체 1건)   exit=0

(재실행)
→ skip: 001_initial_schema.sql (이미 적용됨) / OK: 적용 0건, skip 1건 (전체 1건)   exit=0

docker compose ... exec -T postgres psql -U record_seal -d record_seal -c "\dt"
→ 8 rows: chain_configs, events, indexer_checkpoints, notification_delivery,
  notification_outbox, requests_projection, schema_migrations, vaults

psql 제약 조건 조회:
→ events.uq_events_log_position = UNIQUE (chain_id, contract_address, block_hash, tx_hash, log_index)
→ indexer_checkpoints.uq_indexer_checkpoints = UNIQUE NULLS NOT DISTINCT (chain_id, contract_address)
→ requests_projection/notification_outbox status CHECK, notification_id UNIQUE — 전부 설계대로
→ 보조 인덱스: events(chain_id,contract_address,block_number)·(event_name),
  requests_projection(chain_id,vault)·(status), notification_outbox(status,available_at)

docker compose ... run --rm -w /app/database -e DATABASE_URL=... hardhat node scripts/ensure-test-db.ts --migrate
→ 접속: user=record_seal, database=record_seal / ok: record_seal_test 생성 /
  apply: 001_initial_schema.sql / OK: 적용 1건   exit=0
(재실행)
→ skip: 데이터베이스 record_seal_test 이미 존재 / skip: 001_initial_schema.sql (이미 적용됨)   exit=0

pg_database: postgres / record_seal / record_seal_test (3 rows)

# 체크섬 변조 감지 테스트 (파일 임의 수정 후):
docker compose ... run --rm -w /app/database -e DATABASE_URL=... hardhat node migrate.ts
→ FAIL: 체크섬 불일치: 001_initial_schema.sql
  적용된 마이그레이션은 불변이어야 한다 — 변경 내용은 새 파일(다음 버전)로 추가한다.   exit=1
→ 파일 복원 후 재실행: skip / exit=0 (복원 확인)

docker compose ... run --rm -w /app/database hardhat npx tsc --noEmit
→ 0 오류 (exit 0)   ← database 워크스페이스 typecheck

docker compose ... run --rm hardhat npx hardhat test
→ 26 passing (22 solidity, 4 nodejs)   exit=0   ← 회귀 유지
```

중간 수정 기록(실측):

1. **용어 수정 + DB 재생성**: 마이그레이션 파일 주석의 오타성 용어("재계산" 오기)를 수정하니 체크섬 가드가 정상 동작함을 재확인하기 위해, 데이터가 없는(스키마 전용) 두 DB를 DROP 후 재생성하고 마이그레이션을 재적용했다. 최종 checksum `0d99defc...`로 record_seal/record_seal_test 일치 확인. 주석 변경은 DDL과 무관하므로 스키마 동일.
2. **SQL 주석 오타 2건**("재오گان" 등 문자 혼입)은 적용 전 수정 완료. 최종 파일에 CJK(한자/가나/한자확장) 혼입 스캔 0건, BOM 없음, LF 전용 확인.
3. **PS 5.1**: docker의 stderr 진행 메시지로 NativeCommandError(exit 1)가 뜨지만 실제 작업 성공 사례 다수 — 성공 판정은 출력 내용("Built", "Started", exit 코드)으로 했다.

### 3. 남은 위험 / 참고

- `down -v`는 pgdata도 삭제한다(로컬 DB 전체 초기화) — P4 인수 기준 "DB 초기화 후 독립 기록 복원" 테스트와 정합하지만, 의도치 않은 손실 주의.
- 이벤트 수집(`INSERT ... ON CONFLICT DO NOTHING`), projection 갱신, outbox 발송은 P4-b Monitor 구현 범위다. 스키마만으로는 동작하지 않는다.
- `chain_configs`/`vaults` 시딩 경로(Monitor 기동 시 자동 vs 수동 SQL)는 P4-b에서 결정.
- postgres 호스트 미노출 정책 — 디버깅은 `exec -T postgres psql`만 허용.
- 현재 `record-seal-hardhat-1`, `record-seal-postgres-1` 모두 up(healthy) 상태 유지.

### 4. 다음 작업 (P4-b)

- Monitor: getLogs 폴링/증분, 체크포인트 갱신, events 수집 + projection, outbox 기록(D-025 규칙, ARCHITECTURE §8.3).
- Read API: Fastify + pg, 읽기 전용 엔드포인트. fastify/viem 의존성은 P4-b에서 추가.
- 상세: docs/TASKS.md «P4».

### 재현 명령 (P4-a 전체)

```powershell
cd C:\works\localLLM\sas
npm.cmd install --package-lock-only                      # lockfile 갱신 시
docker compose -f compose.yaml -f compose.dev.yaml build hardhat
docker compose -f compose.yaml -f compose.dev.yaml down -v
docker compose -f compose.yaml -f compose.dev.yaml up -d postgres hardhat
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal hardhat node migrate.ts
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal hardhat node scripts/ensure-test-db.ts --migrate
docker compose -f compose.yaml -f compose.dev.yaml exec -T postgres psql -U record_seal -d record_seal -c "\dt"
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat test
```

---

## 2026-12-20 — P4-b Monitor (인덱서 + outbox + 검증) 완료

### 1. 구현 범위

- `monitor/` 워크스페이스 신규 (`@record-seal/monitor`): viem + pg, 읽기 전용 — 프로덕션 코드에 개인키 import·트랜잭션 전송 경로가 물리적으로 없음(의존성 수준 강제, D-026). 루트 workspaces + Dockerfile COPY + 루트 `monitor`/`monitor:check`/`monitor:test` 스크립트 별칭.
- `monitor/src/` (프로덕션):
  - `config.ts` — RS_* 환경 변수(문서화: .env.example «P4»), 개인키 미읽음.
  - `abi.ts` — registry/vault/monitor 최소 ABI, `normalizeAddress`(D-025 소문자), `onchainStatusToProjection`.
  - `backoff.ts` — `computeBackoffDelay`(base 1s·상한 60s 지수 백오프), `splitBlockRange`(5000블록 청크 분할) — 둘 다 순수함수.
  - `notificationId.ts` — `deriveNotificationId` = "0x"+sha256("record-seal:v1:"+5-tuple), 결정론적(D-028).
  - `indexer.ts` — `startupCheck`(RPC·chainId·컨트랙트 코드·감시 vault), `loadWatchedVaults`, 체크포인트 로드/저장(단일 전역 행, events/outbox와 같은 트랜잭션 커밋), `detectReorg`/`handleReorg`(블록 해시 비교 → 삭제 + projection 전체 재생, D-030), `runOnce`(증분 스캔 → decode → events ON CONFLICT DO NOTHING → 신규 행만 projection/outbox 적용 → 체크포인트 저장).
  - `projection.ts` — §8.3 상태 규칙 + `STATUS_RANK` 비가역 가드(pending<acknowledged<vetoed/executed)로 재스캔 후퇴 방지(D-029). RequestCreated는 Registry가 emit하므로 vault 조인은 이벤트 args의 vault 주소 사용.
  - `outbox.ts` — `drainOutbox`: pending & available_at≤now, LIMIT 100, 채널 'log'(JSON 1줄) 발송, 실패 시 attempts+1·백오프, 10회 초과 시 failed, 모든 시도 notification_delivery 기록.
  - `index.ts` — 상시 폴링 루프(재시작 시 체크포인트 복원 + reorg 검사, SIGINT/SIGTERM 우아 종료).
- `monitor/scripts/`: `register-vault.ts`(온체인 정책 조회·교차검증 후 chain_configs+vaults UPSERT), `verify-requests.ts`(projection↔온체인 getRequest 전 필드 + actionHash 재검증, 실패 시 exit 1), `run-once.ts`(시작점검→수집→드레인→요약 1회), `demo-scenario.ts`(데모 하니스 — chainId 31337 가드, 공개 테스트 계정).
- `monitor/test/`: `guard.ts`(assertTestDatabase — record_seal_test만 허용, resetMonitorTables), `unit.test.ts`(백오프/분할/notificationId/정규화/상태 매핑/가드 19건), `monitor.test.ts`(통합 — 자체 배포 하니스, M01~M03 4건).
- `compose.dev.yaml` — `monitor` 서비스(hardhat 동일 이미지·볼륨, `node src/index.ts`, postgres service_healthy 의존, 포트 미노출, restart unless-stopped, D-031).
- 문서: TASKS «P4», DECISIONS D-026~D-031, ARCHITECTURE §9, README.

### 2. 검증 실행 기록 (컨테이너, 전부 실측)

환경: 체인이 재시작된 상태(block 0)였으므로 컨트랙트를재배포하고 매니페스트를 재생성했다.

```
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor hardhat npx tsc --noEmit
→ 0 오류 (exit 0)   ← monitor 워크스페이스 typecheck (src+scripts+test)

docker compose ... run --rm -w /app/database -e DATABASE_URL=...record_seal hardhat node scripts/ensure-test-db.ts --migrate
→ skip: 데이터베이스 record_seal_test 이미 존재 / skip: 001_initial_schema.sql (이미 적용됨)   exit=0

docker compose ... run --rm -w /app/monitor -e DATABASE_URL=...record_seal_test -e RS_RPC_URL=http://hardhat:8545 \
  hardhat node --test test/
→ 단위 19건 + 통합 4건 (M01/M02/M03): tests 23, pass 23, fail 0   exit=0
  (npm test 스크립트 — node --test "test/*.test.ts" — 동일 결과, exit 0)
```

M01~M03 매핑(통합 테스트 단정):

| 기준 | 검증 방법 | 결과 |
|---|---|---|
| M01 재시작 캐치업 0 중복 | runOnce 재실행(체크포인트 overlap 10블록 재스캔) → `newEvents=0`, events/outbox 행 수 불변(9/9). 백오프 순수함수 단위 테스트 별도 | PASS |
| M02 동일 이벤트 2회 스캔 | RequestCreated(A) events 1행 + outbox 1행 조인, notification_id 전역 유일(count DISTINCT = count 전체), 2회 스캔 후 카운트 불변 | PASS |
| M03 TRUNCATE 후 재인덱싱 | projection 스냅샷 → 가드 재확인 후 TRUNCATE(0행 확인) → 체크포인트 없음 상태에서 배포 블록부터 재인덱싱 → events 수 동일 + projection 행 단위 deepEqual + 체크포인트 복구. 가드 단위 테스트(메인 DB 거부 3건) 별도 | PASS |

라이브 데모 (메인 DB record_seal, 시나리오 A=acknowledged / B=vetoed / C=executed):

```
docker compose ... run --rm -w /app/blockchain hardhat npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network localhost
→ RecordSealRegistry - 0x95401dc811bb5740090279Ba06cfA8fcF6113778
  RecordSealVault    - 0x998abeb3E57409262aE5b751f60747921B33613E

docker compose ... run --rm -w /app/blockchain hardhat npm run export-manifest
→ OK: 매니페스트 생성 — /app/deployments/local.json (policyId 0x2e10...6319, reviewDelay=120, maxValidity=3600)

docker compose ... run --rm -w /app/monitor -e DATABASE_URL=...record_seal -e RS_RPC_URL=http://hardhat:8545 \
  hardhat node scripts/register-vault.ts /app/deployments/local.json
→ vault 등록 완료: chain=31337 registry=0x9540...3778 vault=0x998a...3613e
  정책 스냅샷: policyId=0x2e10...6319 reviewDelay=120s maxValidity=3600s

docker compose ... run --rm -w /app/monitor -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/demo-scenario.ts
→ 예치: 1000000000000000000 wei → vault
  A 요청+ACK: 0x3c59...216b / B 요청+veto: 0xd2d0...9a7 / C 요청+ACK+실행: 0xc4bf...8849 (검토시간 120s 경과 후 execute success)

docker compose ... run --rm -w /app/monitor -e DATABASE_URL=...record_seal -e RS_RPC_URL=http://hardhat:8545 \
  hardhat node scripts/run-once.ts
→ 시작 점검 완료: chainId=31337, 감시 vault 1건
  runOnce 완료: 블록 0~81 스캔, 신규 이벤트 7건 / outbox log 채널 7건 발송(delivered)
  (C execute 블록 82 = head → confirmations=1로 미확정 — hardhat_mine 1블록 채굴 후 2회차)
→ 2회차: runOnce 완료: 블록 0~82 스캔, 신규 이벤트 2건 (RequestConsumed + VaultTransferExecuted)
  요약: events=9 projection=3 outbox(delivered/pending)=9/0

# 중복 0 확인 — 동일 명령 2회 추가 실행:
→ 체크포인트: last_block=82 / runOnce 완료: 블록 73~82 스캔, 신규 이벤트 0건
  요약: ... 신규=0 발송=0 재시도=0 실패=0 | events=9 projection=3 outbox(delivered/pending)=9/0  (×2, 불변)

docker compose ... run --rm -w /app/monitor -e DATABASE_URL=...record_seal -e RS_RPC_URL=http://hardhat:8545 \
  hardhat node scripts/verify-requests.ts
→ PASS 0x3c59...216b / PASS 0xd2d0...9a7 / PASS 0xc4bf...8849
  검증 요약: 전체 3건, 통과 3건, 실패 0건   (status/vault/requester/recipient/amount/nonce/expiresAt/actionHash 전부 온체인 일치)

psql 최종 상태 (record_seal):
→ requests_projection: 0x3c59 acknowledged(amount 0.5e18, nonce 1, blk 76)
                       0xd2d0 vetoed(0.25e18, nonce 2, blk 78)
                       0xc4bf executed(0.1e18, nonce 3, blk 82)
→ notification_outbox: delivered 9 / notification_delivery: delivered 9 / pending 0
→ indexer_checkpoints: last_block=82, last_block_hash=0x7cbbaa...f47d9

docker compose -f compose.yaml -f compose.dev.yaml up -d monitor
→ record-seal-monitor-1 Started (postgres healthy 대기 후 기동)
→ 로그: 시작 점검 완료 → 체크포인트 복원: last_block=82 (overlap 10블록 재스캔) → runOnce 0건 반복 폴링

# 회귀:
docker compose ... run --rm hardhat npx hardhat test
→ 26 passing (22 solidity, 4 nodejs)   exit=0
docker compose ... run --rm -w /app/packages/sdk hardhat npx tsc --noEmit  → exit 0
docker compose ... run --rm -w /app/database hardhat npx tsc --noEmit      → exit 0
docker compose ... run --rm -w /app/monitor hardhat npm run check          → exit 0
docker compose ... run --rm -w /app/monitor ... hardhat npm test           → tests 23, pass 23, fail 0
```

### 3. 편차 및 중간 수정 기록 (실측)

1. **abitype tuple 파싱 quirk**: 이 버전(1.2.3)의 human-readable ABI 파서가 `tuple(...)` 반환 형식을 거부("Invalid ABI parameter") — 괄호 튜플 `(필드 형식, ...)` 형식으로 교체(`src/abi.ts`, 주석 명시). 컨테이너에서 양 형식을 대조 실측.
2. **RequestCreated는 Registry가 emit**: 처음에 vault ABI로 디코드하려다 실패 — 이벤트는 registry 주소에서 emitted되고 `vault`는 indexed arg다. projection의 vault 컬럼·vaults 조인은 args.vault를 쓰도록 수정(`src/projection.ts` 주석). 데모 스크립트·통합 테스트도 registry ABI로 디코드.
3. **체크포인트 clamp 제거**: "전역 최소 시작 블록보다 체크포인트가 앞당기면 복귀" 로직이 체크포인트를 0으로 만들어 매 폴링마다 전체 재스캔하는 문제를 실측으로 발견 → 제거. 이제 체크포인트가 있으면 항상 overlap 재스캔만 수행(증분 의미 유지).
4. **confirmations와 head 블록**: execute tx가 head 블록(82)에 있어 confirmations=1 기준 미확정 → `hardhat_mine`으로 1블록 채굴 후 수집. 운영에서는 기본값 1 유지(P6에서 safe/finalized 상향 검토).
5. **`node --test test/` 미동작**: 인자가 모듈 경로로 해석되어 MODULE_NOT_FOUND → `"test/*.test.ts"` 글롭으로 교체(`monitor/package.json`).
6. **체인 재시작 대응**: 시작 시점이 block 0(구 배포 주소 stale)이라 ignition 재배포(`--network localhost` — `hardhatMainnet`은 in-process라 부적합) 후 export-manifest 재생성. 구 매니페스트 주소와 신규 주소가 달라 register-vault가 신규 주소를 등록.
7. **viem parseEventLogs 타입 quirk**: 이 버전 반환 타입에 args/eventName이 없음 — 런타임에는 있으므로 cast workaround(`src/indexer.ts` 주석 명시).
8. **문서 오타**: DECISIONS 추가분에서 비한글 문자 혼입 4건 발견 → 즉시 수정, non-Korean 문자 스캔 0건 확인.

### 4. 남은 위험 / 참고

- **P4-c 연결 지점**: API는 monitor가 쓴 DB만 읽는다 — 조회 패턴은 ARCHITECTURE §8·§9 및 아래 «P4-c 인터페이스 메모» 참조. monitor 상태 노출은 `indexer_checkpoints.last_block` vs `eth_blockNumber` lag + outbox pending/failed count가 핵심 지표.
- reorg 경로는 로컬 1초 블록에서 실측하지 못함(발생 불가) — 코드 경로는 M03의 rebuild와 동일. Sepolia(P6)에서 재검증 필요.
- outbox 기본 채널은 'log'(stdout JSON)다 — 외부 알림(웹훅/이메일)은 P5 이후 범위.
- `RS_CHAIN_ID`는 경고만 하고 진행(읽기 전용이라 하드 가드 없음) — Sepolia 전환 시 RPC URL과 함께 설정.
- 현재 `record-seal-hardhat-1`, `record-seal-postgres-1`, `record-seal-monitor-1` 모두 up 상태 유지.

### 5. P4-c 인터페이스 메모 (Read API 구현 시 참조)

- **조회 모델**: `requests_projection`이 유일한 read model이다 — 목록/상세 모두 이 테이블에서 조회하고, 원장 증빙은 `events`(chain_id, contract_address, block_number, log_index 순), 알림 상태는 `notification_outbox`/`notification_delivery`. registry_address가 필요하면 `vaults` 조인(§8 스키마).
- **filter 패턴**: 체인별 목록 `WHERE chain_id=$1`, vault별 `WHERE chain_id=$1 AND vault=$2`, 상태별 `WHERE chain_id=$1 AND status=$3` — 보조 인덱스(P4-a)가 이미 커버.
- **모니터 상태**: `GET /api/v1/monitor`는 ① `indexer_checkpoints`(last_block)와 RPC head의 차이, ② outbox `pending`/`failed` 카운트, ③(선택) 컨테이너 헬스를 조합. monitor 프로세스 자체의 liveness는 compose `docker compose ps monitor`/healthcheck로 대체 가능(P4-c에서 healthcheck 추가 검토).
- **쓰기 없음**: API는 SELECT만 — 감사 확인·거부는 지갑에서 직접(계획서 §5.3). DB 계정 권한 분리는 P7 운영 과제.

### 재현 명령 (P4-b 전체)

```powershell
cd C:\works\localLLM\sas
# 0) 체인이 비어 있으면 재배포 + 매니페스트
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/blockchain hardhat npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network localhost
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/blockchain hardhat npm run export-manifest

# 1) typecheck + 테스트 (record_seal_test 전용)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor hardhat npx tsc --noEmit
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal hardhat node scripts/ensure-test-db.ts --migrate
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal_test -e RS_RPC_URL=http://hardhat:8545 hardhat npm test

# 2) 라이브 데모 (메인 DB record_seal)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/register-vault.ts /app/deployments/local.json
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/demo-scenario.ts
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/run-once.ts   # ×2 (중복 0 확인)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/verify-requests.ts

# 3) 상시 모니터 서비스 + 회귀
docker compose -f compose.yaml -f compose.dev.yaml up -d monitor
docker compose -f compose.yaml -f compose.dev.yaml logs monitor --tail 10
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat test
```

---

# P4-c — Read API (Fastify) + P4 최종 인수 데모 (2026-12-20)

**범위**: 계획서 §5.2 Read API 라우트 전부 구현 + §8 P4 인수 기준("API 중단 및 DB 초기화 후 독립 기록 복원") 실측 통과. 의사결정 D-032~D-042, 아키텍처 §10.

### 1. 구현 내용

- **`backend/` 워크스페이스 신규** (`@record-seal/backend`): fastify ^5.12.10 + pg + viem. `src/config.ts`(환경 변수 파싱·검증), `src/log.ts`(모니터 포맷 복사, D-034), `src/errors.ts`(구조화 오류 `{error:{code,message}}`), `src/rateLimit.ts`(per-IP 고정 창, D-035), `src/app.ts`(`buildApp()` — 모든 라우트), `src/index.ts`(부팅: DB/RPC 점검 → listen).
- **라우트** (전부 GET, 읽기 전용):
  | 라우트 | 동작 |
  |---|---|
  | `/health/live` | 프로세스 alive — 200 + uptime |
  | `/health/ready` | DB 연결 + `schema_migrations` 적용 + RPC `eth_blockNumber`(미설정 시 `skipped`) — 하나라도 실패 시 503 `not_ready` + 항목별 상세 |
  | `/api/v1/networks` | `chain_configs` 전체 (RPC head는 실시간 병기) |
  | `/api/v1/vaults/:address` | vault 행 + 정책 + 요청 요약(count/status별) + `balanceWei`(RPC live, 실패 시 null) |
  | `/api/v1/requests` | chainId/vault/status 필터 + offset 페이지네이션(limit 기본 50, 상한 200 클램프), `total` 반환, 정렬 `created_at_block DESC, request_id ASC` |
  | `/api/v1/requests/:id` | char(66) 검증(0x+64hex) + projection + 이벤트 이력(`events` 조인, 로그 순서) |
  | `/api/v1/monitor/status` | 체크포인트 lag(head−last_block) + outbox pending/failed/delivered + 최근 발송 5건 |
  | `/api/v1/events` | 이벤트 목록(chainId/contract/block 범위 필터 + 동일 페이지네이션), 정렬 `block_number DESC, log_index DESC` |
- **가드**: rate limit(분당 120/IP, `RS_RATE_LIMIT_PER_MIN`) → 429 + `RateLimit-*` 헤더; URL 길이 상한 → 414 `uri_too_long`; 알려진 파라미터 오류 → 400, 미지 파라미터 무시(D-036); CORS 기본 미발급(D-037); **읽기 전용 src 스캔 테스트**(D-039) — `test/readonly.test.ts`가 `src/*.ts`에 쓰기 SQL 문·개인키 env 읽기 부재를 단정.
- **배선**: 루트 package.json workspaces + `api`/`api:check`/`api:test` 별칭, `blockchain/Dockerfile`에 `COPY backend/package.json`, compose.dev.yaml `backend` 서비스(이미지 재사용, `node src/index.ts`, `"127.0.0.1:3000:3000"` 한정 노출 D-038, node fetch healthcheck D-040, `restart: unless-stopped`), `.env.example` «P4-c» 섹션.
- **테스트**: `test/api.test.ts` inject 기반 18건 + `test/readonly.test.ts` 2건 — 전부 `record_seal_test` 가드(`test/guard.ts`, monitor 패턴 복사) 통과 후에만 실행.

### 2. 검증 명령과 결과 (실측, 전부 컨테이너 내 실행)

```
# 0) lockfile 갱신 (fastify 5.12.10 등 추가) 후 이미지 rebuild + 스택 초기화
npm install
docker compose -f compose.yaml -f compose.dev.yaml build
docker compose -f compose.yaml -f compose.dev.yaml down -v
docker compose -f compose.yaml -f compose.dev.yaml up -d postgres hardhat
→ down -v로 체인까지 초기화됨을 발견(eth_blockNumber=0x0) → D-041: 재배치는 DB만 초기화하는 방식으로 데모 구성

# 1) 체인 재구축 (down -v 대응)
docker compose ... run --rm -w /app/blockchain hardhat npx hardhat ignition deploy ignition/modules/RecordSeal.ts --network localhost
docker compose ... run --rm -w /app/blockchain hardhat npm run export-manifest
docker compose ... run --rm -w /app/monitor -e DATABASE_URL=...record_seal -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/register-vault.ts /app/deployments/local.json
→ registry 0x5fbdb2315678afecb367f032d93f642f64180aa3 / vault 0xe7f1725e7734ce288f8367e1bb143e90bb3f0512
docker compose ... run --rm ... hardhat node scripts/demo-scenario.ts
→ A=0x5238...(acknowledged, 0.5e18, nonce 1) / B=0x3270...(vetoed, 0.25e18, nonce 2) / C=0xf6d0...(executed, 0.1e18, nonce 3)
docker compose ... run --rm ... hardhat node scripts/run-once.ts   (+ evm_mine — confirmations=1로 head 블록 보류 quirk)
docker compose ... run --rm ... hardhat node scripts/verify-requests.ts
→ 3/3 PASS, events=9 / projection=3 / outbox delivered=9

# 2) typecheck (4개 워크스페이스)
docker compose ... run --rm -w /app/packages/sdk hardhat npx tsc --noEmit     → exit 0
docker compose ... run --rm -w /app/database hardhat npx tsc --noEmit         → exit 0
docker compose ... run --rm -w /app/monitor hardhat npx tsc --noEmit          → exit 0
docker compose ... run --rm -w /app/backend hardhat npx tsc --noEmit          → exit 0

# 3) 테스트
docker compose ... run --rm -w /app/backend -e DATABASE_URL=...record_seal_test hardhat npm test
→ tests 20, pass 20, fail 0   (api.test.ts 18 + readonly.test.ts 2)
docker compose ... run --rm hardhat npx hardhat test
→ 26 passing   (회귀 없음)
docker compose ... run --rm -w /app/monitor -e DATABASE_URL=...record_seal_test -e RS_RPC_URL=http://hardhat:8545 hardhat npm test
→ tests 23, pass 23, fail 0   (RS_RPC_URL 미설정 시 ECONNREFUSED — monitor 테스트는 RPC 필요)

# 4) 엔드포인트 실사용 (호스트에서)
docker compose -f compose.yaml -f compose.dev.yaml up -d backend
curl http://127.0.0.1:3000/health/live                       → 200
curl http://127.0.0.1:3000/health/ready                      → 200 ready (database ok / migrations ok / rpc ok)
curl http://127.0.0.1:3000/api/v1/networks                   → 200 (chain 31337 + head)
curl http://127.0.0.1:3000/api/v1/vaults/0xe7f1725e...512    → 200 (정책 + 요약 + balanceWei=900000000000000000)
curl "http://127.0.0.1:3000/api/v1/requests?limit=2"         → 200 (total=3, 금액 10진 문자열)
curl http://127.0.0.1:3000/api/v1/requests/0xf6d06ffd...28ded → 200 (C: executed, 이벤트 4건)
curl http://127.0.0.1:3000/api/v1/monitor/status             → 200 (lag=1, outbox delivered=9, 최근 발송 5건)
curl "http://127.0.0.1:3000/api/v1/events?limit=5"           → 200 (total=9)
→ 8개 라우트 전부 200, 데이터 정합 확인
```

### 3. P4 최종 인수 데모 (계획서 §8: "API 중단 및 DB 초기화 후 독립 기록 복원")

| 단계 | 수행 | 결과 (실측) |
|---|---|---|
| 1. API 중단 | `docker compose stop backend` | `curl http://127.0.0.1:3000/health/live` → **연결 거부** (중단 확인) |
| 2. DB 초기화 | `exec -T postgres psql -c "DROP DATABASE record_seal WITH (FORCE); CREATE DATABASE record_seal;"` | 새 DB에 **테이블 0개** — 온체인만 남은 상태 (D-041 방식) |
| 3. unhealthy 노출 | `docker compose up -d backend` → `curl /health/ready` | **503** `{"status":"not_ready","checks":{"database":{"status":"error","error":"Migrations not applied (schema_migrations missing)."},"rpc":{"status":"ok","blockNumber":"13"}}}` — 체인은 살아있고 DB만 없음이 정확히 드러남 |
| 4. 독립 복원 | `migrate` + `ensure-test-db --migrate` + `register-vault` + `run-once` (from_block 0 전체 재스캔) | 블록 0~12 재수집 → **events=9 / projection=3 / outbox delivered=9, failed=0**; `verify-requests` → **3/3 PASS** (온체인 재검증); API 재기동 후 ready·requests 3건·events 9건 서빙 — **체인 재주입 없이 온체인 이벤트 재스캔만으로 복원** |
| 5. 중단 중 수집 연속성 | backend 중단 상태에서 `evm_mine` 1블록 → backend 재기동 → `monitor/status` | monitor는 중단 없이 폴링 지속 — 체크포인트 12 → **13** 진행 확인, API가 복원 후 최신 head를 서빙 |

**인수 기준 판정: 통과** — DB가 완전히 사라진 상태에서 온체인 이벤트 로그가 유일한 입력으로 기록을 재구축했고, projection·verify-requests가 동일 결과를 산출했다.

### 4. 편차 및 중간 수정 기록 (실측)

1. **`down -v`가 체인까지 초기화**: 재검증 중 down -v로 재기동하자 eth_blockNumber=0x0 — 컨트랙트 재배포·매니페스트 재생성 필요. → 인수 데모는 **DB만 초기화**(D-041)하는 방식으로 전환, 체인 보존 상태에서의 복원을 증빙.
2. **monitor의 강제 접속 종료 크래시**: `DROP DATABASE ... WITH (FORCE)` 중 monitor가 pg `terminating connection due to administrator command` 미처리 오류로 종료 → `restart: unless-stopped`가 수 초 내 자동 복구(D-042). 우아한 pool error 처리는 운영 hardening(P7) 과제.
3. **TS 오류 3건 수정 후 통과**: 첫 tsc에서 타입 오류 3건(응답 타입 캐스트 등) → 수정 후 0 오류. 테스트도 대소문자 혼합 주소 케이스 1건 실패(정규화 누락) → `0x` 접두어 소문자 고정 + hex 소문자 정규화로 수정.
4. **CJK 혼입 수정**: 작성 중 DECISIONS.md·app.ts 주석에 한중일 문자·베트남어 어절 혼입 발견 → 즉시 수정, non-Korean 문자 스캔 0건 확인(P4-b 관행 계승).
5. **fastify deprecation 경고**: `disableRequestLogging` 최상위 옵션이 fastify@6에서 제거 예정 경고(FSTDEP023) — 동작에는 영향없음, fastify 6 업그레이드 시 `logController`로 전환 검토(P7 의존성 관리 과제).
6. **healthcheck는 node fetch**: 이미지에 curl이 없어 node 내장 fetch one-liner 사용(D-040) — compose `backend` healthcheck로 healthy 상태 확인.

### 5. 남은 위험 / 참고

- rate limit은 인스턴스 메모리 기반(재시작 시 리셋, 단일 인스턴스 가정, D-035) — 멀티 인스턴스는 P7 이후.
- SSE 미구현 — `/api/v1/events` 폴링으로 대체, P5에서 스트림 추가(D-032).
- DB 계정 권한 분리(읽기 전용 ROLE)는 미적용 — 현재는 소스 스캔 가드로 읽기 전용을 강제(D-039). 실제 DB 권한 분리는 P7 운영 과제.
- `RS_API_CORS_ORIGIN` 미설정 시 same-origin만 — Portal dev 연동 시 설정 필요(D-037).
- 현재 `record-seal-backend-1`(healthy), `record-seal-hardhat-1`(healthy), `record-seal-postgres-1`, `record-seal-monitor-1` 모두 up 상태 유지.

### 6. P5 (Portal) 인터페이스 메모

- **엔드포인트 매핑**: 목록 화면 → `/api/v1/requests`(필터+페이지, `total`로 페이지 표시), 상세 화면 → `/api/v1/requests/:id`(이벤트 이력 타임라인), 대시보드 지표 → `/api/v1/monitor/status`, 체인 선택기 → `/api/v1/networks`, 준비 상태 판단 → `/health/ready`.
- **SSE 추가 지점**: `buildApp()`(backend/src/app.ts) 라우트 등록부에 `/api/v1/events/stream` 핸들러 추가 — 폴링 쿼리·응답 스키마 재사용 가능(D-032).
- **CORS**: Portal dev(Vite) origin을 compose backend env의 `RS_API_CORS_ORIGIN`에 추가(D-037).
- **쓰기 경로는 의도적으로 없음**: 감사 확인·거부는 지갑 서명(포털에서 지갑 연동 시 viem 지갑으로 직접 tx) — API를 통하지 않는다(계획서 §5.3).

### 재현 명령 (P4-c 전체)

```powershell
cd C:\works\localLLM\sas
# 0) 설치 + rebuild + 스택 기동
npm install
docker compose -f compose.yaml -f compose.dev.yaml build
docker compose -f compose.yaml -f compose.dev.yaml up -d postgres hardhat

# 1) typecheck + 테스트
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/backend hardhat npx tsc --noEmit
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal hardhat node scripts/ensure-test-db.ts --migrate
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/backend -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal_test hardhat npm test

# 2) 데이터 준비 (체인 비어 있을 때만): ignition deploy → export-manifest → register-vault → demo-scenario → run-once (P4-b 재현 명령 참조)

# 3) API 서비스 + 확인
docker compose -f compose.yaml -f compose.dev.yaml up -d backend
curl http://127.0.0.1:3000/health/ready
curl "http://127.0.0.1:3000/api/v1/requests?limit=5"

# 4) 인수 데모 (DB만 초기화 → 복원, D-041)
docker compose -f compose.yaml -f compose.dev.yaml stop backend
docker compose -f compose.yaml -f compose.dev.yaml exec -T postgres psql -U record_seal -d postgres -c "DROP DATABASE record_seal WITH (FORCE); CREATE DATABASE record_seal;"
docker compose -f compose.yaml -f compose.dev.yaml up -d backend
curl http://127.0.0.1:3000/health/ready   # → 503 not_ready (migrations missing)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal hardhat node scripts/migrate.ts
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/register-vault.ts /app/deployments/local.json
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/run-once.ts
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/monitor -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal -e RS_RPC_URL=http://hardhat:8545 hardhat node scripts/verify-requests.ts   # → 3/3 PASS
curl http://127.0.0.1:3000/health/ready   # → 200 ready
curl "http://127.0.0.1:3000/api/v1/requests"   # → 복원된 3건
```

---

# P5 — Portal (2026-12-20) ✅

**인수 기준**: E2E 정상/거부, 시뮬레이션 표시, 모바일 UI 검증. → **통과 (2026-12-20)** — E01(정상·거부) 9단계·E02(체인·계정·상태 가드) 9단계 전부 PASS(exit 0), Demo 화면 SIMULATION 배지, 모바일 media query UI(수동 체크리스트). 의사결정 D-043~D-055, 아키텍처 ARCHITECTURE §11.

## 구현 범위

### portal/ 워크스페이스 (신규, @record-seal/portal)

| 파일 | 역할 |
|---|---|
| `src/main.tsx` · `src/App.tsx` | 엔트리·레이아웃(헤더/nav/라우트 outlet) |
| `src/router.ts` | 초경량 해시 라우터 — `#/`·`#/audit[/:status]`·`#/requests/:id`·`#/demo` (D-044) |
| `src/chain.ts` · `src/api.ts` | viem RPC 읽기 클라이언트 + Read API fetch 래퍼(same-origin 상대 경로, D-045) |
| `src/chainGuard.ts` | 모든 쓰기 경로의 체인 가드(chainId ≠ 31337 차단) — 순수 함수, E02 단위 테스트(D-055) |
| `src/wallet.ts` · `src/walletContext.tsx` | 지갑 소스 2종: window.ethereum(viem `custom()`) + 데모 지갑(`VITE_DEMO_MNEMONIC`, 31337 전용, 역할 선택) (D-048) |
| `src/actions.ts` | ack/veto/execute — 지갑 서명 → 전송 → receipt → API 동기화, 전 경로 `guardWriteChain()` |
| `src/hooks.ts` · `src/format.ts` | 데이터 훅(30초 폴링) + ETH 단위(wei 툴표시)·주소·시간 포맷 |
| `src/styles.css` | 블랙 테마 + 모바일 media query (Tailwind 미사용, D-043) |
| `src/screens/` Dashboard·Audit·RequestDetail·Demo | Dashboard(SSE 라이브 피드 + 30초 폴링 폴백), Audit(상태 필터 목록), RequestDetail(상세·이벤트 타임라인·actionHash 교차검증 + 지갑 액션), Demo(SIMULATION 배지 상시 표시) |
| `e2e/helpers.ts` · `e01-happy-path.ts` · `e02-guards.ts` | 결정론적 viem E2E — 체인·역할 계정 클라이언트, `evmMine`/`pollUntil(mineEachTick)`, 커스텀 에러 ABI, `expectRevert` (D-051·D-052·D-054) |
| `vite.config.ts` | dev 프록시 `/api`·`/health` → backend(D-045), HMR 폴링 워치(D-046), `allowedHosts`(Vite 7 Host 검증) |

### backend — SSE 엔드포인트 (D-049)

- `src/app.ts`에 `/api/v1/events/stream` 추가: `reply.hijack()` + 1초 간격 `SELECT ... WHERE id > lastId ORDER BY id ASC LIMIT 200` 폴링. 연결 시 `event: ready` + `lastEventId`(연결 시점 max id — **과거 재생 없음**), 15초 heartbeat(`: ping`), `retry: 3000`, 연결 종료 시 폴링·타이머 정리. SELECT만 실행 — 읽기 전용 src 스캔 가드(D-039) 통과. rate limit은 연결 수립 1건으로 카운트(예외 없음, D-035 유지).
- `test/sse.test.ts` 2건 — 실 listen 포트(0) + fetch reader: `ready.lastEventId` no-replay + 라이브 push 단정.
- 테스트 스크립트 `node --test --test-concurrency=1`로 직렬화 — api.test.ts·sse.test.ts가 같은 테이블을 TRUNCATE/시드하므로 병렬 실행은 결정론적 충돌(D-053).

### 인프라

- 루트 `package.json`: `portal` 워크스페이스 등록 + `portal:check`/`portal:build`/`e2e:e01`/`e2e:e02` 스크립트.
- `blockchain/Dockerfile`: `COPY portal/package.json` 레이어 추가(npm ci가 portal 의존성 포함 설치).
- `compose.dev.yaml`: `portal` 서비스 — hardhat 이미지 재사용(D-047), `command: npx vite --host`, working_dir `/app/portal`, 호스트 `127.0.0.1:5173` 한정, `VITE_DEMO_MNEMONIC`/`VITE_RPC_URL`/`RS_PROXY_TARGET` env, backend `service_healthy` 의존.
- `.env.example`: Portal (P5) 섹션(VITE_* 변수 문서화).

## 검증 (실행 명령 + 결과)

전부 2026-12-20 실행. **주**: PS 5.1 콘솔 코드페이지 때문에 docker 파이프 출력의 한글 라벨이 깨져 보일 수 있다 — `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8` 설정으로 정상 렌더. 파일·소스 문자열 자체는 클린(아래 인코딩 스캔).

### 1) portal typecheck + 프로덕션 빌드

```
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/portal hardhat npx tsc --noEmit   # → exit 0 (src + e2e 전체)
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/portal hardhat npx vite build     # → exit 0, "built in 4.36s"
```

- chunk 500kB 초과 경고(viem 번들)는 표시용이다. dist에 `VITE_DEMO_MNEMONIC`(Hardhat 공개 기본 mnemonic)이 인라인됨 — 31337 로컬 전용, 무해(D-048). dist의 64-hex 문자열 전수 확인 — viem 내부 상수(secp256k1 endomorphism 상수 `0x7ae96a...` 포함), 기밀 없음.

### 2) backend 테스트 스위트 (SSE 2건 포함)

```
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/backend `
  -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal_test hardhat npm test
```

```
tests 22 / suites 3 / pass 22 / fail 0    (exit 0)
```

api.test.ts 18 + sse.test.ts 2 + readonly.test.ts 2. P5 중 재실행해 재확인.

### 3) E01 — 로컬 UI 정상·거부 (PLAN §9 E01)

```
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/portal `
  -e RS_RPC_URL=http://hardhat:8545 -e RS_API_BASE=http://backend:3000 hardhat node e2e/e01-happy-path.ts
```

→ **ALL 9 STEPS PASSED** (exit 0). 9단계: ① 사전 조건(체인 31337 + 역할 계정 + vault 잔고) ② Requester 요청 생성(지갑 서명 → receipt) ③ Monitor 인덱싱 → Read API 동기화(pending) ④ Auditor 감사 확인(서명 → receipt → 동기화) ⑤ 두 번째 요청 생성 ⑥ 거부 → 실행 영구 불가 + 동기화(vetoed) ⑦ `evm_increaseTime` 시계 진행 + 실행 가능 확인 ⑧ execute(누구나 제출) → receipt → 수취인 잔고 증가 ⑨ 이중 실행 차단 + 동기화(executed) + actionHash 교차검증.

- API 동기화 대기 4곳은 `mineEachTick`(매 tick `evm_mine`) 사용 — Hardhat은 tx가 있을 때만 채굴하므로, 이 옵션이 없으면 Monitor(확정 1블록, `head − confirmations`까지 스캔)가 신규 이벤트를 보지 못한다(D-052).

### 4) E02 — 잘못된 체인·계정·거절 (PLAN §9 E02)

```
docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/portal `
  -e RS_RPC_URL=http://hardhat:8545 -e RS_API_BASE=http://backend:3000 hardhat node e2e/e02-guards.ts
```

→ **ALL 9 STEPS PASSED** (exit 0, P5 중 재실행 재확인 — fixture tx `0x14ddc9f8...`, projection nonce 8). 9단계: ① chainGuard 순수 함수 7단정(31337 통과; 1·11155111·137·8453 → `WrongChainError`; expected 오버라이드) ② 라이브 체인 상태(chainId + 역할 계정) ③ 비요청자 `requestTransfer` → `NotRequester` ④ fixture 요청 생성(requestId 재계산 일치) ⑤ 비감사자 ack/veto → `NotAuditor` ⑥ ACK 전 execute → `NotExecutable`(감사 기회 우회 불가) ⑦ 중복 acknowledge → `WrongStatus` ⑧ ack 후 veto는 허용 + 거부된 요청 execute → `NotExecutable` ⑨ actionHash 규약 v1 재계산 == 온체인 값.

- **E02 첫 실행이 테스트의 잘못된 가정을 드러냈다**: "ack 후 veto → WrongStatus revert"를 기대했으나, 컨트랙트는 Acknowledged 상태에서의 veto를 **의도적으로 허용**한다(RecordSealRegistry.sol — 감사자는 실행 전에 확인을 번복할 수 있다). 실제 불변식("거부된 요청은 실행할 수 없다")을 검증하도록 스텝을 수정했다 — assertion은 "veto가 revert된다"에서 "veto 성공 후 execute가 NotExecutable로 revert된다"로 변경. **테스트 수정이지 완화가 아니다**(더 엄격해짐 — 거부 후 실행 시도까지 확인).

### 5) SSE — Vite 프록시 경유 same-origin 경로 (D-045)

```
# 컨테이너 내부 node: fetch("http://portal:5173/api/v1/events/stream") + reader 3초
```

```
status: 200 content-type: text/event-stream; charset=utf-8
first chunk: "retry: 3000\n\nevent: ready\ndata: {\"lastEventId\":\"1918\"}\n\n"
SSE VIA PROXY: OK
```

- 이 과정에서 Vite 7의 Host 헤더 검증을 발견·수정: compose 내부 호스트명(portal) 접근이 403 "Blocked request" → `allowedHosts: ["portal", "localhost"]` 추가(vite.config.ts).

### 6) Portal HTTP 스모크 (호스트 → Vite 프록시)

```
Invoke-WebRequest http://127.0.0.1:5173/                       # → 200
Invoke-WebRequest http://127.0.0.1:5173/health/live            # → 200 (프록시)
Invoke-WebRequest http://127.0.0.1:5173/api/v1/networks        # → 200 (프록시)
Invoke-WebRequest "http://127.0.0.1:5173/api/v1/requests"      # → 200 (프록시)
```

### 7) 인코딩·오염 스캔 (신규 + 변경 파일 전수)

```
# PowerShell 문자 코드 스캔: BOM(EF BB BF) / CR(CRLF) / CJK(U+4E00-U+9FFF, U+3040-U+30FF) / Cyrillic(U+0400-U+04FF)
```

→ `scanned 30 files, problems: 0` — portal/ 전체(node_modules·dist 제외) + backend src/app.ts·test/sse.test.ts·package.json + 루트 package.json·compose.dev.yaml·.env.example·blockchain/Dockerfile. 개발 중 발견·수정: helpers.ts 주석에 Cyrillic 단어(mojibake) 1건이 섞여 있어 한국어로 교체.

### 8) 회귀 기준

컨트랙트 테스트 26 passing, monitor 테스트 23건 — P5는 blockchain/monitor 코드를 변경하지 않았고, 이 세션 초입에서 재확인했다.

## 인시던트: hardhat 컨테이너 재생성 → 체인 소실 → 전체 복구

- **원인**: 이미지 재빌드(Dockerfile에 portal COPY 레이어 추가) 후 `docker compose up -d`가 의존 컨테이너를 **재생성**했다 — hardhat 컨테이너까지 재생성되며 in-memory 체인이 모두 소실(컨트랙트·잔고·nonce 전부).
- **복구**(전 단계 성공, deterministic 주소 동일 — 재배치로 같은 주소 재확인):
  1. ignition 재배치 — registry `0x5FbDB2315678afecb367f032d93F642f64180aa3`, vault `0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512` (기존과 동일).
  2. vault 1 ETH 예치(deposit tx `0x05e5e6...`).
  3. 오래된 인덱스 TRUNCATE — events/requests_projection/indexer_checkpoints/notification_outbox/notification_delivery(RESTART IDENTITY CASCADE, vaults 행은 보존).
  4. monitor 재시작 → 배포 블록부터 재인덱싱(VaultBound 블록 3에 재수집).
- **교훈**: 이미지 재빌드 후 `up -d`는 의존 컨테이너를 재생성한다 — in-memory 체인인 hardhat은 **전체 재배치 + 재인덱싱 복구 절차 없이 재생성하면 안 된다**. 이 절차는 README «P5» 복구 메모와 DECISIONS에 남긴다.

## E01/E02 커버리지 (PLAN §9 인수 기준 표, 333–334행)

| PLAN | 기준 | 검증 방법 | 결과 |
|---|---|---|---|
| E01 | 로컬 UI 정상·거부 — 지갑 제출 → receipt → 상태 동기화 | E01 9단계: 생성/ACK/실행 + 거부 경로 전부 지갑 서명 → receipt 대기 → Read API 상태 동기화, actionHash 교차검증, 이중 실행 차단 | **PASS** — UI 레이어는 수동 체크리스트로 보완(D-051) |
| E02 | 잘못된 체인·계정·거절 — 오류 안내, 잘못된 거래 제출 방지 | E02 9단계: chainGuard 단위(잘못된 체인에서 UI 제출 전 차단) + 컨트랙트 계정·상태 가드의 커스텀 에러 안내(NotRequester/NotAuditor/NotExecutable/WrongStatus) | **PASS** — live wrong-chain 재현은 수동 체크리스트로 한정(컨테이너에 제2 로컬 체인 없음, D-055) |

## 수동 UI 체크리스트 (브라우저 자동화 대체, D-051)

스택 기동(`docker compose -f compose.yaml -f compose.dev.yaml up -d`) 후 http://127.0.0.1:5173 에서 수행:

- [ ] Dashboard: 요약 카드 + 이벤트 피드가 신규 요청 발생 후 30초 내 반영(SSE 즉시 push, 폴링 폴백)
- [ ] Audit: 상태 필터(pending/acknowledged/vetoed/executed) 전환과 목록 갱신
- [ ] RequestDetail: 이벤트 타임라인(블록·log_index 순), actionHash 표시가 온체인 재계산과 일치
- [ ] 데모 지갑(requester 역할) → 요청 생성 → Dashboard 즉시 반영
- [ ] 데모 지갑(auditor 역할) → ACK → 상태 전이 → 실행 가능 시 execute / 거부 시 실행 불가 안내
- [ ] window.ethereum 모드: 지갑 확장을 31337 네트워크로 연결해 쓰기 동작
- [ ] **잘못된 네트워크**: 지갑을 비-31337 네트워크(Sepolia 등)로 전환 → 쓰기 액션이 chainGuard에서 오류와 함께 차단
- [ ] `#/demo` 화면에 SIMULATION 배지가 항상 표시됨
- [ ] 모바일 뷰포트(약 390px): 레이아웃 깨짐 없음, media query 적용
- [ ] SSE heartbeat: 페이지를 60초 이상 열어두어 연결 유지(15초 ping) 확인

## 최종 상태 (2026-12-20)

- 서비스: postgres·hardhat·monitor·backend·portal 전부 Up(backend/postgres/hardhat healthy, portal 127.0.0.1:5173).
- 체인: head 71, monitor 체크포인트 70(확정 1블록). vault 잔고 **0.998 ETH**(1 ETH 예치 − 실행 2건 × 0.001).
- DB(record_seal): requests_projection 8행 — nonce 1 pending, 2·4 executed, 3·5·6·7·8 vetoed. events 23행(RequestCreated 8 / RequestAcknowledged 5 / RequestVetoed 5 / RequestConsumed 2 / VaultTransferExecuted 2 / VaultBound 1).
- 데이터 기원: nonce 1~3은 E2E 개발 초기 실행 산출물, 4~5는 E01 최종 정상 실행, 6~8은 E02 fixture(3회 실행). **E01/E02는 메인 DB·체인에 행을 추가한다 — 작업 범위 내 기대된 side effect**(제한 사항으로 문서화).
- 체인에는 세션 이전 활동도 포함: 블록 4~16에 deployer 계정(0xf39f...2266)의 컨트랙트 배포 13건(컨트랙트 생성 tx, Record Seal 이벤트 없음 — P5 검증과 무관).

## 제한 사항

- 브라우저 자동화 없음 — UI 레이어는 수동 체크리스트 + typecheck/build 가드(D-051). E01/E02는 체인·API 수준에서 검증한다.
- E01/E02 실행이 메인 DB·체인에 행을 추가한다(위 최종 상태 참조). `record_seal_test`가 아닌 메인 DB에 기록되므로 데모 전 정리가 필요할 수 있다.
- 잘못된 체인 live 제출(지갑을 타 네트워크에서 서명 시도)은 컨테이너 스택에서 재현 불가 — chainGuard 단위 테스트 + 수동 체크리스트로 대체(D-055).
- 데모 모드에는 공개 Hardhat mnemonic이 Vite 번들에 인라인된다 — 31337 로컬 전용(D-048). P6(Sepolia)에서는 데모 모드를 활성화하지 않는다.
- SSE는 단일 인스턴스 메모리 폴링, no-replay, 무인증(공개 읽기 전용) — P7 운영 배포에서 재평가.

---

## 2026-12-20 — P6 준비 완료 (P6-pre) — Sepolia 배포 실행은 사용자 승인 대기

배포는 실행하지 않았다. 커밋하지 않았다(부모 세션이 처리). 실행 중인 compose 서비스 5개(hardhat/postgres/monitor/backend/portal)를 변경·재시작하지 않았다. 기존 코드도 수정하지 않았다. 신규 문서·예시 매니페스트 작성과 읽기 전용 외부 실측만 수행했다.

### 0) 생성·변경 파일

| 파일 | 종류 | 내용 |
|---|---|---|
| `docs/SEPOLIA.md` | 신규 | Sepolia 배포 런북 (전제·비용, RPC 실측, 지갑·faucet, 배포 절차, 매니페스트, 소스 검증, E03 5권리 체크리스트, 연동 전환, 롤백, 승인 항목, 재현 명령) |
| `deployments/sepolia.example.json` | 신규 | 예시 매니페스트 — 플레이스홀더 주소, 정책 300/86400, policyId 고정값 |
| `docs/TASKS.md` | 수정 | P6 절에 "준비 완료, 실행은 사용자 승인 대기" 주석 + 각 항목 런북 링크. 오타 "Etherspot"→"Etherscan" 수정 |
| `docs/PROGRESS.md` | 수정 | 이 절 추가 |
| `docs/DECISIONS.md` | 수정 | D-056(RPC 선택)·D-057(매니페스트)·D-058(준비 범위) 추가 |
| `.env.example` | 수정 | Sepolia 절에 configVariable 지연 로딩 동작 + `--env-from-file` 전달 안내 2줄 추가 |
| `README.md` | 수정 | 문서 링크 줄에 docs/SEPOLIA.md 추가 |

### 1) 공개 RPC 실측 (2026-12-20, hardhat 컨테이너 내부 node, 읽기 전용 eth_chainId)

임시 스크립트(실행 후 삭제, 커밋 대상 아님)로 7개 엔드포인트를 점검했다. 원본 출력:

```
publicnode https://ethereum-sepolia-rpc.publicnode.com http=200 chainId=0xaa36a7
ethpandaops https://rpc.sepolia.ethpandaops.io http=200 chainId=0xaa36a7
tenderly https://sepolia.gateway.tenderly.co http=200 chainId=0xaa36a7
drpc https://sepolia.drpc.org http=200 chainId=0xaa36a7
blastapi https://eth-sepolia.public.blastapi.io http=403 chainId={"code":-32000,"message":"Blast API is no longer available. Please update your integration to use Alchemy's API instead: https://alchemy.com"}
1rpc https://1rpc.io/sepolia http=200 chainId=0xaa36a7
sepolia.org https://rpc.sepolia.org FAIL Unexpected token '<', "<!DOCTYPE "... is not valid JSON
```

→ 5개 정상(`0xaa36a7` = Sepolia 11155111), blastapi는 서비스 종료, sepolia.org는 JSON 아님. 기본/fallback 결정: D-056.

### 2) getLogs 한도 확인 (Monitor 의존 검증)

publicnode 기준, 주소 필터 없이 `eth_getLogs`는 `-32701 "Please specify an address in your request..."`로 거부. Monitor가 사용하는 방식(주소 필터 포함 — `monitor/src/indexer.ts`가 registry+vault 주소 집합으로 호출)은 정상 동작:

```
eth_blockNumber: 0xbcda84 (dec 12376708) http-ok
eth_getLogs(address, 10 blocks): OK, logCount=0
eth_getLogs(address, 5000 blocks): OK, logCount=0
(주소 필터 없이) eth_getLogs(10 blocks): ERROR {"code":-32701,"message":"Please specify an address in your request or, to remove restrictions, order a dedicated full node here: ..."}
```

→ Monitor와 호환 문제 없음. 요율 제한은 감수, 전용 RPC 전환 시점은 런북 §2·§10에 기록.

### 3) policyId 공식 검증 (sepolia.example.json 고정값 근거)

ActionHash.sol `policyId` 규약과 동일한 공식(viem `keccak256(abi.encode(POLICY_TYPE, uint64, uint64))`)으로 계산:

```
policyId(300, 86400): 0x33d49c9df32764a96536557bb8421831ee7e421d99f727fddd064b57dc04dce2
policyId(120, 3600): 0x2e1045819177dcfe2ac4114bf9317dac04a68ab485c5718afbe10dbecc366319
matches local.example.json: true
```

→ 로컬 값 재계산이 `deployments/local.example.json`의 policyId와 정확히 일치 — 공식 검증됨. Sepolia 값(300초/86400초, PLAN §3.2)은 `sepolia.example.json`에 고정.

### 4) Hardhat 3.25.0 검증 능력 확인 (`--help` 실측)

- `npx hardhat --version` → `3.25.0`.
- 내장 `verify` 작업 존재: "Verify a contract on all supported explorers", 서브태스크 `verify blockscout` / `verify etherscan`, 옵션 `--constructor-args-path`, `--creation-tx-hash`(Sourcify), `--force`.
- `ignition deploy --help`에 `--verify` 플래그 존재("Verify the deployment on all enabled verifiers").
- → 소스 검증은 별도 도구 없이 Hardhat 내장 기능으로 가능. 필요한 설정(verify 섹션)은 승인 후 코드 변경 항목(D-058).

### 5) gitignore 동작 확인

```
git check-ignore -v deployments/sepolia.json deployments/sepolia.example.json .env
→ .gitignore:16:deployments/*    deployments/sepolia.json
  .gitignore:17:!deployments/*.example.json    deployments/sepolia.example.json
  .gitignore:20:.env    .env
git check-ignore deployments/sepolia.example.json → exit 1 (무시되지 않음 = 커밋 가능)
```

### 6) faucet·외부 정보 확인 (2026-12-20 웹 검색 — 시점 의존, 실행 시 재확인)

- Alchemy faucet(`alchemy.com/faucets/ethereum-sepolia`): 페이지에서 "24시간마다 0.1 ETH, 계정 불필요" 확인. 수령 자격 조건(2026년 출처 기준 메인넷 잔고 ≥0.001 ETH 등)은 페이지에서 직접 확인 필요.
- Google Cloud Web3 faucet: Google 계정 로그인, 소액 일 drip(2026년 출처). 페이지가 JS SPA라 내용 자동 검증 불가 — 확인 필요로 표시.
- Blockscout 공개 Sepolia explorer(`eth-sepolia.blockscout.com`) 존재 확인 — Etherscan 대안 검증 경로.

### 7) 하지 않은 것 (승인 대기 — 런북 §10)

- 지갑 생성·faucet 신청·컨트랙트 배포·소스 검증·E03 근거 수집.
- 코드 변경 4건: ① RecordSealSepolia ignition 모듈 ② verify 설정 ③ (선택) export-manifest Sepolia 지원 ④ (선택) portal 쓰기 경로 expected 체인 배선.
- git add/commit/push — 부모 세션 지침대로 하지 않았다.

### 8) 인코딩·오염 스캔

신규·변경 7개 파일(docs/SEPOLIA.md, deployments/sepolia.example.json, docs/TASKS.md, docs/PROGRESS.md, docs/DECISIONS.md, .env.example, README.md)에 대해 임시 node 스캔 스크립트(컨테이너에서 실행, 사용 후 삭제)로 검사: BOM(EF BB BF) 없음, CR(0x0D) 없음(LF), U+FFFD 없음, 한글 외 금지 문자 스캔.

```
scanned 7 files, problems: 0
```

- 금지 문자 목록: CJK·가나·Cyrillic·아랍·태국·베트남·라틴 확장 등. 기존 문서 관용 표기(«», ①②③, ×)와 과거 인시던트 기록의 mojibake 인용("재오گان" — 이 문서 P4-a 절 «2. 검증 실행 기록» 2항에 이미 커밋된 인용)은 허용 처리.
- `deployments/sepolia.example.json`은 JSON 파싱 검증 통과.
- 작성 중 발견·수정: 초안에 섞인 비한글 단어(중국어·일본어·베트남어·터키어 등) 9건 — 전부 한국어로 교체 후 재스캔 통과.

---
## 2026-12-21 — P6 실행 (완료): Sepolia 배포 + Etherscan 검증 + E03 근거 수집

승인 범위: ① Sepolia용 Ignition 모듈 신규 작성 ② Etherscan verify 설정 배선 ③ Sepolia 실제 배포 실행 ④ E03 근거 수집. ③(export-manifest Sepolia 지원)과 ④(portal chainGuard Sepolia 배선)는 거부됨 — 매니페스트는 수동 작성. git commit/push는 부모 세션 담당이라 하지 않았다. 기존 로컬 ignition 모듈(`RecordSeal.ts`), 로컬 스택 5개 서비스, `deployments/local.json`·DB 상태는 무수정.

### 0) 생성·변경 파일 (이 세션)

| 파일 | 종류 | 내용 |
|---|---|---|
| `blockchain/ignition/modules/RecordSealSepolia.ts` | 신규 | Sepolia 배포 모듈 — 정책 300n/86400n, 감사자 주소는 `SEPOLIA_AUDITOR_PRIVATE_KEY` 파생 우선·`SEPOLIA_AUDITOR_ADDRESS` 대체(D-059), requester=`m.getAccount(0)`, one-shot setVault. 로컬 모듈 미수정 |
| `blockchain/hardhat.config.ts` | 수정 | `verify` 섹션 추가 — etherscan apiKey `configVariable("ETHERSCAN_API_KEY")`(지연 로딩), sourcify·blockscout 비활성(D-060) |
| `blockchain/scripts/e03-sepolia.ts` | 신규 | E03 근거 수집 스크립트(D-061) — R1 정상/조기 실행 revert/성공, R2 거부/실행 revert, 사전 점검·actionHash 검증·근거 표 출력 |
| `.env.example` | 수정 | «Sepolia (P6)» 절 보강 — .env 줄 형식 주의(장식 줄은 `#` 필수), SEPOLIA_AUDITOR_PRIVATE_KEY·SEPOLIA_AUDITOR_ADDRESS·ETHERSCAN_API_KEY 문서화 |
| `deployments/sepolia.json` | 신규(비커밋) | 실배포 매니페스트 — 주소·역할·정책·배포 tx/블록. gitignore 대상(`deployments/*`, example 제외). `sepolia.example.json`은 placeholder 유지 |
| `docs/SEPOLIA.md` · `docs/TASKS.md` · `docs/PROGRESS.md` · `docs/DECISIONS.md` | 수정 | 실행 상태·결정(D-059~D-062) 기록 |

### 1) 로컬 검증 (컨테이너, 2026-12-21)

`.env`가 구문 문제로 파싱되지 않는 상태(아래 §3)이므로, compose 파일에 `${}` 보간 참조가 없음을 확인한 뒤 `--env-file`(빈 임시 파일)로 우회해 실행했다 — `.env` 값과 무관한 검증이다.

```
docker compose --env-file <빈파일> -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat build   # → exit 0 ("No contracts to compile" — 갱신 불필요)
... run --rm hardhat npx hardhat test                                                                        # → 26 passing (22 solidity, 4 nodejs), exit 0
... run --rm hardhat npx tsc --noEmit                                                                        # → exit 0 (신규 모듈·스크립트·config 포함)
```

- tsc 첫 실행에서 1건 발견·수정: `privateKeyToAccount`는 viem 루트 export가 아니라 `viem/accounts` 서브패스 export다(기존 코드 전부 `viem/accounts` 사용 — portal/e2e, sdk, monitor 동일 패턴). 수정 후 0 오류.
- policyId 고정값 재검증(호스트 node, 임시 스크립트 실행 후 삭제): `keccak256(abi.encode(POLICY_TYPE, 300n, 86400n))` = `0x33d49c9d...04dce2` — sepolia.example.json 고정값과 일치.

### 2) E03 스크립트 스모크 (env 없이 실행 — 오류 경로 확인)

```
docker compose ... run --rm hardhat node scripts/e03-sepolia.ts
→ "E03 실패: 매니페스트를 읽을 수 없다 (/app/deployments/sepolia.json): ENOENT ... — 배포 후 런북 §5 절차로 생성한다" (exit 1)
```

모듈 로딩·인자 처리·오류 메시지가 의도대로 동작함을 확인.

### 3) .env 구문 문제 (해결 — 사용자 수정)

`docker compose`가 `.env`를 파싱하지 못해 모든 compose 명령이 중단되는 문제(`failed to read .env: line 20: key cannot contain a space`). 진단 결과(키 값은 노출하지 않음): ① 20번째 줄 — `#` 접두사 없는 장식 줄 ② 22번째 줄 — `ETHERSCAN_API_KEY` 값에 공백·비ASCII 문자 혼입. 11·12·21번째 줄(SEPOLIA_RPC_URL·SEPOLIA_PRIVATE_KEY·SEPOLIA_AUDITOR_PRIVATE_KEY)은 정상.

해결 경과: 사용자가 22번째 줄 값을 깨끗한 34자 영숫자 키로 교체하고, 20번째 줄에도 `#` 주석 처리가 적용되어(사용자 에디터 저장) `docker compose config --quiet` exit 0 확인. 20번째 줄을 직접 수정하는 것은 사용자가 사전 승인했으나, 확인 시점에 이미 주석 처리되어 있어 **에이전트는 .env를 수정하지 않았다**.

### 4) Sepolia 배포 실행 결과 (2026-12-21)

사전 점검(읽기 전용): chainId=11155111, 배포자 0.05 ETH, nonce=0. 배포 명령(비대화형 — hosted network 확인 프롬프트는 `HARDHAT_IGNITION_CONFIRM_DEPLOYMENT` 환경 변수로 우회, D-062):

```
docker compose -f compose.yaml -f compose.dev.yaml run --rm --env-from-file .env -e HARDHAT_IGNITION_CONFIRM_DEPLOYMENT=1 hardhat npx hardhat ignition deploy ignition/modules/RecordSealSepolia.ts --network sepolia --deployment-id sepolia-p6
```

| 계약 | 주소 | 배포 tx | 블록 |
|---|---|---|---|
| RecordSealRegistry | `0x5AAf315832dcaED8b620C73C52B7Cf836d858b46` | `0xef651deda75617c74343566849fb1b6885c6641a477d14537d23e5906a2189e4` | 12377080 |
| RecordSealVault | `0xaAb5565bee3bf8237BD11369193030bAb3C4e106` | `0x6b85bf60e7567d6f06e5f19f6ecd8bb5ecbe99c964e3ccac7582f5807efb98e5` | 12377085 |
| Registry.setVault(vault 바인딩) | — | `0xe608044f2e14224d356bf20c33d0f532938d9529f8ef937fc9e1b642b921843d` | 12377090 |

- 역할: 요청자=배포자 `0x611269e588847342325b496b2C0C936053FcCf35`, 감사자 `0x82cf5C312a349304635839A5cA2660A0BA9F2903` (감사자 키 파생 — D-059).
- Ignition 산출물: `blockchain/ignition/deployments/sepolia-p6/`(Hardhat 3는 `deployments/<deployment-id>` 아래 직접 생성 — `chain-<id>` 하위가 아님). journal.jsonl에 전체 tx 해시·receipt 기록.
- `deployments/sepolia.json` 수동 생성(example 구조 미러 + deployment 절에 tx/블록 추가).

### 5) Etherscan 검증 + 온체인 재검증

```
... run --rm --env-from-file .env hardhat npx hardhat verify --network sepolia 0x5AAf315832dcaED8b620C73C52B7Cf836d858b46 0x82cf5C312a349304635839A5cA2660A0BA9F2903 300 86400   # registry → ✅ verified
... run --rm --env-from-file .env hardhat npx hardhat verify --network sepolia 0xaAb5565bee3bf8237BD11369193030bAb3C4e106 0x5AAf315832dcaED8b620C73C52B7Cf836d858b46 0x611269e588847342325b496b2C0C936053FcCf35   # vault → ✅ verified
```

- Explorer: https://sepolia.etherscan.io/address/0x5AAf315832dcaED8b620C73C52B7Cf836d858b46#code · https://sepolia.etherscan.io/address/0xaAb5565bee3bf8237BD11369193030bAb3C4e106#code
- 온체인 재검증(임시 읽기 전용 스크립트, 실행 후 삭제) 7/7 통과: registry.vault/vault.registry 상호 바인딩, auditor·requester 주소 대조, reviewDelay=300, maxValidity=86400, policyId 고정값 일치.

### 6) E03 근거 수집 (전체 통과, exit 0)

`docker compose -f compose.yaml -f compose.dev.yaml run --rm --env-from-file .env hardhat node scripts/e03-sepolia.ts`

| 권리 | 근거 tx | 블록 | 상태 |
|---|---|---|---|
| 인지권 (RequestCreated) | R1 requestTransfer `0xdbdac5cf9165c8a42074f151d5742978971965d0202cd689297c56bae482748e` | 12377148 | success |
| 감사권 (RequestAcknowledged) | R1 acknowledge `0x28a6390d3a37a2d5d36f51df9a4af1139c0b39fb73553686afdf403a1e1f3f99` | 12377149 | success |
| 검토시간 (ReviewPending 차단) | ACK 직후 execute 조기 시도 `0x9e2f3c4e0708644c99b346ccfd29788f9b7ec0bed3a53ae406b10e09cfacea2d` | 12377150 | **reverted** (NotExecutable=ReviewPending) |
| 개입권·거부권 (RequestVetoed) | R2 veto `0xf8a49e545f0c7deecfd315f9b4a7b4e39907d27602d5896ffabfbacfa340f1f1` + 거부 후 execute `0x6aa38f64711d7d58176d375164ab3e7734606699884787c8921edc7e6757a298` | 12377177 / 12377178 | success / **reverted** (NotExecutable=Vetoed) |
| 실행권 (RequestConsumed + 이체) | R1 execute `0xf968b495073dd7fc4a4b2ca68f4054ad4cd0b266fa53a7c601e870c645bf6c90` | 12377175 | success (+0.001 ETH 수취인 확인) |

- Explorer URL 형식: `https://sepolia.etherscan.io/tx/<해시>` (위 표 해시로 직접 확인).
- R1 requestId `0xfd02947b89e6bee3d280bbfe4a10166a1e5eb45f7e58fb9aefe7eb4534831e2a` / R2 requestId `0x6587a26bf98512cf3639a2b2be7310626f6c585ced62df37d5551974710fb084` — 양쪽 verifyActionHash=true(저장 필드로부터 온체인 재계산 일치, C10).
- 검토시간 300초 실체인 대기: ACK(블록 12377149, ackAt 1797781728) → canExecute 폴링(10초 간격)으로 경과 확인 → execute(블록 12377175).
- 수취인(감사자 주소 — 역할 교차) 잔고 +0.001 ETH 정확 일치. vault 잔고 0.01 → 0.009 → 0.008 ETH.

### 7) 중간 수정 기록 (실측)

1. **감사자 가스 재원 부재** (1차 실행 실패 원인): 감사자 계정에 ETH가 없어 `acknowledge` 전송이 "insufficient funds"로 중단. → 스크립트에 auditor 잔고 확인·요청자→감사자 0.005 ETH 자동 전송 단계 추가(런북 §4.4 보완). 1차 실행에서 고아로 남은 R1 요청은 execute되지 않은 채 유효기간(3600초) 경과로 자연 만료 — 자금 이동 없음.
2. **수취인 잔고 검증 시점** (2차 실행 실패 원인): 수취인이 감사자라 ACK 가스비까지 잔고 변화에 포함되어 정확 일치 검증이 "0.001 − ACK 가스" 불일치로 실패하고 R2 미실행. → 스냅샷을 execute 직전으로 이동. 2차 실행의 R1(`0x416a...` 요청, execute `0x9b9c...`)은 성공한 채 중단된 유효 근거로 온체인에 존재(3차와 별도 요청 — vault에서 총 0.002 ETH 이체).
3. `sendTransfer`는 이 viem 버전(2.58.14)의 wallet client에 없음 — `sendTransaction`으로 교체(tsc로 발견).

### 8) 인코딩 스캔 (최종)

변경 파일 전수(`RecordSealSepolia.ts`, `hardhat.config.ts`, `e03-sepolia.ts`, `.env.example`, `docs/` 4건, `deployments/sepolia.json`) — BOM(EF BB BF)·CR(0x0D)·U+FFFD·한자(U+4E00-U+9FFF)·가나(U+3040-U+30FF)·Cyrillic(U+0400-U+04FF) 스캔 결과 **전 파일 통과**. 작성 중 발견·수정 3건: e03-sepolia.ts 주석의 한자 2음절 단어 1건, DECISIONS.md D-061의 한자 2음절 단어 1건, 이 문서 진행 중 절에 남아 있던 한자 인용 2건(완료 절 재작성으로 제거).

### 9) 남은 작업 (P6 실행 범위 외 — 별도 승인 필요)

- Monitor를 Sepolia에 연결(런북 §8): 로컬 monitor 서비스의 RS_RPC_URL 전환은 이번 범위에서 제외(사용자 승인 대기).
- portal chainGuard의 Sepolia 쓰기 지원(D-048·D-058 관련 결정 필요).
- 1차 실행의 고아 요청·2차 실행의 미실행 R2는 만료/미실행 상태 — 테스트넷이므로 방치 무해(런북 §9).

## 2026-12-21 — 로컬 테스트 절차 문서화 (사용자 요청)

사용자 요청으로 로컬에서 직접 테스트하는 절차를 문서화했다.

| 파일 | 종류 | 내용 |
|---|---|---|
| `docs/LOCAL-TESTING.md` | 신규 | 사용자 가이드 — 스택 기동(기존/신규), 자동 테스트 7종(명령→기대 결과 표), Portal 수동 UI 테스트(데모 지갑 모드 `#/demo` 전체 라이프사이클 + RequestDetail 감사 조작 + 체인 가드), CLI 전체 재현(§4, 신규 체인용 배포~검증 7단계), 독립 기록 복원 테스트(§5, P4 인수 기준 재현), 중지·재기동 주의사항(`down -v` 금지 등), 트러블슈팅 9건 |
| `README.md` | 수정 | 문서 목록에 LOCAL-TESTING.md 링크 추가 |

내용 정확성 확인: 모든 명령은 README «빠른 시작» 원문과 대조하고, Portal 화면
동작은 소스(`portal/src/screens/Demo.tsx`, `RequestDetail.tsx`, `chain.ts` DEMO_ROLES)로
검증했다 — Demo 화면은 «로컬 31337 체인 위 실제 서명 라이프사이클»이며 SIMULATION
배지는 «테스트 ETH 전용» 표시임을 반영했다. 로컬 정책 120/3600초, 역할 계정
(auditor=account[1], requester=account[2])은 로컬 ignition 모듈 기준으로 기재.
인코딩 스캔: 두 파일 BOM·CRLF·U+FFFD·외국 문자 0건 통과.

## 2026-12-21 — Portal Flow 페이지 추가 (#/flow) — 사이트 내 전체 흐름 열람

사용자 요청(«대시보드 사이트의 적합한 페이지에 mermaid 전체 흐름 넣기»)으로 portal에
Flow 화면을 추가했다. 렌더링 방식은 D-064(mermaid 런타임 미사용 — lockfile 변경 시
이미지 재빌드 → 로컬 in-memory 체인·데모 요청 13건 소실 위험).

| 파일 | 종류 | 내용 |
|---|---|---|
| `portal/src/screens/Flow.tsx` | 신규 | 전체 흐름 안내 화면 — 인트로, 역할 표(요청/감사 키 분리), 6스텝 흐름 스테퍼(5a 실행·5b 거부 분기, actor·function·event pill), 5개 권리 매핑 표(Sepolia E03 근거 언급), «요청 키 도용 시» 절, mermaid sequenceDiagram 원본(접이식 복사), Try it CTA(→ #/demo·#/audit) |
| `portal/src/router.ts` | 수정 | `#/flow` 라우트 추가 |
| `portal/src/App.tsx` | 수정 | «Flow» 내비 항목 + Screen case |
| `portal/src/styles.css` | 수정 | `.pill-warn`, `.code-block`, details/summary 스타일 |
| `docs/LOCAL-TESTING.md` | 수정 | §3-1 화면 표에 Flow 행 추가 |

- 검증: portal tsc 0 오류, `vite build` exit 0, **HMR 라이브 반영 확인**(vite dev가
  Flow.tsx 200 서빙·포트 로그 오류 없음 — 소스 bind mount라 재빌드·체인 복구 불필요),
  인코딩 스캔 4파일 통과(BOM·CRLF·U+FFFD·외국 문자 0). UI 텍스트는 영문(D-043 계승).
- 로컬 스택 5개 서비스·체인·DB 상태 무수정.

## 2026-12-21 — Flow 페이지 mermaid 실렌더링 (D-065) — CDN 버전 고정 동적 로드

사용자 확인 질문(«전체 흐름 도형이 mermaid로 된 게 아니냐»)에 대해 방식을 물어봤고
사용자가 **CDN 로드**를 선택함에 따라, `#/flow` «Full flow» 패널에 mermaid
sequenceDiagram을 실렌더링하도록 수정했다(D-064의 네이티브 렌더링 방식 대체, 스테퍼는
폴백·상세로 유지).

| 파일 | 종류 | 내용 |
|---|---|---|
| `portal/src/screens/Flow.tsx` | 수정 | `MermaidDiagram` 컴포넌트 추가 — jsdelivr **mermaid@11.17.2** ESM을 `import(/* @vite-ignore */ url)`로 동적 로드, `theme: "base"`+themeVariables로 포털 팔레트 매칭, 실패 시 영문 폴백 문구. «Full flow» 패널 상단에 삽입 |
| `portal/src/styles.css` | 수정 | `.mermaid-diagram` (overflow-x, svg max-width 100% 중앙 정렬) |
| `docs/LOCAL-TESTING.md` | 수정 | Flow 행 설명에 «mermaid 실렌더링» 명시 |
| `docs/DECISIONS.md` | 수정 | D-065 추가 (D-064 렌더링 방식 수정 기록 포함) |

- 검증: portal tsc 0 오류, `vite build` exit 0(번들 589→591KB — mermaid 미포함,
  동적 import가 번들링되지 않음 확인), vite dev HMR 반영 + 서빙 모듈에 CDN URL 존재,
  **인앱 브라우저 실렌더링 확인**(스크린샷 — 시퀀스 다이어그램 다크 테마 정상,
  console 오류 0건), CDN URL 200 실측, 인코딩 스캔 통과.
- 비용·제한(D-065 기재): 페이지 열람 시 인터넷 필요 — 오프라인·CDN 차단 시 폴백
  문구 + 네이티브 스테퍼가 동일 흐름 대체. 로컬 스택·체인·DB 13건 무수정.

## 2026-12-21 — Demo 페이지 Guided Lifecycle 패널 + Acknowledge «버튼 공백» 안내 (D-066)

사용자 보고: «1번 요청 생성 이후 3단계에서 «Acknowledge (Auditor key)» 버튼이 안 보임».
진단: 버그 아님 — (a) 버튼은 Monitor 인덱싱 완료(phase "ack") 시점에 렌더링되는데
대기 구간(<5초, 3초 폴링)에 안내가 없어 «사라진» 것처럼 보임, (b) Demo 세션 상태는
메모리뿐이라 새로고침 시 requestId 초기화 → phase «create» 복귀. 확인 데이터:
사용자 요청 2건(block 164·165)은 API에 인덱싱 완료 상태 — Monitor 정상.

| 파일 | 종류 | 내용 |
|---|---|---|
| `portal/src/screens/Demo.tsx` | 수정 | ① «Guided lifecycle» 접이식 안내 패널(10항목: 접속·역할 전환·6스텝·veto 경로·세션 주의사항) ② 3단계 안내 문구 2종 — indexing 대기 중 «버튼은 인덱싱 완료 후 표시», 세션 없을 때 «1단계에서 요청 생성, 새로고침은 세션 초기화» |
| `portal/src/styles.css` | 수정 | `.guide-list` 스타일 |
| `docs/LOCAL-TESTING.md` | 수정 | §7 트러블슈팅에 «Acknowledge 버튼이 안 보임» 행 추가 |
| `docs/DECISIONS.md` | 수정 | D-066 추가 (진단 근거 + 안내 문구만 추가한 설계 판단) |

- 검증: portal tsc 0 오류, `vite build` exit 0, HMR 반영, **인앱 브라우저 확인**
  (패널 10항목 렌더 + 데모 지갑 접속 + 3단계 «No request in this page session
  yet…» 안내 표시 + console 오류 0건 — 스크린샷), 인코딩 스캔 통과.
- 로직(버튼 렌더링 조건)은 무수정 — D-066 판단: 스텝 순서 유지 + 안내 문구로 해소.
  로컬 스택·체인·DB 무수정.

## 2026-12-21 — Demo 화면 통합 + 단계 진행 바 (D-067)

사용자 요청 2건: («how to use this page» 안내와 하단 GUIDED LIFECYCLE 설명 합치기),
(«사용자가 무슨 단계인지 확인이 필요해» → 진행 바 형식).

| 파일 | 종류 | 내용 |
|---|---|---|
| `portal/src/screens/Demo.tsx` | 수정 | ① 상단 접이식 안내 패널(10항목) 제거 → 스테퍼 패널 제목 «Guided lifecycle — how to use this page, step by step»로 통합 ② 패널 상단에 **라이프사이클 진행 바** + «Step N of 6 — 단계명» 라벨(vetoed=--err, unknown=--warn, aria 속성 포함) ③ «Act as» 패널에 역할 전환·auditor 배지 안내, 스테퍼 아래에 veto 경로·세션 주의 문구 통합 ④ `PHASE_LABELS` 상수 추가 |
| `portal/src/styles.css` | 수정 | 미사용 `.guide-list` 제거 (진행 바는 기존 `.progress` 재사용) |
| `docs/DECISIONS.md` | 수정 | D-067 추가 |

- 검증: portal tsc 0 오류, `vite build` exit 0, HMR 반영, **인앱 브라우저 확인**
  (진행 바 width 16.7% + «Step 1 of 6 — Requester creates a transfer request»
  라벨, 통합 패널 단일화, 기존 안내 details 소멸, console 오류 0건 — 스크린샷),
  인코딩 스캔 통과. 로컬 스택·체인·DB 무수정.

## 2026-12-21 — Demo «스텝 2 정지» 근본 원인 수정: 로컬 스택 confirmations 0 (D-068)

사용자 보고: «스텝 2에서 스텝 3으로 넘어가는 과정이 명확하지 않음 — 대기시간 이후에도 변화 없음».
인앱 브라우저 재현: 페이지가 `/api/v1/requests/<id>`를 3초 poll → **404 지속**(요청 block 170),
동시에 Monitor는 매초 «블록 160~169 스캔»만 로그 — 체인 head는 170.

근본 원인(버그가 아닌 설계 상호작용):
- Monitor 스캔 상한 = `head − confirmations`(기본 1, D-027) — 미확정 블록 미인덱싱.
- Hardhat node는 tx가 있을 때만 채굴(D-052) → 마지막 요청 블록 이후 head 불변 →
  그 블록이 영구 «미확정» → **마지막 요청은 절대 인덱싱되지 않음**. 이전 요청들은
  «다음 요청이 도착한 뒤에야» 인덱싱되던 것 — D-066 «버튼이 안 보임»의 부분적 원인도 이것.
- E2E는 mineEachTick(evm_mine)으로 우회(D-052)하나 인터랙티브 데모에는 채굴 주체가 없음.

| 파일 | 종류 | 내용 |
|---|---|---|
| `compose.dev.yaml` | 수정 | monitor `RS_CONFIRMATIONS` "1"→"0" + 이유 주석 (로컬 dev 전용; 기본값 1 유지 — Sepolia·운영 불변) |

- 조치: `up -d monitor`로 monitor 컨테이너만 재생성(체인 in-memory·DB pgdata 무수정).
  재시작 직후 스캔 상한 170 도달 → block 170 이벤트 즉시 인덱싱(outbox delivered=1).
- 검증: block 170 요청 API 404→200 · 정지 데모 탭이 «Step 3 of 6 — Auditor acknowledges»로
  자동 전진 + Acknowledge 버튼 표시 · 수정 후 console 오류 0건(이전 404 70건은 모두 수정 이전 시각) ·
  클린 신규 세션: 요청 생성 → **6초 내 step 3**(진행 바 50%, 스텝 1–2 ✓ — 스크린샷) ·
  monitor 테스트 23/23 통과(unit 19 + 통합 M01–M03, `record_seal_test` + `RS_RPC_URL=http://hardhat:8545` 환경) · 인코딩 스캔 통과.

## 2026-12-22 — Demo 카운트다운 크게 표시 + 체인 시각 기준 보정 (D-069)

사용자 보고: «'execute unlocks in 9m 31s' — 시간값을 크게 표시, 10분이 아니라
3분으로». 조사: 온체인 reviewDelay는 immutable **120초**(10분 검토시간 없음).
검증 중 ACK 후 카운트다운이 **10m 19s 표시 재현** — 원인은 **EVM 시계가 wall
clock보다 +396초 앞선 것**(과거 시간여행 테스트 evm_increaseTime 잔영, 26시간
가동 체인): 카운트다운이 체인 ackAt − 브라우저 wall clock으로 계산되어 스큐만큼
과대 표시되던 것. 실제 온체인 해제는 ACK 후 wall 약 2분.

| 파일 | 종류 | 내용 |
|---|---|---|
| `portal/src/screens/Demo.tsx` | 수정 | ① 4단계 카운트다운 크게 — «Execute unlocks in» 캡션 + 34px 시간값 ② `chainSkew` 상태 + refresh에서 `getBlock()` 측정 ③ reviewRemaining을 체인 시각 기준으로 |
| `portal/src/screens/RequestDetail.tsx` | 수정 | 배너 시간값 강조(20px) + load()에 `getBlock()` 추가, reviewRemaining·expiryRemaining 체인 시각 기준 |
| `portal/src/screens/Audit.tsx` | 수정 | 목록 «left» 잔여 — 30초 주기 스큐 측정, `RequestRow`에 skew prop |
| `portal/src/styles.css` | 수정 | `.countdown-caption`·`.countdown-time`(34px)·`.countdown-time-inline`(20px) |

- reviewDelay 자체를 3분으로: **변경 안 함** — immutable이라 재배포(체인 초기화)
  필요하고, 120초가 이미 요청한 3분보다 짧음(D-069).
- 검증: portal tsc 0 오류, `vite build` exit 0, HMR 반영, **인앱 브라우저** —
  신규 세션 전체 플로우(생성→ACK)에서 카운트다운이 **2m 00s부터 시작**(34px
  크게 표시 — 스크린샷), 스큐 보정 전 대비 10m19s→2m00s, 인코딩 스캔 통과.
  검증용 테스트 요청 2건이 로컬 데모 체인(31337)에 추가됨(시뮬레이션 전용).

## 2026-12-22 — 카운트다운 정지 후속 수정: 스큐 재측정 조건 (D-070)

사용자 보고: «Execute unlocks in 남은 시간이 움직이지 않음» — D-069 파생 버그.
유휴 체인(검토시간 동안 미채굴)에서 마지막 블록 타임스탬프가 고정되는데 매 폴링
`skew = blockTs − nowUnix()`로 재측정하면 wall 경과분이 스큐에 흡수되어
카운트다운이 `ackAt + delay − blockTs` 상수로 얼어붙음.

| 파일 | 종류 | 내용 |
|---|---|---|
| `portal/src/screens/Demo.tsx` | 수정 | `lastBlockTsRef` 추가 — 블록 타임스탬프가 **바뀔 때만** 스큐 재측정 |
| `portal/src/screens/RequestDetail.tsx` | 수정 | 동일 조건 (load()의 getBlock 결과 비교) |
| `portal/src/screens/Audit.tsx` | 수정 | 동일 조건 (30초 측정Effect) |

- 검증: portal tsc 0 오류, `vite build` exit 0, **인앱 브라우저** — 전체
  플로우(생성→ACK)에서 카운트다운 **2m 00s → (8s 후) 1m 51s → (6s 후) 1m 45s**
  실시간 감소 확인, 인코딩 스캔 통과. 검증용 테스트 요청 1건 추가(31337 전용).

## 2026-12-22 — 데모 step 4→5 영구 정지 수정: evm_mine 진행 (D-071)

사용자 보고: «스텝 4에서 5로 넘어가지 않음 — 사용자가 취해야 할 것이 따로 있나?».
사용자가 할 일은 없는 버그: canExecute의 block.timestamp 조건은 마지막 블록으로
평가되는데, 유휴 체인(온디맨드 채굴 D-052)에서 검토시간 120초 동안 새 블록이
없어 마지막 ACK 블록 시점에서 체인 시각이 얼어 ReviewPending에서 영구히 못
나왔음 (D-052/D-068 «유휴 체인» 계열 3번째 발현).

| 파일 | 종류 | 내용 |
|---|---|---|
| `portal/src/actions.ts` | 수정 | `mineLocalBlock()` 신규 — 31337 게이트 후 JSON-RPC `evm_mine` 직접 POST (viem 타입 테이블에 없음) |
| `portal/src/screens/Demo.tsx` | 수정 | 카운트다운 0 도달 + phase=review면 mineLocalBlock 호출·refresh, 5초 간격 재시도(`mineRetryRef`) |

- Sepolia·운영 무관: 블록이 자동 채굴되며 getChainId() 게이트로 31337에서만 발화.
- 검증: portal tsc 0 오류, `vite build` exit 0, **인앱 브라우저 전체
  라이프사이클** — 생성(#197)→ACK(#198)→카운트다운 2m 00s→**125초 후
  «Step 5 of 6» 자동 전이**→Execute→**«Step 6 of 6 — Executed — done»**(스크린샷),
  인코딩 스캔 통과. 검증용 테스트 요청 1건 추가(31337 전용).

## 2026-12-22 — 데모 페이지 veto 내장 (D-072)

사용자 요청: «veto를 데모 페이지 상에서 적용할 수 있을까?». 기존에는 «Audit
상세로 가라»는 우회 안내뿐이었다. 컨트랙트 확인 결과 veto는 Pending·
Acknowledged 모두 허용(실행 전까지)이라 두 시점 모두에 버튼을 배치했다.

| 파일 | 종류 | 내용 |
|---|---|---|
| `portal/src/screens/Demo.tsx` | 수정 | 3단계 «Veto (Auditor key)» + 4단계 «Veto now (Auditor key)» 버튼, `veto()` 핸들러·`vetoTx` 상태, 거부 배너에 tx·블록 표시, 제목·안내문 갱신 |
| `portal/src/screens/RequestDetail.tsx` | 수정 | `vetoEnabled`을 컨트랙트와 정합 — Pending뿐 아니라 Acknowledged(검토시간 중)도 허용 |

- 게이트는 기존과 동일(auditor 계정, busy 중 비활성), 거부 후 기존 vetoed 배너
  · 진행 바 특수 색 재사용. execute 단계 버튼 없음(5단계에서 곧 실행 — 이 경로는
  Audit 상세로 시연 가능, D-072 비고 참조).
- 검증: portal tsc 0 오류, `vite build` exit 0, **인앱 브라우저** — 생성→
  Auditor 전환(3단계 «Acknowledge»·«Veto» 공존)→ACK→4단계 «Veto now» 클릭→
  «Vetoed — permanently blocked» + 배너 «tx 0x4dee8bbf…11d530af · block #207»
  (스크린샷), 인코딩 스캔 통과. 검증용 테스트 요청 1건 추가(31337 전용).

## 2026-12-22 — 데모 요청 생성 게이트 (D-073)

사용자 보고: «'Contract reverted: requestTransfer' — reload 이외에 방법이
없어?». 원인: veto 시연 후 «Act as»가 Auditor로 남아 있는 상태에서
«Create request» 클릭 → 컨트랙트 `NotRequester` 리버트(requestTransfer는
Vault.requester() 전용). reload는 불필요했고 역할 전환만으로 재시도
가능했으나 UI 단서가 없었다.

| 파일 | 종류 | 내용 |
|---|---|---|
| `portal/src/screens/Demo.tsx` | 수정 | `Vault.requester()` 1회 조회(`vaultRequester`) — 활성 계정이 다르면 «Create request» 비활성 + «Switch «Act as» to Requester» 안내 |

- 게이트의 기준은 온체인 `Vault.requester()` 대조 — 배포 구성이 달라도 정확.
  조회 전에는 게이트 보류(기존 정책 조회 Effect에 추가만).
- 검증: portal tsc 0 오류, `vite build` exit 0, **인앱 브라우저** —
  Requester 활성화 → Auditor 전환 시 비활성+안내 문구 → 복귀 시 재활성,
  console 오류 0건, 인코딩 스캔 통과.

## 2026-12-22 — 운영 데모 체인 계획 변경: 스택 내 Hardhat 노드 (D-074)

사용자 결정: «배포 버전도 Hardhat으로 계획 변경» — P7 공개 데모(demo.sas-security.site)의 체인을 Sepolia 대신 스택 내 Hardhat 노드(31337, 인메모리)로 가동. Sepolia는 P6/E03 실증 근거로만 유지.

| 파일 | 종류 | 내용 |
|---|---|---|
| Record-Seal-Ethereum-PoC-PLAN.md | 수정 | §10.1 데모 체인·스택 내 RPC 프록시 항목 추가, Lightsail 줄에 실측 사용량/제공자 미정 비고, §10.2 2단계 기동 자동 배포로 교체, §11 공개 자료에 «재시작 시 상태 초기화» 명시 |
| docs/TASKS.md | 수정 | P7 작업 목록 갱신 — compose.prod.yaml에 hardhat 서비스 포함, 기동 배포·재시드 스크립트 항목 추가, VPS 제공자 미정 |
| docs/DECISIONS.md | 수정 | D-074 기록 |

- 근거: 인터랙티브 데모 지갑은 31337 전용(D-048), 테스트넷 자금·외부 RPC 의존 제거, 실측 스택 사용량 약 550MB RAM, compose 구조 그대로 재사용.
- 트레이드오프: 재시작 시 데모 데이터 소실 — 기동 시 자동 재배포·재시드(멱등)로 대응하고 공개 자료에 한계 명시.
- 부록(호스팅 조사, 미구매): OVH 캐나다 사이트(사용자 로그인 브라우저)에서 VPS-1(2 vCore/4GB/40GB NVMe, 주간 백업·무제한 트래픽) .54/월 확인 — 그러나 configurator가 «No VPS is available at the moment»(품절). Eco 라인은 .80부터. 제공자 선택은 계속 미정.

## 2026-12-22 — P7 운영 배포 파일 준비 (compose.prod.yaml·GHCR 이미지 파이프라인)

P7 1단계(로컬 산출물)를 작성했다. 서버 배포(인스턴스·Coolify·DNS·TLS)는 후속 작업이며 이번 범위에는 없다.

| 파일 | 종류 | 내용 |
|---|---|---|
| compose.prod.yaml | 신규 | Coolify 단일 실행 파일 — GHCR 이미지 전용(서버 빌드 없음), ports 없음, healthcheck 유지, non-root, monitor/backend는 읽기 전용 fs, 시크릿은 placeholder만 |
| docker/Dockerfile.app | 신규 | hardhat·monitor·backend 공유 런타임 이미지 (node:24, non-root 빌드, artifacts 포함) |
| docker/Dockerfile.portal | 신규 | portal 정적 서빙 이미지 (vite build → vite preview, VITE_RPC_URL=/rpc 빌드타임 인라인 — D-074) |
| blockchain/scripts/boot-prod.ts | 신규 | 운영 부트 스크립트 — 노드 기동 → 컨트랙트 배포(멱등, 결정론적 주소 코드 확인) → 매니페스트 → 입금 시드(1 ETH 미만 보충) → 노드 유지 |
| blockchain/scripts/export-manifest.ts | 수정 | RS_MANIFEST_OUT 출력 경로 오버라이드 추가 (기본값 불변) |
| portal/vite.config.ts | 수정 | preview 설정 추가 (vite preview 정적 서빙 + allowedHosts에 demo.sas-security.site) |
| .github/workflows/ci.yml | 확장 | «images» 잡(matrix 2종, needs: smoke, main만 push, packages: write) + «deploy» 잡(COOLIFY_WEBHOOK 시크릿 미설정 시 skip) + smoke에 prod compose 검증 단계 |
| .env.example | 수정 | «P7» 섹션 — TAG·POSTGRES_* placeholder + COOLIFY_WEBHOOK(저장소 시크릿) 안내 |
| README.md / docs/TASKS.md | 수정 | 운영 배포 사용법 + «재시작 시 데모 데이터 소실» 고지, P7 체크박스 2건 완료 표시 |

- 설계 결정: hardhat·monitor·backend는 동일 소스·의존성이라 이미지를 하나로 두었다 (ghcr.io/ganadara135/record-seal-poc-app) — CI matrix는 app/portal 2종. 배포 매니페스트는 named volume(deployments)로 hardhat(쓰기)↔monitor(읽기) 공유. monitor 기동 명령은 마이그레이션(idempotent) → vault 등록(hardhat 배포 완료까지 재시도) → 감시 루프.
- RS_CONFIRMATIONS=0: 인메모리 체인(D-074)에서 dev 스택과 동일한 이유(마지막 블록 무한 «미확정» 방지)로 적용.
- 검증 결과: 아래 «P7 검증 결과» 절에 기록 (이미지 빌드·부트 스크립트 컨테이너 실행·compose config 검증).
- 남은 위험: Coolify 라우팅(/rpc·/api·/health)은 서버 UI 설정이라 저장소로 검증 불가. GHCR push·Actions는 첫 main push까지 미검증 — 로컬 docker build/compose config로 대체 검증했다.

## 2026-12-22 — P7 운영 배포 완료 (Lightsail Sydney + Coolify, demo.sas-security.site 가동)

P7 전체를 서버에 실행했다. 공개 데모가 https://demo.sas-security.site 에서 동작하며, D01(공개 HTTPS·포트 비노출)·D02(체인 재시작 복구)를 서버에서 검증했다.

### 인프라 (사용자 승인 범위에서 브라우저 자동화로 수행)

- Lightsail Sydney(ap-southeast-2) 2GB 인스턴스 13.237.186.125, $12/월 — 4GB 플랜은 신계정에서 차단되어 폴백. 방화벽 22/80/443만 개방(8545/5432/8000 외부 비노출 실측 확인).
- Coolify v4.7.13 설치, Coolify 컨테이너 5개 healthy, nightly 자동 업데이트 Disabled. 대시보드는 방화벽 미개방 + SSH 터널(localhost:8000) 경유만 허용.
- Gabia A 레코드 demo → 고정 IP, 전파 확인. TLS는 Coolify Let's Encrypt 자동 발급(Cloudflare 미사용).
- 서버 백업 주의: /data/coolify/source/.env 오프서버 백업은 미완(사용자 소유 작업).
- Budget 알람 record-seal-demo($30/월) 수신 메일을 kcod@kakao.com으로 변경(사용자 요청).

### 애플리케이션

- Coolify 프로젝트 record-seal-demo, 앱 record-seal-poc:main, 배포 파일 compose.prod.yaml «Managed by Coolify».
- 이미지 2종 GHCR 공개 pull 확인(익명 manifest 200): record-seal-poc-app(hardhat·monitor·backend 공용) + record-seal-poc-portal.
- 라우팅(Coolify Domains, 경로 기반, «Keep paths as-is», 전부 HTTPS + HTTP→HTTPS): / → portal:5173, /api·/health → backend:3000, /rpc → hardhat:8545. Keep paths as-is가 필수 — backend가 /api/v1/...·/health/ready 전체 경로를 기대.
- DB 자격증명은 Coolify 환경변수 패널에만 보관(리포·채팅 로그 미기록).
- 첫 배포 실패와 복구: compose.prod.yaml의 ${POSTGRES_USER:?...} 플레이스홀더가 build 단계 인터폴레이션에서 «variable is missing a value»로 실패 — Coolify build 단계에는 런타임 환경변수가 실리지 않기 때문. 환경변수 패널에 POSTGRES_USER/PASSWORD/DB를 저장(Developer view 텍스트 편집)한 뒤 재배포로 성공.
- CI: 커밋 65e47d5에서 CI green — smoke 통과, GHCR 이미지(app+portal) 빌드·push 성공.

### 검증 (2026-12-22, 실측)

- 프로덕션 5개 컨테이너 전부 running/healthy (서버 docker ps).
- D02: hardhat 컨테이너 docker restart → SIGTERM 정리 → 재기동 → boot-prod 재실행(Ignition 재배포 registry 0x5FbD…0aa3 / vault 0xe7f1…512, 매니페스트 생성, 1 ETH 입금 시드) — 멱등 복구 확인.
- D01: https://demo.sas-security.site/ 200(포털 로드, chain 31337), /health/ready → ready(migration 001, RPC 정상), /rpc eth_chainId → 0x7a69, /api/v1/monitor/status → lag 0·outbox delivered 1. 8545/5432 외부 TCP 실패 확인.

### 결정

- D-075: Coolify v4.7.13 채택(라우팅·TLS·자동 재기동). D-076: 배포 트리거 수동 전환 — 웹훅 URL이 8000 포트 HTTP 평문뿐이라 방화벽 정책과 충돌, ci.yml deploy 잡 제거. main push 후 Coolify UI «Deploy» 클릭으로 배포.
- 배포 중 생성했던 Coolify API 토큰(github-actions-deploy)은 수동 배포로 전환됨에 따라 즉시 폐기했다.

### 남은 위험·후속

- 2GB RAM에서 Coolify 스택 포함 ~1.9GB 사용 — 스왑 없이 동작 중이나 OOM 감시 필요.
- Coolify «Managed by Coolify» 모드에서 build 단계가 compose 인터폴션을 다시 시도하는 특이 동작 — compose.prod.yaml 수정 시 배포 실패 가능(환경변수 저장 선행).
- 웹훅 자동화가 필요해지면 D-076의 대안(전용 HTTPS 도메인 + 리버스 프록시, 또는 CI SSH 배포) 재논의.
- 재시작 시 데모 데이터 소실 고지는 공개 자료(P8)에 반영.

---

## P8 — 독립성 실증(M04)·성능 실측 (2026-12-22)

### M04 — API/웹 중단 시 독립성 (실측, 상세: docs/P8-VERIFICATION.md §1)

- 외부 Monitor 스택을 사용자 PC Docker에 별도 구성(자체 postgres + monitor, RS_RPC_URL=https://demo.sas-security.site/rpc) — 운영 스택과 완전 분리.
- 서버에서 backend·portal 컨테이너 중지(/, /api, /health → 503) 상태에서:
  - 감사 CLI(demo-scenario.ts)로 공개 /rpc 경유 조회·요청·거부 수행 — A(ACK), B(거부), C(요청+ACK) 생성.
  - C 실행 성공(VaultTransferExecuted, 블록 13) + B 실행 revert(거부 영구 불가, 최종 상태 Vetoed=2).
  - 외부 Monitor가 중단 중 전 이벤트 자체 DB 적재(VaultBound 1 + RequestCreated 3 + Acknowledged 2 + Vetoed 1 + Consumed 1 + TransferExecuted 1), outbox failed 0.
  - verify-requests.ts projection↔온체인 대조 3건 전수 PASS.
- backend·portal 재기동 후 / 200, /health/ready ready, 운영 Monitor catch-up(lag 0) 복구 확인.
- 결론: 거부권·조회는 웹/API 가동에 의존하지 않는다. «서버 전체 장애» independence는 후속(§10.1) 범위.

### 발견·기록

- 인메모리 체인 시계는 채굴 연동 — wall-clock sleep만으로 검토시간 미경과. 더미 tx로 시계 진행 후 실행 완료(D-074 구조적 특성, 공개 제한 사항에 포함).
- 성능 실측: 이벤트→인덱싱 반영 ~2–8초(목표 30초), 중복 인덱싱 0건, 재시작 복구 기존 검증(P4/P7).

### 잔여 (P8)

- 공개 영상(사용자 제작), 사용자 직접 검증(재현 명령: P8-VERIFICATION.md §1.4), 라이선스 검토 후 공개 범위 확정.


### incidents — 2026-12-22 OOM 사건과 Swap 완화

- 12:21 UTC 재배포(컨테이너 T122143) 이후 12:36 UTC 커널 OOM이 hardhat 컨테이너 프로세스를 강제 종료. 같은 순간 시스템 정지로 Coolify 대시보드가 coolify-redis DNS 해석에 실패하며 PHP 오류 페이지를 노출.
- Docker 재시작 정책으로 hardhat 자동 기동 → boot-prod 멱등 재배포·재시드로 복구. 데모 체인 초기화(blockNumber 0) — D-074 구조적 한계 재확인.
- 완화: `/swapfile` 2GB 생성·활성화, `/etc/fstab` 영구 등록, `vm.swappiness=10`(RAM 우선, 압박 시에만 스왑). 부팅 유지 확인.
- 사건 이후 전 엔드포인트 정상: / 200, /health/ready ready, /rpc eth_chainId=0x7a69.

- 후속 1: 인스턴스 Lightsail 콘솔 강제 재시작(사용자 수행)으로 복구 — SSH·웹 모두 무응답 상태였고 Swap은 부팅 후 유지 확인됨(swap 사용 184MB, 정상 작동).
- 후속 2 (결함 발견): 체인 리셋 후 Monitor 크래시 루프 — postgres의 indexer_checkpoints가 이전 체인의 last_block=16을 보유하는데 인메모리 체인이 재기동으로 리셋(head < 16)되어 «Block 16 could not be found» 치명 오류로 재시작 루프. 체인 ID가 같은 채 블록이 사라지는 사례는 M01 테스트 범위 밖. 운영 복구: checkpoints 행 DELETE + events/projection/outbox/delivery TRUNCATE(D-074 «재시작=데모 데이터 소실» 정합) 후 Monitor 재기동 — 블록 0부터 정상 스캔. **후속 과제: Monitor가 checkpoint > chain head일 때 체인 리셋으로 판정하고 되돌아가도록 보강 필요.**
