// Record Seal Read API — rate limit (P4-c, 계획서 §5.3)
//
// 의존성 최소 원칙(D-035): @fastify/rate-limit 대신 고정 창(fixed window) 자체 구현.
// 로컬 PoC 규모(단일 인스턴스, 읽기 전용)에 충분하며, 외부 저장소(Redis 등) 없이
// 프로세스 메모리로 동작한다. 멀티 인스턴스 배포(P7 이후)에서는 인스턴스별 한도로
// 동작하므로 필요 시 외부 스토어 기반으로 교체한다.
//
// 표준 헤더를 발급한다 (IETF RateLimit 헤더 초안 기준):
//   RateLimit-Limit / RateLimit-Remaining / RateLimit-Reset (초)

export interface RateLimiterOptions {
  limit: number; // 창당 허용 요청 수
  windowMs: number; // 창 크기 (기본 60_000 = 분당)
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetSeconds: number; // 창 종료까지 남은 초 (올림)
}

interface Bucket {
  count: number;
  resetAt: number; // epoch ms — 이 순간에 창 리셋
}

export function createRateLimiter(options: RateLimiterOptions) {
  const buckets = new Map<string, Bucket>();
  const { limit, windowMs } = options;

  return function check(key: string, now: number = Date.now()): RateLimitResult {
    // 관측된 버킷이 많아지면 만료 항목 정리 (매 요청 스윕은 PoC 규모에서 불필요)
    if (buckets.size > 10_000) {
      for (const [k, b] of buckets) {
        if (b.resetAt <= now) buckets.delete(k);
      }
    }

    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;

    const allowed = bucket.count <= limit;
    return {
      allowed,
      limit,
      remaining: Math.max(0, limit - bucket.count),
      resetSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  };
}
