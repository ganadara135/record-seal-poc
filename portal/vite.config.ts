// Record Seal Portal — Vite 설정 (P5)
//
// same-origin 전략 (D-045): Portal은 /api·/health 상대 경시로 API에 접근하고,
//Vite dev 서버가 컨테이너 네트워크의 backend로 프록시한다 → CORS 불필요(D-037 기본 닫힘 유지).
//프록시 대상: 컨테이너에서는 RS_PROXY_TARGET=http://backend:3000 (compose.dev.yaml),
//호스트 직접 실행(npm run portal)에서는 기본값 http://127.0.0.1:3000.

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const apiTarget = process.env.RS_PROXY_TARGET ?? "http://127.0.0.1:3000";

// Host 헤더 허용 목록 — compose 네트워크 내부 이름(portal)·로컬 접근·운영 리버스 프록시 origin
// (demo.sas-security.site — P7, Coolify/Traefik이 portal로 중계. docs/P7-DEPLOY-PLAN.md §3).
const allowedHosts = ["portal", "localhost", "demo.sas-security.site"];

export default defineConfig({
  plugins: [react()],
  server: {
    // 컨테이너에서 호스트 접근 — 0.0.0.0 바인드 (호스트 노출은 compose가 127.0.0.1로 한정, D-038 계승)
    host: true,
    port: 5173,
    strictPort: true,
    // Docker Desktop(Windows) bind mount는 파일 변경 이벤트가 신뢰적으로 전달되지 않을 수 있다
    // — HMR은 폴링으로 고정한다 (의사결정 D-046).
    watch: { usePolling: true, interval: 500 },
    allowedHosts,
    proxy: {
      "/api": { target: apiTarget, changeOrigin: true },
      "/health": { target: apiTarget, changeOrigin: true },
    },
  },
  preview: {
    // P7 운영 — vite preview가 빌드 산출물(dist)을 정적 서빙한다 (docker/Dockerfile.portal CMD).
    // /api·/health·/rpc 라우팅은 리버스 프록시(Coolify)가 처리한다 — preview 프록시는 없다.
    host: true,
    port: 5173,
    strictPort: true,
    allowedHosts,
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
