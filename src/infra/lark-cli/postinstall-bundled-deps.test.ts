/**
 * Tests for runBundledPluginPostinstall in postinstall-bundled-plugins.mjs.
 *
 * Lives beside postinstall-skills.test.ts because src/infra is covered by
 * vitest.infra.config.ts. The bundled-deps path resolves the npm runner itself
 * unless one is injected, so these tests never pass `npmRunner`; a fake Node
 * toolchain layout stands in for the real one.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  discoverBundledPluginRuntimeDeps,
  isMainEntry,
  runBundledPluginPostinstall,
} from "../../../scripts/postinstall-bundled-plugins.mjs";

interface SpawnCall {
  command: string;
  args: string[];
  options: { cwd?: string; env?: Record<string, string | undefined> };
  /** Whether cwd held a package.json when npm was started. */
  cwdHadPackageJson: boolean;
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

type HarnessOptions = {
  npmStatus?: number;
  npmStderr?: string;
  env?: Record<string, string>;
  /** Overrides the installed package location (default: `<root>/pkg`). */
  packageRoot?: (root: string) => string;
  /**
   * A "successful" npm run normally writes the requested packages under its cwd, like the real
   * one. `false` models npm exiting 0 without installing anything.
   */
  npmInstallsRequestedDeps?: boolean;
};

/** `@pierre/diffs@1.1.10` -> `@pierre/diffs`; `silk-wasm@^3.7.1` -> `silk-wasm`. */
function depNameFromSpec(spec: string): string {
  const separator = spec.lastIndexOf("@");
  return separator > 0 ? spec.slice(0, separator) : spec;
}

function writeDepPackage(nodeModulesParent: string, depName: string): void {
  const depDir = join(nodeModulesParent, "node_modules", ...depName.split("/"));
  mkdirSync(depDir, { recursive: true });
  writeFileSync(join(depDir, "package.json"), "{}");
}

function isInside(parentDir: string, candidate: string): boolean {
  const rel = relative(parentDir, candidate);
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith("/");
}

/**
 * npm reifies the tree of the project that owns its cwd: the requested packages are added
 * and everything else there is removed. This is what deleted an installed kaijibot on
 * Windows 11 / npm 11.19 when the nested install ran in the global prefix, so the fake
 * keeps that behavior instead of only writing packages.
 */
function makeHarness(options: HarnessOptions = {}): Harness {
  const root = makeTempDir();
  const packageRoot = options.packageRoot?.(root) ?? join(root, "pkg");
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
      const cwd = spawnOptions?.cwd ?? packageRoot;
      spawnCalls.push({
        command,
        args,
        options: spawnOptions,
        cwdHadPackageJson: existsSync(join(cwd, "package.json")),
      });
      const status = options.npmStatus ?? 0;
      if (status === 0 && options.npmInstallsRequestedDeps !== false) {
        const specs = args
          .slice(args.indexOf("install") + 1)
          .filter((arg) => !arg.startsWith("--"));
        const requested = new Set(specs.map(depNameFromSpec));
        const nodeModules = join(cwd, "node_modules");
        if (existsSync(nodeModules)) {
          for (const entry of readdirSync(nodeModules)) {
            const keep =
              requested.has(entry) || [...requested].some((name) => name.startsWith(`${entry}/`));
            if (!keep) {
              rmSync(join(nodeModules, entry), { recursive: true, force: true });
            }
          }
        }
        for (const spec of specs) {
          writeDepPackage(cwd, depNameFromSpec(spec));
        }
      }
      return { status, stdout: "", stderr: options.npmStderr ?? "" };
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
  it("installs missing bundled runtime deps into the package's own node_modules from a staging dir", () => {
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
      "--install-strategy=nested",
      "@pierre/diffs@1.1.10",
    ]);
    // A dep inside the package resolves from the bundled plugins, like the package's own
    // dependencies do in an npm global install.
    expect(
      existsSync(join(h.packageRoot, "node_modules", "@pierre", "diffs", "package.json")),
    ).toBe(true);
    expect(h.log.warn).not.toHaveBeenCalled();
    expect(h.log.log).toHaveBeenCalledWith(
      "[postinstall] installed bundled plugin deps: @pierre/diffs@1.1.10",
    );
  });

  it("runs npm only in an empty staging dir that npm takes for the project root", () => {
    // npm reifies the tree of the project that owns its cwd. Every directory of the install
    // (the package itself, or the tree holding it) either makes npm fail while reading that
    // tree ("Cannot read properties of null (reading 'edgesOut')") or lets it remove
    // packages the project does not declare, so npm must never see one of them.
    const h = makeHarness();

    runBundledPluginPostinstall(h.params);

    const cwd = h.spawnCalls[0]?.options.cwd;
    expect(cwd).toBeTruthy();
    if (!cwd) {
      return;
    }
    // A package.json in cwd is what stops npm from walking up into some other project.
    expect(h.spawnCalls[0]?.cwdHadPackageJson).toBe(true);
    expect(cwd).not.toBe(h.packageRoot);
    expect(isInside(h.packageRoot, cwd)).toBe(false);
    expect(isInside(cwd, h.packageRoot)).toBe(false);
    expect(cwd).not.toBe(dirname(h.packageRoot));
    expect(existsSync(cwd)).toBe(false);
  });

  it("leaves an npm global install intact while installing its missing dep", () => {
    // Measured on Windows 11 / npm 11.19: the nested `npm install` in the global prefix
    // removed the installed kaijibot package, because a global prefix has no package.json
    // that declares it.
    const h = makeHarness({
      packageRoot: (root) => join(root, "global", "node_modules", "kaijibot"),
    });
    writeDepPackage(h.packageRoot, "ws");

    runBundledPluginPostinstall(h.params);

    const globalNodeModules = join(h.packageRoot, "..");
    expect(existsSync(join(h.params.extensionsDir as string, "diffs", "package.json"))).toBe(true);
    expect(existsSync(join(h.packageRoot, "node_modules", "ws", "package.json"))).toBe(true);
    expect(
      existsSync(join(h.packageRoot, "node_modules", "@pierre", "diffs", "package.json")),
    ).toBe(true);
    expect(readdirSync(globalNodeModules)).toEqual(["kaijibot"]);
    expect(h.log.warn).not.toHaveBeenCalled();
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

  it("treats a dep nested under the package as installed (npm global install layout)", () => {
    const h = makeHarness({
      packageRoot: (root) => join(root, "global", "node_modules", "kaijibot"),
    });
    writeDepPackage(h.packageRoot, "@pierre/diffs");

    runBundledPluginPostinstall(h.params);

    expect(h.spawnCalls).toHaveLength(0);
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it("treats a dep hoisted next to the package as installed", () => {
    const h = makeHarness({
      packageRoot: (root) => join(root, "global", "node_modules", "kaijibot"),
    });
    writeDepPackage(join(h.packageRoot, "..", ".."), "@pierre/diffs");

    runBundledPluginPostinstall(h.params);

    expect(h.spawnCalls).toHaveLength(0);
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it("treats a dep staged inside the plugin dir as installed", () => {
    const h = makeHarness();
    writeDepPackage(join(h.params.extensionsDir as string, "diffs"), "@pierre/diffs");

    runBundledPluginPostinstall(h.params);

    expect(h.spawnCalls).toHaveLength(0);
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it("passes npm only the specs the declaring plugin cannot resolve", () => {
    const h = makeHarness();
    const extensionsDir = h.params.extensionsDir as string;
    writePluginManifest(extensionsDir, "wechat", { dependencies: { "silk-wasm": "^3.7.1" } });
    writeDepPackage(join(extensionsDir, "diffs"), "@pierre/diffs");

    runBundledPluginPostinstall(h.params);

    expect(h.spawnCalls).toHaveLength(1);
    const args = h.spawnCalls[0]?.args ?? [];
    const specs = args.slice(args.indexOf("install") + 1).filter((arg) => !arg.startsWith("--"));
    expect(specs).toEqual(["silk-wasm@^3.7.1"]);
  });

  it("warns with the doctor hint when npm exits 0 without installing the dep", () => {
    const h = makeHarness({ npmInstallsRequestedDeps: false });

    expect(() => runBundledPluginPostinstall(h.params)).not.toThrow();

    expect(h.log.log).not.toHaveBeenCalledWith(
      expect.stringContaining("installed bundled plugin deps"),
    );
    expect(h.log.warn).toHaveBeenCalledWith(expect.stringContaining("did not install"));
    expect(h.log.warn).toHaveBeenCalledWith(expect.stringContaining("kaijibot doctor --fix"));
    expect(existsSync(join(h.packageRoot, "node_modules"))).toBe(false);
  });

  it("removes the staging dir when npm fails", () => {
    const h = makeHarness({ npmStatus: 1, npmStderr: "npm error network" });

    runBundledPluginPostinstall(h.params);

    const cwd = h.spawnCalls[0]?.options.cwd;
    expect(cwd).toBeTruthy();
    expect(existsSync(cwd as string)).toBe(false);
    expect(existsSync(join(h.packageRoot, "node_modules"))).toBe(false);
  });
});

describe("isMainEntry", () => {
  const moduleUrl = new URL("../../../scripts/postinstall-bundled-plugins.mjs", import.meta.url)
    .href;

  it("is true when this file is Node's entry point", () => {
    expect(isMainEntry({ argv1: fileURLToPath(moduleUrl), moduleUrl })).toBe(true);
  });

  it("stays true when the entry path goes through a symlinked or junction directory", () => {
    // Measured on Windows 11: `C:\Users` was a junction to `d:\users`, so Node resolved the
    // entry's import.meta.url through it while process.argv[1] kept the junction path. The
    // URL comparison then never held and every npm install ran a postinstall that did nothing.
    const alias = join(makeTempDir(), "scripts-alias");
    symlinkSync(
      dirname(fileURLToPath(moduleUrl)),
      alias,
      process.platform === "win32" ? "junction" : "dir",
    );
    try {
      expect(
        isMainEntry({ argv1: join(alias, "postinstall-bundled-plugins.mjs"), moduleUrl }),
      ).toBe(true);
    } finally {
      // Remove the link itself; a recursive removal must never walk into the repository.
      try {
        unlinkSync(alias);
      } catch {
        rmSync(alias, { recursive: false, force: true });
      }
    }
  });

  it("is false for another entry point, or when there is none", () => {
    expect(isMainEntry({ argv1: join(makeTempDir(), "other.mjs"), moduleUrl })).toBe(false);
    expect(isMainEntry({ argv1: undefined, moduleUrl })).toBe(false);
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
