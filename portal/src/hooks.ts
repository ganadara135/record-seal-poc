// Record Seal Portal — 공용 훅 (P5)

import { useEffect, useRef } from "react";

// 주기적 폴링 — 목록/대시보드 30초 새로고침, 데모·상세는 더 빠르게 사용.
// callback는 ref로 잡아 매 tick마다 최신 클로저를 호출한다.
export function usePolling(callback: () => void, intervalMs: number, enabled = true): void {
  const ref = useRef(callback);
  ref.current = callback;
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => ref.current(), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, enabled]);
}
