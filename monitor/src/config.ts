// Record Seal Monitor — 환경 변수 설정 (P4-b)
//
// Monitor는 읽기 전용이다 (계획서 §4/§5.1): 개인키를 읽지 않고, 서명·트랜잭션을
// 보내지 않는다. 이 모듈도 어떤 환경 변수에서든 개인키를 읽지 않는다.
//
// 환경 변수 (.env.example «P4» 섹션과 동기화):
//   RS_RPC_URL           감시할 RPC (기본 http://hardhat:8545 — 컨테이너 네트워크 기준)
//   RS_CHAIN_ID          감시 체인 ID (기본 31337). 31337이 아니면 경고만 — 하드 가드 없음
//                        (Monitor는 읽기 전용이며 Hardhat 테스트 계정 관련 로직도 없다).
//   DATABASE_URL         PostgreSQL 접속 (기본 postgres://record_seal:record_seal@localhost:5432/record_seal
//                        — P4-a migrate.ts/ensure-test-db.ts와 동일한 규칙)
//   RS_POLL_INTERVAL_MS  폴링 간격 (기본 1000)
//   RS_FROM_BLOCK         전역 인덱스 시작 블록 (기본 0). vaults.from_block보다 작으면 vault 값 사용
//   RS_CONFIRMATIONS      확정 판정용 확인 블록 수 (기본 1 — head 기준). safe/finalized 사용 가능 시 상향
//   RS_RESTART_OVERLAP_BLOCKS  재시작 시 체크포인트에서 되짚어 다시 스캔할 블록 수 (기본 10, §5.1 6항)
//   RS_LOG_LEVEL          log | debug (기본 info — debug에서 에러 스택 원문 출력)

export interface MonitorConfig {
  rpcUrl: string;
  chainId: bigint;
  databaseUrl: string;
  pollIntervalMs: number;
  fromBlock: bigint;
  confirmations: bigint;
  restartOverlapBlocks: bigint;
  logLevel: "info" | "debug";
}

const DEFAULT_DATABASE_URL = "postgres://record_seal:record_seal@localhost:5432/record_seal";

function parseBigInt(name: string, raw: string | undefined, fallback: bigint): bigint {
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} 값이 음이 아닌 정수가 아니다: ${raw}`);
  }
  return BigInt(raw);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): MonitorConfig {
  const chainId = parseBigInt("RS_CHAIN_ID", env.RS_CHAIN_ID, 31337n);
  if (chainId !== 31337n) {
    // 운영 체인 허용 — 읽기 전용이므로 하드 가드가 필요 없다. 단, 로그에 명시한다.
    console.warn(`[config] 경고: RS_CHAIN_ID=${chainId} — 31337(Hardhat)이 아닌 체인을 감시한다.`);
  }

  const logLevel = env.RS_LOG_LEVEL === "debug" ? "debug" : "info";

  return {
    rpcUrl: env.RS_RPC_URL ?? "http://hardhat:8545",
    chainId,
    databaseUrl: env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
    pollIntervalMs: Number(parseBigInt("RS_POLL_INTERVAL_MS", env.RS_POLL_INTERVAL_MS, 1000n)),
    fromBlock: parseBigInt("RS_FROM_BLOCK", env.RS_FROM_BLOCK, 0n),
    confirmations: parseBigInt("RS_CONFIRMATIONS", env.RS_CONFIRMATIONS, 1n),
    restartOverlapBlocks: parseBigInt("RS_RESTART_OVERLAP_BLOCKS", env.RS_RESTART_OVERLAP_BLOCKS, 10n),
    logLevel,
  };
}
