# Record Seal — Ethereum PoC 세부 추진 계획서

**버전** v1.0 | **작성일** 2026-12-20 (KST) | **개발 형태** 1인 개발 + OpenCode

> **A shared trust layer for the internet.**
>
> 요청용 서명 키가 침해되더라도 독립적인 감사 기회와 거부권이 유지되는지를 실증한다.

## 1. 사업 목표 및 완료 기준

첫 번째 실증 대상은 Ethereum의 ETH 출금이다. 스마트 컨트랙트 금고에 테스트 ETH를 예치하고, 모든 출금 요청이 Ethereum 기록과 감사 정책을 거치도록 한다. 공개 데모와 실제 Sepolia 트랜잭션을 함께 제공하여 재단 담당자가 독립적으로 재현할 수 있게 한다.

| 목표 | 검증 가능한 결과 |
|---|---|
| 인지권 | 외부 Monitor가 요청 이벤트를 직접 수집하고 알림 발송 기록을 남김 |
| 감사권 | 서비스 DB를 비우거나 API가 중단되어도 공개 기록 및 실제 컨트랙트 상태를 독립 조회 |
| 검토시간 | 컨트랙트가 정한 실행 가능 시점 이전에는 출금 불가 |
| 개입권 | 별도 감사 지갑으로 요청 상태 조회 및 검토 확인 |
| 거부권 | 실행 전에 확정된 거부가 있으면 해당 출금 불가 |
| 공개 실증 | 실제 Sepolia 주소, 트랜잭션 링크, 재현 절차, 테스트 결과, 공개 데모 |
| 확장성 | actionHash와 공통 요청 스키마를 정의하여 향후 SDK 및 여러 체인에서 활용 가능 |

### 범위

- v0.1 필수 — 단일 체인, ETH 전용 Vault, Registry, 권한 분리, 독립 Monitor, Audit Portal, 정상 출금 및 거부, 로컬/공개 데모.
- v0.2 — ERC-20, SDK, 복수 서비스의 독립적인 검증, Base/Arbitrum 테스트넷.
- 장기 — 국가별 신원확인 시스템과 연결하는 정책 및 데이터 보호 설계, AI Agent·외부 서비스 연동.
- 제외 — 메인넷, 실제 고객 자산, 수익형 수탁, 브리지, 토큰 발행, ZK, 업그레이드 프록시, 국가 신원 시스템 실연동, AI 모델 운용.

PoC는 요청용 키의 단독 침해를 가정한다. 전체 Ethereum 합의·서명 기반이 붕괴하거나 감사 키가 함께 침해되는 경우까지 방어한다는 주장을 하지 않는다. 5개 권리는 제공되는 절차와 측정 가능한 결과로 평가한다.

## 2. 기술 및 배포 아키텍처

| 요소 | 선택 | 세부 사항 |
|---|---|---|
| 개발 PC | Windows 11 Pro / Docker Desktop | Hyper-V Linux 컨테이너, WSL 사용 없이 진행 가능 |
| 코딩 에이전트 | OpenCode Windows 호스트 | Git 작업 디렉터리와 AGENTS.md 사용, 빌드/테스트는 컨테이너 |
| 컨트랙트 | Solidity + Hardhat 3 + OpenZeppelin | Node 24 LTS 기반 이미지 제안, 검증한 버전·lockfile 고정 |
| RPC / SDK | viem + TypeScript | 체인별 설정 및 요청 스키마 공유 |
| Portal | React + Vite | 블랙 테마, 영어/한글 확장 가능, 지갑 직접 서명 |
| API | Node.js + Fastify | 조회·필터·상태 제공, 서명 및 자금 통제 권한 없음 |
| Monitor | Node.js + TypeScript | 독립 RPC 수집, 재시작 복구, 알림 및 체크포인트 |
| 저장소 | PostgreSQL | 이벤트 인덱스와 알림 outbox, 캐시 역할 |
| 서비스 | Nginx + Docker Compose | 개발/운영 공통 이미지, 운영 빌드 정적 Portal |
| CI/CD | GitHub Actions + GHCR | 테스트·이미지 빌드, 태그 또는 digest 배포 |
| 운영 | AWS Lightsail Ubuntu 24.04 LTS | 초기 단일 서버, 독립성 실증 시 별도 Monitor 위치 |

```mermaid
flowchart TB
  W["브라우저 + 요청/감사 지갑"]
  subgraph ETH["Ethereum Sepolia"]
    R["RecordSealRegistry"]
    V["RecordSealVault"]
  end
  subgraph WEB["웹 서버"]
    P["Nginx + Portal"]
    A["Read API"]
    D[("PostgreSQL 인덱스")]
    P --> A --> D
  end
  subgraph OBS["독립 감사 환경"]
    M["Monitor"]
    O["알림 + 기록 검증"]
    M --> O
  end
  W --> P
  W -->|직접 서명| R
  W -->|실행 요청| V
  V -->|원자적 검증·소비| R
  A -->|읽기| R
  M -->|별도 RPC| R
  M --> D
```

단일 서버 구성에서는 Monitor와 API가 같은 장애 영역에 있으므로 프로세스 분리를 실증한다. 독립 감사 실증에서는 외부 PC 또는 별도 서버의 Monitor가 별도 RPC로 온체인 기록을 읽고, 웹 서버가 내려갔을 때도 CLI와 감사 지갑을 사용해 거부할 수 있도록 한다.

### 로컬 엔드포인트

| 도구 | 주소 |
|---|---|
| Portal | http://localhost:5173 (Vite) 또는 http://localhost:8080 (Nginx) |
| API | http://localhost:3001 (로컬 전용) |
| Hardhat RPC | http://127.0.0.1:8545 (체인 ID 31337) |
| PostgreSQL | Compose 내부 postgres:5432 |
| 컨테이너 내부 RPC | http://hardhat:8545 |

Sepolia chain ID 11155111. RPC 주소와 주소 매니페스트는 환경별로 분리한다. 실제 지갑 개인키는 Portal·백엔드·Monitor·DB에 저장하지 않는다. 테스트용 Hardhat 계정을 다른 네트워크에서 사용하지 않는다.

## 3. PoC 보안 모델과 실행 정책

### 3.1 권한 분리

| 주체 | 허용 | 금지 |
|---|---|---|
| Requester/Transaction Key | 출금 요청 | 거부, 감사 확인, 설정 변경, 즉시 출금 |
| Auditor/Audit Key | 검토 확인(acknowledge), 거부(veto) | 자금 이동, 수취인 변경 |
| Executor | 등록된 요청 실행 트랜잭션 제출(누구나 가능) | 임의 수취인/금액 변경, 미등록 출금 |
| Monitor | 조회, 알림, 검증, 재생 | 자동 서명, 출금, 감사자 사칭 |
| 배포자 | 초기 컨트랙트 배포 및 설정 | 배포 후 임의 출금/정책 변경 |

PoC의 Vault는 요청자/감사자 주소와 최소 대기시간이 고정되고, 관리자 우회 출금, delegatecall, 임의 컨트랙트 호출, 업그레이드 경로를 제공하지 않는다. 요청자와 감사자 주소는 서로 달라야 한다. 실제 운영 전에는 키 교체·복구 정책을 추가로 설계해야 한다. PoC 자금은 테스트 ETH로 제한한다.

### 3.2 실행 정책

**기본 정책 — 감사 확인 후 검토시간(ACK Mode)**

감사자가 별도 키로 기록 수신을 확인하면 검토시간이 시작된다. 감사 확인은 실제 인간이 내용을 충분히 검토했다는 증명은 아니다. 검토 확인이 없으면 만료까지 실행 불가. 거부는 ACK 이전·이후 모두 실제 실행 전까지 가능하다. 일정 시간 내에 확인되지 않거나 만료된 요청은 실행 불가. ACK 이후 검토 시간이 지나기 전에는 실행 불가.

보조 비교 모드 — 요청 시점부터 대기하는 Veto Mode. 감시 시스템이 동작하지 않아도 대기시간이 지나면 실행될 수 있으므로 기본 보안 모드와 차이를 데모에서 표시한다. 초기 구현은 ACK Mode 한 가지에 집중하고 비교 모드는 별도 Vault로 후속 구현한다.

| 파라미터 | 로컬 | Sepolia 시연 |
|---|---:|---:|
| ACK 후 최소 검토시간 | 120초 | 300초 (테스트 결과에 따라 조정) |
| 요청 최대 유효기간 | 1시간 | 24시간 |
| 실행 가능 만료 여유 | 최소 검토시간 초과 유효기간 요구 | 동일 |
| 시계 기준 | block.timestamp | 동일 |

컨트랙트는 expiresAt을 생성 시 고정한다. ACK 시점에 ackAt + reviewDelay < expiresAt인지 확인한다. 화면의 카운트다운은 보조 정보이며 실행 가능 여부는 현재 체인 상태가 결정한다. 만료 시점과 실행 가능 시점은 >= 비교로 경계를 명시한다. 거부와 실행이 동일 블록에 들어가는 경우 체인에서 먼저 확정된 상태 전이가 우선한다. 따라서 실행 가능한 시점 이전에 거부 트랜잭션이 포함될 충분한 시간을 준다.

### 3.3 불변 조건

- 외부로 ETH를 전송하는 기능은 유효한 요청을 소비하는 execute 경로로 제한.
- 실행 조건 검사와 소비, Vault 전송은 동일 트랜잭션 안에서 원자적으로 처리. 전송 실패 시 전체 revert.
- Registry는 연결된 Vault만 해당 Vault 요청의 소비 가능. Vault에서 요청을 생성할 때만 기록을 승인.
- 상태는 Pending → Acknowledged → Executed/Vetoed 또는 Expired로 진행. Executable/Expired는 시간과 상태로 계산하는 파생 상태.
- 이미 Vetoed, Executed 또는 Expired인 요청은 다시 실행할 수 없음.
- 수취인·금액 및 정책이 최초 기록과 일치해야 함. 실행 함수에서 바꿀 수 없음.
- 재진입 방지, 상태 갱신 후 외부 호출, 실행 시 잔고 확인. 예약된 잔고를 보장하지 않는 초기 모형이므로 잔고 부족은 명확히 revert.
- 요청 생성 제한 및 입력 검증. 0 주소/0 금액, 부적합 만료, 과도한 데모 요청을 처리.
- 해시를 인증 수단 자체로 취급하지 말 것. 데이터 공개 시 개인정보·업무 비밀 노출 위험을 기록.

## 4. 스마트 컨트랙트 인터페이스 초안

Registry는 여러 Vault의 요청 기록을 관리한다. v0.1은 배포 시 정의된 단일 Vault/등록 정책에서 시작한다. Vault 추가·등록 기능은 인증 없이 보호 대상 Vault로 오인되지 않도록 구성하고, 포털은 검증된 주소 매니페스트 사용. 초기 배포 과정에서 Vault와 Registry 연결을 단 한 번만 확정하고 이후 변경 불가하도록 설계한다.

### 4.1 논리 데이터 구조

| 필드 | 형식 | 목적 |
|---|---|---|
| requestId | bytes32 | 체인·Registry·Vault·nonce로 구분 |
| vault | address | 실행 주체 및 소비 제한 |
| requester | address | 요청 권한 |
| recipient | address | 변경 불가능한 수취인 |
| amount | uint256 | wei 단위 |
| nonce | uint256 | Vault 단위 증가 값 |
| actionHash | bytes32 | 정규화된 행위 내용·도메인 해시 |
| policyId | bytes32 | 적용된 감사 정책 식별자 |
| createdAt | uint64 | 요청 블록 시간 |
| ackAt | uint64 | 감사 확인 시간(미확인은 0) |
| expiresAt | uint64 | 고정 만료 시점 |
| status | enum | Pending/Acknowledged/Vetoed/Executed |

actionHash에 chainId, registry, vault, requester, recipient, amount, nonce, policyId, expiresAt, action type/version 등을 ABI 인코딩하여 포함한다. 정확한 인코딩 규약과 테스트 벡터를 SDK 문서로 관리. ETH 송금 데모에서는 수취인·금액을 온체인에서 직접 확인 가능해야 한다. 범용 인터넷 확장 때는 원문·개인정보를 공개 체인에 올리지 않고 검증 가능한 커밋먼트와 권한 있는 별도 조회를 설계한다.

### 4.2 함수 및 이벤트

| 위치 | 함수 | 처리 |
|---|---|---|
| Vault | deposit()/ receive() | 테스트 ETH 예치 |
| Vault | requestTransfer(recipient, amount) | 요청자 검증, nonce 할당, Registry 기록 |
| Vault | execute(requestId) | Registry consume, 잔고 검사, 정확히 한 번 송금 |
| Registry | recordRequest(...) | 허용 Vault의 요청만 기록 |
| Registry | getRequest(requestId) | 정규화된 상태 반환 |
| Registry | acknowledge(requestId) | 감사자 검증, ackAt 고정 |
| Registry | veto(requestId) | 감사자 검증, 거부 상태 확정 |
| Registry | canExecute(requestId) | boolean + 실행 불가 사유 (read-only) |
| Registry | consume(requestId) | 해당 Vault에서만 호출, 실행 상태 갱신 |

이벤트 — RequestCreated, RequestAcknowledged, RequestVetoed, RequestConsumed, VaultTransferExecuted. requestId·vault를 indexed 필드로 사용하고 요청 생성 이벤트로 인덱스를 재구성할 수 있도록 한다. 실행 상태와 전송 내역 불일치 금지.

## 5. Independent Monitor / API / 데이터베이스

### 5.1 Monitor 처리 절차

1. 지정된 chainId·컨트랙트 코드 존재 여부·배포 주소 확인.
2. 배포 블록부터 getLogs 범위 조회 및 증분 폴링/구독.
3. 즉시 감지한 이벤트는 provisional로 표시하고, 확정 정책에 따라 재확인. safe/finalized 기준이 사용 가능한지 RPC에서 검증. 검토시간과 최종성 지연을 구분.
4. DB 트랜잭션으로 이벤트와 체크포인트, 알림 outbox 기록.
5. 고유 키(chainId, contract, blockHash, txHash, logIndex)로 중복 제거.
6. 연결 장애 시 지수 백오프, 최대 조회 범위 분할, 재시작 시 overlap 범위 재조회. 해시 불일치/재구성 시 관련 canonical 이벤트와 파생 상태 재계산.
7. outbox 기반 알림 재시도. 반복 발송 방지 및 성공/실패/지연 로그. 네트워크 상황에 따라 중복 전달 가능하므로 논리적 알림 ID 제공.
8. 실제 실행 검증은 컨트랙트 상태를 다시 읽는다. 캐시로 자금 실행을 승인하지 않는다.

첫 알림은 Portal 내 이벤트 목록과 SSE를 우선 구현한다. 외부 전달은 이메일 또는 Telegram 중 하나를 이후 선택한다. 알림 시드, 지갑 키, 개인정보 등을 로그에 남기지 않는다. 알림이 실패한 경우 모니터링 상태를 표시하며 ACK Mode에서 미확인 실행은 보류된다.

### 5.2 API

| 방식 | 경로 | 내용 |
|---|---|---|
| GET | /health/live | 프로세스 가동 |
| GET | /health/ready | DB 연결·초기화 및 RPC 상태 |
| GET | /api/v1/networks | chainId·주소·탐색기·모드 |
| GET | /api/v1/vaults/:address | 금고 잔고·정책·요청 요약 |
| GET | /api/v1/requests?chainId=…&vault=… | 요청 조회·페이지네이션 |
| GET | /api/v1/requests/:id | 상세 및 이벤트 이력 |
| GET | /api/v1/monitor/status | 동기화 블록·최근 처리 시간·알림 상태 |
| GET | /api/v1/events | SSE 스트림 (선택) |

API는 읽기 전용. Portal에서 wallet client로 acknowledge/veto/execute 직접 트랜잭션 제출. 권한은 컨트랙트에서 검증하며 프론트 버튼 비활성화는 편의 기능으로 제한. 금액은 API에서 10진 문자열(wei)로 전송.

### 5.3 DB 스키마

chain_configs, vaults, events, requests_projection, indexer_checkpoints, notification_outbox, notification_delivery. 스키마 마이그레이션을 저장소에 포함. 요청 상태는 온체인 기록에서 재구축 가능. ABI 및 실행 정보에 민감한 값 금지. 읽기 API rate limit, 요청 길이 제한, 최대 페이지 크기, 구조화 오류 및 로그 적용.

## 6. Portal 화면과 시연

| 화면 | 필수 기능 |
|---|---|
| Landing | 제품 개요 + 60초 홍보 영상 + Interactive/Live Demo |
| Interactive Demo | 지갑 없이 1분 체험, SIMULATION 명시 |
| Live Dashboard | Sepolia 연결·Vault 잔액·요청 상태·Monitor 상태 |
| Request | 테스트 ETH 출금 요청, 총액·수취인 재확인 |
| Audit | 생성/수신확인/실행가능/만료 시각, 온체인 기록 링크 |
| Action | 감사 확인·거부·실행, 별도 키·체인 검증·receipt 확인 |
| Independent recovery | API 장애 시 자체 RPC 또는 CLI로 조회·거부하는 절차 |

화면은 SAS 사이트의 블랙 계열과 영문 우선 기준을 유지. 모바일 반응형, ERC 단위를 명확하게 표시하고 시뮬레이션과 실제 Sepolia 거래 구분. 지갑 연결 없이 초기에는 이미 배포된 테스트 Vault 내역을 읽기 전용으로 볼 수 있어야 한다. 사용자 생성 Vault는 후속 단계로 고려하며 공유 Vault에 누구나 임의 자금 출금 요청을 보내게 하지 않는다.

## 7. Windows Docker / OpenCode 구성

```
record-seal/
  AGENTS.md
  README.md
  Record-Seal-Ethereum-PoC-PLAN.md
  .env.example
  .gitignore
  compose.yaml
  compose.dev.yaml
  compose.prod.yaml
  blockchain/
    contracts/
    test/
    ignition/
    scripts/
    hardhat.config.ts
    Dockerfile
  packages/
    sdk/
    shared/
  backend/
    src/
    test/
    Dockerfile
  monitor/
    src/
    test/
    Dockerfile
  portal/
    src/
    test/
    Dockerfile
  database/migrations/
  nginx/
  deployments/
    local.example.json
    sepolia.example.json
  docs/
    ARCHITECTURE.md
    SECURITY.md
    TEST-PLAN.md
    TASKS.md
    PROGRESS.md
    DECISIONS.md
    OPERATIONS.md
  .github/workflows/
```

루트 npm workspaces 및 하나의 잠금 파일을 권장. Docker Compose 서비스명은 hardhat, api, monitor, postgres, portal, nginx; 배포 작업은 별도 deploy 서비스 또는 CI 수동 작업. 개발 bind mount는 소스만 적용하고 node_modules는 Linux named volume에 분리한다. Windows PowerShell·Docker 환경에서 경로/개행·실행 권한을 검증. 로컬 AI를 호스트 OpenCode에서 사용하면 컨테이너에 모델 서버를 넣을 필요 없다.

### 7.1 초기 작업

PowerShell 호스트에서 버전 확인.

```powershell
docker version
docker compose version
git --version
opencode --version
docker run --rm hello-world
```

OpenCode를 프로젝트 디렉터리에서 실행하고 AGENTS.md를 읽도록 한다. 아래 Compose 명령은 Phase 1에서 해당 파일과 서비스가 작성된 후 실행하는 작업 목표다.

```powershell
docker compose -f compose.yaml -f compose.dev.yaml config
docker compose -f compose.yaml -f compose.dev.yaml up -d --build
docker compose -f compose.yaml -f compose.dev.yaml ps
docker compose -f compose.yaml -f compose.dev.yaml logs --tail 100
docker compose -f compose.yaml -f compose.dev.yaml run --rm hardhat npx hardhat test
```

Hardhat CLI의 초기화·테스트·배포 명령과 선택된 플러그인 버전은 Phase 1에서 공식 문서로 확인하고 lockfile로 고정한다. 개발에서는 node RPC를 localhost에 한정하고, Portal 변경 즉시 확인 가능한 hot reload. 운영에서는 node, 개발용 바인드, 테스트 지갑, Vite 개발 서버 제거. PostgreSQL 포트 미노출, 서비스 별 비루트 사용자·읽기 전용 파일시스템(가능한 곳)·healthcheck·restart policy. 운영 비밀은 Compose secrets 또는 제한된 서버 파일로 관리. .env.example에는 예제값만 넣는다.

## 8. 6주 일정 (2026-12-21 ~ 2027-01-31, 1인 개발 기준 제안)

4주차까지 공개 가능한 로컬 PoC와 Sepolia 기본 시연을 목표로 하고, 5~6주차는 온라인 배포·복구 검증·공개 자료 정리 기간으로 둔다. 연말 및 시행착오를 고려한 추정 일정이며 필요에 따라 조정.

| ID | 기간 | 세부 작업 | 완료 기준 및 산출물 |
|---|---|---|---|
| P1 | 12/21–12/23 | Git 초기화, Docker, npm workspace, Hardhat 템플릿, 환경 변수, CI smoke | 새 PC에서 빌드/로컬 RPC/샘플 테스트 실행; docs와 lockfile |
| P2 | 12/24–12/27 | 위협 모델, Registry/Vault, ACK 상태 전이, 이벤트, ABI, 배포 모듈 | 요청·확인·대기·거부·정상 실행 테스트 통과 |
| P3 | 12/28–1/3 | 불변 조건/경계·실패 테스트, 배포 매니페스트, viem SDK | 금액·수취인 변경 방지, 중복 실행 방지, 원자성 입증; 로컬 시나리오 CLI |
| P4 | 1/4–1/7 | PostgreSQL, Monitor 폴링·복구·outbox, 상태·조회 API | API 중단 및 DB 초기화 후 독립 기록 복원 |
| P5 | 1/8–1/10 | React Dashboard·Audit·MetaMask·이벤트·Interactive Demo | E2E 정상/거부, 시뮬레이션 표시, 모바일 UI 검증 |
| P6 | 1/11–1/17 | Sepolia 전용 계정·RPC·배포·소스 검증, 실증 | 트랜잭션 링크, 주소·ABI·배포 블록 문서, 공개 기록 시연 |
| P7 | 1/18–1/24 | Lightsail/Cloudflare DNS·HTTPS, GHCR·GitHub CI/CD, 운영 보안 | demo.sas-security.site HTTPS 접속 및 healthcheck, 재시작/롤백 |
| P8 | 1/25–1/31 | 별도 Monitor/RPC, 복구·성능·보안 검토, 문서·영상, 재단 후속자료 | 재현 가능한 공개 패키지 및 사용자 직접 검증, 실증 결과표 |

### 우선 개발 순서

P1 → P2 → P3가 핵심 경로다. 이 세 단계가 통과해야 화면과 서버를 연결한다. P4~P5는 SDK와 인터페이스 계약 문서를 기준으로 병행 또는 순차 진행. P6~P8에서 외부 노출·배포·공개를 검증한다.

## 9. 테스트 및 인수 기준

| ID | 검증 | 기대 결과 |
|---|---|---|
| C01 | 정상 출금 | 감사 확인·검토시간 경과 후 지정 수취인에게 정확한 금액 한 번 송금 |
| C02 | ACK 없는 요청 | 실행 거부 |
| C03 | 대기 중 요청 | 실행 거부 |
| C04 | ACK 이전/이후 거부 | 거부된 모든 요청 실행 불가 |
| C05 | 권한 분리 | 잘못된 키의 ACK/거부/생성 거부 |
| C06 | 잘못된 Registry/Vault/chain | 허용되지 않은 소비/연동 거부 |
| C07 | 미등록·중복·만료 요청 | 출금 불가 |
| C08 | 정확한 경계 시간 | executableAt 및 expiresAt 경계 기대 결과와 일치 |
| C09 | 실패 수신자·잔고 부족 | 전송 실패 시 실행 상태 보존(revert) |
| C10 | 수취인/금액·nonce 해시 검증 | 저장된 정확한 행위만 수행 |
| C11 | 재진입 및 동시 요청 불변 조건 | 동일 요청 재소비 불가, 정확한 잔액 유지 |
| M01 | Monitor 재시작·RPC 일시 장애 | 미처리 이벤트 catch-up, 중복 상태 방지 |
| M02 | 블록 재구성/이벤트 중복 | canonical 기록 재구성, 알림 상태 구분 |
| M03 | 로컬 기록 삭제(테스트 환경) | 배포 블록부터 재인덱싱 가능 |
| M04 | API/웹 중단 | 외부 Monitor 및 CLI에서 조회·거부 가능 |
| E01 | 로컬 UI 정상·거부 | 지갑 제출→receipt→상태 동기화 |
| E02 | 잘못된 체인·계정·거절 | 오류 안내, 잘못된 거래 제출 방지 |
| E03 | 확정된 공개 테스트넷 거래 | Explorer에서 5개 권리 확인 가능한 근거 제공 |
| D01 | 운영 스모크·HTTPS | 공개 HTTPS, DB/로컬 RPC 외부 노출 없음 |
| D02 | 서비스 재시작 및 이전 이미지 롤백 | DB 유지, Monitor 재처리, 코드 버전 복원 |

모든 검증은 로컬 모의 계정과 Sepolia 테스트 자산에서만 수행. 단위/통합/E2E 테스트 결과와 Sepolia tx 링크를 별도로 기록. 공개 시점에 실패 사례를 숨기지 않고 제한 사항 기재. 권장 성능 목표는 정상 RPC 환경에서 요청 이벤트가 포함된 뒤 30초 이내 포털 반영, Monitor 재시작 후 누락 이벤트 복구 60초 이내(작은 실증 구간), 고유 이벤트 중복 인덱싱 0건. 실제 측정값을 함께 공개. 이 목표가 체인 최종성이나 서비스 보안 보장을 의미하지는 않는다.

**검증 실행 상태(2026-12-22)**: C01–C11·M01–M04·E01–E03·D01 검증 완료, D02는 부분(재시작 복구 확인, 이미지 롤백은 Coolify UI 기능 — 첫 실제 롤백 시 검증). M04는 2026-12-22 공개 데모 대상 실측 완료(사용자 PC 외부 Monitor + 감사 CLI, backend·portal 중지 상태에서 조회·거부·실행). 전 단계 결과 표·성능 실측·제한 사항은 docs/P8-VERIFICATION.md.

## 10. 온라인 배포·운영

### 10.1 인프라

- 기존 sas-security.site는 소개용으로 유지. 신규 demo.sas-security.site에 PoC를 독립 배포.
- **공개 데모 체인: 스택 내 Hardhat 노드(chainId 31337, 인메모리) — D-074 변경.** 운영 데모는 로컬 개발과 동일한 compose 스택을 올리며, 인터랙티브 데모 지갑(31337 전용, D-048)이 그대로 동작한다. 테스트넷 자금·외부 RPC가 필요 없다. 인메모리 상태는 재시작 시 소실되므로 기동 시 컨트랙트를 자동 재배포하고 입금 재시드한다 — 서버 재시작하면 데모 데이터가 전부 사라지며, 이 한계를 공개 자료에 명시한다.
- **실행 결과(2026-12-22, D-075)**: AWS Lightsail Sydney(ap-southeast-2) 2GB(1 vCPU) $12/월, 고정 IPv4 13.237.186.125 — 4GB 플랜은 신계정에서 차단되어 2GB로 시작. 스택 5서비스 + Coolify 포함 RAM 실측 ~1.9GB로 2GB에서 빠듯하게 동작(감시 필요). Coolify v4.7.13이 리버스 프록시·TLS·프로세스 관리를 담당하며, 대시보드는 방화벽 미개방 + SSH 터널 경유로만 접근한다.
- 이미지 빌드는 GitHub Actions에서 수행, 서비스 서버에는 검증된 이미지 pull(GHCR 공개 패키지 2종: app·portal). PoC에는 Kubernetes 불필요.
- DNS는 Gabia A 레코드(demo → 고정 IP) + Coolify 내장 Let's Encrypt TLS(Cloudflare 미사용 — 가설 변경). HTTP→HTTPS 리디렉션. 운영 서버는 443/80만 서비스 공개, SSH(22)만 관리자 접근. DB(5432)/RPC(8545)/Coolify 패널(8000) 비공개 — 외부 비노출 실측 확인.
- 운영 시작 시 포털과 API는 같은 HTTPS origin 사용. CORS·CSP 등 보안 헤더, rate limit 적용.
- 운영은 Sepolia 등 외부 RPC에 의존하지 않는다(체인이 스택 내부 — D-074). 포털 브라우저는 리버스 프록시로 중계되는 동일 origin 경로(예: /rpc, `VITE_RPC_URL`)로 RPC에 접속하고, 원시 8545/5432 포트는 외부에 노출하지 않는다(D01 의도 유지). 독립 Monitor(M04, P8)는 독립성 검증용으로 다른 RPC/Sepolia를 계속 사용한다.
- 별도 감시 서버는 실제 독립성 검증 시점에 추가. 월 $7 추가는 가정치. 기업 운영용 SLA 및 비용은 별도 평가.

### 10.2 배포 과정

1. Pull Request → contract/API/Portal test → lint/type check → 이미지 빌드 → GHCR 태그/digest 기록. (실행: ci.yml «smoke»+«images» 잡, main push 시 app·portal 이미지 GHCR push 완료.)
2. 운영 스택(Hardhat 노드)의 컨트랙트는 기동 시 자동 배포(Ignition/스크립트)되고 입금을 재시드한다 — 인메모리 상태는 재시작마다 소실되므로 이 절차는 멱등이어야 한다(D-074). Sepolia 컨트랙트 배포(P6 완료)는 온체인 실증 근거(E03)로만 유지하며 운영 런타임 경로에는 포함하지 않는다.
3. **배포 트리거는 수동(D-076)**: main push로 GHCR 이미지가 갱신되면 Coolify UI «Deploy» 클릭 — 서버는 compose.prod.yaml «Managed by Coolify»로 pull/up. Coolify 웹훅 자동화는 웹훅 URL의 8000 포트 HTTP 평문 문제가 방화벽 정책(22/80/443)과 충돌해 보류.
4. DB 자격증명·런타임 비밀은 Coolify 환경변수 패널에 보관(리포 미커밋). 마이그레이션은 monitor 기동 시 idempotent 적용.
5. 실패 시 Coolify UI에서 이전 배포로 롤백. 비가역 DB 마이그레이션은 별도 백업 복구 계획. 스마트 컨트랙트 자체는 앱 롤백과 다른 생명주기를 가지므로 새 버전 배포/테스트 Vault 이전 정책 필요.
6. 모니터링 — disk/RAM(2GB 인스턴스는 특히), RPC 오류율, index lag, 최신 이벤트 시간, 알림 outbox 실패, API 상태.
7. 정기 백업 및 복구 시험. DB 상태는 인덱스를 재구축할 수 있으나 알림 설정·오프체인 데이터는 별도 복구 필요. Coolify 설치 파일(/data/coolify/source/.env)의 오프서버 백업도 포함.

```bash
# 배포 후 스모크 (로컬 PowerShell 또는 서버)
curl.exe -fsS https://demo.sas-security.site/health/ready
curl.exe -fsS https://demo.sas-security.site/api/v1/monitor/status
# /rpc 는 JSON 본문 POST (eth_chainId → 0x7a69 기대)
```

서버 과금 및 DNS 변경, 공개 저장소 전환, 메인넷 관련 작업은 사용자가 명시적으로 승인한 범위에서만 수행한다. 자동화에는 장기 개인키를 노출하지 않는다.

## 11. 공개 실증 자료와 사업화 연결

### 필수 제출 패키지

- 공개 URL(https://demo.sas-security.site — 2026-12-22 가동) + GitHub 저장소(라이선스 검토 후) + 커밋 SHA. 데모 URL은 스택 내 Hardhat(인메모리) 체인에서 동작하며 재시작하면 상태가 초기화됨을 명시(D-074).
- Sepolia 배포 주소, 검증 가능한 Solidity 소스, 테스트 명령, 배포 블록, 테스트 tx 링크.
- 정상 요청·감사 확인·거부·실행 상태 검증 및 원본 로그 복원 영상(2~3분).
- 독립 Monitor의 재설치·재생 방법 및 API 장애 시 지갑 직접 호출 방법.
- 테스트 결과표, 보안 가정, 미검증 영역, 다음 단계 계획.
- 기존 소개 영상 https://youtu.be/vEcctg2xt6M 와 기술 페이지 https://sas-security.site/record-seal/ 연결.

공개 프로토콜·참조 구현과 상용 Monitor/SDK/관리형 서비스의 구분, 특허와 오픈소스 라이선스의 관계는 공개 전 사용자 결정 사항. 기존 Timelock/Delay 방식과 차별화를 설명할 때는 공개 기록의 공통 검증 스키마, 독립 Monitor, 감사 권한 분리를 실제 재현 결과로 비교한다. 독점적인 기능이나 특허 적법성에 관한 단정은 하지 않는다.

## 12. OpenCode 작업 방식

1. AGENTS.md 및 이 문서를 읽고 TASKS.md를 P1~P8 작업으로 작성.
2. 한 작업마다 예상 변경 파일/인수 기준을 확인한 뒤 구현.
3. 관련 테스트 및 전체 스모크를 실행. 실패하면 원인·재현 절차와 수정 정리.
4. PROGRESS.md에 실제 명령·통과/실패·남은 위험·다음 작업 기록. DECISIONS.md는 설계 변경 시 갱신.
5. 작업 완료 후 작은 커밋으로 구분. 공개 배포나 자산 이동 기준은 위 운영 절차 준수.
6. 컨텍스트 초기화 후에도 문서와 최신 테스트 로그에서 재개. 전임 대화만으로 완료 상태를 추정하지 않음.

### 즉시 착수 프롬프트

> AGENTS.md와 Record-Seal-Ethereum-PoC-PLAN.md를 읽어. Phase P1만 구현해. Windows 11 + Docker Desktop 환경이며 WSL을 쓰지 않아. Hardhat 3 + TypeScript + viem, Node 24 LTS 기반 Linux 컨테이너로 로컬 RPC와 샘플 컨트랙트 테스트를 구성해. Compose 공통/개발 설정, 잠금 파일, .env.example, README와 TASKS/PROGRESS/DECISIONS 문서를 작성해. 빌드 및 테스트를 실제 실행하고 성공/실패를 기록해. 아직 Record Seal 컨트랙트 구현이나 Sepolia 배포, 온라인 서버 생성은 하지 마.

## 13. 참조 문서

- Ethereum 테스트넷 및 네트워크 — https://ethereum.org/developers/docs/networks/
- Ethereum JSON-RPC — https://ethereum.org/developers/docs/apis/json-rpc/
- Hardhat 3 — https://hardhat.org/docs/getting-started
- Hardhat viem 테스트 — https://hardhat.org/docs/guides/testing/using-viem
- OpenZeppelin Contracts — https://docs.openzeppelin.com/contracts/5.x/
- Docker Desktop Windows — https://docs.docker.com/desktop/setup/install/windows-install/
- Docker Compose 운영 — https://docs.docker.com/compose/how-tos/production/
- Docker Compose 비밀 관리 — https://docs.docker.com/compose/how-tos/use-secrets/
- AWS Lightsail 가격 — https://aws.amazon.com/lightsail/pricing/

이 문서는 개발 명세 및 추진 계획이다. 아직 실제 소스 개발, 컨트랙트 보안 감사, 클라우드 구축, 테스트넷 배포를 수행한 결과 보고서가 아니다.
