# Record Seal — Ethereum PoC

> **A shared trust layer for the internet.**
>
> 요청용 서명 키가 침해되더라도 독립적인 감사 기회와 거부권이 유지되는지를 Ethereum에서 실증한다.

- 계획서: [Record-Seal-Ethereum-PoC-PLAN.md](./Record-Seal-Ethereum-PoC-PLAN.md)
- 작업 목록: [docs/TASKS.md](./docs/TASKS.md) | 진행 기록: [docs/PROGRESS.md](./docs/PROGRESS.md) | 의사결정: [docs/DECISIONS.md](./docs/DECISIONS.md)
- 아키텍처: [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | 위협 모델: [docs/SECURITY.md](./docs/SECURITY.md)
- 에이전트 지침: [AGENTS.md](./AGENTS.md)

**현재 상태: P3(불변 조건·경계 테스트 + viem SDK) 완료** — C01~C11 + P3 보강 테스트(26 passing), 로컬 시나리오 CLI(5/5 PASS), 배포 매니페스트 검증됨. Sepolia 배포(P6)는 아직 진행하지 않았다.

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

# 중지
docker compose -f compose.yaml -f compose.dev.yaml down
# package-lock.json을 바꾼 경우 (named volume 재시딩):
docker compose -f compose.yaml -f compose.dev.yaml down -v
```

## 로컬 엔드포인트

| 도구 | 주소 | 비고 |
|---|---|---|
| Hardhat RPC | http://127.0.0.1:8545 | 호스트 localhost 한정, chain ID 31337 |
| RPC (컨테이너 내부) | http://hardhat:8545 | 이후 단계 서비스(Monitor/API)용 |

테스트 계정: Hardhat 기본 20개 (account[0] `0xf39f...2266`, 각 10000 ETH). **테스트 전용 계정이며 다른 네트워크에서 사용하면 안 된다.**

## 프로젝트 구조

```
record-seal (저장소 루트)
  AGENTS.md                      에이전트 개발 지침
  Record-Seal-Ethereum-PoC-PLAN.md  추진 계획서 (기준 문서)
  compose.yaml                   공통 Compose (hardhat 서비스)
  compose.dev.yaml               개발 오버라이드 (127.0.0.1:8545 노출)
  .env.example                   환경 변수 예시 (P1 필수 없음)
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
  packages/sdk/                  viem 기반 로컬 시나리오 CLI (@record-seal/sdk, D-018)
    src/scenario.ts              5스텝 감사 흐름 재현·검증 (체인 ID 31337 가드)
    src/actionHash.ts            actionHash 규약 v1 viem 미러
  deployments/                   배포 매니페스트 — example만 커밋, 생성물은 무시 (D-020)
    local.example.json           로컬 매니페스트 예시
  .agents/skills/                Hardhat 공식 에이전트 스킬 (참고용)
  .github/workflows/ci.yml       CI smoke (빌드/테스트/RPC)
  docs/                          TASKS / PROGRESS / DECISIONS / ARCHITECTURE / SECURITY
```

P4~P7에서 `backend/`, `monitor/`, `portal/`, `database/`, `nginx/`, `compose.prod.yaml`이 추가된다 (계획서 §7 트리 참조).

## 개발 규칙 요약

- 빌드/테스트/typecheck는 **컨테이너에서** 실행한다. 호스트에는 node_modules를 설치하지 않는다.
- 의존성 변경은 루트 `package-lock.json` 하나로 관리한다. lockfile 변경 시 이미지 재빌드 + `down -v`가 필요하다.
- `.env`, 실제 키, 토큰, DB 덤프는 커밋하지 않는다. `.env.example`에만 예시를 둔다.
- 작업 전후로 `docs/TASKS.md`, `docs/PROGRESS.md`, `docs/DECISIONS.md`를 갱신한다.
- P6(Sepolia 배포) 이전에는 배포 명령을 실행하지 않는다. 온라인 서버 생성도 별도 승인 범위에서만.

## 보안 주의

- 로컬 RPC는 `127.0.0.1`에만 노출한다. 운영 환경에서는 노출하지 않는다.
- Hardhat 테스트 계정 키는 공개된 기본값이다. 로컬/테스트 전용으로만 사용한다.
- PoC는 요청용 키의 단독 침해를 가정하며, 모든 암호분석 위협을 해결한 완성 보안 제품이 아니다.
