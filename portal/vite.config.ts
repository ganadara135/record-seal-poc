// Record Seal Portal — Vite 설정 (P5)
//
// same-origin 전략 (D-045): Portal은 /api·/health 상대 경시로 API에 접근하고,
//Vite dev 서버가 컨테이너 네트워크의 backend로 프록시한다 → CORS 불필요(D-037 기본 닫힘 유지).
//프록시 대상: 컨테이너에서는 RS_PROXY_TARGET=http://backend:3000 (compose.dev.yaml),
//호스트 직접 실행(npm run portal)에서는 기본값 http://127.0.0.1:3000.

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const apiTarget = process.env.RS_PROXY_TARGET ?? "http://127.0.0.1:3000";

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
    // Vite 7의 Host 헤더 검증 — compose 네트워크 내부 이름(portal)과 컨테이너별 자동
    // 할당 호스트를 허용한다. 호스트 브라우저 접근(127.0.0.1:5173)은 기본 허용 목록에 포함된다.
    allowedHosts: ["portal", "localhost"],
    proxy: {
      "/api": { target: apiTarget, changeOrigin: true },
      "/health": { target: apiTarget, changeOrigin: true },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
