// Record Seal Read API — 환경 변수 설정 (P4-c)
//
// API는 읽기 전용이다 (계획서 §5.2/§5.3, AGENTS.md): 이 모듈도 어떤 환경 변수에서든
// 개인키를 읽지 않는다. 쓰기 경로(감사 확인·거부·실행)는 Portal에서 지갑으로 직접
// 서명하며 API에는 존재하지 않는다.
//
// 환경 변수 (.env.example «P4» 섹션과 동기화):
//   API_PORT                listen port (기본 3000)
//   API_HOST                bind host (기본 0.0.0.0 — 컨테이너 내부용, 호스트 노출은 compose에서 127.0.0.1 한정)
//   DATABASE_URL            PostgreSQL 접속 (기본 postgres://record_seal:record_seal@localhost:5432/record_seal
//                           — P4-a migrate.ts/ensure-test-db.ts와 동일한 규칙)
//   RS_RPC_URL              (선택) RPC — 설정 시 /health/ready의 RPC 점검과 vault 잔고,
//                           monitor/status의 lag를 live 조회한다. 미설정 시 해당 항목은 'skipped'/null.
//   RS_API_CORS_ORIGIN      (선택) 허용 origin 쉼표 목록 (예: http://localhost:5173 — P5 Portal dev).
//                           미설정 시 same-origin만 허용 (CORS 헤더 미발급).
//   RS_RATE_LIMIT_PER_MIN   /api/* 분당 요청 상한 per IP (기본 120, §5.3 rate limit)
//   RS_MAX_URL_LENGTH       URL 길이 상한 (기본 2048 — 초과 시 414, §5.3 요청 길이 제한)
//   RS_LOG_LEVEL            info | debug (기본 info — debug에서 에러 스택 원문 출력)

export interface ApiConfig {
  port: number;
  host: string;
  databaseUrl: string;
  rpcUrl: string | null;
  corsOrigins: string[] | null; // null = same-origin만 허용 (CORS 헤더 미발급)
  rateLimitPerMin: number;
  maxUrlLength: number;
  logLevel: "info" | "debug";
}

const DEFAULT_DATABASE_URL = "postgres://record_seal:record_seal@localhost:5432/record_seal";

function parsePort(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} 값이 양의 정수가 아니다: ${raw}`);
  }
  const value = Number(raw);
  if (value < 1 || value > 65535) {
    throw new Error(`${name} 값이 포트 범위를 벗어난다: ${raw}`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const corsRaw = env.RS_API_CORS_ORIGIN;
  const corsOrigins =
    corsRaw === undefined || corsRaw.trim() === ""
      ? null
      : corsRaw
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0);

  return {
    port: parsePort("API_PORT", env.API_PORT, 3000),
    host: env.API_HOST && env.API_HOST.trim() !== "" ? env.API_HOST : "0.0.0.0",
    databaseUrl: env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
    rpcUrl: env.RS_RPC_URL && env.RS_RPC_URL.trim() !== "" ? env.RS_RPC_URL : null,
    corsOrigins,
    rateLimitPerMin: parsePort("RS_RATE_LIMIT_PER_MIN", env.RS_RATE_LIMIT_PER_MIN, 120),
    maxUrlLength: parsePort("RS_MAX_URL_LENGTH", env.RS_MAX_URL_LENGTH, 2048),
    logLevel: env.RS_LOG_LEVEL === "debug" ? "debug" : "info",
  };
}
