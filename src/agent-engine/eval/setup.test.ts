import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  NOT_COPIED,
  applyEvalOverrides,
  resolveEvalHome,
  rewritePaths,
  setupEvalCopy,
} from "./setup.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** A state directory with the paths and entries the copy must handle. */
function fakeState(): { root: string; realHome: string; realStateDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "eval-setup-"));
  dirs.push(root);
  const realHome = path.join(root, "home");
  const realStateDir = path.join(realHome, ".kaijibot");
  write(
    path.join(realStateDir, "kaijibot.json"),
    `${JSON.stringify({
      agents: {
        defaults: { model: { primary: "zai/glm-5.3-flash" }, workspace: "~/.kaijibot/workspace" },
      },
      channels: { feishu: { enabled: true, appId: "cli_placeholder" } },
      plugins: { entries: { zai: { enabled: true } } },
      cognitive: { tasks: { enabled: true } },
    })}\n`,
  );
  write(
    path.join(realStateDir, "agents", "main", "sessions", "sessions.json"),
    `${JSON.stringify({
      "agent:main:main": {
        sessionId: "s1",
        sessionFile: path.join(realStateDir, "agents", "main", "sessions", "s1.jsonl"),
      },
    })}\n`,
  );
  write(path.join(realStateDir, "agents", "main", "sessions", "s1.jsonl"), "");
  write(path.join(realStateDir, "workspace", "AGENTS.md"), "# guides\n");
  write(path.join(realStateDir, "sherpa-speech", "model.bin"), "not copied");
  write(path.join(realStateDir, "delivery-queue", "queued.json"), "{}");
  write(path.join(realStateDir, "logs", "gateway.log"), "not copied");
  return { root, realHome, realStateDir };
}

describe("rewritePaths", () => {
  it("moves strings under the real state directory into the copy and counts them", () => {
    const result = rewritePaths(
      {
        a: "/real/.kaijibot/sessions/one.jsonl",
        b: ["/real/.kaijibot", "/elsewhere/x", 7],
        c: { d: "/real/.kaijibot-other/stays" },
        e: null,
      },
      "/real/.kaijibot",
      "/copy/.kaijibot",
    );
    expect(result.moved).toBe(2);
    expect(result.value).toEqual({
      a: "/copy/.kaijibot/sessions/one.jsonl",
      b: ["/copy/.kaijibot", "/elsewhere/x", 7],
      c: { d: "/real/.kaijibot-other/stays" },
      e: null,
    });
  });
});

describe("applyEvalOverrides", () => {
  it("keeps the cognitive layer on, switches off what it does between turns, and sets the loop switches", () => {
    const config: Record<string, unknown> = {
      cognitive: { enabled: false, evolution: { enabled: true } },
      agents: { defaults: { loop: { existing: false } } },
    };
    const changes = applyEvalOverrides(config, { stableSystemPrompt: true });
    expect(config.cognitive).toEqual({
      enabled: true,
      evolution: { enabled: false },
      proactive: { enabled: false },
      tasks: { enabled: false },
    });
    const defaults = (config.agents as { defaults: { loop: Record<string, unknown> } }).defaults;
    expect(defaults.loop).toEqual({ existing: false, stageTiming: true, stableSystemPrompt: true });
    expect(changes.some((change) => change.includes("stableSystemPrompt"))).toBe(true);
  });
});

describe("resolveEvalHome", () => {
  it("accepts a plain label under the cache directory", () => {
    expect(resolveEvalHome(path.join(os.homedir(), ".cache", "kaijibot-eval"), "final-2")).toBe(
      path.join(os.homedir(), ".cache", "kaijibot-eval", "final-2"),
    );
  });

  it("refuses a label with path characters and a root outside the cache directory", () => {
    const root = path.join(os.homedir(), ".cache", "kaijibot-eval");
    expect(() => resolveEvalHome(root, "../escape")).toThrow(/the label may only use/);
    expect(() => resolveEvalHome(root, "a/b")).toThrow(/the label may only use/);
    expect(() => resolveEvalHome("/tmp", "x")).toThrow(/refusing to place eval copies/);
  });
});

describe("setupEvalCopy", () => {
  it("copies what the eval needs, sanitizes the config, moves the session paths and writes the seeds", () => {
    const { root, realHome, realStateDir } = fakeState();
    const homeDir = path.join(root, "evalhome");
    const copy = setupEvalCopy({
      homeDir,
      realStateDir,
      realHome,
      port: 18797,
      token: "placeholder-token",
      loopSwitches: {},
      seedFiles: [{ relativePath: "workspace/eval-seed.md", content: "seeded\n" }],
    });
    const stateDir = copy.stateDir;
    expect(stateDir).toBe(path.join(homeDir, ".kaijibot"));
    for (const entry of NOT_COPIED.filter((name) => name !== "delivery-queue")) {
      expect(fs.existsSync(path.join(stateDir, entry)), entry).toBe(false);
    }
    expect(fs.existsSync(path.join(stateDir, "delivery-queue"))).toBe(true);
    expect(fs.readdirSync(path.join(stateDir, "delivery-queue"))).toEqual([]);
    expect(fs.existsSync(path.join(stateDir, "workspace", "AGENTS.md"))).toBe(true);
    expect(fs.readFileSync(path.join(stateDir, "workspace", "eval-seed.md"), "utf8")).toBe(
      "seeded\n",
    );
    expect(copy.copiedEntries).toBe(
      fs.readdirSync(realStateDir).filter((entry) => !NOT_COPIED.includes(entry)).length,
    );

    const config = JSON.parse(
      fs.readFileSync(path.join(stateDir, "kaijibot.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(config.channels).toEqual({ feishu: { enabled: false, appId: "cli_placeholder" } });
    expect(config.cognitive).toMatchObject({ enabled: true, proactive: { enabled: false } });
    expect(config.gateway).toMatchObject({ port: 18797, bind: "loopback" });
    const defaults = (config.agents as { defaults: Record<string, unknown> }).defaults;
    expect(defaults.loop).toEqual({ stageTiming: true });
    expect(defaults.workspace).toBe(path.join(stateDir, "workspace"));

    const store = JSON.parse(
      fs.readFileSync(path.join(stateDir, "agents", "main", "sessions", "sessions.json"), "utf8"),
    ) as Record<string, { sessionFile: string }>;
    expect(store["agent:main:main"]?.sessionFile).toBe(
      path.join(stateDir, "agents", "main", "sessions", "s1.jsonl"),
    );
    expect(copy.changes.some((change) => change.includes("1 absolute path(s) moved"))).toBe(true);
  });

  it("refuses a home inside the real state directory and a state directory without a config", () => {
    const { root, realStateDir } = fakeState();
    expect(() =>
      setupEvalCopy({
        homeDir: path.join(realStateDir, "copy"),
        realStateDir,
        realHome: root,
        port: 18797,
        token: "placeholder-token",
        loopSwitches: {},
        seedFiles: [],
      }),
    ).toThrow(/must not live under the real state directory/);
    const empty = path.join(root, "empty");
    fs.mkdirSync(empty);
    expect(() =>
      setupEvalCopy({
        homeDir: path.join(root, "copy2"),
        realStateDir: empty,
        realHome: root,
        port: 18797,
        token: "placeholder-token",
        loopSwitches: {},
        seedFiles: [],
      }),
    ).toThrow(/not a state directory/);
  });

  it("refuses a seed file that escapes the copy", () => {
    const { root, realHome, realStateDir } = fakeState();
    expect(() =>
      setupEvalCopy({
        homeDir: path.join(root, "copy3"),
        realStateDir,
        realHome,
        port: 18797,
        token: "placeholder-token",
        loopSwitches: {},
        seedFiles: [{ relativePath: "../outside.md", content: "x" }],
      }),
    ).toThrow(/escapes the copy/);
  });
});
