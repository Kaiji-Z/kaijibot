/**
 * The engine's settings manager against the real one (pi-coding-agent 0.79.4).
 *
 * pi is the reference for as long as it is installed: both managers get the
 * same settings files, snapshots and calls, and must answer the same way and
 * leave the same files behind. This file retires together with the loop-layer
 * packages; `settings.test.ts` then keeps the engine's own behavior pinned.
 */

import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsManager as PiSettingsManager } from "../agents/pi-embedded-runner/pi-reference.test-support.js";
import type { Settings, SettingsManagerCreateOptions } from "./settings-types.js";
import { SettingsManager } from "./settings.js";

/** Either engine's manager, limited to what the comparison calls. */
type AnyManager = SettingsManager | PiSettingsManager;

type World = {
  root: string;
  cwd: string;
  agentDir: string;
  globalPath: string;
  projectPath: string;
};

/** A settings file: its JSON as an object, or its exact text. */
type FileContent = string | object;

type Layout = [name: string, global?: FileContent, project?: FileContent];

type Build = (world: World, options?: SettingsManagerCreateOptions) => AnyManager;

const builds: Array<[name: string, build: Build]> = [
  ["engine", (world, options) => SettingsManager.create(world.cwd, world.agentDir, options)],
  ["pi", (world, options) => PiSettingsManager.create(world.cwd, world.agentDir, options)],
];

/**
 * Every method the engine's manager has. Each one is a method of pi's manager
 * too, and no name is shared with a method the engine did not port.
 */
const PORTED_METHODS = [
  "applyOverrides",
  "drainErrors",
  "enqueueWrite",
  "flush",
  "getBlockImages",
  "getBranchSummarySettings",
  "getBranchSummarySkipPrompt",
  "getCompactionEnabled",
  "getCompactionKeepRecentTokens",
  "getCompactionReserveTokens",
  "getCompactionSettings",
  "getDefaultModel",
  "getDefaultProvider",
  "getDefaultThinkingLevel",
  "getEnableInstallTelemetry",
  "getEnableSkillCommands",
  "getEnabledModels",
  "getExtensionPaths",
  "getFollowUpMode",
  "getGlobalSettings",
  "getHideThinkingBlock",
  "getHttpIdleTimeoutMs",
  "getImageAutoResize",
  "getPackages",
  "getProjectSettings",
  "getPromptTemplatePaths",
  "getProviderRetrySettings",
  "getRetryEnabled",
  "getRetrySettings",
  "getSessionDir",
  "getShellCommandPrefix",
  "getShellPath",
  "getSkillPaths",
  "getSteeringMode",
  "getThinkingBudgets",
  "getTransport",
  "getWebSocketConnectTimeoutMs",
  "markModified",
  "persistScopedSettings",
  "recordError",
  "reload",
  "save",
  "setCompactionEnabled",
];

const GETTER_NAMES = Object.getOwnPropertyNames(SettingsManager.prototype)
  .filter((name) => name.startsWith("get"))
  .toSorted();

const FULL_SETTINGS: Settings = {
  lastChangelogVersion: "0.1.0",
  defaultProvider: "zai",
  defaultModel: "glm-5.3",
  defaultThinkingLevel: "high",
  transport: "websocket",
  steeringMode: "all",
  followUpMode: "one-at-a-time",
  theme: "dark",
  compaction: { enabled: false, reserveTokens: 1234, keepRecentTokens: 5678 },
  branchSummary: { reserveTokens: 4321, skipPrompt: true },
  retry: {
    enabled: false,
    maxRetries: 7,
    baseDelayMs: 321,
    provider: { timeoutMs: 111, maxRetries: 2, maxRetryDelayMs: 222 },
  },
  hideThinkingBlock: true,
  shellPath: "/bin/zsh",
  quietStartup: true,
  defaultProjectTrust: "never",
  shellCommandPrefix: "cd /tmp &&",
  npmCommand: ["bun"],
  collapseChangelog: true,
  enableInstallTelemetry: false,
  enableAnalytics: true,
  trackingId: "tracking-1",
  packages: ["pkg-a", { source: "pkg-b", extensions: ["a.ts"] }],
  extensions: ["/ext/a.ts"],
  skills: ["/skills/a"],
  prompts: ["/prompts/a.md"],
  themes: ["/themes/a.json"],
  enableSkillCommands: false,
  terminal: {
    showImages: false,
    imageWidthCells: 80,
    clearOnShrink: true,
    showTerminalProgress: true,
  },
  images: { autoResize: false, blockImages: true },
  enabledModels: ["zai/*"],
  doubleEscapeAction: "fork",
  treeFilterMode: "no-tools",
  thinkingBudgets: { minimal: 1, low: 2, medium: 3, high: 4 },
  editorPaddingX: 2,
  autocompleteMaxVisible: 9,
  showHardwareCursor: true,
  markdown: { codeBlockIndent: "    " },
  warnings: { anthropicExtraUsage: true },
  sessionDir: "~/sessions",
  httpIdleTimeoutMs: 120_000,
  websocketConnectTimeoutMs: 5000,
};

/** Legacy field shapes, as an old settings file still holds them. */
const LEGACY_SHAPES = {
  queueMode: "all",
  websockets: false,
  skills: { enableSkillCommands: false, customDirectories: ["/skills/old"] },
  retry: { maxRetries: 5, maxDelayMs: 44 },
} as unknown as Settings;

const LAYOUTS: Layout[] = [
  ["no settings file", undefined, undefined],
  ["empty files", {}, {}],
  ["a global file only", { compaction: { reserveTokens: 20_000 }, retry: { maxRetries: 5 } }],
  [
    "a project file only",
    undefined,
    { compaction: { keepRecentTokens: 30_000 }, steeringMode: "all" },
  ],
  [
    "both files, merged one level deep",
    {
      compaction: { reserveTokens: 1, keepRecentTokens: 2, enabled: true },
      retry: { maxRetries: 4, provider: { timeoutMs: 9 } },
    },
    { compaction: { keepRecentTokens: 3 }, retry: { baseDelayMs: 100 } },
  ],
  [
    "a field neither engine reads",
    { someFutureField: { a: 1 }, terminal: { showImages: false } },
    { other: [1] },
  ],
  ["an invalid global file", "{ not json", { compaction: { enabled: false } }],
  ["an invalid project file", { compaction: { enabled: false } }, "{ not json"],
  ["two invalid files", "{", "["],
  ["a blank global file", "", undefined],
  ["a whitespace global file", "   \n", undefined],
  ["an array as the global file", [], undefined],
  ["null as the global file", "null", undefined],
  ["a number as the project file", undefined, "42"],
  ["a string as the project file", undefined, '"text"'],
  ["true as the global file", "true", undefined],
  ["queueMode", { queueMode: "all" }],
  ["queueMode beside steeringMode", { queueMode: "all", steeringMode: "one-at-a-time" }],
  ["websockets true", { websockets: true }],
  ["websockets false", { websockets: false }],
  ["websockets that is not a flag", { websockets: "yes" }],
  ["websockets beside transport", { websockets: true, transport: "sse" }],
  [
    "the skills object with directories",
    { skills: { enableSkillCommands: false, customDirectories: ["/a"] } },
  ],
  ["the skills object without directories", { skills: { enableSkillCommands: false } }],
  ["the skills object without the flag", { skills: {} }],
  ["the skills array", { skills: ["/kept"] }],
  ["skills as a string", { skills: "/kept" }],
  [
    "the flag set beside the skills object",
    { enableSkillCommands: true, skills: { enableSkillCommands: false } },
  ],
  ["retry.maxDelayMs", { retry: { maxRetries: 2, maxDelayMs: 1234 } }],
  [
    "retry.maxDelayMs beside a provider delay",
    { retry: { maxDelayMs: 1234, provider: { maxRetryDelayMs: 5 } } },
  ],
  [
    "retry.maxDelayMs beside a null provider delay",
    { retry: { maxDelayMs: 1234, provider: { maxRetryDelayMs: null } } },
  ],
  ["retry.maxDelayMs that is not a number", { retry: { maxDelayMs: "7" } }],
  ["retry as an array", { retry: [1, 2] }],
  ["retry.provider as an array", { retry: { maxDelayMs: 5, provider: [1] } }],
  ["every default applies", { transport: null, steeringMode: "", followUpMode: null }],
  ["httpIdleTimeoutMs", { httpIdleTimeoutMs: 1500 }],
  ["httpIdleTimeoutMs 0", { httpIdleTimeoutMs: 0 }],
  ["httpIdleTimeoutMs negative", { httpIdleTimeoutMs: -1 }],
  ["httpIdleTimeoutMs disabled", { httpIdleTimeoutMs: "disabled" }],
  ["httpIdleTimeoutMs as a numeric string", { httpIdleTimeoutMs: "2500" }],
  ["httpIdleTimeoutMs as a blank string", { httpIdleTimeoutMs: "" }],
  ["httpIdleTimeoutMs as a word", { httpIdleTimeoutMs: "soon" }],
  ["websocketConnectTimeoutMs", { websocketConnectTimeoutMs: 700 }],
  ["websocketConnectTimeoutMs negative", { websocketConnectTimeoutMs: -5 }],
  ["thinking budgets", { thinkingBudgets: { low: 1024, medium: 4096 } }],
  ["images", { images: { blockImages: true, autoResize: false } }],
  [
    "resource lists",
    {
      packages: ["pkg-a", { source: "pkg-b", skills: ["a"] }],
      extensions: ["/ext/a.ts"],
      skills: ["/skills/a"],
      prompts: ["/prompts/a.md"],
      enableSkillCommands: false,
      enabledModels: ["zai/*"],
    },
  ],
  [
    "agent defaults",
    {
      defaultProvider: "zai",
      defaultModel: "glm-5.3",
      defaultThinkingLevel: "xhigh",
      hideThinkingBlock: true,
      enableInstallTelemetry: false,
      shellPath: "/bin/zsh",
      shellCommandPrefix: "cd /x &&",
      sessionDir: "~/sessions",
    },
  ],
  ["the legacy shapes together", LEGACY_SHAPES, undefined],
];

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function writeSettingsFile(
  filePath: string,
  content: FileContent | undefined,
): Promise<void> {
  if (content === undefined) {
    return;
  }
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(
    filePath,
    typeof content === "string" ? content : JSON.stringify(content, null, 2),
  );
}

async function makeWorld(
  files: { global?: FileContent; project?: FileContent } = {},
): Promise<World> {
  const root = await mkdtemp(path.join(tmpdir(), "kaijibot-settings-"));
  roots.push(root);
  const cwd = path.join(root, "workspace");
  const agentDir = path.join(root, "agent");
  await mkdir(cwd);
  await mkdir(agentDir);
  const world = {
    root,
    cwd,
    agentDir,
    globalPath: path.join(agentDir, "settings.json"),
    projectPath: path.join(cwd, ".pi", "settings.json"),
  };
  await writeSettingsFile(world.globalPath, files.global);
  await writeSettingsFile(world.projectPath, files.project);
  return world;
}

/** Every getter's answer; a getter that throws answers with its message. */
function readGetters(manager: AnyManager): Record<string, unknown> {
  const view: Record<string, unknown> = {};
  const methods = manager as unknown as Record<string, () => unknown>;
  for (const name of GETTER_NAMES) {
    try {
      view[name] = methods[name]();
    } catch (error) {
      view[name] = { throws: (error as Error).message };
    }
  }
  return view;
}

type DrainedError = { scope: string; message: string };

function drainedErrors(manager: AnyManager): DrainedError[] {
  const drained: DrainedError[] = [];
  for (const { scope, error } of manager.drainErrors()) {
    drained.push({ scope, message: error.message });
  }
  return drained;
}

function expectSameRead(world: World, options?: SettingsManagerCreateOptions): void {
  const [engine, pi] = builds.map(([, build]) => build(world, options));
  const expected = readGetters(pi);
  expect(readGetters(engine)).toEqual(expected);
  expect(drainedErrors(engine)).toEqual(drainedErrors(pi));
}

/** No lock directory or temporary file stays anywhere under the world. */
async function expectNoLockLeft(world: World): Promise<void> {
  const left: string[] = [];
  for (const dir of [world.agentDir, path.dirname(world.projectPath), world.cwd]) {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      // The directory was never created
      continue;
    }
    left.push(...entries.filter((entry) => entry.endsWith(".lock") || entry.endsWith(".tmp")));
  }
  expect(left).toEqual([]);
}

describe("the ported surface", () => {
  it("is exactly the methods of pi's manager that the engine ported", () => {
    const engineNames = new Set(Object.getOwnPropertyNames(SettingsManager.prototype));
    const piNames = new Set(Object.getOwnPropertyNames(PiSettingsManager.prototype));
    const shared = [...piNames]
      .filter((name) => name !== "constructor" && engineNames.has(name))
      .toSorted();
    expect(shared).toEqual(PORTED_METHODS);
    expect(GETTER_NAMES).toEqual(PORTED_METHODS.filter((name) => name.startsWith("get")));
    for (const name of ["create", "fromStorage", "inMemory"]) {
      expect(name in SettingsManager, name).toBe(true);
      expect(name in PiSettingsManager, name).toBe(true);
    }
  });
});

describe("settings files", () => {
  it.each(LAYOUTS)("read the same on both engines: %s", async (_name, global, project) => {
    const world = await makeWorld({ global, project });
    expectSameRead(world);
    await expectNoLockLeft(world);
  });

  it("merge a nested object one level deep, the project file over the global one", async () => {
    const world = await makeWorld({
      global: {
        compaction: { reserveTokens: 1000, keepRecentTokens: 2000, enabled: true },
        retry: { maxRetries: 4, provider: { timeoutMs: 9000 } },
      },
      project: { compaction: { keepRecentTokens: 3000 }, retry: { baseDelayMs: 100 } },
    });
    for (const [, build] of builds) {
      const manager = build(world);
      expect(manager.getCompactionSettings()).toEqual({
        enabled: true,
        reserveTokens: 1000,
        keepRecentTokens: 3000,
      });
      expect(manager.getRetrySettings()).toEqual({
        enabled: true,
        maxRetries: 4,
        baseDelayMs: 100,
      });
      expect(manager.getProviderRetrySettings()).toEqual({
        timeoutMs: 9000,
        maxRetryDelayMs: 60000,
      });
    }
    expectSameRead(world);
  });

  it("apply pi's defaults when the files hold no value", async () => {
    const world = await makeWorld();
    const [engine, pi] = builds.map(([, build]) => build(world));
    const expected = {
      getCompactionSettings: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 },
      getRetrySettings: { enabled: true, maxRetries: 3, baseDelayMs: 2000 },
      getProviderRetrySettings: { maxRetryDelayMs: 60000 },
      getHttpIdleTimeoutMs: 300_000,
      getWebSocketConnectTimeoutMs: undefined,
      getSteeringMode: "one-at-a-time",
      getFollowUpMode: "one-at-a-time",
      getTransport: "auto",
      getEnableInstallTelemetry: true,
      getEnableSkillCommands: true,
      getBlockImages: false,
      getImageAutoResize: true,
      getPackages: [],
      getExtensionPaths: [],
      getSkillPaths: [],
      getPromptTemplatePaths: [],
      getBranchSummarySettings: { reserveTokens: 16384, skipPrompt: false },
      getGlobalSettings: {},
      getProjectSettings: {},
    };
    expect(readGetters(engine)).toMatchObject(expected);
    expect(readGetters(pi)).toMatchObject(expected);
  });

  it("move the legacy field shapes to the current format", async () => {
    const world = await makeWorld({ global: LEGACY_SHAPES });
    const expectedGlobal = {
      steeringMode: "all",
      transport: "sse",
      enableSkillCommands: false,
      skills: ["/skills/old"],
      retry: { maxRetries: 5, provider: { maxRetryDelayMs: 44 } },
    };
    for (const [, build] of builds) {
      const manager = build(world);
      expect(manager.getGlobalSettings()).toEqual(expectedGlobal);
      expect(manager.getTransport()).toBe("sse");
      expect(manager.getProviderRetrySettings().maxRetryDelayMs).toBe(44);
      expect(manager.getSkillPaths()).toEqual(["/skills/old"]);
    }
  });

  it("do not read the project settings of a project that is not trusted", async () => {
    const world = await makeWorld({
      global: { compaction: { reserveTokens: 1000 } },
      project: { compaction: { reserveTokens: 9000, enabled: false } },
    });
    for (const [, build] of builds) {
      const manager = build(world, { projectTrusted: false });
      expect(manager.getProjectSettings()).toEqual({});
      expect(manager.getCompactionSettings()).toEqual({
        enabled: true,
        reserveTokens: 1000,
        keepRecentTokens: 20000,
      });
      expect(drainedErrors(manager)).toEqual([]);
    }
    expectSameRead(world, { projectTrusted: false });
  });

  it("report a file that cannot be read once, with the same message", async () => {
    const world = await makeWorld({ global: "{ not json", project: "{ also not" });
    for (const [, build] of builds) {
      const manager = build(world);
      const errors = drainedErrors(manager);
      expect(errors.map(({ scope }) => scope)).toEqual(["global", "project"]);
      expect(drainedErrors(manager)).toEqual([]);
    }
    expectSameRead(world);
  });
});

describe("prepared snapshots", () => {
  const snapshots: Array<[name: string, settings: Partial<Settings>]> = [
    ["no settings", {}],
    ["every field set", FULL_SETTINGS],
    ["compaction thresholds", { compaction: { reserveTokens: 9000, keepRecentTokens: 8000 } }],
    ["the legacy shapes", LEGACY_SHAPES],
    ["undefined values", { theme: undefined, compaction: { reserveTokens: undefined } }],
  ];

  it.each(snapshots)("answer the same from an in-memory manager: %s", (_name, snapshot) => {
    const engine = SettingsManager.inMemory(snapshot);
    const pi = PiSettingsManager.inMemory(snapshot);
    expect(readGetters(engine)).toEqual(readGetters(pi));
    expect(drainedErrors(engine)).toEqual(drainedErrors(pi));
  });

  it("keep the global snapshot and no project settings", () => {
    const engine = SettingsManager.inMemory(FULL_SETTINGS);
    const pi = PiSettingsManager.inMemory(FULL_SETTINGS);
    expect(engine.getGlobalSettings()).toEqual(JSON.parse(JSON.stringify(FULL_SETTINGS)));
    expect(engine.getGlobalSettings()).toEqual(pi.getGlobalSettings());
    expect(engine.getProjectSettings()).toEqual({});
    expect(engine.getCompactionSettings()).toEqual({
      enabled: false,
      reserveTokens: 1234,
      keepRecentTokens: 5678,
    });
  });

  it("take a snapshot of the files through the same path on both engines", async () => {
    const world = await makeWorld({ global: { compaction: { reserveTokens: 7000 } } });
    const snapshot = SettingsManager.create(world.cwd, world.agentDir).getGlobalSettings();
    expect(snapshot).toEqual(
      PiSettingsManager.create(world.cwd, world.agentDir).getGlobalSettings(),
    );
    const engine = SettingsManager.inMemory(snapshot);
    const pi = PiSettingsManager.inMemory(snapshot);
    expect(engine.getCompactionReserveTokens()).toBe(7000);
    expect(readGetters(engine)).toEqual(readGetters(pi));
  });
});

describe("overrides and reload", () => {
  it("apply overrides the same way and drop them on reload", async () => {
    const world = await makeWorld({
      global: { compaction: { reserveTokens: 1000, enabled: true }, retry: { maxRetries: 1 } },
      project: { compaction: { keepRecentTokens: 2000 } },
    });
    const engine = SettingsManager.create(world.cwd, world.agentDir);
    const pi = PiSettingsManager.create(world.cwd, world.agentDir);
    const overrideSets: Array<Partial<Settings>> = [
      { compaction: { reserveTokens: 999_999 } },
      {
        compaction: { keepRecentTokens: 888 },
        retry: { provider: { maxRetryDelayMs: 1 } },
        transport: "sse",
      },
      { compaction: undefined },
      { compaction: { reserveTokens: 555 } },
    ];
    for (const overrides of overrideSets) {
      engine.applyOverrides(overrides);
      pi.applyOverrides(overrides);
      expect(readGetters(engine)).toEqual(readGetters(pi));
    }
    expect(engine.getCompactionReserveTokens()).toBe(555);
    expect(engine.getCompactionKeepRecentTokens()).toBe(888);
    await Promise.all([engine.reload(), pi.reload()]);
    expect(readGetters(engine)).toEqual(readGetters(pi));
    expect(engine.getCompactionReserveTokens()).toBe(1000);
    expect(engine.getCompactionKeepRecentTokens()).toBe(2000);
    expect(engine.getTransport()).toBe("auto");
  });

  it("keep the settings they had when a reload cannot read the file", async () => {
    const world = await makeWorld({ global: { compaction: { reserveTokens: 4321 } } });
    const engine = SettingsManager.create(world.cwd, world.agentDir);
    const pi = PiSettingsManager.create(world.cwd, world.agentDir);
    drainedErrors(engine);
    drainedErrors(pi);
    await writeFile(world.globalPath, "{ broken later");
    await Promise.all([engine.reload(), pi.reload()]);
    expect(readGetters(engine)).toEqual(readGetters(pi));
    expect(engine.getCompactionReserveTokens()).toBe(4321);
    const errors = drainedErrors(engine);
    expect(errors).toEqual(drainedErrors(pi));
    expect(errors).toHaveLength(1);
  });
});

describe("compaction writes", () => {
  const cases: Array<
    [name: string, global: FileContent | undefined, expected: Record<string, unknown>]
  > = [
    ["no global file", undefined, { compaction: { enabled: false } }],
    ["an empty global file", {}, { compaction: { enabled: false } }],
    [
      "a global file with other fields",
      { compaction: { reserveTokens: 999 }, theme: "dark", retry: { maxRetries: 2 } },
      {
        compaction: { reserveTokens: 999, enabled: false },
        theme: "dark",
        retry: { maxRetries: 2 },
      },
    ],
    [
      "a global file with the legacy shapes",
      { queueMode: "all" },
      { steeringMode: "all", compaction: { enabled: false } },
    ],
  ];

  it.each(cases)("write the same global file: %s", async (_name, global, expectedSettings) => {
    const world = await makeWorld({ global, project: { compaction: { enabled: true } } });
    const projectBefore = await readFile(world.projectPath, "utf8");
    const original = global === undefined ? undefined : await readFile(world.globalPath, "utf8");
    const expected = JSON.stringify(expectedSettings, null, 2);
    for (const [, build] of builds) {
      if (original === undefined) {
        await rm(world.globalPath, { force: true });
      } else {
        await writeFile(world.globalPath, original);
      }
      const manager = build(world);
      manager.setCompactionEnabled(false);
      await manager.flush();
      expect(await readFile(world.globalPath, "utf8")).toBe(expected);
      expect(await readFile(world.projectPath, "utf8")).toBe(projectBefore);
      await expectNoLockLeft(world);
      expect(drainedErrors(manager)).toEqual([]);
    }
  });

  it("persist into a settings directory that does not exist yet", async () => {
    const world = await makeWorld();
    const expected = JSON.stringify({ compaction: { enabled: false } }, null, 2);
    for (const [, build] of builds) {
      await rm(world.agentDir, { recursive: true, force: true });
      const manager = build(world);
      manager.setCompactionEnabled(false);
      await manager.flush();
      expect(await readFile(world.globalPath, "utf8")).toBe(expected);
      expect(drainedErrors(manager)).toEqual([]);
    }
  });

  it("leave a global file that could not be read untouched", async () => {
    const world = await makeWorld({ global: "{ not json" });
    for (const [, build] of builds) {
      const manager = build(world);
      drainedErrors(manager);
      manager.setCompactionEnabled(false);
      await manager.flush();
      expect(await readFile(world.globalPath, "utf8")).toBe("{ not json");
      // The file is untouched; the change lives in the manager only
      expect(manager.getCompactionEnabled()).toBe(false);
      expect(drainedErrors(manager)).toEqual([]);
    }
    expectSameRead(world);
  });

  it("land the last of two writes", async () => {
    const world = await makeWorld();
    for (const [, build] of builds) {
      await rm(world.globalPath, { force: true });
      const manager = build(world);
      manager.setCompactionEnabled(true);
      manager.setCompactionEnabled(false);
      await manager.flush();
      expect(await readFile(world.globalPath, "utf8")).toBe(
        JSON.stringify({ compaction: { enabled: false } }, null, 2),
      );
    }
  });

  it("write an in-memory manager's storage and no file", async () => {
    const world = await makeWorld();
    const engine = SettingsManager.inMemory({ compaction: { reserveTokens: 5 } });
    const pi = PiSettingsManager.inMemory({ compaction: { reserveTokens: 5 } });
    for (const manager of [engine, pi]) {
      manager.setCompactionEnabled(false);
      await manager.flush();
      expect(manager.getCompactionSettings()).toEqual({
        enabled: false,
        reserveTokens: 5,
        keepRecentTokens: 20000,
      });
      expect(drainedErrors(manager)).toEqual([]);
    }
    expect(readGetters(engine)).toEqual(readGetters(pi));
    expect(await readdir(world.agentDir)).toEqual([]);
  });
});

describe("locks", () => {
  it("make both engines fall back to empty settings and report the same error", async () => {
    const world = await makeWorld({ global: { compaction: { reserveTokens: 321 } } });
    for (const [, build] of builds) {
      await mkdir(`${world.globalPath}.lock`);
      try {
        const manager = build(world);
        expect(manager.getGlobalSettings()).toEqual({});
        expect(manager.getCompactionReserveTokens()).toBe(16384);
        expect(drainedErrors(manager)).toEqual([
          { scope: "global", message: "Lock file is already being held" },
        ]);
      } finally {
        await rm(`${world.globalPath}.lock`, { recursive: true, force: true });
      }
    }
  });

  it("take over a lock whose holder is gone", async () => {
    const world = await makeWorld({ global: { compaction: { reserveTokens: 321 } } });
    for (const [, build] of builds) {
      const lockDir = `${world.globalPath}.lock`;
      await mkdir(lockDir);
      const stale = new Date(Date.now() - 20_000);
      await utimes(lockDir, stale, stale);
      const manager = build(world);
      expect(manager.getCompactionReserveTokens()).toBe(321);
      expect(drainedErrors(manager)).toEqual([]);
      await expectNoLockLeft(world);
    }
  });

  it("wait for a lock that is released while they wait", async () => {
    const world = await makeWorld({ global: { compaction: { reserveTokens: 777 } } });
    for (const [, build] of builds) {
      const lockDir = `${world.globalPath}.lock`;
      await mkdir(lockDir);
      const worker = new Worker(
        [
          'const { rmdirSync } = require("node:fs");',
          'const { parentPort } = require("node:worker_threads");',
          "setTimeout(() => {",
          "  rmdirSync(process.argv[2]);",
          '  parentPort.postMessage("released");',
          "}, 40);",
          'parentPort.postMessage("ready");',
        ].join("\n"),
        { eval: true, argv: [lockDir] },
      );
      try {
        await once(worker, "message");
        const manager = build(world);
        const errors = drainedErrors(manager);
        await once(worker, "message");
        expect(manager.getCompactionReserveTokens()).toBe(777);
        expect(errors).toEqual([]);
        await expectNoLockLeft(world);
      } finally {
        await worker.terminate();
        await rm(lockDir, { recursive: true, force: true });
      }
    }
  });
});
