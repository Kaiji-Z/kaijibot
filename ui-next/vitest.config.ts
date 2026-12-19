import { defineConfig } from "vitest/config";
import { jsdomOptimizedDeps, resolveDefaultVitestPool } from "../vitest/vitest.shared.config.ts";

// In-package test run (`pnpm --dir ui-next test`). The repo-root lane is
// vitest/vitest.ui-next.config.ts (`pnpm test ui-next/src`); both collect the same files. No
// browser lane on purpose: it needs Playwright binaries that the isolated test HOME cannot see.
export default defineConfig({
  test: {
    isolate: true,
    pool: resolveDefaultVitestPool(),
    deps: jsdomOptimizedDeps,
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
