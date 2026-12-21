// Record Seal Portal — 초경량 해시 라우터 (P5, D-044: react-router 미사용)
//
// 라우트: #/ (Dashboard) · #/audit (Audit 목록) · #/requests/:id (상세+Action) · #/demo (데모) · #/flow (전체 흐름 안내)
// 해시 라우팅을 쓰는 이유: 정적 서빙에서도 동작하고, 의존성 없이 ~40줄로 끝난다.

import { useEffect, useState } from "react";

export type Route =
  | { name: "dashboard" }
  | { name: "audit"; status?: string }
  | { name: "request"; id: string }
  | { name: "demo" }
  | { name: "flow" }
  | { name: "notFound"; path: string };

const REQUEST_ID_RE = /^0x[0-9a-fA-F]{64}$/;
const AUDIT_STATUSES = new Set(["pending", "acknowledged", "vetoed", "executed"]);

export function parseHash(raw: string): Route {
  const path = raw.replace(/^#/, "");
  const segments = path.split("/").filter((s) => s.length > 0);
  if (segments.length === 0) return { name: "dashboard" };
  if (segments[0] === "audit" && segments.length === 1) return { name: "audit" };
  if (segments[0] === "audit" && segments.length === 2 && AUDIT_STATUSES.has(segments[1])) {
    return { name: "audit", status: segments[1] };
  }
  if (segments[0] === "requests" && segments.length === 2 && REQUEST_ID_RE.test(segments[1])) {
    return { name: "request", id: segments[1].toLowerCase() };
  }
  if (segments[0] === "demo" && segments.length === 1) return { name: "demo" };
  if (segments[0] === "flow" && segments.length === 1) return { name: "flow" };
  return { name: "notFound", path };
}

export function navigate(path: string): void {
  window.location.hash = path.startsWith("#") ? path : `#${path}`;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = (): void => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
