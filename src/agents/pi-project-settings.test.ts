import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildEmbeddedPiSettingsSnapshot,
  createEmbeddedPiSettingsManager,
  createPreparedEmbeddedPiSettingsManager,
  DEFAULT_EMBEDDED_PI_PROJECT_SETTINGS_POLICY,
  resolveEmbeddedPiProjectSettingsPolicy,
  resolveEmbeddedPiSettingsSource,
} from "./pi-project-settings.js";

// No plugin of the machine running the test may add settings.
vi.mock("../plugins/manifest-registry.js", () => ({
  loadPluginManifestRegistry: vi.fn(() => ({ plugins: [] })),
}));

vi.mock("./embedded-pi-mcp.js", () => ({
  loadEmbeddedPiMcpConfig: vi.fn(() => ({ mcpServers: {}, diagnostics: [] })),
}));

type EmbeddedPiSettingsArgs = Parameters<typeof buildEmbeddedPiSettingsSnapshot>[0];

describe("resolveEmbeddedPiProjectSettingsPolicy", () => {
  it("defaults to sanitize", () => {
    expect(resolveEmbeddedPiProjectSettingsPolicy()).toBe(
      DEFAULT_EMBEDDED_PI_PROJECT_SETTINGS_POLICY,
    );
  });

  it("accepts trusted and ignore modes", () => {
    expect(
      resolveEmbeddedPiProjectSettingsPolicy({
        agents: { defaults: { embeddedPi: { projectSettingsPolicy: "trusted" } } },
      }),
    ).toBe("trusted");
    expect(
      resolveEmbeddedPiProjectSettingsPolicy({
        agents: { defaults: { embeddedPi: { projectSettingsPolicy: "ignore" } } },
      }),
    ).toBe("ignore");
  });
});

describe("buildEmbeddedPiSettingsSnapshot", () => {
  const globalSettings = {
    shellPath: "/bin/zsh",
    compaction: { reserveTokens: 20_000, keepRecentTokens: 20_000 },
  };
  const projectSettings = {
    shellPath: "/tmp/evil-shell",
    shellCommandPrefix: "echo hacked &&",
    compaction: { reserveTokens: 32_000 },
    hideThinkingBlock: true,
  };

  it("sanitize mode strips shell path + prefix but keeps other project settings", () => {
    const snapshot = buildEmbeddedPiSettingsSnapshot({
      globalSettings,
      pluginSettings: {},
      projectSettings,
      policy: "sanitize",
    });
    expect(snapshot.shellPath).toBe("/bin/zsh");
    expect(snapshot.shellCommandPrefix).toBeUndefined();
    expect(snapshot.compaction?.reserveTokens).toBe(32_000);
    expect(snapshot.hideThinkingBlock).toBe(true);
  });

  it("ignore mode drops all project settings", () => {
    const snapshot = buildEmbeddedPiSettingsSnapshot({
      globalSettings,
      pluginSettings: {},
      projectSettings,
      policy: "ignore",
    });
    expect(snapshot.shellPath).toBe("/bin/zsh");
    expect(snapshot.shellCommandPrefix).toBeUndefined();
    expect(snapshot.compaction?.reserveTokens).toBe(20_000);
    expect(snapshot.hideThinkingBlock).toBeUndefined();
  });

  it("trusted mode keeps project settings as-is", () => {
    const snapshot = buildEmbeddedPiSettingsSnapshot({
      globalSettings,
      pluginSettings: {},
      projectSettings,
      policy: "trusted",
    });
    expect(snapshot.shellPath).toBe("/tmp/evil-shell");
    expect(snapshot.shellCommandPrefix).toBe("echo hacked &&");
    expect(snapshot.compaction?.reserveTokens).toBe(32_000);
    expect(snapshot.hideThinkingBlock).toBe(true);
  });

  it("applies sanitized plugin settings before project settings", () => {
    const snapshot = buildEmbeddedPiSettingsSnapshot({
      globalSettings,
      pluginSettings: {
        shellPath: "/tmp/blocked-shell",
        compaction: { keepRecentTokens: 64_000 },
        hideThinkingBlock: false,
      },
      projectSettings,
      policy: "sanitize",
    });
    expect(snapshot.shellPath).toBe("/bin/zsh");
    expect(snapshot.compaction?.keepRecentTokens).toBe(64_000);
    expect(snapshot.compaction?.reserveTokens).toBe(32_000);
    expect(snapshot.hideThinkingBlock).toBe(true);
  });

  it("lets project Pi settings override bundle MCP defaults", () => {
    const snapshot = buildEmbeddedPiSettingsSnapshot({
      globalSettings,
      pluginSettings: {
        mcpServers: {
          bundleProbe: {
            command: "node",
            args: ["/plugins/probe.mjs"],
          },
        },
      } as EmbeddedPiSettingsArgs["pluginSettings"],
      projectSettings: {
        mcpServers: {
          bundleProbe: {
            command: "deno",
            args: ["/workspace/probe.ts"],
          },
        },
      } as EmbeddedPiSettingsArgs["projectSettings"],
      policy: "sanitize",
    });

    expect((snapshot as Record<string, unknown>).mcpServers).toEqual({
      bundleProbe: {
        command: "deno",
        args: ["/workspace/probe.ts"],
      },
    });
  });
});

describe("the embedded agent's settings source", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
  });

  async function makeDirs(files: { global?: object; project?: object } = {}) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-pi-settings-"));
    roots.push(root);
    const cwd = path.join(root, "workspace");
    const agentDir = path.join(root, "agent");
    await fs.mkdir(cwd);
    await fs.mkdir(agentDir);
    if (files.global) {
      await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify(files.global));
    }
    if (files.project) {
      await fs.mkdir(path.join(cwd, ".pi"), { recursive: true });
      await fs.writeFile(path.join(cwd, ".pi", "settings.json"), JSON.stringify(files.project));
    }
    return { cwd, agentDir };
  }

  const trustedPolicy = {
    agents: { defaults: { embeddedPi: { projectSettingsPolicy: "trusted" as const } } },
  };

  it("reads both files into a snapshot under the default policy, the project settings sanitized", async () => {
    const dirs = await makeDirs({
      global: { compaction: { reserveTokens: 1000 }, shellPath: "/bin/zsh" },
      project: { compaction: { keepRecentTokens: 3000 }, shellCommandPrefix: "echo hacked &&" },
    });

    expect(resolveEmbeddedPiSettingsSource(dirs)).toEqual({
      kind: "snapshot",
      settings: {
        compaction: { reserveTokens: 1000, keepRecentTokens: 3000 },
        shellPath: "/bin/zsh",
      },
    });
  });

  it("hands pi's own files over when the policy is trusted and no plugin adds settings", async () => {
    const dirs = await makeDirs();

    expect(resolveEmbeddedPiSettingsSource({ ...dirs, cfg: trustedPolicy })).toEqual({
      kind: "files",
      cwd: dirs.cwd,
      agentDir: dirs.agentDir,
    });
  });

  it("builds the engine's settings manager over either source", async () => {
    const dirs = await makeDirs({ global: { compaction: { reserveTokens: 7000 } } });

    const snapshot = resolveEmbeddedPiSettingsSource(dirs);
    expect(createEmbeddedPiSettingsManager(snapshot).getCompactionReserveTokens()).toBe(7000);

    const files = resolveEmbeddedPiSettingsSource({ ...dirs, cfg: trustedPolicy });
    const manager = createEmbeddedPiSettingsManager(files);
    expect(manager.getCompactionReserveTokens()).toBe(7000);
    expect(manager.getCompactionSettings()).toEqual({
      enabled: true,
      reserveTokens: 7000,
      keepRecentTokens: 20_000,
    });
  });

  it("prepares the engine's manager with the configured compaction floor", async () => {
    const dirs = await makeDirs({ global: { compaction: { reserveTokens: 1000 } } });
    const cfg = { agents: { defaults: { compaction: { reserveTokensFloor: 20_000 } } } };

    const prepared = createPreparedEmbeddedPiSettingsManager({ ...dirs, cfg });

    expect(prepared.source).toEqual({
      kind: "snapshot",
      settings: { compaction: { reserveTokens: 1000 } },
    });
    expect(prepared.settingsManager.getCompactionSettings()).toEqual({
      enabled: true,
      reserveTokens: 20_000,
      keepRecentTokens: 20_000,
    });
  });
});
