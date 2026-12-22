# P8 검증 보고서 — 독립성 실증(M04)·성능 실측·결과 표

작성: 2026-12-22 · 근거: Record-Seal-Ethereum-PoC-PLAN.md §9, docs/TASKS.md P8

## 1. M04 — API/웹 중단 시 독립 Monitor·CLI 조회·거부 (2026-12-22 실측)

### 1.1 구성

| 구성 요소 | 위치 | 설명 |
|---|---|---|
| 공개 데모 스택 | Lightsail Sydney (Coolify) | hardhat(31337)·postgres·monitor·backend·portal — https://demo.sas-security.site |
| 외부 Monitor | 사용자 PC Docker (`m04-audit` 스택) | 운영 스택 완전히 분리 — 자체 postgres + monitor, RPC는 공개 `/rpc`(동일 origin 프록시)로만 접속 |
| 감사 CLI | 외부 Monitor 스택의 `cli` 서비스 | `monitor/scripts/demo-scenario.ts` — 기존 배포(매니페스트 주소) 대상, 데모 계정 서명으로 체인 직접 트랜잭션 |

- 외부 Monitor는 `RS_RPC_URL=https://demo.sas-security.site/rpc`, `RS_CONFIRMATIONS=0`(인메모리 체인 — tx가 있을 때만 채굴), poll 2초.
- 매니페스트는 결정론적 배포 주소 1건(registry `0x5FbD…0aa3`, vault `0xe7f1…512`) — 온체인 상태가 진실이며 파일은 참조 인덱스일 뿐.
- 하니스 파일은 저장소 밖 임시 디렉터리에서 실행했다 (`compose.m04.yaml`, `prod-demo-manifest.json`, `m04-execute.mjs`). 재현 절차는 §1.4 참조.

### 1.2 절차와 결과

| 단계 | 동작 | 결과 |
|---|---|---|
| 1 | 운영 스택에서 backend·portal 컨테이너 중지 (`docker stop`) | `/`·`/api`·`/health` → **503**, `/rpc` → 정상(eth_blockNumber 응답) |
| 2 | 외부 CLI: A 요청→ACK, B 요청→거부, C 요청→ACK (공개 `/rpc` 경유, API 없이) | A `0x5238…0cd4`, B `0x3270…fa0d`, C `0xf6d0…8ded` 생성·서명 완료 |
| 3 | 외부 CLI(보조): 더미 tx로 체인 시계 진행 후 C execute, B execute 시도 | **C 실행 성공**(블록 13, VaultTransferExecuted 1건) — **B 실행 revert**(거부된 요청, 최종 상태 Vetoed=2 유지) |
| 4 | 외부 Monitor 인덱싱 확인 (운영 중단 구간 포함) | 전 이벤트 자체 DB 적재: VaultBound 1 + RequestCreated 3 + RequestAcknowledged 2 + RequestVetoed 1 + RequestConsumed 1 + VaultTransferExecuted 1 — outbox delivered, failed 0 |
| 5 | projection↔온체인 대조 (`verify-requests.ts`, 외부 Monitor) | **3건 전수 PASS** (status·금액·수취인·actionHash·verifyActionHash 일치) |
| 6 | 운영 backend·portal 재기동 (`docker start`) | `/` 200, `/health/ready` ready, 운영 Monitor catch-up(block 13, lag 0, outbox delivered 10 / failed 0) |

### 1.3 M04 결론

- **웹·API가 전부 중단된 상태에서도** 감사 지갑 서명 CLI로 온체인 조회·거부·실행이 가능했다 — 거부권은 서비스 가동 여부에 의존하지 않는다.
- 외부 Monitor는 서비스 스택과 무관하게 (별도 PC·별도 DB·공개 `/rpc`만으로) 체인 기록을 독립 인덱싱했고, 중단 중 발생한 이벤트를 누락 없이 수집했다.
- 거부된 요청(B)은 사후 실행이 영구 불가함을 API 중단 상태서 재확인했다.

### 1.4 재현 명령

```powershell
# 외부 Monitor 스택 (저장소 밖, 임시 디렉터리 — compose.m04.yaml + prod-demo-manifest.json 필요)
docker compose -f compose.m04.yaml up -d                                  # postgres + monitor
docker compose -f compose.m04.yaml run --rm cli node scripts/demo-scenario.ts /manifests/prod-demo.json
docker compose -f compose.m04.yaml run --rm cli node m04-execute.mjs      # 체인 시계 진행 + C 실행 + B 거부 확인
docker compose -f compose.m04.yaml exec monitor node scripts/verify-requests.ts
```

### 1.5 진행 중 발견·기록된 사실

- **체인 시계는 채굴 연동**: Hardhat 인메모리 노드는 블록 ts를 단조 증가로 진행시켜 wall-clock sleep만으로는 검토시간(120s)이 채굴된 체인 시간에 반영되지 않는다. 데모 하니스(`demo-scenario.ts`)의 C 경로는 이 특성 때문에 `NotExecutable(ReviewPending)`로 실패할 수 있다 — 더미 tx로 체인 시계를 진행시키는 보조 스크립트(`m04-execute.mjs`)로 완료했다. 이는 결함이 아니라 인메모리 체인의 구조적 특성(D-074)이며 공개 자료의 제한 사항에 포함한다.
- 데모 지갑의 검토시간 대기는 «체인 시간» 기준이므로, 데모 중 120초 검토시간은 채굴 활동이 없을 때 wall-clock보다 길게 체감될 수 있다.

## 2. 성능 실측 (2026-12-22, M04 동시 관찰)

| 지표 | 목표 (PLAN §9) | 실측 | 비고 |
|---|---|---|---|
| 이벤트 → Monitor 인덱싱 반영 | 30초 이내 | **~2–8초** (poll 2초 간격, 블록 채굴 시점 vs runOnce 스캔 로그 대조) | 외부 Monitor·운영 Monitor 동일 코드 |
| Monitor 재시작 후 누락 복구 | 60초 이내 (작은 실증 구간) | 확인됨 — 체크포인트+overlap 재스캔 (P4 M01, P7 D02 기록) | boot-prod 멱등 재배포 포함 |
| 고유 이벤트 중복 인덱싱 | 0건 | 0건 — 전 이벤트 1회씩만 적재 (notification_id 기준) | M04 전 이벤트 outbox delivered/failed = 9/0 (외부), 10/0 (운영) |
| 포털 반영 지연 | 30초 이내 | Monitor 적재(≤8초) + backend가 동일 DB를 즉시 읽음 — E2E 동기화 검증은 P5 E01 기록 참조 | 포털은 API projection을 표시 |

수치 성격: 단일 데모 서버·단일 관찰자 조건 측정값이다. 체인 최종성이나 서비스 보안 보장을 의미하지 않는다 (PLAN §9).

## 3. 인수 기준 결과 표 (전 단계 요약)

| ID | 검증 | 상태 | 근거 |
|---|---|---|---|
| C01–C11 | 컨트랙트 불변 조건·경계 | ✅ | P2/P3 컨트랙트 테스트 (PROGRESS «P3» 절, `npm test`) |
| M01 | Monitor 재시작·RPC 장애 catch-up | ✅ | P4 (PROGRESS «P4-b» 절) |
| M02 | 블록 재구성·이벤트 중복 | ✅ | P4 (canonical 재구성 테스트) |
| M03 | 로컬 기록 삭제 후 재인덱싱 | ✅ | P4 (테스트 DB에서만 수행) |
| M04 | API/웹 중단 — 외부 Monitor·CLI 조회·거부 | ✅ | **본 문서 §1 (2026-12-22 실측)** |
| E01 | 포털 정상·거부 E2E | ✅ | P5 (portal/e2e/e01) |
| E02 | 잘못된 체인·계정·거절 가드 | ✅ | P5 (portal/e2e/e02) |
| E03 | Sepolia 온체인 실증 | ✅ | P6 (배포 주소·tx·Explorer 확인, PROGRESS «P6» 절) |
| D01 | 운영 HTTPS·포트 비노출 | ✅ | P7 (P7-DEPLOY-PLAN §9.2, 8545/5432/8000 외부 차단 실측) |
| D02 | 재시작 복구·롤백 경로 | ✅(부분) | hardhat 컨테이너 restart → boot-prod 재배포·재시드 확인. 이미지 롤백은 Coolify UI 기능 제공(미실행 — 첫 실제 롤백 필요 시 검증) |

## 4. 제한 사항 (공개 자료에 그대로 기재)

1. **인메모리 체인**: 데모 체인은 스택 내 Hardhat(31337)이며 서버/컨테이너 재시작 시 데모 데이터가 전부 소실된다. 컨트랙트는 재기동 시 자동 재배포·재시드되지만 데모 중 생성된 요청 내역은 복구되지 않는다 (D-074).
2. **체인 시계 = 채굴 연동**: tx가 없을 때 체인 시간(검토시간 카운트)이 벽시계와 달라질 수 있다 (§1.5).
3. **단일 서버 장애 영역**: 데모의 Monitor·API·체인은 동일 Lightsail 서버다. M04는 «프로세스·서비스 중단»에 대한 독립성을 보이며, «서버 전체 장애»에 대한 독립성은 별도 감시 서버(P8 후속, PLAN §10.1)에서 실증해야 한다.
4. **성능 수치 조건**: §2 수치는 단일 관찰자·단일 서버 조건이며, 부하 테스트가 아니다.
5. PoC 결과를 «모든 암호분석 위협을 해결한 완성 보안 제품»으로 주장하지 않는다 (PLAN §11).

## 5. 남은 항목 (P8 잔여)

- [ ] 공개 영상 (2~3분, 사용자 제작) — 정상 요청·감사 확인·거부·실행 + 재현 방법
- [ ] 사용자 직접 검증 — §1.4 재현 명령으로 독립 재현
- [ ] 저장소 라이선스 검토 후 공개 범위 확정 (PLAN §11 — 사용자 결정 사항)
- [ ] 기존 소개 영상·기술 페이지 연결 확인
