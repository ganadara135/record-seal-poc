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
