import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Carries the isolated home through the process, so a second evaluation of
 * the config in the same process reuses the first directory.
 */
export const ISOLATED_HOME_ENV = "KAIJIBOT_VITEST_HOME";

/**
 * Points `HOME` and `USERPROFILE` at a fresh temp directory for the rest of the
 * process, so a test run reads and writes nothing under the real home: not the
 * default `~/.kaijibot` (config, credentials, sessions), not the config lookup
 * that prefers an existing config there, not a literal `~/.kaijibot/...` (the
 * exec-approval file), and not the places that resolve paths through
 * `os.homedir()`.
 *
 * Call it from the vitest config, in the main process, before any worker
 * starts. `os.homedir()` inside a worker thread reads the process environment,
 * which only the main thread can change — setting `HOME` in a setup file or in
 * a test moves `process.env.HOME` but leaves `os.homedir()` on the real home.
 * `test/setup-state-dir-isolation.ts` keeps the per-environment
 * `KAIJIBOT_STATE_DIR` rule; this function does not touch it.
 *
 * A live run (`KAIJIBOT_LIVE_TEST=1`) keeps the real home: its suites are
 * opt-in and need the real credentials. A `KAIJIBOT_HOME` the caller exported
 * is honored by the code that reads it and is not moved here.
 *
 * Returns the isolated home, or undefined in a live run.
 */
export function isolateHomeDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.KAIJIBOT_LIVE_TEST === "1") {
    return undefined;
  }
  const existing = env[ISOLATED_HOME_ENV];
  if (existing) {
    env.HOME = existing;
    env.USERPROFILE = existing;
    return existing;
  }
  const home = mkdtempSync(join(tmpdir(), "kaijibot-vitest-home-"));
  mkdirSync(join(home, ".kaijibot"), { recursive: true });
  env[ISOLATED_HOME_ENV] = home;
  env.HOME = home;
  env.USERPROFILE = home;
  return home;
}
