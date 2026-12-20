// Record Seal Read API — 라우트 + 미들웨어 (P4-c, 계획서 §5.2/§5.3)
//
// 읽기 전용 경계 (AGENTS.md, 계획서 §5.2):
//   - 이 파일과 backend/src 전체는 SELECT만 실행한다. 쓰기 경로 코드는 존재하지 않으며,
//     test/readonly.test.ts가 src 파일 스캔으로 INSERT/UPDATE/DELETE 문 부재를 검증한다.
//   - 감사 확인·거부·실행은 Portal에서 지갑으로 직접 서명한다 (API는 조회만, §4 권한 표).
//
// 보호장치 (§5.3): rate limit(분당 N/IP, 고정 창), URL 길이 상한(414),
// 최대 페이지 크기(limit 상한 200 클램프), 구조화 오류 { error: { code, message } }.
// 응답 규약: 금액(wei)은 10진 문자열, bigint열(chainId·nonce·블록)은 문자열 (§5.2 199행).

import Fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import type { PublicClient } from "viem";

import type { ApiConfig } from "./config.ts";
import { ErrCodes, HttpError } from "./errors.ts";
import { logError, logInfo, logWarn } from "./log.ts";
import { createRateLimiter } from "./rateLimit.ts";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const REQUEST_ID_RE = /^0x[0-9a-fA-F]{64}$/;
const STATUSES = new Set(["pending", "acknowledged", "vetoed", "executed"]);

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200; // 최대 페이지 크기 (§5.3)

export interface AppDeps {
  pool: Pool;
  config: ApiConfig;
  publicClient: PublicClient | null; // RPC 미설정 시 null — health/ready는 'skipped'
}

// ---------------------------------------------------------------------------
// 조회 매핑 — DB 행 → JSON 응답 (bigint/numeric은 문자열, timestamptz는 ISO)
// ---------------------------------------------------------------------------

function mapRequestRow(r: Record<string, unknown>) {
  return {
    requestId: String(r.request_id),
    chainId: String(r.chain_id),
    vault: String(r.vault),
    requester: String(r.requester),
    recipient: String(r.recipient),
    amount: String(r.amount), // wei 10진 문자열 (§5.2)
    nonce: String(r.nonce),
    policyId: String(r.policy_id),
    status: String(r.status),
    createdAtBlock: String(r.created_at_block),
    ackAt: r.ack_at === null ? null : String(r.ack_at),
    expiresAt: String(r.expires_at),
    actionHash: String(r.action_hash),
    lastEventBlock: String(r.last_event_block),
    updatedAt: (r.updated_at as Date).toISOString(),
  };
}

function mapEventRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    chainId: String(r.chain_id),
    contractAddress: String(r.contract_address),
    eventName: String(r.event_name),
    blockNumber: String(r.block_number),
    blockHash: String(r.block_hash),
    txHash: String(r.tx_hash),
    logIndex: Number(r.log_index),
    args: r.args,
    indexedAt: (r.indexed_at as Date).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 쿼리 파싱 — 알 수 없는 파라미터는 무시(호환성), 알려진 파라미터 값 오류는 400 (D-036)
// ---------------------------------------------------------------------------

function parsePositiveInt(raw: unknown, name: string): number {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    throw new HttpError(400, ErrCodes.invalidQuery, `Invalid query parameter '${name}': expected a non-negative integer.`);
  }
  return Number(raw);
}

interface ListQuery {
  chainId: string | null;
  vault: string | null;
  status: string | null;
  limit: number;
  offset: number;
}

function parseListQuery(query: Record<string, unknown>): ListQuery {
  let chainId: string | null = null;
  if (query.chainId !== undefined) {
    const n = parsePositiveInt(query.chainId, "chainId");
    if (!Number.isSafeInteger(n)) {
      throw new HttpError(400, ErrCodes.invalidQuery, "Invalid query parameter 'chainId'.");
    }
    chainId = String(n);
  }

  let vault: string | null = null;
  if (query.vault !== undefined) {
    if (typeof query.vault !== "string" || !ADDRESS_RE.test(query.vault)) {
      throw new HttpError(400, ErrCodes.invalidAddress, "Invalid query parameter 'vault': expected 0x + 40 hex.");
    }
    vault = query.vault.toLowerCase();
  }

  let status: string | null = null;
  if (query.status !== undefined) {
    if (typeof query.status !== "string" || !STATUSES.has(query.status)) {
      throw new HttpError(400, ErrCodes.invalidQuery, "Invalid query parameter 'status'.");
    }
    status = query.status;
  }

  // limit: 기본 50, 상한 200 클램프 (§5.3 최대 페이지 크기)
  let limit = DEFAULT_LIMIT;
  if (query.limit !== undefined) {
    limit = parsePositiveInt(query.limit, "limit");
    if (limit < 1) limit = 1;
    if (limit > MAX_LIMIT) limit = MAX_LIMIT;
  }

  let offset = 0;
  if (query.offset !== undefined) {
    offset = parsePositiveInt(query.offset, "offset");
  }

  return { chainId, vault, status, limit, offset };
}

// ---------------------------------------------------------------------------
// buildApp — 테스트(inject)와 런타임(listen)이 동일 조립 경로를 사용한다
// ---------------------------------------------------------------------------

export function buildApp(deps: AppDeps): FastifyInstance {
  const { pool, config, publicClient } = deps;
  const app = Fastify({ logger: false, disableRequestLogging: true });

  // rate limiter — /api/* 에만 적용 (health는 프로브 대상이므로 제한 없음)
  const checkRateLimit = createRateLimiter({ limit: config.rateLimitPerMin, windowMs: 60_000 });

  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    // 요청 길이 제한 (§5.3) — URL/쿼리 길이 상한 초과 시 414
    if (req.url.length > config.maxUrlLength) {
      throw new HttpError(414, ErrCodes.uriTooLong, "Request URI too long.");
    }

    // CORS — 기본 same-origin(헤더 미발급). RS_API_CORS_ORIGIN 설정 시 목록 내 origin에만 발급.
    // P5(Portal) dev에서 Vite origin(예: http://localhost:5173)을 열 때 사용 (D-037).
    const origin = req.headers.origin;
    if (config.corsOrigins !== null && typeof origin === "string" && config.corsOrigins.includes(origin)) {
      reply.header("Access-Control-Allow-Origin", origin);
      reply.header("Vary", "Origin");
    }

    // rate limit — 고정 창, per IP (§5.3). 표준 RateLimit 헤더 발급.
    if (req.url.startsWith("/api/")) {
      const result = checkRateLimit(req.ip ?? "unknown");
      reply.header("RateLimit-Limit", String(result.limit));
      reply.header("RateLimit-Remaining", String(result.remaining));
      reply.header("RateLimit-Reset", String(result.resetSeconds));
      if (!result.allowed) {
        throw new HttpError(429, ErrCodes.rateLimited, "Too many requests. Retry later.");
      }
    }
  });

  // 구조화 오류 (§5.3) — 모든 실패를 { error: { code, message } } 로 통일
  app.setNotFoundHandler((req: FastifyRequest, reply: FastifyReply) => {
    reply.status(404).send({ error: { code: ErrCodes.notFound, message: `No route for ${req.method} ${req.url.split("?")[0]}.` } });
  });

  app.setErrorHandler((err: unknown, req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof HttpError) {
      if (err.statusCode >= 500) logError(`오류 ${req.method} ${req.url}: ${err.code}`, err);
      else logWarn(`거부 ${req.method} ${req.url}: ${err.code} (${err.message})`);
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    const fastifyErr = err as { statusCode?: number; message?: string };
    if (typeof fastifyErr.statusCode === "number" && fastifyErr.statusCode >= 400 && fastifyErr.statusCode < 500) {
      return reply.status(fastifyErr.statusCode).send({ error: { code: ErrCodes.badRequest, message: fastifyErr.message ?? "Bad request." } });
    }
    // 500번대: 내부 상세는 로그에만, 클라이언트에는 일반 메시지
    logError(`처리 실패 ${req.method} ${req.url}`, err);
    return reply.status(500).send({ error: { code: ErrCodes.internalError, message: "Internal server error." } });
  });

  // -------------------------------------------------------------------------
  // Health
  // -------------------------------------------------------------------------

  // 프로세스 가동만 확인 (§5.2)
  app.get("/health/live", async () => {
    return { status: "ok", uptime: process.uptime() };
  });

  // DB 연결·마이그레이션 적용 상태 + RPC 상태 (§5.2). 하나라도 실패하면 503.
  // RPC 미설정(RS_RPC_URL 없음)이면 rpc는 'skipped' — 준비 실패로 보지 않는다.
  app.get("/health/ready", async (_req, reply) => {
    const checks: Record<string, unknown> = {};
    let ready = true;

    try {
      await pool.query("SELECT 1");
      const table = await pool.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present");
      if (!table.rows[0].present) {
        checks.database = { status: "error", error: "Migrations not applied (schema_migrations missing)." };
        ready = false;
      } else {
        const latest = await pool.query("SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1");
        checks.database = {
          status: "ok",
          migrationsApplied: true,
          latestMigration: latest.rowCount ? String(latest.rows[0].version) : null,
        };
      }
    } catch {
      checks.database = { status: "error", error: "Database unreachable." };
      ready = false;
    }

    if (publicClient === null) {
      checks.rpc = { status: "skipped" };
    } else {
      try {
        const blockNumber = await publicClient.getBlockNumber();
        checks.rpc = { status: "ok", blockNumber: blockNumber.toString() };
      } catch {
        checks.rpc = { status: "error", error: "RPC unreachable." };
        ready = false;
      }
    }

    return reply
      .status(ready ? 200 : 503)
      .send({ status: ready ? "ready" : "not_ready", checks });
  });

  // -------------------------------------------------------------------------
  // /api/v1
  // -------------------------------------------------------------------------

  // 체인 메타데이터 (§5.2 /api/v1/networks)
  app.get("/api/v1/networks", async () => {
    const res = await pool.query(
      "SELECT chain_id, name, mode, explorer_url FROM chain_configs ORDER BY chain_id",
    );
    return {
      networks: res.rows.map((r) => ({
        chainId: String(r.chain_id),
        name: String(r.name),
        mode: String(r.mode),
        explorerUrl: r.explorer_url === null ? null : String(r.explorer_url),
      })),
    };
  });

  // vault 행 + 정책 + 요청 요약(status별 count) + (RPC 있으면) live 잔고 (§5.2)
  app.get("/api/v1/vaults/:address", async (req, reply) => {
    const { address } = req.params as { address: string };
    if (!ADDRESS_RE.test(address)) {
      throw new HttpError(400, ErrCodes.invalidAddress, "Invalid vault address: expected 0x + 40 hex.");
    }
    const normalized = address.toLowerCase();

    const vaultRes = await pool.query(
      `SELECT chain_id, address, registry_address, policy_id, review_delay, max_validity, from_block, created_at
         FROM vaults WHERE address = $1`,
      [normalized],
    );
    if (vaultRes.rowCount === 0) {
      throw new HttpError(404, ErrCodes.vaultNotFound, "Vault not found.");
    }
    const v = vaultRes.rows[0];

    const summaryRes = await pool.query(
      `SELECT status, count(*)::int AS count
         FROM requests_projection WHERE chain_id = $1 AND vault = $2
        GROUP BY status`,
      [v.chain_id, normalized],
    );
    const requestSummary: Record<string, number> = { pending: 0, acknowledged: 0, vetoed: 0, executed: 0 };
    for (const row of summaryRes.rows) {
      requestSummary[String(row.status)] = Number(row.count);
    }

    // live 잔고는 옵션 — RPC가 설정돼 있을 때만 조회 (§5.2). 없으면 null.
    let balanceWei: string | null = null;
    if (publicClient !== null) {
      try {
        balanceWei = (await publicClient.getBalance({ address: normalized as `0x${string}` })).toString();
      } catch {
        balanceWei = null; // 잔고 조회 실패는 readiness 실패 사유가 아니다
      }
    }

    return {
      chainId: String(v.chain_id),
      address: String(v.address),
      registryAddress: String(v.registry_address),
      policy: {
        policyId: String(v.policy_id),
        reviewDelay: String(v.review_delay),
        maxValidity: String(v.max_validity),
      },
      fromBlock: String(v.from_block),
      createdAt: (v.created_at as Date).toISOString(),
      balanceWei,
      requestSummary,
    };
  });

  // 요청 목록 — 필터(chainId/vault/status) + 페이지네이션(offset 방식, D-033) (§5.2)
  app.get("/api/v1/requests", async (req) => {
    const q = parseListQuery(req.query as Record<string, unknown>);

    const where: string[] = [];
    const params: unknown[] = [];
    if (q.chainId !== null) {
      params.push(q.chainId);
      where.push(`chain_id = $${params.length}`);
    }
    if (q.vault !== null) {
      params.push(q.vault);
      where.push(`vault = $${params.length}`);
    }
    if (q.status !== null) {
      params.push(q.status);
      where.push(`status = $${params.length}`);
    }
    const whereSql = where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "";

    // 결정론적 정렬: 최신 생성 블록 우선, 같은 블록이면 request_id
    const itemsRes = await pool.query(
      `SELECT request_id, chain_id, vault, requester, recipient, amount, nonce, policy_id, status,
              created_at_block, ack_at, expires_at, action_hash, last_event_block, updated_at
         FROM requests_projection${whereSql}
        ORDER BY created_at_block DESC, request_id ASC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, q.limit, q.offset],
    );
    const totalRes = await pool.query(
      `SELECT count(*)::int AS total FROM requests_projection${whereSql}`,
      params,
    );

    return {
      items: itemsRes.rows.map(mapRequestRow),
      total: Number(totalRes.rows[0].total),
      limit: q.limit,
      offset: q.offset,
    };
  });

  // 요청 상세 + 이벤트 이력 (block/tx/logIndex/시간) (§5.2)
  app.get("/api/v1/requests/:id", async (req) => {
    const { id } = req.params as { id: string };
    if (!REQUEST_ID_RE.test(id)) {
      throw new HttpError(400, ErrCodes.invalidRequestId, "Invalid request id: expected 0x + 64 hex.");
    }
    const requestId = id.toLowerCase();

    const reqRes = await pool.query(
      `SELECT request_id, chain_id, vault, requester, recipient, amount, nonce, policy_id, status,
              created_at_block, ack_at, expires_at, action_hash, last_event_block, updated_at
         FROM requests_projection WHERE request_id = $1`,
      [requestId],
    );
    if (reqRes.rowCount === 0) {
      throw new HttpError(404, ErrCodes.requestNotFound, "Request not found.");
    }
    const request = mapRequestRow(reqRes.rows[0]);

    // 해당 requestId의 이벤트 이력 — 원장 증빙 (block/tx/logIndex/indexed_at 순)
    const eventsRes = await pool.query(
      `SELECT id, chain_id, contract_address, event_name, block_number, block_hash, tx_hash,
              log_index, args, indexed_at
         FROM events
        WHERE chain_id = $1 AND lower(args->>'requestId') = $2
        ORDER BY block_number ASC, log_index ASC`,
      [request.chainId, requestId],
    );

    return { request, events: eventsRes.rows.map(mapEventRow) };
  });

  // Monitor 상태 — 체크포인트 lag + outbox 요약 + 최근 발송 시도 (§5.2)
  app.get("/api/v1/monitor/status", async () => {
    const checkpointRes = await pool.query(
      `SELECT chain_id, contract_address, last_block, updated_at
         FROM indexer_checkpoints ORDER BY chain_id, contract_address NULLS FIRST`,
    );

    // lag = 체인 head - 체크포인트. RPC 미설정/조회 실패 시 null.
    let head: bigint | null = null;
    if (publicClient !== null) {
      try {
        head = await publicClient.getBlockNumber();
      } catch {
        head = null;
      }
    }
    const checkpoints = checkpointRes.rows.map((r) => {
      const lastBlock = BigInt(r.last_block);
      return {
        chainId: String(r.chain_id),
        contractAddress: r.contract_address === null ? null : String(r.contract_address),
        lastBlock: lastBlock.toString(),
        updatedAt: (r.updated_at as Date).toISOString(),
        lag: head === null ? null : head - lastBlock < 0n ? 0n : head - lastBlock,
      };
    }).map((c) => ({ ...c, lag: c.lag === null ? null : String(c.lag) }));

    const outboxRes = await pool.query(
      "SELECT status, count(*)::int AS count FROM notification_outbox GROUP BY status",
    );
    const outbox: Record<string, number> = { pending: 0, delivered: 0, failed: 0 };
    for (const row of outboxRes.rows) {
      outbox[String(row.status)] = Number(row.count);
    }

    const deliveryRes = await pool.query(
      `SELECT d.id, d.channel, d.status, d.attempted_at, o.notification_id
         FROM notification_delivery d
         JOIN notification_outbox o ON o.id = d.outbox_id
        ORDER BY d.attempted_at DESC, d.id DESC
        LIMIT 5`,
    );
    const recentDeliveries = deliveryRes.rows.map((r) => ({
      id: String(r.id),
      notificationId: String(r.notification_id),
      channel: String(r.channel),
      status: String(r.status),
      attemptedAt: (r.attempted_at as Date).toISOString(),
    }));

    return { checkpoints, outbox, recentDeliveries };
  });

  // 이벤트 목록 (JSON) — 초기 로드와 폴링 폴백용. 라이브 스트림은 아래
  // /api/v1/events/stream SSE가 1차 경로다 (P5, D-032).
  app.get("/api/v1/events", async (req) => {
    const query = req.query as Record<string, unknown>;
    let chainId: string | null = null;
    if (query.chainId !== undefined) {
      const n = parsePositiveInt(query.chainId, "chainId");
      if (!Number.isSafeInteger(n)) {
        throw new HttpError(400, ErrCodes.invalidQuery, "Invalid query parameter 'chainId'.");
      }
      chainId = String(n);
    }
    let vault: string | null = null;
    if (query.vault !== undefined) {
      if (typeof query.vault !== "string" || !ADDRESS_RE.test(query.vault)) {
        throw new HttpError(400, ErrCodes.invalidAddress, "Invalid query parameter 'vault': expected 0x + 40 hex.");
      }
      vault = query.vault.toLowerCase();
    }
    let limit = DEFAULT_LIMIT;
    if (query.limit !== undefined) {
      limit = parsePositiveInt(query.limit, "limit");
      if (limit < 1) limit = 1;
      if (limit > MAX_LIMIT) limit = MAX_LIMIT;
    }
    let offset = 0;
    if (query.offset !== undefined) {
      offset = parsePositiveInt(query.offset, "offset");
    }

    const where: string[] = [];
    const params: unknown[] = [];
    if (chainId !== null) {
      params.push(chainId);
      where.push(`chain_id = $${params.length}`);
    }
    if (vault !== null) {
      // 이벤트가 기록된 주소(contract_address) 또는 이벤트 인자의 vault 주소
      params.push(vault);
      where.push(`(contract_address = $${params.length} OR args->>'vault' = $${params.length})`);
    }
    const whereSql = where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "";

    const itemsRes = await pool.query(
      `SELECT id, chain_id, contract_address, event_name, block_number, block_hash, tx_hash,
              log_index, args, indexed_at
         FROM events${whereSql}
        ORDER BY block_number DESC, log_index DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    const totalRes = await pool.query(`SELECT count(*)::int AS total FROM events${whereSql}`, params);

    return {
      items: itemsRes.rows.map(mapEventRow),
      total: Number(totalRes.rows[0].total),
      limit,
      offset,
    };
  });

  // -------------------------------------------------------------------------
  // SSE — 이벤트 라이브 스트림 (P5, D-032)
  // -------------------------------------------------------------------------

  // Server-Sent Events: 1초 주기 SELECT 폴링으로 신규 events 행을 push하고,
  // 15초마다 하트비트 코멘트(": ping")로 프록시/브라우저 연결을 유지한다.
  // 읽기 전용 경계 유지 — 이 핸들러가 실행하는 SQL은 SELECT뿐이다.
  // 장시간 연결 1건은 onRequest 훅에서 일반 요청으로 1회 카운트된다 (rate limit 면제 없음).
  // 스트림 유실 시 복구는/rest 엔드포인트 폴링이 담당한다 (오프체인 인덱스는 복구 가능 — 계획서 §5).
  app.get("/api/v1/events/stream", async (req, reply) => {
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // 리버스 프록시(dev: Vite)의 응답 버퍼링 비활성화 — 청크 즉시 전달
      "X-Accel-Buffering": "no",
    });
    // EventSource 재연결 hint (3초)
    raw.write("retry: 3000\n\n");

    // 스트림은 연결 시점 이후의 이벤트만 보낸다 — 초기 이력은 REST /api/v1/events가 담당.
    let lastId = 0n;
    try {
      const res = await pool.query("SELECT coalesce(max(id), 0)::text AS max_id FROM events");
      lastId = BigInt(String(res.rows[0].max_id));
    } catch (err) {
      logWarn(`SSE 초기 지점 조회 실패 — 0부터 시작: ${err instanceof Error ? err.message : String(err)}`);
    }
    raw.write(`event: ready\ndata: ${JSON.stringify({ lastEventId: String(lastId) })}\n\n`);

    let closed = false;
    const pollTimer = setInterval(() => {
      if (closed) return;
      void (async () => {
        try {
          const res = await pool.query(
            `SELECT id, chain_id, contract_address, event_name, block_number, block_hash, tx_hash,
                    log_index, args, indexed_at
               FROM events
              WHERE id > $1
              ORDER BY id ASC
              LIMIT 200`,
            [String(lastId)],
          );
          if (closed) return;
          for (const row of res.rows) {
            lastId = BigInt(String(row.id));
            raw.write(`event: event\ndata: ${JSON.stringify(mapEventRow(row))}\n\n`);
          }
        } catch (err) {
          // DB 장애는 로그만 남긴다 — 연결을 유지하고 다음 tick에 재시도
          logWarn(`SSE 폴링 실패: ${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    }, 1_000);

    // heartbeat — SSE 코멘트 라인은 EventSource 메시지가 아니므로 클라이언트를 흔들지 않는다
    const heartbeatTimer = setInterval(() => {
      if (!closed) raw.write(": ping\n\n");
    }, 15_000);

    // 클라이언트 disconnect 정리 — 타이머 해제와 소스 종료 (연결 누수 방지)
    req.raw.on("close", () => {
      closed = true;
      clearInterval(pollTimer);
      clearInterval(heartbeatTimer);
      raw.end();
    });
  });

  return app;
}

// 시작 로그 — index.ts에서 사용 (buildApp과 분리해 테스트에서 조용히 유지)
export function logStartup(config: ApiConfig): void {
  logInfo(`Read API 준비: port=${config.port} host=${config.host} rpc=${config.rpcUrl ?? "skipped"} rateLimit=${config.rateLimitPerMin}/min`);
}
