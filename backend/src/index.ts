// Record Seal Read API — 진입점 (P4-c)
//
// 실행: node src/index.ts  (컨테이너: docker compose ... up backend / npm run api)
//
// 읽기 전용: 개인키를 읽지 않고, DB에는 SELECT만 실행한다 (계획서 §5.2/§5.3).
// 쓰기 경로(감사 확인·거부·실행)는 Portal에서 지갑으로 직접 서명한다.
// 바인딩은 0.0.0.0(컨테이너 내부) — 호스트 노출은 compose.dev.yaml에서 127.0.0.1로 한정 (D-038).

import { Pool } from "pg";
import { createPublicClient, http } from "viem";

import { buildApp, logStartup } from "./app.ts";
import { loadConfig } from "./config.ts";
import { logError, logInfo, setLogLevel } from "./log.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  setLogLevel(config.logLevel);

  const pool = new Pool({ connectionString: config.databaseUrl, max: 5 });
  const publicClient =
    config.rpcUrl !== null ? createPublicClient({ transport: http(config.rpcUrl) }) : null;

  const app = buildApp({ pool, config, publicClient });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logInfo(`${signal} 수신 — 종료한다.`);
    await app.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ host: config.host, port: config.port });
  logStartup(config);
}

main().catch((err) => {
  logError("Read API 치명 오류", err);
  process.exit(1);
});
