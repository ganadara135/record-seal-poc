// Record Seal Monitor — 순수 함수 유틸 (P4-b)
//
// 지수 백오프와 블록 범위 분할은 RPC 장애 대응(§5.1 6항)의 핵심이라
// 의존성 없이 분리하고 단위 테스트한다 (test/unit.test.ts).

// 지수 백오프: attempt(0부터)당 base * 2^attempt, max로 상한. 성공 시 attempt 리셋(호출측 책임).
// 예: base=1000, max=30000 → 1s, 2s, 4s, 8s, 16s, 30s, 30s, ...
export function computeBackoffDelay(attempt: number, baseMs = 1000, maxMs = 30000): number {
  if (attempt < 0) {
    throw new Error(`attempt는 0 이상이어야 한다: ${attempt}`);
  }
  const delay = baseMs * Math.pow(2, attempt);
  return Math.min(delay, maxMs);
}

// getLogs 조회 범위를 최대 chunkSize 블록씩 분할 (§5.1 6항 "최대 조회 범위 분할").
// from > to이면 빈 배열. 반환: [from, to] 쌍 (양 끝 포함), 오름차순.
export function splitBlockRange(from: bigint, to: bigint, chunkSize: bigint): Array<[bigint, bigint]> {
  if (chunkSize < 1n) {
    throw new Error(`chunkSize는 1 이상이어야 한다: ${chunkSize}`);
  }
  const ranges: Array<[bigint, bigint]> = [];
  let start = from;
  while (start <= to) {
    const end = start + chunkSize - 1n > to ? to : start + chunkSize - 1n;
    ranges.push([start, end]);
    start = end + 1n;
  }
  return ranges;
}
