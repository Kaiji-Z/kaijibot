import { rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveDefaultConfigCandidates, resolveStateDir } from "../../src/config/paths.js";
import { expandHomePrefix } from "../../src/infra/home-dir.js";
import { ISOLATED_HOME_ENV, isolateHomeDir } from "./test-home-isolation.js";

const REAL_HOME = "/home/of/the/developer";
const HOME_PREFIX = "kaijibot-vitest-home-";

// Only the directories this file created are removed afterwards.
const created: string[] = [];

function isolate(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  isolateHomeDir(env);
  const home = env[ISOLATED_HOME_ENV];
  if (home?.startsWith(tmpdir())) {
    created.push(home);
  }
  return env;
}

afterEach(() => {
  for (const dir of created.splice(0).toReversed()) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("isolateHomeDir", () => {
  it("moves every home-derived path out of the real home", () => {
    const env = isolate({ HOME: REAL_HOME, USERPROFILE: REAL_HOME });
    const home = env.HOME ?? "";
    expect(home.startsWith(join(tmpdir(), HOME_PREFIX))).toBe(true);
    expect(env.USERPROFILE).toBe(home);
    expect(statSync(join(home, ".kaijibot")).isDirectory()).toBe(true);
    // The leak this guards against: a literal `~/.kaijibot/...` (exec approvals).
    expect(expandHomePrefix("~/.kaijibot/exec-approvals.json", { env })).toBe(
      join(home, ".kaijibot", "exec-approvals.json"),
    );
    // Without a state-dir override the state dir follows the home.
    expect(resolveStateDir(env)).toBe(join(home, ".kaijibot"));
    // The config lookup prefers an existing config in the default home.
    const candidates = resolveDefaultConfigCandidates(env);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((candidate) => !candidate.startsWith(REAL_HOME))).toBe(true);
  });

  it("reuses the first directory when called again with the same environment", () => {
    const env = isolate({ HOME: REAL_HOME });
    const first = env.HOME;
    expect(isolateHomeDir(env)).toBe(first);
    expect(env.HOME).toBe(first);
    expect(env.USERPROFILE).toBe(first);
  });

  it("puts HOME back on the isolated directory when something else moved it", () => {
    const env = isolate({ HOME: REAL_HOME });
    const home = env.HOME ?? "";
    env.HOME = REAL_HOME;
    expect(isolateHomeDir(env)).toBe(home);
    expect(env.HOME).toBe(home);
  });

  it("gives an environment without the marker a directory of its own", () => {
    const first = isolate({ HOME: REAL_HOME }).HOME;
    const second = isolate({ HOME: REAL_HOME }).HOME;
    expect(second).not.toBe(first);
  });

  it("keeps the real home in a live run", () => {
    const env: NodeJS.ProcessEnv = {
      HOME: REAL_HOME,
      USERPROFILE: REAL_HOME,
      KAIJIBOT_LIVE_TEST: "1",
    };
    expect(isolateHomeDir(env)).toBeUndefined();
    expect(env.HOME).toBe(REAL_HOME);
    expect(env.USERPROFILE).toBe(REAL_HOME);
    expect(env[ISOLATED_HOME_ENV]).toBeUndefined();
  });

  it("leaves KAIJIBOT_STATE_DIR and KAIJIBOT_CONFIG_PATH to the caller", () => {
    const env = isolate({
      HOME: REAL_HOME,
      KAIJIBOT_STATE_DIR: "/caller/state",
      KAIJIBOT_CONFIG_PATH: "/caller/kaijibot.json",
    });
    expect(env.KAIJIBOT_STATE_DIR).toBe("/caller/state");
    expect(env.KAIJIBOT_CONFIG_PATH).toBe("/caller/kaijibot.json");
    expect(resolveStateDir(env)).toBe("/caller/state");
  });

  // The config calls isolateHomeDir() before any worker starts. Inside a
  // worker thread os.homedir() reads the process environment, so it equals
  // process.env.HOME only when the redirect happened in the main process —
  // a setup file or a test setting HOME would leave os.homedir() behind.
  it("runs this file on an isolated home that os.homedir() agrees with", () => {
    const home = process.env[ISOLATED_HOME_ENV];
    expect(home?.startsWith(join(tmpdir(), HOME_PREFIX))).toBe(true);
    expect(process.env.HOME).toBe(home);
    expect(statSync(join(home ?? "", ".kaijibot")).isDirectory()).toBe(true);
    expect(homedir()).toBe(home);
  });
});
