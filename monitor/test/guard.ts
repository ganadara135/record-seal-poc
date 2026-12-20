// Record Seal Monitor — 테스트 가드 헬퍼 (P4-b)
//
// TRUNCATE/reset은 오직 테스트 DB(record_seal_test)에서만 허용한다 (M03 요건).
// 메인 DB(record_seal)나 알 수 없는 대상에 대한 파괴적 쿼리는 여기서 즉시 거부한다.
// 이 가드는 테스트 하니스와 데모 스크립트가 공유하지 않고, 테스트 전용이다.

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
      `테스트 가드 거부: 대상 DB '${dbName}' — TRUNCATE/reset은 '${TEST_DB_NAME}'에서만 허용된다.`,
    );
  }
}

// 가드를 거친 뒤 monitor 관련 테이블을 전부 비운다 (outbox는 events CASCADE에 포함되므로
// events를 먼저 자른다). 체인 구성(vaults/chain_configs)은 삭제하지 않는다 —
// 테스트가 매 실행마다 자기 배포 주소로 UPSERT한다.
export async function resetMonitorTables(pool: { query: (sql: string) => Promise<unknown> }): Promise<void> {
  await pool.query(`TRUNCATE events, requests_projection, indexer_checkpoints, notification_outbox, notification_delivery RESTART IDENTITY CASCADE`);
}
