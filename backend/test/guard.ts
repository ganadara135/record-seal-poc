// Record Seal Read API — 테스트 가드 헬퍼 (P4-c)
//
// monitor/test/guard.ts와 동일 패턴의 복사 (워크스페이스 간 공유 없이 중복 허용 — D-034).
// 시드/정리는 오직 테스트 DB(record_seal_test)에서만 허용한다.
// 메인 DB(record_seal)나 알 수 없는 대상에 대한 파괴적 쿼리는 여기서 즉시 거부한다.
// 이 가드는 테스트 하니스 전용이며 프로덕션(src/)이 사용하지 않는다.

export const TEST_DB_NAME = "record_seal_test";

// DATABASE_URL에서 DB 이름을 추출해 테스트 DB가 아니면 throw한다.
export function assertTestDatabase(databaseUrl: string): void {
  let dbName: string;
  try {
    const url = new URL(databaseUrl);
    dbName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  } catch {
    throw new Error(`DATABASE_URL 형식이 잘못됐다: ${databaseUrl}`);
  }
  if (dbName !== TEST_DB_NAME) {
    throw new Error(
      `테스트 가드 거부: 대상 DB '${dbName}' — 시드/reset은 '${TEST_DB_NAME}'에서만 허용된다.`,
    );
  }
}

// 가드를 거친 뒤 테스트 대상 테이블을 전부 비운다 (고정 fixture 시드용).
// outbox/delivery는 events CASCADE에 포함되므로 events를 먼저 자른다.
export async function resetApiTables(pool: { query: (sql: string) => Promise<unknown> }): Promise<void> {
  await pool.query(
    `TRUNCATE events, requests_projection, indexer_checkpoints, notification_outbox, notification_delivery, vaults, chain_configs RESTART IDENTITY CASCADE`,
  );
}
