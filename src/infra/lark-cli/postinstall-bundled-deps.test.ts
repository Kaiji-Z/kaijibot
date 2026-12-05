/**
 * Tests for runBundledPluginPostinstall in postinstall-bundled-plugins.mjs.
 *
 * Lives beside postinstall-skills.test.ts because src/infra is covered by
 * vitest.infra.config.ts. The bundled-deps path resolves the npm runner itself
 * unless one is injected, so these tests never pass `npmRunner`; a fake Node
 * toolchain layout stands in for the real one.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  discoverBundledPluginRuntimeDeps,
  runBundledPluginPostinstall,
} from "../../../scripts/postinstall-bundled-plugins.mjs";

interface SpawnCall {
  command: string;
  args: string[];
  options: { cwd?: string; env?: Record<string, string | undefined> };
}

interface Harness {
  params: Record<string, unknown>;
  packageRoot: string;
  toolchainRoot: string;
  spawnCalls: SpawnCall[];
  log: {
    log: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };
}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kaijibot-postinstall-deps-"));
  tempDirs.push(dir);
  return dir;
}

/** Lays out <root>/toolchain/{bin/node, lib/node_modules/npm/bin/npm-cli.js} like a Node install. */
function makeFakeToolchain(root: string): string {
  const nodeDir = join(root, "toolchain", "bin");
  const npmBinDir = join(root, "toolchain", "lib", "node_modules", "npm", "bin");
  mkdirSync(nodeDir, { recursive: true });
  mkdirSync(npmBinDir, { recursive: true });
  writeFileSync(join(npmBinDir, "npm-cli.js"), "");
  return join(nodeDir, "node");
}

function writePluginManifest(
  extensionsDir: string,
  pluginId: string,
  manifest: Record<string, unknown>,
): void {
  mkdirSync(join(extensionsDir, pluginId), { recursive: true });
  writeFileSync(join(extensionsDir, pluginId, "package.json"), JSON.stringify(manifest));
}

function makeHarness(
  options: { npmStatus?: number; npmStderr?: string; env?: Record<string, string> } = {},
): Harness {
  const root = makeTempDir();
  const packageRoot = join(root, "pkg");
  const extensionsDir = join(packageRoot, "dist", "extensions");
  mkdirSync(packageRoot, { recursive: true });
  writePluginManifest(extensionsDir, "diffs", {
    dependencies: { "@pierre/diffs": "1.1.10" },
    devDependencies: { "left-pad": "^1.0.0" },
  });
  const spawnCalls: SpawnCall[] = [];
  const log = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const params = {
    env: { PATH: "/usr/bin", ...options.env },
    packageRoot,
    extensionsDir,
    platform: "linux",
    execPath: makeFakeToolchain(root),
    log,
    spawnSync: vi.fn((command: string, args: string[], spawnOptions: SpawnCall["options"]) => {
      spawnCalls.push({ command, args, options: spawnOptions });
      return { status: options.npmStatus ?? 0, stdout: "", stderr: options.npmStderr ?? "" };
    }),
  };
  return { params, packageRoot, toolchainRoot: join(root, "toolchain"), spawnCalls, log };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("runBundledPluginPostinstall (postinstall)", () => {
  it("installs missing bundled runtime deps through the toolchain-local npm", () => {
    const h = makeHarness();

    runBundledPluginPostinstall(h.params);

    expect(h.spawnCalls).toHaveLength(1);
    expect(h.spawnCalls[0]?.command).toBe(join(h.toolchainRoot, "bin", "node"));
    expect(h.spawnCalls[0]?.args).toEqual([
      join(h.toolchainRoot, "lib", "node_modules", "npm", "bin", "npm-cli.js"),
      "install",
      "--omit=dev",
      "--no-save",
      "--package-lock=false",
      "@pierre/diffs@1.1.10",
    ]);
    expect(h.spawnCalls[0]?.options.cwd).toBe(h.packageRoot);
    expect(h.log.warn).not.toHaveBeenCalled();
    expect(h.log.log).toHaveBeenCalledWith(
      "[postinstall] installed bundled plugin deps: @pierre/diffs@1.1.10",
    );
  });

  it("strips global npm config from the nested install environment", () => {
    const h = makeHarness({
      env: {
        npm_config_global: "true",
        npm_config_prefix: "/global/prefix",
        npm_config_location: "global",
        npm_config_registry: "https://registry.example",
      },
    });

    runBundledPluginPostinstall(h.params);

    const env = h.spawnCalls[0]?.options.env;
    expect(env).toMatchObject({
      PATH: "/usr/bin",
      npm_config_registry: "https://registry.example",
    });
    expect(env).not.toHaveProperty("npm_config_global");
    expect(env).not.toHaveProperty("npm_config_prefix");
    expect(env).not.toHaveProperty("npm_config_location");
  });

  it("skips npm when every bundled runtime dep already resolves from the package root", () => {
    const h = makeHarness();
    const depDir = join(h.packageRoot, "node_modules", "@pierre", "diffs");
    mkdirSync(depDir, { recursive: true });
    writeFileSync(join(depDir, "package.json"), "{}");

    runBundledPluginPostinstall(h.params);

    expect(h.spawnCalls).toHaveLength(0);
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it("skips when the disable env var is set", () => {
    const h = makeHarness({ env: { KAIJIBOT_DISABLE_BUNDLED_PLUGIN_POSTINSTALL: "1" } });

    runBundledPluginPostinstall(h.params);

    expect(h.spawnCalls).toHaveLength(0);
  });

  it("prunes extension node_modules and never spawns npm in a source checkout", () => {
    const h = makeHarness();
    // A source checkout keeps its manifests under <root>/extensions, not dist/extensions.
    const sourceExtensionsDir = join(h.packageRoot, "extensions");
    writePluginManifest(sourceExtensionsDir, "diffs", {
      dependencies: { "@pierre/diffs": "1.1.10" },
    });
    const staleModule = join(
      sourceExtensionsDir,
      "diffs",
      "node_modules",
      "left-pad",
      "package.json",
    );
    mkdirSync(join(sourceExtensionsDir, "diffs", "node_modules", "left-pad"), { recursive: true });
    writeFileSync(staleModule, "{}");
    mkdirSync(join(h.packageRoot, "src"));
    mkdirSync(join(h.packageRoot, ".git"));

    runBundledPluginPostinstall(h.params);

    expect(existsSync(staleModule)).toBe(false);
    expect(h.spawnCalls).toHaveLength(0);
  });

  it("reports a failed nested install as a warning instead of throwing", () => {
    const h = makeHarness({ npmStatus: 1, npmStderr: "npm error 404 Not Found" });

    expect(() => runBundledPluginPostinstall(h.params)).not.toThrow();

    expect(h.log.log).not.toHaveBeenCalled();
    expect(h.log.warn).toHaveBeenCalledWith(
      expect.stringContaining("could not install bundled plugin deps"),
    );
    expect(h.log.warn).toHaveBeenCalledWith(expect.stringContaining("npm error 404 Not Found"));
  });
});

describe("discoverBundledPluginRuntimeDeps", () => {
  it("merges one range shared by several plugins and ignores dev dependencies", () => {
    const root = makeTempDir();
    const extensionsDir = join(root, "dist", "extensions");
    writePluginManifest(extensionsDir, "alpha", {
      dependencies: { typebox: "^1.1", "@pierre/diffs": "1.1.10" },
    });
    writePluginManifest(extensionsDir, "beta", { optionalDependencies: { typebox: "^1.1" } });
    writePluginManifest(extensionsDir, "gamma", {
      dependencies: { typebox: "^1.1" },
      devDependencies: { "left-pad": "^1.0.0" },
    });
    writeFileSync(join(extensionsDir, "not-a-plugin.txt"), "ignored");

    const deps = discoverBundledPluginRuntimeDeps({ extensionsDir });

    expect(deps).toEqual([
      {
        name: "@pierre/diffs",
        version: "1.1.10",
        sentinelPath: join("node_modules", "@pierre", "diffs", "package.json"),
        pluginIds: ["alpha"],
      },
      {
        name: "typebox",
        version: "^1.1",
        sentinelPath: join("node_modules", "typebox", "package.json"),
        pluginIds: ["alpha", "beta", "gamma"],
      },
    ]);
  });
});
