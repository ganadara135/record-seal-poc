# P7 운영 배포 계획 — AWS Lightsail (시나리오 B 확정)

작성일: 2026-12-21 · 수정: 2026-12-22 · 상태: **실행 완료** (9번 실행 결과 참조) · 근거: Record-Seal-Ethereum-PoC-PLAN.md §10, TASKS.md P7

## 1. 확정 사항과 계정 현재 상태

| 항목 | 상태 |
|---|---|
| 시나리오 | **B 실행** — 신계정에서 4GB 플랜이 차단되어 **2GB (1 vCPU / 40GB SSD / 2TB 트래픽), $12/월**로 생성 |
| AWS 계정 | `849627329135` (kcod Kyung), Free plan, 크레딧으로 전액 충당 |
| 크레딧 | **$200.00** 확인 (Free Tier $100 + Explore AWS 활동 $100), 만료 2027-12-21 |
| Free plan 잔여 | ~2027-06-22 — 크레딧 소진 또는 기간 종료 시 계정 종료, **그 전까지는 청구 구조가 없음** |
| Budget 알람 | `record-seal-demo` $30/월 알림 — 수신 메일을 **kcod@kakao.com으로 변경** (2026-12-22, 사용자 요청). 2026-09-30 이후 추가 수신자는 메일 인증 필요 |
| Explore AWS 활동 | 5/7 완료 (+$100 전액 지급 확인). 나머지 2개(Amplify, RDS)는 불필요 — Lightsail 배포와 무관하고 $0 보상 |
| 리전 | **Sydney (ap-southeast-2)** — 계정 리전 제한(Sydney 전용)을 그대로 사용 (§7 결정 ①) |
| 배포 트리거 | **수동 배포로 전환** (2026-12-22, 사용자 결정) — 원래 A안(Coolify 웹훅)은 웹훅 URL이 8000 포트 HTTP 평문만 제공해 22/80/443 방화벽 정책과 충돌 (D-076, §4.2) |

## 2. 비용 계획 (시나리오 B — 실행 값 반영)

| 항목 | 단가 | 6개월 |
|---|---|---|
| Lightsail 2GB 인스턴스 (고정 IPv4 포함) | $12/월 | $72 |
| 스냅샷·여유분 | — | ~$10 |
| **합계** | | **~$82 / 예산 $160** ✅ |

- 원래 계획은 4GB $24/월(6개월 ~$154)이었으나 신계정에서 4GB 플랜이 차단되어 2GB $12/월로 실행 — 예산 여유 확대.
- Budget 알람 $30/월은 인스턴스 요금의 2배 이상이라 이상 사용 시 이중 방어선 역할을 유지.
- 6개월 후(약 2027-06): Free plan 종료. 시점 도달 전 유료 전환($12/월) 또는 이전 결정 필요 — 데모 수명주기로 문서화.

## 3. 아키텍처

```
GitHub (record-seal-poc, 공개)
 ├─ GitHub Actions CI (기존 ci.yml) — 테스트·lint·빌드        $0 (공개 저장소 무제한)
 ├─ [신규] docker/build-push-action → GHCR push               $0 (공개 패키지 무료)
 │         태그: git sha + latest
 └─ 배포 트리거 (§4.2 — D-076: 수동 배포, 웹훅 자동화 보류)
        │
        ▼
Lightsail 인스턴스 (Sydney, §7)  ← Ubuntu LTS + Docker
 ├─ Coolify (자기호스팅, $0, nightly 자동 업데이트 off)
 │   ├─ compose.prod.yaml (단일 병합 파일, GHCR 이미지, healthcheck, ports: 없음)
 │   │   ├─ hardhat  — chainId 31337 인메모리 노드 (D-074)
 │   │   │            기동 시 컨트랙트 자동 배포 + 입금 재시드 (멱등)
 │   │   ├─ postgres · monitor · backend · portal
 │   └─ 내장 프록시: demo.sas-security.site → portal
 │                    /rpc → hardhat:8545 (동일 origin, D-074)
 │                    Let's Encrypt TLS 자동 발급·갱신
 └─ Lightsail 방화벽: 22(SSH)·80·443만 개방 — 8545/5432 비노출 (D01)
        ▲
Gabia DNS (기존 도메인 업체): A 레코드 demo → Lightsail 고정 IP — TLS는 Coolify의 Let's Encrypt로 해결, Cloudflare 불필요
```

- RAM 예산: 스택 5서비스 실측 ~550MB + Coolify ~420MB + OS — 2GB 실측 사용 ~1.9GB (실행 결과 §9.1). 4GB였다면 여유 3배, 2GB에서는 빠듯하나 스왑 없이 정상 동작.
- 인메모리 체인 특성: **서버 재시작 시 데모 데이터 전부 소실** → 공개 자료에 명시 (D-074, PLAN §11).
- Sepolia는 P6/E03 실증 근거로만 유지, 운영 런타임 미포함.

## 4. GitHub 연동

### 4.1 이미지 파이프라인 (확정)

1. 기존 `ci.yml`에 잡 추가: `docker/build-push-action`으로 portal·backend·monitor 이미지 빌드 → **GHCR** push (tag: `sha-<short>` + `latest`).
2. compose.prod.yaml의 이미지 태그는 배포 시점 digest/sha로 고정 — 롤백(D02)은 이전 태그 pull로 복원.
3. 시크릿: `GITHUB_TOKEN`만 사용(공개 저장소 packages:write). 리포에 어떤 비밀도 커밋하지 않음 (기존 정책).

### 4.2 배포 트리거 — **수동 배포로 전환 (D-076)**

| 안 | 방식 | 결과 |
|---|---|---|
| A (원래 확정안, **보류**) | Coolify 웹훅: main push → Coolify가 GHCR에서 pull → `up -d` | **차단**: Coolify 웹훅 URL은 `http://<고정IP>:8000/api/v1/deploy?uuid=...` 형식으로 8000 포트 HTTP 평문만 제공. 방화벽을 22/80/443으로 유지하려면 8000을 열 수 없고, 열면 Coolify 대시보드까지 평문 노출됨. GitHub Actions는 IP가 유동적이라 API access «Allowed IPs» 화이트리스트도 불가. 2026-12-22 사용자 결정으로 자동화 보류 |
| **수동 (실행)** | main push → Actions가 GHCR 이미지 갱신 → Coolify UI «Deploy» 클릭 | 서버는 `latest` 태그 이미지를 pull하므로 Actions push 이후 수동 Deploy만으로 새 버전 반영. 데모 주기의 변경 빈도가 낮아 감수 가능 |
| B (미선택) | Actions SSH 잡: `docker compose pull && up -d` | SSH 개인키를 GitHub Secrets에 보관해야 하고 Coolify 관리 상태와 어긋남 — 미선택 유지 |

참고: 웹훅 경유 자동화가 필요해지면 ① Coolify 전용 HTTPS 도메인 + 리버스 프록시, ② CI의 SSH 배포 중 하나를 재논의한다.

### 4.3 시크릿 관리

DB 비밀번호 등 런타임 비밀은 리포가 아닌 **Coolify 환경변수 패널**에 보관. `.env`는 서버에 생성, Git 제외 (기존 정책 유지).

## 5. 실행 순서

1. Lightsail 4GB 인스턴스 생성 (Sydney) + 고정 IP + 방화벽(22/80/443) + Budget 알람 메일 인증 확인.
2. Gabia DNS에 A 레코드 `demo` → 고정 IP 등록 (기존 sas-security.site 레코드는 유지). TLS는 Coolify가 Let's Encrypt로 자동 발급 — Cloudflare 불필요.
3. Coolify 설치 (자동 업데이트 off, 대시보드 접근 보호 — Lightsail 방화벽에서 대시보드 포트 미개방 + SSH 터널 경유, 또는 별도 접근 제한). **이 시점에 D-075로 Coolify 채택 기록.**
4. `compose.prod.yaml` 작성 — 단일 병합, 이미지 기반, healthcheck 유지, `ports:` 제거, non-root·읽기전용 fs (TASKS P7 항목).
5. hardhat 서비스 기동 배포·재시드 스크립트 (멱등) 구현 — 자동 배포(Ignition/스크립트) + 시드.
6. ci.yml에 GHCR 빌드 잡 추가 + 배포 트리거(A안: Coolify 웹훅) 구성.
7. D01 스모크: 공개 HTTPS, 8545/5432 외부 비노출 확인. D02: 재시작·이미지 롤백, 체인 재시작 시 자동 재배포 동작 문서화.
8. 문서화: DECISIONS D-075(Coolify·Lightsail 확정), PLAN §10.1/§10.2 갱신, TASKS P7 체크, PROGRESS 기록.

## 6. 안전장치 (과금 사고 차단)

- **구조적 안전**: Free plan — «크레딧 소진 또는 무료 기간 종료까지 과금 없음». 유료 전환을 누르기 전까지 청구 발생 불가.
- Budget 알람 $30/월 (생성 완료) — 크레딧 이상 사용 시 이메일 경고.
- 인스턴스 삭제는 일할 정산(시간당) — 실험 후 삭제 시 비용 감소.
- 서버 과금·공개 배포·DNS 변경은 사용자 승인 범위에서만 (PLAN §10.2 말미 준수).

## 7. 결정 사항 (2026-12-21 사용자 확정)

| # | 결정 | 결과 | 비고 |
|---|---|---|---|
| 1 | **리전** | **② Sydney (ap-southeast-2) 확정** | 계정 리전 제한 그대로 사용 — 고급 기능 활성화 불필요, 즉석 생성 가능. 서울 대비 왕복 ~180ms는 데모 체감에 무해. 가격은 양 리전 동일 $24 |
| 2 | 배포 트리거 | ~~A: Coolify 웹훅~~ → **수동 배포로 전환 (D-076, 2026-12-22)** | 웹훅 URL의 8000 포트 HTTP 평문 문제가 방화벽 정책과 충돌 — §4.2 참조 |
| 3 | Coolify 채택 | 승인 전제 — 인스턴스 생성 후 설치 시점에 **D-075로 기록** | DNS는 Gabia 유지(Cloudflare 미사용) — 대시보드 보호는 방화벽 미개방 + SSH 터널 등 별도 수단 (실행 순서 3번) |

## 8. 위험과 제한 사항

- Coolify 리스크: compose 롤링 업데이트 부재, 글로벌 .env 오버라이드(#7655), 단일 유지보더 — §3의 단일 파일·healthcheck·자동업데이트 off로 완화 (D-074 시점 조사 결론 유지).
- Free plan 6개월 한계: 2027-06-22 이전에 유료 전환($12/월) 또는 마이그레이션 결정 필요.
- 인메모리 체인: 재시작 = 데이터 소실. 공개 데모의 구조적 한계이며 재시작 복구 절차(자동 재배포·재시드)로 완화.
- PoC 결과를 «모든 암호분석 위협을 해결한 완성 보안 제품»으로 주장하지 않음 (PLAN §11·AGENTS.md).

## 9. 실행 결과 (2026-12-22)

### 9.1 인프라 실측

| 항목 | 실측 값 |
|---|---|
| 인스턴스 | Lightsail 2GB ($12/월) — 신계정에서 4GB 플랜 구매 차단되어 폴백 ( Sydney ap-southeast-2) |
| 고정 IP | `13.237.186.125` |
| 방화벽 | 22(SSH)·80(HTTP)·443(HTTPS)만 개방 — 외부에서 8545·5432·8000 비노출 확인 (Test-NetConnection 전부 실패) |
| OS·런타임 | Ubuntu 24.04, Docker 29.10.2, Compose v5.8.1 |
| RAM 사용 | Coolify 스택 5컨테이너 + OS ≈ 1.6GB / 프로덕션 5서비스 기동 후 1.9GB — 2GB에선 빠듯하나 정상 동작 (스왑 없음에도 OOM 미발생, 모니터링 필요) |
| DNS | Gabia A 레코드 `demo` → 고정 IP, 전파 확인. TLS는 Coolify Let's Encrypt 자동 발급 |
| Coolify | v4.7.13 설치 (coolify·coolify-db·coolify-redis·coolify-proxy·coolify-sentinel 5컨테이너 healthy), nightly 자동 업데이트 Disabled 확인 |
| 대시보드 접근 | 방화벽 미개방 + SSH 터널(`localhost:8000`) 경유만 허용 — 실행 순서 3번의 보호 수단 이행 |

### 9.2 애플리케이션 배포

- Coolify 프로젝트 `record-seal-demo` / 프로덕션 환경 / Public Git `ganadara135/record-seal-poc` (main) / 배포 파일 `compose.prod.yaml`.
- 이미지 2종 분리: `record-seal-poc-app` (hardhat·monitor·backend 공용) + `record-seal-poc-portal` — 모두 GHCR 공개 pull 확인 (익명 manifest 200).
- 라우팅 (Coolify Domains, 경로 기반, 전부 HTTPS, HTTP→HTTPS 리다이렉트, «Keep paths as-is»):
  - `https://demo.sas-security.site/` → portal:5173
  - `/api`·`/health` → backend:3000 (백엔드가 `/api/v1/...`, `/health/ready` 전체 경로를 기대하므로 경로 보존 필수)
  - `/rpc` → hardhat:8545 (동일 origin 프록시, D-074)
- DB 자격증명은 Coolify 환경변수 패널에만 보관 (POSTGRES_USER=rsdemo, 랜덤 24자 비밀번호, POSTGRES_DB=record_seal) — 리포·채팅 로그 미기록.
- 배포 이력: 첫 시도 실패(`${POSTGRES_USER:?}` 플레이스홀더가 build 단계 인터폴레이션에서 오류 — build-time env에 런타임 환경변수가 없어 발생) → Coolify «Developer view»에서 환경변수 저장 후 재배포 성공.
- 검증 완료 (2026-12-22):
  - 5개 프로덕션 컨테이너 전부 healthy/running.
  - boot-prod 멱등성: hardhat 컨테이너 `docker restart` → SIGTERM 정리 → 재기동 → Ignition 재배포(registry `0x5FbD…0aa3`, vault `0xe7f1…512`) → 매니페스트 생성 → 입금 시드 완료.
  - `https://demo.sas-security.site/` 200 (포털 로드, chain 31337 표시, 데모 지갑 잔고 표시).
  - `/health/ready` → `{"status":"ready"}` (migration 001 적용, RPC blockNumber 정상).
  - `/rpc` eth_chainId → `0x7a69` (31337).
  - `/api/v1/monitor/status` → checkpoint lag 0, outbox delivered 1 (체인 이벤트 인덱싱 확인).

### 9.3 변경된 결정

- **D-075**: Coolify v4.7.13 채택 (Lightsail + Sydney + 경로 기반 라우팅 + Keep paths as-is).
- **D-076**: 배포 트리거 수동 전환 — 웹훅 자동화 보류 (§4.2). ci.yml에서 deploy 잡 제거.

## 재현·참조 명령

```bash
# 현재 compose 검증 (로컬, 컨테이너 내)
docker compose -f compose.yaml -f compose.dev.yaml config

# 배포 후 스모크 (서버에서)
docker compose -f compose.prod.yaml ps
curl -fsS https://demo.sas-security.site/api/health   # 경로 구현 시 확인
```
