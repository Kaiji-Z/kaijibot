import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { importFreshModule } from "../../../test/helpers/import-fresh.ts";
import { loadPluginManifestRegistry } from "../../plugins/manifest-registry.js";
import { captureEnv } from "../../test-utils/env.js";

const tempDirs: string[] = [];
// The public name of the legacy switch, as an operator would set it.
const LEGACY_DOCTOR_SWITCH_ENV = "KAIJIBOT_CHANNEL_DOCTOR_DECLARATION_LEGACY";

// The tests state the default whatever the process was started with; the legacy switch has a
// test of its own that sets it.
let restoreDoctorSwitch: ReturnType<typeof captureEnv> | undefined;

beforeEach(() => {
  restoreDoctorSwitch = captureEnv([LEGACY_DOCTOR_SWITCH_ENV]);
  delete process.env[LEGACY_DOCTOR_SWITCH_ENV];
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  vi.resetModules();
  restoreDoctorSwitch?.restore();
  vi.doUnmock("../../plugins/bundled-channel-runtime.js");
  vi.doUnmock("../../plugins/bundled-plugin-metadata.js");
  vi.doUnmock("../../plugins/discovery.js");
  vi.doUnmock("../../plugins/manifest-registry.js");
  vi.doUnmock("../../infra/boundary-file-read.js");
  vi.doUnmock("../../plugins/channel-catalog-registry.js");
  vi.doUnmock("jiti");
});

const DEAD_EXTENSION_IDS = [
  "bluebubbles",
  "discord",
  "googlechat",
  "imessage",
  "irc",
  "line",
  "matrix",
  "mattermost",
  "msteams",
  "nextcloud-talk",
  "nostr",
  "qqbot",
  "signal",
  "slack",
  "synology-chat",
  "telegram",
  "tlon",
  "twitch",
  "whatsapp",
  "zalo",
  "zalouser",
] as const;

describe("bundled channel entry shape guards", () => {
  const bundledPluginRoots = loadPluginManifestRegistry({ cache: true, config: {} })
    .plugins.filter((plugin) => plugin.origin === "bundled")
    .map((plugin) => plugin.rootDir);

  it("does not include dead extension directories in the bundled set", () => {
    const bundledIds = loadPluginManifestRegistry({ cache: true, config: {} })
      .plugins.filter((plugin) => plugin.origin === "bundled")
      .map((plugin) => plugin.id);

    for (const deadId of DEAD_EXTENSION_IDS) {
      expect(bundledIds, `dead extension "${deadId}" should not be bundled`).not.toContain(deadId);
    }
  });

  // The first-class channels. Their shape is the package manifest: every entry file declared
  // under `kaijibot.extensions` must exist. (No `manifest.ts` was ever part of this layout.)
  it.each(["feishu", "wechat"] as const)(
    "%s extension is present and declares existing entries",
    (channelId) => {
      const pluginRoot = bundledPluginRoots.find((dir) => path.basename(dir) === channelId);
      expect(pluginRoot, `${channelId} extension directory must exist`).toBeTruthy();

      const packageJson = JSON.parse(
        fs.readFileSync(path.join(pluginRoot!, "package.json"), "utf8"),
      ) as { kaijibot?: { extensions?: string[] } };
      const entries = packageJson.kaijibot?.extensions ?? [];
      expect(entries.length, `${channelId} must declare an extension entry`).toBeGreaterThan(0);
      for (const entry of entries) {
        expect(
          fs.existsSync(path.join(pluginRoot!, entry)),
          `${channelId} entry ${entry} must exist`,
        ).toBe(true);
      }
    },
  );

  it("treats missing bundled discovery results as empty", async () => {
    vi.doMock("../../plugins/bundled-channel-runtime.js", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../plugins/bundled-channel-runtime.js")>();
      return {
        ...actual,
        listBundledChannelPluginMetadata: () => [],
      };
    });

    const bundled = await importFreshModule<typeof import("./bundled.js")>(
      import.meta.url,
      "./bundled.js?scope=missing-bundled-discovery",
    );

    expect(bundled.listBundledChannelPlugins()).toEqual([]);
    expect(bundled.listBundledChannelSetupPlugins()).toEqual([]);
  });

  it("loads real bundled channel entries from the source tree", async () => {
    vi.doMock("../../plugins/bundled-channel-runtime.js", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../plugins/bundled-channel-runtime.js")>();
      return {
        ...actual,
        listBundledChannelPluginMetadata: (params: {
          includeChannelConfigs: boolean;
          includeSyntheticChannelConfigs: boolean;
        }) =>
          actual
            .listBundledChannelPluginMetadata(params)
            .filter((metadata) => metadata.manifest.id === "feishu"),
      };
    });

    const bundled = await importFreshModule<typeof import("./bundled.js")>(
      import.meta.url,
      "./bundled.js?scope=real-bundled-source-tree",
    );

    expect(bundled.requireBundledChannelPlugin("feishu").id).toBe("feishu");
    expect(() =>
      bundled.setBundledChannelRuntime("feishu", {
        channel: {
          feishu: {},
        },
      } as never),
    ).not.toThrow();
  });

  // Entries resolve to the source tree, so a declaration is read from the tree under test and
  // not from whichever build happens to be in dist/. The path resolver lives in
  // bundled-plugin-metadata.js, which prefers the built entry.
  async function loadSourceTreeBundled(scope: string, resolvedEntryPaths: string[]) {
    vi.doMock("../../plugins/bundled-plugin-metadata.js", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../plugins/bundled-plugin-metadata.js")>();
      const resolveFromSourceTree: typeof actual.resolveBundledPluginGeneratedPath = (
        rootDir,
        entry,
        dirName,
      ) => {
        if (!entry) {
          return null;
        }
        const modulePath = path.join(
          rootDir,
          "extensions",
          dirName ?? "",
          entry.source.replace(/^\.\//u, ""),
        );
        resolvedEntryPaths.push(modulePath);
        return modulePath;
      };
      return { ...actual, resolveBundledPluginGeneratedPath: resolveFromSourceTree };
    });

    return importFreshModule<typeof import("./bundled.js")>(
      import.meta.url,
      `./bundled.js?scope=${scope}`,
    );
  }

  it("states its plugin's doctor on each bundled channel entry", async () => {
    const resolvedEntryPaths: string[] = [];
    const bundled = await loadSourceTreeBundled("declared-doctor", resolvedEntryPaths);

    // Stated even when the plugin has none: a config read then settles the channel without
    // loading its plugin. Each extension's own tests check the statement against its plugin.
    const declared = (["feishu", "wechat"] as const).map((channelId) => ({
      channelId,
      doctor: bundled.getBundledChannelDeclaredDoctor(channelId),
    }));

    // Entries load on the first read above. A mock that does not reach the resolver loads the
    // built entries in dist/ without a word, and a stale build carries no declaration.
    const sourceTreeExtensionsDir = path.join(process.cwd(), "extensions");
    expect(resolvedEntryPaths.length).toBeGreaterThan(0);
    for (const modulePath of resolvedEntryPaths) {
      expect(modulePath.startsWith(`${sourceTreeExtensionsDir}${path.sep}`), modulePath).toBe(true);
    }

    expect(declared).toEqual([
      { channelId: "feishu", doctor: null },
      { channelId: "wechat", doctor: null },
    ]);
  });

  // Two bundled channels, each with a real file behind its entry: "declared" states that its
  // plugin has no doctor, "silent" states nothing. The entry modules are stand-ins.
  async function loadTwoBundledChannels(scope: string) {
    const pluginDir = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-bundled-doctor-"));
    tempDirs.push(pluginDir);
    const declaredPath = path.join(pluginDir, "declared.js");
    fs.writeFileSync(declaredPath, "export {};\n", "utf8");
    fs.writeFileSync(path.join(pluginDir, "silent.js"), "export {};\n", "utf8");

    vi.doMock("../../plugins/bundled-plugin-metadata.js", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../plugins/bundled-plugin-metadata.js")>();
      const metadata = (dirName: string) => ({
        dirName,
        idHint: dirName,
        source: { source: "./index.js", built: "./index.js" },
        manifest: { id: dirName, channels: [dirName] },
      });
      const resolveStandInEntry: typeof actual.resolveBundledPluginGeneratedPath = (
        _rootDir,
        _entry,
        dirName,
      ) => path.join(pluginDir, `${dirName}.js`);
      return {
        ...actual,
        listBundledPluginMetadata: () => [metadata("declared"), metadata("silent")],
        resolveBundledPluginGeneratedPath: resolveStandInEntry,
      };
    });
    vi.doMock("../../infra/boundary-file-read.js", () => ({
      openBoundaryFileSync: ({ absolutePath }: { absolutePath: string }) => ({
        ok: true,
        path: absolutePath,
        fd: fs.openSync(absolutePath, "r"),
      }),
    }));
    vi.doMock("../../plugins/channel-catalog-registry.js", () => ({
      listChannelCatalogEntries: () => [],
    }));

    const loadDeclaredPlugin = vi.fn(() => ({
      id: "declared",
      meta: {},
      capabilities: {},
      config: {},
    }));
    vi.doMock("jiti", () => ({
      createJiti: () => (modulePath: string) => ({
        default: {
          kind: "bundled-channel-entry",
          id: path.basename(modulePath, ".js"),
          name: "bundled",
          description: "bundled",
          configSchema: {},
          register() {},
          ...(modulePath === declaredPath ? { doctor: null } : {}),
          loadChannelPlugin:
            modulePath === declaredPath
              ? loadDeclaredPlugin
              : () => ({ id: "silent", meta: {}, capabilities: {}, config: {}, doctor: {} }),
        },
      }),
    }));

    const bundled = await importFreshModule<typeof import("./bundled.js")>(
      import.meta.url,
      `./bundled.js?scope=${scope}`,
    );
    return { bundled, loadDeclaredPlugin };
  }

  it("leaves a channel whose entry states no doctor unloaded when only plugins with a doctor are asked for", async () => {
    const { bundled, loadDeclaredPlugin } = await loadTwoBundledChannels("doctor-declaration");

    expect(bundled.getBundledChannelDeclaredDoctor("declared")).toBeNull();
    expect(bundled.getBundledChannelDeclaredDoctor("silent")).toBeUndefined();

    expect(
      bundled.listBundledChannelPlugins({ skipWithoutDoctor: true }).map((plugin) => plugin.id),
    ).toEqual(["silent"]);
    expect(loadDeclaredPlugin).not.toHaveBeenCalled();

    // Asked without the request, every channel plugin is listed whatever its entry states.
    expect(bundled.listBundledChannelPlugins().map((plugin) => plugin.id)).toEqual([
      "declared",
      "silent",
    ]);
    expect(loadDeclaredPlugin).toHaveBeenCalledTimes(1);
  });

  it("loads every channel plugin again when the legacy switch is set", async () => {
    process.env[LEGACY_DOCTOR_SWITCH_ENV] = "1";
    const { bundled, loadDeclaredPlugin } = await loadTwoBundledChannels(
      "doctor-declaration-legacy",
    );

    expect(bundled.CHANNEL_DOCTOR_DECLARATION_LEGACY_ENV).toBe(LEGACY_DOCTOR_SWITCH_ENV);
    expect(bundled.getBundledChannelDeclaredDoctor("declared")).toBeUndefined();
    expect(
      bundled.listBundledChannelPlugins({ skipWithoutDoctor: true }).map((plugin) => plugin.id),
    ).toEqual(["declared", "silent"]);
    expect(loadDeclaredPlugin).toHaveBeenCalledTimes(1);
  });

  it("keeps channel entrypoints on the dedicated entry-contract SDK surface", () => {
    const offenders: string[] = [];

    for (const extensionDir of bundledPluginRoots) {
      for (const relativePath of ["index.ts", "channel-entry.ts", "setup-entry.ts"]) {
        const filePath = path.join(extensionDir, relativePath);
        if (!fs.existsSync(filePath)) {
          continue;
        }
        const source = fs.readFileSync(filePath, "utf8");
        const usesEntryHelpers =
          source.includes("defineBundledChannelEntry") ||
          source.includes("defineBundledChannelSetupEntry");
        if (!usesEntryHelpers) {
          continue;
        }
        if (
          !source.includes('from "kaijibot/plugin-sdk/channel-entry-contract"') ||
          source.includes('from "kaijibot/plugin-sdk/core"') ||
          source.includes('from "kaijibot/plugin-sdk/channel-core"')
        ) {
          offenders.push(path.relative(process.cwd(), filePath));
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it("keeps bundled channel entrypoints free of static src imports", () => {
    const offenders: string[] = [];

    for (const extensionDir of bundledPluginRoots) {
      for (const relativePath of ["index.ts", "channel-entry.ts", "setup-entry.ts"]) {
        const filePath = path.join(extensionDir, relativePath);
        if (!fs.existsSync(filePath)) {
          continue;
        }
        const source = fs.readFileSync(filePath, "utf8");
        const usesEntryHelpers =
          source.includes("defineBundledChannelEntry") ||
          source.includes("defineBundledChannelSetupEntry");
        if (!usesEntryHelpers) {
          continue;
        }
        if (/^(?:import|export)\s.+["']\.\/src\//mu.test(source)) {
          offenders.push(path.relative(process.cwd(), filePath));
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it("keeps channel implementations off the broad core SDK surface", () => {
    const offenders: string[] = [];

    for (const extensionDir of bundledPluginRoots) {
      for (const relativePath of ["src/channel.ts", "src/plugin.ts"]) {
        const filePath = path.join(extensionDir, relativePath);
        if (!fs.existsSync(filePath)) {
          continue;
        }
        const source = fs.readFileSync(filePath, "utf8");
        if (!source.includes("createChatChannelPlugin")) {
          continue;
        }
        if (source.includes('from "kaijibot/plugin-sdk/core"')) {
          offenders.push(path.relative(process.cwd(), filePath));
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it("keeps plugin-sdk channel-core free of chat metadata bootstrap imports", () => {
    const source = fs.readFileSync(path.resolve("src/plugin-sdk/channel-core.ts"), "utf8");

    expect(source.includes("../channels/chat-meta.js")).toBe(false);
    expect(source.includes("getChatChannelMeta")).toBe(false);
  });

  it("keeps runtime helper surfaces off bootstrap-registry", () => {
    const offenders = [
      "src/config/markdown-tables.ts",
      "src/config/sessions/group.ts",
      "src/channels/plugins/setup-helpers.ts",
      "src/plugin-sdk/extension-shared.ts",
    ].filter((filePath) =>
      fs.readFileSync(path.resolve(filePath), "utf8").includes("bootstrap-registry.js"),
    );

    expect(offenders).toEqual([]);
  });

  it("keeps extension-shared off the broad runtime barrel", () => {
    const source = fs.readFileSync(path.resolve("src/plugin-sdk/extension-shared.ts"), "utf8");

    expect(source.includes('from "./runtime.js"')).toBe(false);
  });

  it("breaks reentrant bundled channel discovery cycles with an empty fallback", async () => {
    const pluginDir = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-bundled-reentrant-"));
    const modulePath = path.join(pluginDir, "index.js");
    fs.writeFileSync(modulePath, "export {};\n", "utf8");

    vi.doMock("../../plugins/bundled-plugin-metadata.js", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../plugins/bundled-plugin-metadata.js")>();
      return {
        ...actual,
        listBundledPluginMetadata: () => [
          {
            dirName: "alpha",
            idHint: "alpha",
            source: {
              source: "./index.js",
              built: "./index.js",
            },
            manifest: {
              id: "alpha",
              channels: ["alpha"],
            },
          },
        ],
        resolveBundledPluginGeneratedPath: () => modulePath,
      };
    });
    vi.doMock("../../infra/boundary-file-read.js", () => ({
      openBoundaryFileSync: ({ absolutePath }: { absolutePath: string }) => ({
        ok: true,
        path: absolutePath,
        fd: fs.openSync(absolutePath, "r"),
      }),
    }));
    vi.doMock("../../plugins/channel-catalog-registry.js", () => ({
      listChannelCatalogEntries: () => [],
    }));

    let reentered = false;
    vi.doMock("jiti", () => ({
      createJiti: () => {
        return () => {
          if (!reentered) {
            reentered = true;
            expect(bundled.listBundledChannelPlugins()).toEqual([]);
          }
          return {
            default: {
              kind: "bundled-channel-entry",
              id: "alpha",
              name: "Alpha",
              description: "Alpha",
              configSchema: {},
              register() {},
              loadChannelPlugin() {
                return {
                  id: "alpha",
                  meta: {},
                  capabilities: {},
                  config: {},
                };
              },
            },
          };
        };
      },
    }));

    const bundled = await importFreshModule<typeof import("./bundled.js")>(
      import.meta.url,
      "./bundled.js?scope=reentrant-bundled-discovery",
    );

    expect(bundled.listBundledChannelPlugins()).toHaveLength(1);
    expect(reentered).toBe(true);
  });

  it("keeps private src runtime barrels from forwarding to parent runtime barrels that export local plugins", () => {
    const offenders: string[] = [];

    for (const extensionDir of bundledPluginRoots) {
      const privateRuntimePath = path.join(extensionDir, "src", "runtime-api.ts");
      const publicRuntimePath = path.join(extensionDir, "runtime-api.ts");
      if (!fs.existsSync(privateRuntimePath) || !fs.existsSync(publicRuntimePath)) {
        continue;
      }
      const privateRuntimeSource = fs.readFileSync(privateRuntimePath, "utf8");
      const publicRuntimeSource = fs.readFileSync(publicRuntimePath, "utf8");
      const forwardsParentRuntime =
        privateRuntimeSource.includes('export * from "../runtime-api.js"') ||
        privateRuntimeSource.includes("export * from '../runtime-api.js'");
      const exportsLocalPlugin =
        publicRuntimeSource.includes('from "./src/channel.js"') &&
        /export\s+\{\s*[\w$]+Plugin\s*\}\s+from\s+["']\.\/src\/channel\.js["']/u.test(
          publicRuntimeSource,
        );
      if (forwardsParentRuntime && exportsLocalPlugin) {
        offenders.push(path.relative(process.cwd(), publicRuntimePath));
      }
    }

    expect(offenders).toEqual([]);
  });
});
