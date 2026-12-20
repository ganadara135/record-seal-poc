# SEPOLIA — 배포 런북 (P6)

> **상태: 실행 완료 (2026-12-21) — 배포·소스 검증·E03 근거 수집 완료.**
> Registry `0x5AAf315832dcaED8b620C73C52B7Cf836d858b46` / Vault `0xaAb5565bee3bf8237BD11369193030bAb3C4e106` (양쪽 Etherscan verified).
> tx·블록·근거 표: [docs/PROGRESS.md](./PROGRESS.md)의 "2026-12-21 — P6 실행 (완료)" 절. 이 런북은 재현 절차 문서이며, 실행 결과는 위 PROGRESS 절이 진실이다.

근거 문서 (Record-Seal-Ethereum-PoC-PLAN.md):

- §8 P6: "Sepolia 전용 계정·RPC·배포·소스 검증, 실증 | 트랜잭션 링크, 주소·ABI·배포 블록 문서, 공개 기록 시연"
- §9 E03: "확정된 공개 테스트넷 거래 | Explorer에서 5개 권리 확인 가능한 근거 제공"
- §10.2.2: "Sepolia 컨트랙트 배포는 수동으로 별도 실행. 테스트 지갑, 예상 네트워크, constructor 파라미터와 배포 트랜잭션 확인. 소스·ABI·배포 주소/블록·코드 해시 고정."
- §3.2 Sepolia 시연 컬럼: ACK 후 최소 검토시간 **300초**, 요청 최대 유효기간 **24시간** (로컬은 120초/1시간)

---

## 0. 요약 — 완료된 것 / 아직 안 된 것

**완료 (이 런북의 준비 작업, 2026-12-20):**

- 공개 Sepolia RPC 연결성 실측 (§2) — 7개 엔드포인트 eth_chainId 점검 + getLogs 한도 확인
- 예시 매니페스트 `deployments/sepolia.example.json` 작성 (플레이스홀더 주소, 정책 해시 고정)
- 정책 해시(policyId) 공식 검증 — 로컬 값 재계산이 `local.example.json`과 일치 (§5)
- Hardhat 3.25.0 내장 `verify` 작업·`ignition deploy --verify` 플래그 확인 (§6)
- gitignore 동작 확인 — `deployments/sepolia.json` 무시, `*.example.json`·`.env` 커밋 차단 (§5)

**아직 안 됨 (2026-12-21 실행 완료 시점 기준):**

- ~~지갑 생성·faucet 신청 (§3), 컨트랙트 배포 (§4), 소스 검증 (§6), E03 근거 수집 (§7)~~ → **완료** (PROGRESS.md P6 절). 배포 명령에 `-e HARDHAT_IGNITION_CONFIRM_DEPLOYMENT=1`이 필요했다(D-062), E03은 감사자 가스 재원 단계를 추가했다(D-063).
- §8 연동 전환(monitor RS_RPC_URL → Sepolia, portal chainGuard 배선) — **별도 승인 대기**. 로컬 스택은 무수정 상태 유지.
- §4.1 중 export-manifest Sepolia 지원·portal 쓰기 경로 가드 배선은 범위 거부로 미실행 — 매니페스트는 §5 수동 절차로 생성함.

---

## 1. 전제·비용·정책

- **테스트넷 전용.** Sepolia 테스트 ETH는 화폐 가치가 없다. 메인넷·실제 자산은 범위 제외 (PLAN §1 제외 목록, AGENTS.md).
- **정책 파라미터 (고정).** registry constructor = `(auditor, 300, 86400)` — PLAN §3.2 Sepolia 컬럼. 로컬 모듈(120/3600)과 다른 값이므로 기존 `ignition/modules/RecordSeal.ts`를 그대로 쓸 수 없다 (§4.1). 모듈 헤더 주석도 "Sepolia 배포(P6)에서는 검토시간 300초/유효기간 24시간 등 정책 값을 다시 결정한다"고 명시한다.
- **가스 비용.** faucet 무료 (§3). 배포(registry + vault + setVault)는 수백만 gas 단위 추정 — faucet 1회(0.05~0.1 ETH)면 여유 있다 (추정치, 배포 전 실측 기록).
- **인프라 비용 없음.** 공개 RPC(API 키 불필요)를 사용한다. Etherscan 검증은 무료이며 API 키는 선택 사항(요율 한도 회피용).
- **로컬 스택 보존.** 배포·검증은 일회성 `docker compose run --rm`으로 수행하고, 실행 중인 로컬 서비스(hardhat/postgres/monitor/backend/portal)는 건드리지 않는다.

## 2. RPC 준비 — 실측 결과 (2026-12-20, 컨테이너 내부, 읽기 전용)

후보 7개 엔드포인트에 `eth_chainId`를 보내고, 유효한 엔드포인트에서 Monitor가 사용하는 `eth_getLogs`(registry+vault 주소 필터) 한도를 확인했다. 실행 방법과 원본 출력은 부록 A.

| 엔드포인트 | eth_chainId | 판정 |
|---|---|---|
| `https://ethereum-sepolia-rpc.publicnode.com` | `0xaa36a7` (=11155111) ✅ | **주 사용 가능** |
| `https://rpc.sepolia.ethpandaops.io` | `0xaa36a7` ✅ | fallback 1 |
| `https://sepolia.gateway.tenderly.co` | `0xaa36a7` ✅ | fallback 2 |
| `https://sepolia.drpc.org` | `0xaa36a7` ✅ | fallback 3 |
| `https://1rpc.io/sepolia` | `0xaa36a7` ✅ | fallback 4 |
| `https://eth-sepolia.public.blastapi.io` | HTTP 403 — "Blast API is no longer available" | **제외** (서비스 종료) |
| `https://rpc.sepolia.org` | JSON 아님(HTML) 응답 | **제외** |

**getLogs 한도 (publicnode 기준):**

- 주소 필터 **없이** `eth_getLogs` → 거부: `-32701 "Please specify an address in your request or ... order a dedicated full node"`
- 주소 필터 **포함** → 허용. 5,000블록 청크(Monitor `MAX_BLOCK_RANGE` 기본값)에서도 정상 응답 (빈 결과 `logCount=0`).
- Monitor는 indexer가 registry+vault 주소 집합으로 필터를 항상 포함하므로(`monitor/src/indexer.ts`) **호환 문제 없다**. 단, 공개 RPC는 IP당 요율 제한이 있다 — 장시간 데모·P8 독립 Monitor(PLAN §10.1 "독립 Monitor는 다른 RPC 사용") 전에는 키가 붙은 전용 RPC로 전환을 재고한다.

**결정 (D-056):** `SEPOLIA_RPC_URL` 기본값은 publicnode, 장애 시 위 순서로 fallback. 어떤 엔드포인트든 사용 전에 `eth_chainId == 0xaa36a7`를 재확인한다 (PLAN §10.1 "fallback 및 chainId 확인").

## 3. 지갑·faucet 준비 (사용자 작업)

1. **새 지갑을 사용자 자신의 도구로 생성** (예: MetaMask). 자산이 있는 기존 지갑은 재사용하지 않는다.
2. **키 분리** (PLAN §3.1 "요청자와 감사자 주소는 서로 달라야 함", §1 "요청용 키의 단독 침해 가정"):
   - `deployer` + `requester`: 키 1개로 충분 (요청 생성·실행 제출은 누구나 할 수 있다 — 실행 권한 가드는 컨트랙트가 체인 상태·검토시간으로 판단).
   - `auditor`: **별도의 키** — ACK·거부는 이 키로만 서명한다. 이 키가 요청용 키와 분리되어야 "요청 키 침해에도 감사 기회·거부권이 유지"되는 증명이 성립한다.
3. **개인키는 루트 `.env`에만** 저장: `SEPOLIA_PRIVATE_KEY=0x...`. `.env`는 gitignore 대상 (`git check-ignore` 확인, §5). 커밋·로그·에이전트 prompt·예시 파일에 절대 넣지 않는다 (AGENTS.md).
4. **faucet 신청** (Sepolia ETH). 2026-12-20 웹 검색·페이지 확인 기준:
   - **Alchemy** — `https://www.alchemy.com/faucets/ethereum-sepolia`: 페이지에서 "24시간마다 0.1 ETH, 계정 불필요" 확인. 단 수령 자격 조건(2026년 출처 기준 메인넷 잔고 ≥ 0.001 ETH 등)이 정책상 걸릴 수 있어 **신청 페이지에서 직접 확인 필요**.
   - **Google Cloud Web3** — `https://cloud.google.com/application/web3/faucet/ethereum/sepolia`: Google 계정 로그인, 소액 일 drip(2026년 출처). 페이지가 JS SPA라 자동 검증 불가 — **확인 필요**.
   - 기타(QuickNode 등) — 2026년 현재 가동 여부 **확인 필요**. 검색 출처는 시점에 따라 변한다.
5. 수령한 입금 트랜잭션 해시를 기록한다 (§7 근거 목록).

## 4. 배포 절차 (승인 후 실행)

### 4.1 필요한 코드 변경 (별도 승인 항목 — 이 준비 작업에서는 하지 않았다)

기존 `blockchain/ignition/modules/RecordSeal.ts`는 로컬 전용이라 Sepolia에 그대로 쓸 수 없다:

- `m.getAccount(1)` / `m.getAccount(2)` — Hardhat 계정 인덱스. HTTP 네트워크(sepolia)에는 `SEPOLIA_PRIVATE_KEY`의 계정 1개만 있으므로 인덱스 1·2를 쓸 수 없다 → §3의 실제 주소를 명시하거나 `--parameters` 파일로 받아야 한다.
- 정책 값 `120n`/`3600n` 하드코딩 → `300n`/`86400n`으로 변경(또는 파라미터화).

조치: `ignition/modules/RecordSealSepolia.ts`를 신규 작성하되 **로컬 모듈은 변경하지 않는다** (로컬 재현성 보존).

### 4.2 환경 변수

루트 `.env`에 추가 (`.env.example` «Sepolia (P6)» 절 참조):

```
SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
SEPOLIA_PRIVATE_KEY=<테스트 지갑 키 — .env에만, 어떤 커밋에도 포함 금지>
```

`blockchain/hardhat.config.ts`의 sepolia 네트워크는 `configVariable("SEPOLIA_RPC_URL")` / `configVariable("SEPOLIA_PRIVATE_KEY")`를 사용한다 — 변수가 없으면 sepolia 대상 명령 실행 시 설정 로딩이 오류로 실패한다 (지연 로딩이라 localhost 등 로컬 명령은 영향 없음). Hardhat 3은 `.env`를 자동 로드하지 않으므로 §4.3처럼 컨테이너에 명시적으로 전달한다.

### 4.3 배포 전 점검 + 배포 (컨테이너 일회성)

```powershell
# 사전 점검 (읽기 전용): 체인 ID와 지갑 잔고
docker compose -f compose.yaml -f compose.dev.yaml run --rm --env-from-file .env hardhat node -e "..."  # 부록 A의 점검 스크립트 활용

# 배포 — 키는 --env-from-file로 전달 (명령줄 히스토리에 남기지 않는다)
# HARDHAT_IGNITION_CONFIRM_DEPLOYMENT: hosted network 확인 프롬프트 우회(비대화형 컨테이너 필수, D-062)
docker compose -f compose.yaml -f compose.dev.yaml run --rm --env-from-file .env -e HARDHAT_IGNITION_CONFIRM_DEPLOYMENT=1 hardhat npx hardhat ignition deploy ignition/modules/RecordSealSepolia.ts --network sepolia --deployment-id sepolia-p6
```

- `--deployment-id sepolia-p6`로 산출물을 고정한다 — 실측 결과 산출물은 `blockchain/ignition/deployments/sepolia-p6/`에 직접 생성된다(Hardhat 3는 `chain-<id>` 하위를 쓰지 않음).
- 재실행 시 Ignition이 기존 배포 상태를 인식하고 이어서 확인한다. 새로 배포하려면 `--reset` (주의: 새 주소로 재배포됨, `HARDHAT_IGNITION_CONFIRM_RESET`도 필요).
- constructor 확인 (PLAN §10.2.2 "예상 네트워크, constructor 파라미터와 배포 트랜잭션 확인"): registry = `(auditor 주소, 300, 86400)`, vault = `(registry 주소, requester 주소)`.

### 4.4 배포 후 온체인 검증 + 기록

- `registry.vault()` == 매니페스트 vault 주소, registry의 auditor/reviewDelay/maxValidity, vault의 registry/requester를 온체인에서 다시 읽어 — 전부 매니페스트·의도와 일치해야 한다.
- vault에 테스트 ETH 예치 (예: 0.01 ETH, faucet 잔고에서) — E03 실행 데모의 재원.
- **기록 항목** (PLAN §8 P6 "주소·ABI·배포 블록 문서", §10.2.2 "소스·ABI·배포 주소/블록·코드 해시 고정"):
  - registry/vault 주소, 각 생성 트랜잭션 해시, 배포 블록 번호, gas 사용량
  - 컴파일러·설정: solc **0.8.39**, default 프로파일(optimizer 비활성) — 배포에 사용된 빌드 프로파일을 확인해 기록
  - ABI: `blockchain/artifacts`(빌드 산출물) — 검증 성공 시 Explorer에 소스와 함께 공개됨
  - 입금 트랜잭션 해시

## 5. 매니페스트 생성

- **`export-manifest.ts`는 로컬 전용이다** — network "hardhat-local", 정책 120/3600, Hardhat 기본 테스트 계정, 출력 `deployments/local.json`이 하드코딩돼 있다 (`node scripts/export-manifest.ts 11155111`은 산출물 경로만 체인별로 바꾸고 나머지 로컬 값 그대로 생성 → **Sepolia에는 사용하지 않는다**).
- Sepolia 매니페스트는 **수동 작성**: `deployments/sepolia.example.json`을 복사해 `deployments/sepolia.json`을 만들고 registry/vault/roles 주소를 실제 값으로 채운다.
- `policyId` 고정값: **`0x33d49c9df32764a96536557bb8421831ee7e421d99f727fddd064b57dc04dce2`**
  — 공식: `keccak256(abi.encode(keccak256("RecordSealACKPolicy:v1"), uint64(300), uint64(86400)))` (ActionHash.sol `policyId` 규약).
  — 검증 (2026-12-20, 컨테이너): 같은 공식에 로컬 값 (120, 3600)을 넣으면 `local.example.json`의 policyId `0x2e104581...6319`가 정확히 재현된다.
- **gitignore 확인** (`git check-ignore -v`, 2026-12-20):
  - `deployments/sepolia.json` → 무시됨 (`.gitignore:16 deployments/*`) — 커밋하지 않는다.
  - `deployments/sepolia.example.json` → 무시되지 않음 (`:17 !deployments/*.example.json`) — 커밋 가능.
  - `.env` → 무시됨 (`:20`).
- 매니페스트는 복구 가능한 오프체인 인덱스다 — 진실 공급원은 온체인 상태다 (local.example.json 주석과 동일 원칙).
- (선택, 승인 후) export-manifest에 sepolia 지원(정책·역할·출력 경로 파라미터화)을 추가하면 수동 작성 단계를 없앨 수 있다 (D-058).

## 6. 소스 검증 (Etherscan/Explorer)

- **Hardhat 3.25.0에 내장 `verify` 작업이 있음**을 확인 (`npx hardhat --help` 실측, 2026-12-20): `verify <address>` + `verify etherscan` / `verify blockscout` 서브태스크, `ignition deploy --verify` 플래그 존재.
- 필요한 설정 (코드 변경, 승인 후): `hardhat.config.ts`에 `verify` 섹션 추가.
  - Etherscan: `etherscan: { apiKey: ... }` — API 키는 무료 발급이나 없어도 동작(요율 제한). 키는 `.env`의 `ETHERSCAN_API_KEY`로 주입하고 커밋 금지.
  - 대안: Sourcify(API 키 불필요, `--creation-tx-hash` 사용) / Blockscout 공개 인스턴스 `https://eth-sepolia.blockscout.com`.
- 명령 예시 (배포·설정 완료 후):

```
docker compose -f compose.yaml -f compose.dev.yaml run --rm --env-from-file .env hardhat npx hardhat verify --network sepolia <REGISTRY_ADDRESS> <auditor> 300 86400
docker compose -f compose.yaml -f compose.dev.yaml run --rm --env-from-file .env hardhat npx hardhat verify --network sepolia <VAULT_ADDRESS> <REGISTRY_ADDRESS> <requester>
```

- 검증 성공 후 기록: Explorer 검증 URL(sepolia.etherscan.io/address/0x...#code), "Contract source code verified" 배지, 컴파일러 버전·라이선스(MIT) 일치 확인.
- 실패 시: constructorArgs 인코딩 확인(주소 체크섬, uint64), optimizer 프로파일 불일치 확인 — 배포에 쓴 프로파일과 verify의 소스 설정이 동일해야 한다.

## 7. E03 — 5개 권리 근거 수집 체크리스트

PLAN §9 E03: **"확정된 공개 테스트넷 거래 | Explorer에서 5개 권리 확인 가능한 근거 제공"**.
PLAN §1 (15–20행)의 권리 정의와 §1 30행 "5개 권리는 제공되는 절차와 측정 가능한 결과로 평가한다"를 기준으로, 각 권리를 Explorer에서 독립 확인 가능한 산출물로 매핑한다:

| 권리 | PLAN §1 정의 | Sepolia 검증 절차 | Explorer/온체인 근거 |
|---|---|---|---|
| 인지권 | "외부 Monitor가 요청 이벤트를 직접 수집하고 알림 발송 기록을 남김" | 요청 생성 → Monitor가 이벤트 수집 → Read API/SSE 반영 | `RequestCreated` 이벤트 로그(tx 해시), monitor `events` 테이블·indexer 체크포인트 |
| 감사권 | "서비스 DB를 비우거나 API가 중단되어도 공개 기록 및 실제 컨트랙트 상태를 독립 조회" | 우리 API/DB를 거치지 않고 Explorer·CLI로 직접 조회 | 검증된 컨트랙트 소스 + Read 함수 상태, 이벤트 로그 — DB와 무관 |
| 검토시간 | "컨트랙트가 정한 실행 가능 시점 이전에는 출금 불가" | ACK 후 300초 경과 전에 execute 시도 → revert, 경과 후 재시도 → 성공 | 실패 tx(revert, `NotExecutable`) + 성공 tx의 타임스탬프 차이 ≥ 300초 |
| 개입권 | "별도 감사 지갑으로 요청 상태 조회 및 검토 확인" | auditor 키(요청용과 별개)로 `acknowledge` 서명 | `RequestAcknowledged` 이벤트 — 서명자가 auditor 주소임을 Explorer에서 확인 |
| 거부권 | "실행 전에 확정된 거부가 있으면 해당 출금 불가" | 두 번째 요청 → auditor `veto` → execute 시도 → revert | `RequestVetoed` 이벤트 + 실패 execute tx(`NotExecutable`) |

**실행 순서 (요청 2건):**

1. **R1 (정상 경로)**: requester `requestTransfer` → (검토시간 증빙: ACK 후 300초 미만에서 execute 시도 → revert 기록) → auditor `acknowledge` → 300초 경과 → execute 성공 (`RequestConsumed`, `VaultTransferExecuted`, 수취인 잔고 증가).
2. **R2 (거부 경로)**: requester `requestTransfer` → auditor `veto` → execute 시도 → `NotExecutable` revert.

**수집 항목 (모든 트랜잭션):**

- [ ] tx 해시 + 블록 번호 + Explorer 링크 (`https://sepolia.etherscan.io/tx/0x...`)
- [ ] 각 요청의 actionHash — `verifyActionHash(requestId)` == 온체인 값 (요청 생성 시 고정의 증빙, PLAN §3.3)
- [ ] 지갑 주소 대조: 요청자/감사자/수취인이 매니페스트 roles와 일치
- [ ] **확정성**: 각 tx의 확인 수(Explorer 확인 표시)를 기록한 뒤 근거로 확정 — E03은 "확정된" 거래를 요구
- [ ] faucet 입금 tx (테스트 자금 기원)
- [ ] 컨트랙트 검증(URL) + 배포 주소·블록 (§4.4 기록)

**도구 주의:** 로컬 E2E 스크립트(`portal/e2e/`)는 로컬 전용 가정이다(evm_increaseTime 등 — D-052). Sepolia 근거 수집은 `blockchain/scripts/e03-sepolia.ts`(2026-12-21 실행 완료 — D-061·D-063)가 자동 수행한다: 사전 점검 → vault/auditor 재원 확인·보충 → R1/R2 전송 → canExecute 폴링 → 근거 표 출력. 재현 명령:

```powershell
docker compose -f compose.yaml -f compose.dev.yaml run --rm --env-from-file .env hardhat node scripts/e03-sepolia.ts
```

## 8. 연동 전환 (로컬 → Sepolia)

원칙: **로컬 스택은 보존**하고 Sepolia 구성은 오버라이드로 병행한다. DB 스키마는 체인별(`chain_configs`, `vaults`, `events.chain_id`)이라 로컬(31337)·Sepolia(11155111) 행이 공존할 수 있다. projection 재구성은 `events` 원장 전체에서 수행되므로 체인이 뒤섞여도 안전하다.

**Monitor (읽기 전용 — 전환 용이):**

```powershell
# 1) Sepolia vault 등록 — 매니페스트 경로를 인자로 (기본값은 /app/deployments/local.json)
docker compose -f compose.yaml -f compose.dev.yaml exec -T monitor node scripts/register-vault.ts /app/deployments/sepolia.json
# 2) 인덱싱 시작 블록을 배포 블록으로 제한하려면 monitor 서비스의 RS_FROM_BLOCK 오버라이드 필요
```

- register-vault는 매니페스트의 registry 주소를 읽어 온체인 `registry.vault()`·정책을 검증한 뒤 `chain_configs`/`vaults`에 UPSERT한다 (from_block=0 기본).
- `RS_CHAIN_ID`는 31337과 다르면 **경고만** 한다 (`monitor/src/config.ts`) — Monitor는 읽기 전용이라 하드 체인 가드가 없다 (의도된 설계).
- 상시 구동을 원하면 compose dev의 monitor 환경 변수(`RS_RPC_URL`, `RS_CHAIN_ID`, `RS_FROM_BLOCK`)를 Sepolia 값으로 오버라이드한 별도 실행이 필요하다 — 이 경우 로컬 체인 감시를 잃는다 (둘 동시 감시는 인스턴스 2개).

**backend (읽기 전용):** `RS_RPC_URL`을 Sepolia RPC로 전환하면 `/health/ready`의 RPC 점검·vault live 잔고가 Sepolia를 향한다. DB를 공유하므로 projection에 Sepolia 행이 추가된다.

**Portal (제약 최강 — 쓰기 경로 차단 상태):**

- **`VITE_DEMO_MNEMONIC`은 반드시 미설정** — 데모 지갑은 Hardhat 기본 테스트 계정이고 D-048이 "P6(Sepolia)에서는 이 모드를 절대 활성화하지 않는다"고 명시한다. compose.dev.yaml의 portal 서비스는 이 변수를 고정 주입하므로, Sepolia 연동 시 해당 주입을 제거한 오버라이드가 필요하다.
- 쓰기 경로 `guardWriteChain()` → `assertLocalChain(chainId)`가 기본값 31337을 기대한다 → Sepolia(11155111)에서 ack/veto/execute/request **전부 chainGuard에서 차단된다**. 이는 현재 코드의 **올바른 안전 동작**이다 (E02가 검증 — 11155111에서 `WrongChainError`).
- `assertLocalChain(chainId, expected?)`는 expected 오버라이드를 지원하지만(단위 테스트용) 쓰기 경로에 배선돼 있지 않다. **Portal의 Sepolia 쓰기 지원은 승인 후 코드 변경 항목**: expected를 환경 변수(예: `VITE_EXPECTED_CHAIN_ID`)로 배선 + `VITE_REGISTRY_ADDRESS`/`VITE_VAULT_ADDRESS`/`VITE_RPC_URL`을 Sepolia 값으로 설정 (chain.ts가 이미 주소 오버라이드 지원).
- 전환 전까지는 읽기 전용(Dashboard·Audit·RequestDetail — backend API 경유)만 사용할 수 있다.

**로컬 복원:** Sepolia 실험 후 backend/monitor의 오버라이드를 되돌리면(또는 원상 구성으로 재기동하면) 로컬 동작 그대로다. 로컬 hardhat 체인은 in-memory이므로 컨테이너 재생성 시 전체 재배치가 필요하다 (P5 인시던트 교훈 — PROGRESS «P5» 참조).

## 9. 롤백·실패 대응

- **컨트랙트**: 테스트넷이므로 롤백 개념이 없다. 배포 실패는 재실행(새 주소)으로 대응하고, 실패한 배포는 방치하거나 무시한다. 이미 배포된 컨트랙트는 삭제하지 않으며, vault의 테스트 ETH는 execute로 회수하거나 방치한다 (PLAN §10.2.5 "스마트 컨트랙트 자체는 앱 롤백과 다른 생명주기를 가진다").
- **RPC 장애**: `SEPOLIA_RPC_URL`을 §2 fallback 순서로 전환, 전환 후 `eth_chainId == 0xaa36a7` 재확인 (PLAN §10.1). getLogs -32701 오류가 나면 주소 필터 누락이 아니라 엔드포인트 정책 변경인지 확인한다.
- **faucet 소진**: Alchemy는 24시간/quota 단위 — 다음날 재시도하거나 다른 faucet 사용 (§3, 가동 여부는 그때 다시 확인).
- **tx 정체(gas 부족)**: Sepolia는 gas 가격 변동이 있으니 재전송 시 현재 gas price 확인. nonce 관리는 지갑/스크립트가 자동 처리.
- **재구성(reorg)**: 드물지만 확인 수를 높여(`RS_CONFIRMATIONS`) 확정 후 근거로 기록. Monitor는 체크포인트 되짚어 재스캔으로 중복을 흡수한다.
- **DB 정리**: Sepolia 행 정리는 `chain_id = 11155111` 행만 삭제한다 — 로컬(31337) 데이터는 절대 건드리지 않는다. projection 불일치 시 `rebuildProjection`(events 원장 전체)로 재구성.

## 10. 사용자 승인 항목 / 미결 사항

1. **지갑 생성** — 사용자가 직접 (키를 어디에도 붙여넣지 않는다). auditor 키는 요청용과 분리.
2. **faucet 선택·신청** — §3의 가동 여부는 실행 시점에 다시 확인 (2026년 정책은 유동적).
3. **코드 변경 승인** (배포 전 선행): ① `RecordSealSepolia` ignition 모듈(정책 300/86400, 명시적 역할 주소) ② `verify` 설정(Etherscan API 키 또는 Sourcify 선택) ③ (선택) export-manifest sepolia 지원 ④ (선택, P7 공개 데모 전) portal 쓰기 경로 expected 체인 배선.
4. **RPC 선택** — publicnode 기본(D-056) 확정인지, 사용자가 키 붙은 RPC(Alchemy/Infura 등)를 쓸지.
5. **배포 실행 주체·시점** — 사용자가 직접 실행하거나, 승인 하에 에이전트가 안내하며 실행. 실수행 전까지 이 런북의 어떤 단계도 진행하지 않는다.

---

## 부록 A. 재현 명령 (읽기 전용 — 승인 없이 실행 가능)

RPC 실측 (§2)은 루트에 임시 스크립트(실행 후 삭제, 커밋 대상 아님)를 만들어 컨테이너에서 실행했다. 동일 결과를 재현하는 방법:

```powershell
# 임의의 한 줄 점검 예 (컨테이너 내부 node로 eth_chainId 조회) — 엔드포인트별로 실행
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat node -e "fetch('https://ethereum-sepolia-rpc.publicnode.com',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_chainId',params:[]})}).then(r=>r.json()).then(j=>console.log(JSON.stringify(j)))"
```

policyId 검증 (§5)은 viem으로 다음 공식을 계산했다 (컨테이너 `node`에서 실행):

```js
import { encodeAbiParameters, keccak256, parseAbiParameters } from "viem";
const POLICY_TYPE = keccak256(new TextEncoder().encode("RecordSealACKPolicy:v1"));
const policyId = keccak256(encodeAbiParameters(parseAbiParameters("bytes32, uint64, uint64"), [POLICY_TYPE, 300n, 86400n]));
// → 0x33d49c9df32764a96536557bb8421831ee7e421d99f727fddd064b57dc04dce2
```

원본 실측 출력은 `docs/PROGRESS.md` «P6 준비» 절에 기록했다.