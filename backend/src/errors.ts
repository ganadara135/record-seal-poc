// Record Seal Read API — 구조화 오류 (P4-c, 계획서 §5.3)
//
// 모든 오류 응답은 통일된 JSON 형식을 따른다:
//   { "error": { "code": "...", "message": "..." } }
// message는 클라이언트(Portal) 표시용 영문 단문 — 내부 상세(스택·SQL)는 노출하지 않는다.
// 500번대 오류는 서버 로그(logError)에만 원문을 남긴다.

export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

// 코드 상수 — 클라이언트가 분기 가능한 안정적 식별자
export const ErrCodes = {
  badRequest: "bad_request",
  invalidRequestId: "invalid_request_id",
  invalidAddress: "invalid_address",
  invalidQuery: "invalid_query",
  notFound: "not_found",
  vaultNotFound: "vault_not_found",
  requestNotFound: "request_not_found",
  uriTooLong: "uri_too_long",
  rateLimited: "rate_limited",
  internalError: "internal_error",
} as const;
