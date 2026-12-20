// Record Seal — 마이그레이션 러너 (P4-a)
//
// database/migrations/*.sql 을 파일명 오름차순으로 적용하는 경량 러너다.
// 외부 마이그레이션 도구 없이 저장소 관례에 맞춰 직접 구현했다 (D-022):
//   - 의존성 pg 1개, 파일당 단일 트랜잭션(DDL 포함)
//   - sha256 체크섬으로 "적용된 파일의 변경"을 감지 — 적용된 마이그레이션은 불변
//   - 재실행 idempotent (이미 적용된 파일은 skip)
//   - 세션 advisory lock으로 동시 실행 직렬화
//
// 실행 (컨테이너, hardhat 서비스에서 — 작업 디렉터리를 /app/database로 오버라이드):
//   docker compose -f compose.yaml -f compose.dev.yaml run --rm -w /app/database \
//     -e DATABASE_URL=postgres://record_seal:record_seal@postgres:5432/record_seal \
//     hardhat node migrate.ts
// 환경 변수: DATABASE_URL (기본 postgres://record_seal:record_seal@localhost:5432/record_seal)
//
// schema_migrations 테이블(러너 관리: version pk, checksum, applied_at)은
// 이 러너가 직접 생성·관리하며 마이그레이션 파일에 포함하지 않는다.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "pg";

const DEFAULT_DATABASE_URL = "postgres://record_seal:record_seal@localhost:5432/record_seal";
const databaseUrl = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;

const LOCK_KEY = "record-seal:migrations";

const migrationsDir = fileURLToPath(new URL("./migrations", import.meta.url));

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function main(): Promise<void> {
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort(); // 파일명 오름차순 — 001_, 002_, ...
  if (files.length === 0) {
    throw new Error(`마이그레이션 파일이 없다: ${migrationsDir}`);
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    // 동시 실행 직렬화 — 세션 종료 시 자동 해제된다
    await client.query("SELECT pg_advisory_lock(hashtext($1))", [LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    text        PRIMARY KEY, -- 마이그레이션 파일명
        checksum   text        NOT NULL,    -- 파일 내용 sha256 (hex)
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    let applied = 0;
    let skipped = 0;
    for (const file of files) {
      const sql = readFileSync(path.join(migrationsDir, file), "utf8");
      const checksum = sha256(sql);

      const existing = await client.query<{ checksum: string }>(
        "SELECT checksum FROM schema_migrations WHERE version = $1",
        [file],
      );

      if ((existing.rowCount ?? 0) > 0) {
        if (existing.rows[0].checksum !== checksum) {
          throw new Error(
            `체크섬 불일치: ${file}\n` +
              `      이미 적용된 마이그레이션 파일이 수정되었다 (기록 ${existing.rows[0].checksum} != 현재 ${checksum}).\n` +
              `      적용된 마이그레이션은 불변이어야 한다 — 변경 내용은 새 파일(다음 버전)로 추가한다.`,
          );
        }
        console.log(`skip:  ${file} (이미 적용됨)`);
        skipped += 1;
        continue;
      }

      console.log(`apply: ${file} ...`);
      await client.query("BEGIN");
      try {
        // 파일당 단일 트랜잭션 — PostgreSQL은 트랜잭션 내 DDL을 허용한다
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)", [file, checksum]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
      console.log(`ok:    ${file}`);
      applied += 1;
    }

    console.log(`OK: 적용 ${applied}건, skip ${skipped}건 (전체 ${files.length}건)`);
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [LOCK_KEY]);
    } catch {
      // unlock 실패는 무시 — 세션 종료 시 advisory lock은 자동 해제된다
    }
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
