import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * The web app lives in `web/` but the build is served by Express from
 * `web/dist` on the same origin as the API (AGENT.md §16). The dev server
 * proxies `/api` and the Socket.io handshake to the Node process so there is
 * only one token and one cookie-less auth path in development.
 */
export default defineConfig({
  root: "web",
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: false,
      },
      "/socket.io": {
        target: "http://localhost:3000",
        ws: true,
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
