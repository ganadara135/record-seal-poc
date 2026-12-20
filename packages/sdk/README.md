# @record-seal/sdk — 로컬 시나리오 CLI

Record Seal의 감사 흐름을 로컬 Hardhat 노드에서 **viem으로 전체 재현·입증**하는 CLI다.
컨트랙트 코드에 의존하지 않고(arbitrary ABI + 아티팩트 bytecode만 사용) 오프체인에서
요청 → 감사 확인(ACK) → 검토시간 대기 → 실행, 거부(veto), 무ACK 차단, 불변성을 검증한다.

## 실행

로컬 Hardhat 노드가 떠 있어야 한다 (`docker compose -f compose.yaml -f compose.dev.yaml up -d hardhat`).

```powershell
# 저장소 루트에서 (호스트)
npm run scenario

# 컨테이너에서 (노드와 동일 네트워크)
docker compose -f compose.yaml -f compose.dev.yaml run --rm `
  -e RS_RPC_URL=http://hardhat:8545 hardhat node ../packages/sdk/src/scenario.ts
```

typecheck:

```powershell
npm run check --workspace @record-seal/sdk
```

## 환경 변수

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `RS_RPC_URL` | `http://127.0.0.1:8545` | RPC 엔드포인트. 컨테이너 간 실행 시 `http://hardhat:8545` |
| `RS_ARTIFACTS_DIR` | `<저장소>/blockchain/artifacts` | 컨트랙트 아티팩트 디렉터리 (`npx hardhat build` 출력) |

## 검증 흐름 (스텝)

1. **배포** — Registry(auditor=계정1, reviewDelay=10, maxValidity=600) + Vault(requester=계정2)
   배포, `setVault` 바인딩, 계정0에서 2 ETH 예치
2. **정상 경로** — 계정2가 0.5 ETH 요청(수취인=계정3) → 계정1 ACK → 검토시간(10s) 실제 대기 →
   실행. 잔고 delta, 상태(Executed), `verifyActionHash`, 오프체인 actionHash 재계산,
   `VaultTransferExecuted` 이벤트 검증
3. **거부 경로** — 요청 후 계정1 veto → `canExecute` 사유 Vetoed, execute revert, 자금 미이동
4. **무ACK 경로** — ACK 없는 요청 → `canExecute` 사유 NotAcknowledged, execute revert
5. **불변성** — 2단계 기록의 행위 필드(requester/recipient/amount/nonce/policyId/expiresAt 등)가
   실행 후에도 동일한지, actionHash 재검증

스텝별 `[PASS]`/`[FAIL]`을 출력하고, 실패 스텝이 있으면 exit 1. 전체 소요는 약 20~30초다
(검토시간 실제 대기 포함).

## 계정 역할 (하드코딩 — 로컬 전용)

Hardhat 기본 mnemonic(`test test ... junk`)에서 파생한다. 스크립트는 노드의 `eth_accounts`와
파생 계정을 비교해 불일치면 즉시 종료한다. **다른 네트워크에서 절대 사용하지 않는다.**

| 계정 | 역할 |
| --- | --- |
| #0 | 배포자/실행자 (deployer/executor) |
| #1 | 감사자 (auditor — ACK/veto 전용 키) |
| #2 | 요청자 (requester) |
| #3 | 수취인 (recipient) |

## 보안 상한선

- chain ID 31337이 아니면 즉시 종료한다 (테스트 키 유출 방지).
- 키는 로컬 테스트 전용 mnemonic만 사용한다. `.env`나 실제 키를 이 스크립트에 넣지 않는다.
- 오프체인 재계산(`src/actionHash.ts`)은 `blockchain/contracts/libraries/ActionHash.sol`의
  규약 v1을 미러링한다 — 필드 순서·도메인 상수가 바뀌면 반드시 함께 갱신한다.
