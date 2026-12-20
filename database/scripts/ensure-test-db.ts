// Record Seal — 테스트 DB 준비 스크립트 (P4-a)
//
// AGENTS.md: "로컬 기록 삭제 및 장애 후 복구 테스트는 생성한 테스트 DB·테스트 계정에서만 수행."
// 이 스크립트는 테스트 전용 DB(record_seal_test)를 보장한다. 그 외 데이터베이스는 일절
// 변경하지 않으며, DROP/ALTER 같은 파괴적 문은 어떤 경로로도 실행하지 않는다.
//
// 실행 (컨테이너, hardhat 서비스에서):
//   docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database \
//     -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal \
//     hardhat node scripts/ensure-test-db.ts --migrate
// 환경 변수: DATABASE_URL (기본 postgres://record_seal:record_seal@localhost:5432/record_seal)
//
// 동작:
//   1. DATABASE_URL의 서버에 접속 (개발 compose에서는 record_seal DB)
//   2. pg_database 조회 — record_seal_test가 없으면 CREATE DATABASE (재실행 idempotent)
//   3. --migrate 인자가 있으면 record_seal_test에 migrate.ts를 자식 프로세스로 실행하고
//      종료 코드를 그대로 전파한다
//
// 가드: 대상 DB는 record_seal_test로 고정. 그 외 인자는 거부한다.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { Client } from "pg";

const TARGET_DB = "record_seal_test";
const DEFAULT_DATABASE_URL = "postgres://record_seal:record_seal@localhost:5432/record_seal";

// 가드 — 대상 DB 이름 고정. 이 상수를 바꾸는 순간 스크립트는 실행을 거부한다
// (테스트 DB 격리 요건 — AGENTS.md, 계획서 §9).
if (TARGET_DB !== "record_seal_test") {
  console.error(`FAIL: 테스트 DB 이름은 record_seal_test로 고정되어야 한다 (현재 ${TARGET_DB}).`);
  process.exit(1);
}

const args = process.argv.slice(2);
const runMigrate = args.includes("--migrate");
const unknown = args.filter((arg) => arg !== "--migrate");
if (unknown.length > 0) {
  console.error(`FAIL: 알 수 없는 인자: ${unknown.join(", ")}`);
  console.error("      지원 인자: --migrate (테스트 DB 보장 후 마이그레이션 적용)");
  console.error(`      대상 DB는 ${TARGET_DB}로 고정된다 — 다른 DB를 가리키는 접속도 이 스크립트는 ${TARGET_DB}만 다룬다.`);
  process.exit(1);
}

async function main(): Promise<void> {
  const baseUrl = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;

  const client = new Client({ connectionString: baseUrl });
  await client.connect();
  try {
    const me = await client.query<{ current_user: string; current_database: string }>(
      "SELECT current_user, current_database()",
    );
    console.log(`접속: user=${me.rows[0].current_user}, database=${me.rows[0].current_database}`);

    const existing = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [TARGET_DB]);
    if ((existing.rowCount ?? 0) > 0) {
      console.log(`skip: 데이터베이스 ${TARGET_DB} 이미 존재`);
    } else {
      // 대상 이름은 검증된 상수 — 식별자 이스케이프 후 실행한다.
      // CREATE DATABASE는 트랜잭션 블록에서 불가하므로 자동 커밋(단문)으로 실행된다.
      await client.query(`CREATE DATABASE ${client.escapeIdentifier(TARGET_DB)}`);
      console.log(`ok:   데이터베이스 ${TARGET_DB} 생성`);
    }
  } finally {
    await client.end();
  }

  if (runMigrate) {
    const migratePath = fileURLToPath(new URL("../migrate.ts", import.meta.url));
    const testUrl = new URL(baseUrl);
    testUrl.pathname = `/${TARGET_DB}`;
    console.log(`migrate: ${TARGET_DB}에 마이그레이션 적용 ...`);
    const result = spawnSync(process.execPath, [migratePath], {
      stdio: "inherit",
      env: { ...process.env, DATABASE_URL: testUrl.toString() },
    });
    if (result.error) {
      console.error(`FAIL: migrate 실행 실패: ${result.error.message}`);
      process.exit(1);
    }
    process.exit(result.status ?? 1);
  }

  console.log(`OK: 테스트 DB 준비 완료 — ${TARGET_DB}`);
}

main().catch((err: unknown) => {
  console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
