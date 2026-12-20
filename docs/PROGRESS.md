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
