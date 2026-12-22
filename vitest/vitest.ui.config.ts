import { createScopedVitestConfig } from "./vitest.scoped-config.ts";
import { jsdomOptimizedDeps } from "./vitest.shared.config.ts";

// Referenced by scripts/test-projects.test-support.mjs (VITEST_CONFIG_BY_KIND.ui).
// Runs the Control UI (React) test lane from the repo root; it collects both .test.ts and
// .test.tsx. No browser lane on purpose: it needs Playwright binaries the isolated test HOME
// cannot see.
export default createScopedVitestConfig(["ui/src/**/*.test.{ts,tsx}"], {
  deps: jsdomOptimizedDeps,
  dir: "ui",
  environment: "jsdom",
  includeKaijiBotRuntimeSetup: false,
  isolate: true,
  name: "ui",
  passWithNoTests: true,
});
