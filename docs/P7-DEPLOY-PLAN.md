# P7 운영 배포 계획 — AWS Lightsail (시나리오 B 확정)

작성일: 2026-12-21 · 상태: 결정 확정, 실행 대기 · 근거: Record-Seal-Ethereum-PoC-PLAN.md §10, TASKS.md P7

## 1. 확정 사항과 계정 현재 상태

| 항목 | 상태 |
|---|---|
| 시나리오 | **B 확정** — Lightsail 4GB (2 vCPU / 80GB SSD / 4TB 트래픽), $24/월 |
| AWS 계정 | `849627329135` (kcod Kyung), Free plan, 크레딧으로 전액 충당 |
| 크레딧 | **$200.00** 확인 (Free Tier $100 + Explore AWS 활동 $100), 만료 2027-12-21, 사용 $0 |
| Free plan 잔여 | 183일 (~2027-06-22) — 크레딧 소진 또는 기간 종료 시 계정 종료, **그 전까지는 청구 구조가 없음** |
| Budget 알람 | `record-seal-demo` $30/월 알림 생성 완료 (ACTUAL, ganadara135@a-raise.net). **수신 메일 인증 필요** (2026-09-30 이후 추가된 수신자는 인증 전 알림 미수신) |
| Explore AWS 활동 | 5/7 완료 (+$100 전액 지급 확인). 나머지 2개(Amplify, RDS)는 불필요 — Lightsail 배포와 무관하고 $0 보상 |
| 리전 | **Sydney (ap-southeast-2) 확정** — 계정 리전 제한(Sydney 전용)을 그대로 사용. 고급 기능 활성화 없이 즉시 생성 가능 (§7 결정 ①) |
| 배포 트리거 | **A 확정** — Coolify 웹훅 (main push → GHCR pull → `up -d`) (§4.2, §7 결정 ②) |

## 2. 비용 계획 (시나리오 B)

| 항목 | 단가 | 6개월 |
|---|---|---|
| Lightsail 4GB 인스턴스 (고정 IPv4 포함) | $24/월 | $144 |
| 스냅샷·여유분 | — | ~$10 |
| **합계** | | **~$154 / 예산 $160 (크레딧 $100의 160%)** ✅ |

- 크레딧 잔여 $200 중 $144 사용 → 여유 $56. 예산 상한 $160 이내.
- Budget 알람 $30/월은 인스턴스 $24 + 스냅샷 여유를 반영한 이중 방어선.
- 6개월 후(약 2027-06): Free plan 종료. 시점 도달 전 유료 전환($24/월) 또는 이전 결정 필요 — 데모 수명주기로 문서화.

## 3. 아키텍처

```
GitHub (record-seal-poc, 공개)
 ├─ GitHub Actions CI (기존 ci.yml) — 테스트·lint·빌드        $0 (공개 저장소 무제한)
 ├─ [신규] docker/build-push-action → GHCR push               $0 (공개 패키지 무료)
 │         태그: git sha + latest
 └─ 배포 트리거 (§4.2 — A 확정: Coolify 웹훅)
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

- RAM 예산: 스택 5서비스 실측 ~550MB + Coolify ~420MB + OS ≈ 1.2GB / 4GB — 여유 3배.
- 인메모리 체인 특성: **서버 재시작 시 데모 데이터 전부 소실** → 공개 자료에 명시 (D-074, PLAN §11).
- Sepolia는 P6/E03 실증 근거로만 유지, 운영 런타임 미포함.

## 4. GitHub 연동

### 4.1 이미지 파이프라인 (확정)

1. 기존 `ci.yml`에 잡 추가: `docker/build-push-action`으로 portal·backend·monitor 이미지 빌드 → **GHCR** push (tag: `sha-<short>` + `latest`).
2. compose.prod.yaml의 이미지 태그는 배포 시점 digest/sha로 고정 — 롤백(D02)은 이전 태그 pull로 복원.
3. 시크릿: `GITHUB_TOKEN`만 사용(공개 저장소 packages:write). 리포에 어떤 비밀도 커밋하지 않음 (기존 정책).

### 4.2 배포 트리거 — **A 확정 (Coolify 웹훅)**

| 안 | 방식 | 장단점 |
|---|---|---|
| **A (확정)** | Coolify 웹훅: main push → Coolify가 GHCR에서 pull → `up -d` | 서버 빌드 불필요(RAM 여유), UI에서 롤백·로그 확인. 대신 GitHub에 웹훅 URL 1개 등록 |
| B (미선택) | Actions SSH 잡 (`appleboy/ssh-action`): `docker compose pull && up -d` | 파이프라인이 Actions에 일원화. 대신 SSH 개인키를 GitHub Secrets에 보관, 서버 측 UI 없음 |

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
| 2 | 배포 트리거 | **A: Coolify 웹훅 확정** | main push → Coolify가 GHCR에서 pull → `up -d`. GitHub에 웹훅 URL 1개 등록, 서버는 빌드 안 함 |
| 3 | Coolify 채택 | 승인 전제 — 인스턴스 생성 후 설치 시점에 **D-075로 기록** | DNS는 Gabia 유지(Cloudflare 미사용) — 대시보드 보호는 방화벽 미개방 + SSH 터널 등 별도 수단 (실행 순서 3번) |

## 8. 위험과 제한 사항

- Coolify 리스크: compose 롤링 업데이트 부재, 글로벌 .env 오버라이드(#7655), 단일 유지보더 — §3의 단일 파일·healthcheck·자동업데이트 off로 완화 (D-074 시점 조사 결론 유지).
- Free plan 6개월 한계: 2027-06-22 이전에 유료 전환($24/월) 또는 마이그레이션 결정 필요.
- 인메모리 체인: 재시작 = 데이터 소실. 공개 데모의 구조적 한계이며 재시작 복구 절차(자동 재배포·재시드)로 완화.
- PoC 결과를 «모든 암호분석 위협을 해결한 완성 보안 제품»으로 주장하지 않음 (PLAN §11·AGENTS.md).

## 재현·참조 명령

```bash
# 현재 compose 검증 (로컬, 컨테이너 내)
docker compose -f compose.yaml -f compose.dev.yaml config

# 배포 후 스모크 (서버에서)
docker compose -f compose.prod.yaml ps
curl -fsS https://demo.sas-security.site/api/health   # 경로 구현 시 확인
```
