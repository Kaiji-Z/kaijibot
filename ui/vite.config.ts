import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));

function normalizeBase(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return "/";
  }
  if (trimmed === "./") {
    return "./";
  }
  if (trimmed.endsWith("/")) {
    return trimmed;
  }
  return `${trimmed}/`;
}

// This app builds into dist/control-ui — the directory the Gateway serves by default. The
// gateway serves it from any base path, so every asset reference must be relative.
// During development the app talks to the isolated throwaway gateway (spec appendix C).
const DEV_GATEWAY_TARGET = process.env.KAIJIBOT_CONTROL_UI_DEV_GATEWAY ?? "http://127.0.0.1:18796";

export default defineConfig(() => {
  const envBase = process.env.KAIJIBOT_CONTROL_UI_BASE_PATH?.trim();
  const base = envBase ? normalizeBase(envBase) : "./";
  const proxyRule = { target: DEV_GATEWAY_TARGET, changeOrigin: false };
  return {
    base,
    publicDir: path.resolve(here, "public"),
    // KaTeX is imported the first time a formula shows (src/gateway/katex.runtime.ts). Left to
    // be discovered then, the dev server bundles it mid-session and reloads the page over a
    // second copy of React — the page comes up blank (seen 2026-12-27). Named here, it is
    // bundled from the start.
    optimizeDeps: { include: ["katex"] },
    build: {
      outDir: path.resolve(here, "../dist/control-ui"),
      emptyOutDir: true,
      sourcemap: true,
      chunkSizeWarningLimit: 1024,
    },
    server: {
      host: true,
      port: 5174,
      strictPort: true,
      proxy: {
        "/api": proxyRule,
        "/avatar": proxyRule,
        "/__kaijibot": proxyRule,
        "/ws": { ...proxyRule, ws: true },
      },
    },
    plugins: [react(), tailwindcss()],
  };
});
