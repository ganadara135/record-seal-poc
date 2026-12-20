// Record Seal Read API — 로그 헬퍼 (P4-c)
//
// monitor/src/log.ts와 동일한 패턴을 워크스페이스 간 공유 없이 복사했다 (D-034):
// 모노레포 공통 패키지(packages/shared) 없이 중복을 허용하는 것이 의존성·빌드 결합
// 측면에서 낫다고 판단. 양쪽의 포맷([ISO] LEVEL message)은 유지한다.
// 어떤 로그에도 개인키·민감값을 남기지 않는다 (계획서 §5.3).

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
