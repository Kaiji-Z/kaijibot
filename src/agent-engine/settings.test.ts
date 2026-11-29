/**
 * The engine's settings storage and manager on their own: the answers both
 * engines share are pinned against pi in `settings-reference.test.ts`, which
 * retires with the loop-layer packages. This file stays.
 */

import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileSettingsStorage, InMemorySettingsStorage } from "./settings-storage.js";
import type { SettingsScope, SettingsStorage } from "./settings-types.js";
import { SettingsManager } from "./settings.js";

type Fixture = {
  root: string;
  workspaceDir: string;
  agentDir: string;
  globalPath: string;
  projectPath: string;
  storage: FileSettingsStorage;
};

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeFixture(): Promise<Fixture> {
  const root = await mkdtemp(path.join(tmpdir(), "kaijibot-settings-unit-"));
  roots.push(root);
  const workspaceDir = path.join(root, "workspace");
  const agentDir = path.join(root, "agent");
  await mkdir(workspaceDir);
  await mkdir(agentDir);
  return {
    root,
    workspaceDir,
    agentDir,
    globalPath: path.join(agentDir, "settings.json"),
    projectPath: path.join(workspaceDir, ".pi", "settings.json"),
    storage: new FileSettingsStorage(workspaceDir, agentDir),
  };
}

/** The text a scope holds, read the way the manager reads it. */
function readScope(storage: SettingsStorage, scope: SettingsScope): string | undefined {
  const held: { content?: string } = {};
  storage.withLock(scope, (current) => {
    held.content = current;
    return undefined;
  });
  return held.content;
}

describe("FileSettingsStorage", () => {
  it("resolves the two settings files under the agent directory and the workspace", async () => {
    const { storage, workspaceDir, agentDir } = await makeFixture();
    expect(storage.globalSettingsPath).toBe(path.join(agentDir, "settings.json"));
    expect(storage.projectSettingsPath).toBe(path.join(workspaceDir, ".pi", "settings.json"));
  });

  it("reads a missing file as undefined and creates nothing", async () => {
    const { storage, agentDir, workspaceDir } = await makeFixture();
    expect(readScope(storage, "global")).toBeUndefined();
    expect(readScope(storage, "project")).toBeUndefined();
    expect(await readdir(agentDir)).toEqual([]);
    expect(await readdir(workspaceDir)).toEqual([]);
  });

  it("writes a file and leaves neither a lock directory nor a temporary file behind", async () => {
    const { storage, agentDir, globalPath } = await makeFixture();
    storage.withLock("global", () => '{\n  "a": 1\n}');
    expect(await readFile(globalPath, "utf8")).toBe('{\n  "a": 1\n}');
    expect(await readdir(agentDir)).toEqual(["settings.json"]);
    expect(readScope(storage, "global")).toBe('{\n  "a": 1\n}');
  });

  it("replaces an existing file in one step and keeps its mode", async () => {
    const { storage, agentDir, globalPath } = await makeFixture();
    await writeFile(globalPath, "{}");
    await chmod(globalPath, 0o600);
    storage.withLock("global", () => '{"compaction":{"enabled":false}}');
    expect(await readFile(globalPath, "utf8")).toBe('{"compaction":{"enabled":false}}');
    expect((await stat(globalPath)).mode & 0o777).toBe(0o600);
    expect(await readdir(agentDir)).toEqual(["settings.json"]);
  });

  it("hands the current text to the writer and keeps the file when the writer returns undefined", async () => {
    const { storage, globalPath } = await makeFixture();
    await writeFile(globalPath, '{"a":1}');
    let seen: string | undefined | "unset" = "unset";
    storage.withLock("global", (current) => {
      seen = current;
      return undefined;
    });
    expect(seen).toBe('{"a":1}');
    expect(await readFile(globalPath, "utf8")).toBe('{"a":1}');
  });

  it("creates the directory only when a write needs it", async () => {
    const { storage, workspaceDir, projectPath } = await makeFixture();
    storage.withLock("project", () => "{}");
    expect(await readFile(projectPath, "utf8")).toBe("{}");
    expect((await readdir(workspaceDir)).toSorted()).toEqual([".pi"]);
  });

  it("refuses a file another holder has locked after waiting for the lock", async () => {
    const { storage, globalPath } = await makeFixture();
    await writeFile(globalPath, "{}");
    const lockDir = `${globalPath}.lock`;
    await mkdir(lockDir);
    const started = Date.now();
    expect(() => storage.withLock("global", () => '{"a":1}')).toThrow(
      "Lock file is already being held",
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    expect(await readFile(globalPath, "utf8")).toBe("{}");

    await rm(lockDir, { recursive: true });
    storage.withLock("global", () => '{"a":1}');
    expect(await readFile(globalPath, "utf8")).toBe('{"a":1}');
  });

  it("takes over a lock whose holder is gone", async () => {
    const { storage, agentDir, globalPath } = await makeFixture();
    await writeFile(globalPath, "{}");
    const lockDir = `${globalPath}.lock`;
    await mkdir(lockDir);
    const stale = new Date(Date.now() - 20_000);
    await utimes(lockDir, stale, stale);
    storage.withLock("global", () => '{"a":1}');
    expect(await readFile(globalPath, "utf8")).toBe('{"a":1}');
    expect(await readdir(agentDir)).toEqual(["settings.json"]);
  });

  it("releases the lock when the callback throws", async () => {
    const { storage, agentDir, globalPath } = await makeFixture();
    await writeFile(globalPath, "{}");
    expect(() =>
      storage.withLock("global", () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(await readdir(agentDir)).toEqual(["settings.json"]);
    expect(readScope(storage, "global")).toBe("{}");
  });

  it("releases the lock when the file cannot be read", async () => {
    const { storage, agentDir } = await makeFixture();
    // A directory in the file's place cannot be read as text
    await mkdir(path.join(agentDir, "settings.json"));
    expect(() => storage.withLock("global", () => '{"a":1}')).toThrow();
    expect(await readdir(agentDir)).toEqual(["settings.json"]);
  });
});

describe("InMemorySettingsStorage", () => {
  it("keeps one text per scope and starts empty", () => {
    const storage = new InMemorySettingsStorage();
    expect(readScope(storage, "global")).toBeUndefined();
    expect(readScope(storage, "project")).toBeUndefined();
    storage.withLock("global", () => '{"a":1}');
    storage.withLock("global", () => undefined);
    expect(readScope(storage, "global")).toBe('{"a":1}');
    expect(readScope(storage, "project")).toBeUndefined();
    storage.withLock("project", (current) => `${current ?? ""}{"b":2}`);
    expect(readScope(storage, "project")).toBe('{"b":2}');
    expect(readScope(storage, "global")).toBe('{"a":1}');
  });
});

describe("SettingsManager", () => {
  it("applies the defaults when no file holds a value", async () => {
    const { workspaceDir, agentDir } = await makeFixture();
    const manager = SettingsManager.create(workspaceDir, agentDir);
    expect(manager.getCompactionSettings()).toEqual({
      enabled: true,
      reserveTokens: 16384,
      keepRecentTokens: 20000,
    });
    expect(manager.getRetrySettings()).toEqual({ enabled: true, maxRetries: 3, baseDelayMs: 2000 });
    expect(manager.getProviderRetrySettings()).toEqual({ maxRetryDelayMs: 60000 });
    expect(manager.getHttpIdleTimeoutMs()).toBe(300_000);
    expect(manager.getWebSocketConnectTimeoutMs()).toBeUndefined();
    expect(manager.getSteeringMode()).toBe("one-at-a-time");
    expect(manager.getFollowUpMode()).toBe("one-at-a-time");
    expect(manager.getTransport()).toBe("auto");
    expect(manager.getEnableInstallTelemetry()).toBe(true);
    expect(manager.getEnableSkillCommands()).toBe(true);
    expect(manager.getBlockImages()).toBe(false);
    expect(manager.getImageAutoResize()).toBe(true);
    expect(manager.getPackages()).toEqual([]);
    expect(manager.getExtensionPaths()).toEqual([]);
    expect(manager.getSkillPaths()).toEqual([]);
    expect(manager.getPromptTemplatePaths()).toEqual([]);
    expect(manager.getBranchSummarySettings()).toEqual({ reserveTokens: 16384, skipPrompt: false });
    expect(manager.getEnabledModels()).toBeUndefined();
    expect(manager.getThinkingBudgets()).toBeUndefined();
    expect(manager.getGlobalSettings()).toEqual({});
    expect(manager.getProjectSettings()).toEqual({});
    expect(manager.getSessionDir()).toBeUndefined();
    expect(manager.getDefaultProvider()).toBeUndefined();
    expect(manager.getDefaultModel()).toBeUndefined();
    expect(manager.getDefaultThinkingLevel()).toBeUndefined();
    expect(manager.getHideThinkingBlock()).toBe(false);
    expect(manager.getShellPath()).toBeUndefined();
    expect(manager.getShellCommandPrefix()).toBeUndefined();
    expect(manager.drainErrors()).toEqual([]);
  });

  it("persists a compaction change into the global file and keeps what the file had", async () => {
    const { workspaceDir, agentDir, globalPath, projectPath } = await makeFixture();
    await writeFile(globalPath, '{"theme":"dark","compaction":{"reserveTokens":9000}}');
    await mkdir(path.dirname(projectPath));
    await writeFile(projectPath, '{"compaction":{"keepRecentTokens":3000}}');
    const manager = SettingsManager.create(workspaceDir, agentDir);
    manager.setCompactionEnabled(false);
    await manager.flush();
    expect(await readFile(globalPath, "utf8")).toBe(
      JSON.stringify(
        { theme: "dark", compaction: { reserveTokens: 9000, enabled: false } },
        null,
        2,
      ),
    );
    expect(await readFile(projectPath, "utf8")).toBe('{"compaction":{"keepRecentTokens":3000}}');
    expect(manager.getCompactionSettings()).toEqual({
      enabled: false,
      reserveTokens: 9000,
      keepRecentTokens: 3000,
    });
    expect(manager.drainErrors()).toEqual([]);
  });

  it("answers a new file content after a reload and keeps overrides until then", async () => {
    const { workspaceDir, agentDir, globalPath } = await makeFixture();
    await writeFile(globalPath, '{"compaction":{"reserveTokens":1000}}');
    const manager = SettingsManager.create(workspaceDir, agentDir);
    manager.applyOverrides({ compaction: { reserveTokens: 5000 } });
    expect(manager.getCompactionReserveTokens()).toBe(5000);

    await writeFile(globalPath, '{"compaction":{"reserveTokens":2000}}');
    expect(manager.getCompactionReserveTokens()).toBe(5000);
    await manager.reload();
    expect(manager.getCompactionReserveTokens()).toBe(2000);
  });

  it("reports each unreadable file once", async () => {
    const { workspaceDir, agentDir, globalPath } = await makeFixture();
    await writeFile(globalPath, "{ not json");
    const manager = SettingsManager.create(workspaceDir, agentDir);
    const errors = manager.drainErrors();
    expect(errors).toHaveLength(1);
    expect(errors[0]?.scope).toBe("global");
    expect(errors[0]?.error).toBeInstanceOf(Error);
    expect(manager.drainErrors()).toEqual([]);
    expect(manager.getGlobalSettings()).toEqual({});
  });

  it("does not write over a file it could not read", async () => {
    const { workspaceDir, agentDir, globalPath } = await makeFixture();
    await writeFile(globalPath, "{ not json");
    const manager = SettingsManager.create(workspaceDir, agentDir);
    manager.setCompactionEnabled(false);
    await manager.flush();
    expect(await readFile(globalPath, "utf8")).toBe("{ not json");
  });

  it("reads no file for an in-memory manager", async () => {
    const { workspaceDir, agentDir, root } = await makeFixture();
    SettingsManager.inMemory({ compaction: { reserveTokens: 4000 }, theme: "light" });
    expect(await readdir(root)).toEqual(["agent", "workspace"]);
    expect(await readdir(agentDir)).toEqual([]);
    expect(await readdir(workspaceDir)).toEqual([]);
  });
});
