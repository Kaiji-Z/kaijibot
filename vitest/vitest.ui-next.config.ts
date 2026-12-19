import { createScopedVitestConfig } from "./vitest.scoped-config.ts";
import { jsdomOptimizedDeps } from "./vitest.shared.config.ts";

// Referenced by scripts/test-projects.test-support.mjs (VITEST_CONFIG_BY_KIND.uiNext).
// Runs the new Control UI (ui-next) test lane from the repo root. There is no browser lane on
// purpose: the old ui/ lane's browser project cannot find the Playwright binaries under the
// isolated test HOME.
export default createScopedVitestConfig(["ui-next/src/**/*.test.{ts,tsx}"], {
  deps: jsdomOptimizedDeps,
  dir: "ui-next",
  environment: "jsdom",
  includeKaijiBotRuntimeSetup: false,
  isolate: true,
  name: "ui-next",
  passWithNoTests: true,
});
