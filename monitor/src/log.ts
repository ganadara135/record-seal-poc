// Record Seal Monitor — 로그 헬퍼 (P4-b)
//
// 기본 INFO 요약, RS_LOG_LEVEL=debug에서 에러 스택 원문 (§5.1 6항 에러 로그 정책).
// 알림 발송 로그(channel 'log')는 JSON 한 줄 형식을 쓴다 — notifyLog 참조.
// 어떤 로그에도 개인키·알림 시드·민감값을 남기지 않는다 (계획서 §5.3).

export type LogLevel = "info" | "debug";

let currentLevel: LogLevel = "info";

export function setLogLevel(level: LogLevel): void {
  currentLevel = level;
}

function ts(): string {
  return new Date().toISOString();
}

export function logInfo(message: string): void {
  console.log(`[${ts()}] INFO  ${message}`);
}

export function logWarn(message: string): void {
  console.warn(`[${ts()}] WARN  ${message}`);
}

export function logError(message: string, err?: unknown): void {
  const detail = err instanceof Error ? err.message : err !== undefined ? String(err) : "";
  console.error(`[${ts()}] ERROR ${message}${detail ? `: ${detail}` : ""}`);
  if (currentLevel === "debug" && err instanceof Error && err.stack) {
    console.error(err.stack);
  }
}

export function logDebug(message: string): void {
  if (currentLevel === "debug") {
    console.log(`[${ts()}] DEBUG ${message}`);
  }
}

// notification outbox channel 'log' — STRUCTURED 로그 JSON 한 줄 (§5.1 7항).
// 이벤트 메타만 담는다 (알림 시드·키 금지). 순서 보존을 위해 console.log 1회 호출.
export interface NotificationLogPayload {
  type: "notification";
  channel: string;
  notification_id: string;
  event_id: string;
  event_name: string;
  chain_id: string;
  block_number: string;
  request_id?: string;
  [key: string]: string | undefined;
}

export function notifyLog(payload: NotificationLogPayload): void {
  console.log(JSON.stringify(payload));
}
