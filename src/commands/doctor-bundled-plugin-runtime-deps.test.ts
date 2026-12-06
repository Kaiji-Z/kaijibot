import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  discoverBundledPluginRuntimeDeps,
  findUnresolvableBundledPluginRuntimeDeps,
  runBundledPluginPostinstall,
} from "../../scripts/postinstall-bundled-plugins.mjs";
import type { RuntimeEnv } from "../runtime.js";
import {
  maybeRepairBundledPluginRuntimeDeps,
  scanBundledPluginRuntimeDeps,
} from "./doctor-bundled-plugin-runtime-deps.js";
import type { DoctorPrompter } from "./doctor-prompter.js";

// The repair path must never reach a real npm or the terminal from a test.
const spawnSyncMock = vi.fn();
vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  return { ...actual, spawnSync: (...args: unknown[]) => spawnSyncMock(...args) };
});
vi.mock("../process/exec.js", () => ({ runCommandWithTimeout: vi.fn() }));
vi.mock("../terminal/note.js", () => ({ note: vi.fn() }));

const runCommandWithTimeoutMock = vi.mocked(
  (await import("../process/exec.js")).runCommandWithTimeout,
);

function writeJson(filePath: string, value: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * An npm global install: the package sits in the global tree's node_modules and npm keeps
 * its dependencies nested under the package.
 */
function makeGlobalInstall(): { tree: string; packageRoot: string } {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-doctor-bundled-"));
  const packageRoot = path.join(tree, "node_modules", "kaijibot");
  writeJson(path.join(packageRoot, "package.json"), { name: "kaijibot" });
  return { tree, packageRoot };
}

function makePrompter(shouldRepair: boolean): DoctorPrompter {
  return { shouldRepair, confirm: vi.fn(), confirmAutoFix: vi.fn() } as unknown as DoctorPrompter;
}

function depNameFromSpec(spec: string): string {
  const separator = spec.lastIndexOf("@");
  return separator > 0 ? spec.slice(0, separator) : spec;
}

function isInside(parentDir: string, candidate: string): boolean {
  const rel = path.relative(parentDir, candidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

type FakeNpmCall = { argv: string[]; cwd: string; cwdHadPackageJson: boolean };

/**
 * npm reifies the tree of the project that owns its cwd: the requested packages are added
 * and everything else there is removed. This is what deleted an installed kaijibot on
 * Windows 11 / npm 11.19 when the nested install ran in the global prefix, so the fake keeps
 * that behavior instead of only writing packages.
 */
function fakeNpm(options: { code?: number; stderr?: string; installs?: boolean } = {}): {
  calls: FakeNpmCall[];
  npmSucceeded: boolean;
} {
  const calls: FakeNpmCall[] = [];
  runCommandWithTimeoutMock.mockImplementation(async (argv, optionsOrTimeout) => {
    const cwd =
      typeof optionsOrTimeout === "object" && optionsOrTimeout !== null
        ? (optionsOrTimeout.cwd ?? process.cwd())
        : process.cwd();
    calls.push({ argv, cwd, cwdHadPackageJson: fs.existsSync(path.join(cwd, "package.json")) });
    const code = options.code ?? 0;
    if (code !== 0) {
      return {
        stdout: "",
        stderr: options.stderr ?? "",
        code,
        signal: null,
        killed: false,
        termination: "exit",
      };
    }
    if (options.installs !== false) {
      const specs = argv.slice(argv.indexOf("install") + 1).filter((arg) => !arg.startsWith("--"));
      const requested = new Set(specs.map(depNameFromSpec));
      const nodeModules = path.join(cwd, "node_modules");
      if (fs.existsSync(nodeModules)) {
        for (const entry of fs.readdirSync(nodeModules)) {
          const keep =
            requested.has(entry) || [...requested].some((name) => name.startsWith(`${entry}/`));
          if (!keep) {
            fs.rmSync(path.join(nodeModules, entry), { recursive: true, force: true });
          }
        }
      }
      for (const spec of specs) {
        writeJson(path.join(nodeModules, ...depNameFromSpec(spec).split("/"), "package.json"), {
          name: depNameFromSpec(spec),
        });
      }
    }
    return {
      stdout: "",
      stderr: options.stderr ?? "",
      code,
      signal: null,
      killed: false,
      termination: "exit",
    };
  });
  return { calls, npmSucceeded: true };
}

describe("doctor bundled plugin runtime deps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    spawnSyncMock.mockReturnValue({ status: 1, stdout: "", stderr: "" });
    fakeNpm();
  });

  it("skips source checkouts", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-doctor-bundled-"));
    fs.mkdirSync(path.join(root, ".git"));
    fs.mkdirSync(path.join(root, "src"));
    fs.mkdirSync(path.join(root, "extensions"));
    writeJson(path.join(root, "dist", "extensions", "discord", "package.json"), {
      dependencies: {
        "dep-one": "1.0.0",
      },
    });

    const result = scanBundledPluginRuntimeDeps({ packageRoot: root });
    expect(result.missing).toEqual([]);
    expect(result.conflicts).toEqual([]);
  });

  it("reports missing deps and conflicts", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-doctor-bundled-"));
    writeJson(path.join(root, "package.json"), { name: "kaijibot" });

    writeJson(path.join(root, "dist", "extensions", "alpha", "package.json"), {
      dependencies: {
        "dep-one": "1.0.0",
        "@scope/dep-two": "2.0.0",
      },
      optionalDependencies: {
        "dep-opt": "3.0.0",
      },
    });
    writeJson(path.join(root, "dist", "extensions", "beta", "package.json"), {
      dependencies: {
        "dep-one": "1.0.0",
        "dep-conflict": "1.0.0",
      },
    });
    writeJson(path.join(root, "dist", "extensions", "gamma", "package.json"), {
      dependencies: {
        "dep-conflict": "2.0.0",
      },
    });

    writeJson(path.join(root, "node_modules", "dep-one", "package.json"), {
      name: "dep-one",
      version: "1.0.0",
    });

    const result = scanBundledPluginRuntimeDeps({ packageRoot: root });
    const missing = result.missing.map((dep) => `${dep.name}@${dep.version}`);

    expect(missing).toEqual(["@scope/dep-two@2.0.0", "dep-opt@3.0.0"]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]?.name).toBe("dep-conflict");
    expect(result.conflicts[0]?.versions).toEqual(["1.0.0", "2.0.0"]);
  });

  it("does not report deps the plugin resolves outside the package-root node_modules", () => {
    // A dep resolves the way Node resolves it for the plugin's own code: a copy staged inside
    // the plugin dir, the package root, or hoisted next to the package in an npm install.
    const { tree, packageRoot } = makeGlobalInstall();
    writeJson(path.join(packageRoot, "dist", "extensions", "alpha", "package.json"), {
      dependencies: { "dep-hoisted": "1.0.0" },
    });
    writeJson(path.join(packageRoot, "dist", "extensions", "beta", "package.json"), {
      dependencies: { "dep-staged": "2.0.0" },
    });
    writeJson(path.join(tree, "node_modules", "dep-hoisted", "package.json"), {
      name: "dep-hoisted",
      version: "1.0.0",
    });
    writeJson(
      path.join(
        packageRoot,
        "dist",
        "extensions",
        "beta",
        "node_modules",
        "dep-staged",
        "package.json",
      ),
      { name: "dep-staged", version: "2.0.0" },
    );

    const result = scanBundledPluginRuntimeDeps({ packageRoot });

    expect(result.missing).toEqual([]);
  });

  it("installs missing deps through the shared command runner into the package's own node_modules", async () => {
    // `spawnSync("npm", …, { shell: false })` is ENOENT on Windows (npm is a .cmd). A dep
    // inside the package resolves from the bundled plugins, like the package's own
    // dependencies in an npm global install.
    const { tree, packageRoot } = makeGlobalInstall();
    writeJson(path.join(packageRoot, "dist", "extensions", "alpha", "package.json"), {
      dependencies: { "@scope/dep-missing": "1.0.0" },
    });
    const runtime = { error: vi.fn() } as unknown as RuntimeEnv;
    const npm = fakeNpm();

    await maybeRepairBundledPluginRuntimeDeps({
      runtime,
      prompter: makePrompter(true),
      packageRoot,
      env: { PATH: "/usr/bin", npm_config_global: "true" },
    });

    expect(spawnSyncMock).not.toHaveBeenCalled();
    expect(runtime.error).not.toHaveBeenCalled();
    expect(npm.calls).toHaveLength(1);
    const [call] = npm.calls;
    expect(call?.argv).toEqual([
      "npm",
      "install",
      "--omit=dev",
      "--no-save",
      "--package-lock=false",
      "--install-strategy=nested",
      "--ignore-scripts",
      "--legacy-peer-deps",
      "@scope/dep-missing@1.0.0",
    ]);
    expect(
      fs.existsSync(
        path.join(packageRoot, "node_modules", "@scope", "dep-missing", "package.json"),
      ),
    ).toBe(true);
    // runCommandWithTimeout takes a number or an options object; the repair passes an object.
    const options = runCommandWithTimeoutMock.mock.calls[0]?.[1];
    if (typeof options !== "object" || options === null) {
      throw new TypeError("expected npm to be called with an options object");
    }
    const env = options.env;
    expect(env?.npm_config_global).toBeUndefined();
    expect(env?.npm_config_location).toBeUndefined();
    expect(env?.npm_config_prefix).toBeUndefined();
    expect(options.timeoutMs).toBeGreaterThan(0);
    expect(fs.readdirSync(path.join(tree, "node_modules"))).toEqual(["kaijibot"]);
  });

  it("runs npm only in an empty staging dir that npm takes for the project root", async () => {
    // npm reifies the tree of the project that owns its cwd. Every directory of the install
    // (the package itself, or the tree holding it) either makes npm fail while reading that
    // tree ("Cannot read properties of null (reading 'edgesOut')") or lets it remove
    // packages the project does not declare, so npm must never see one of them.
    const { packageRoot } = makeGlobalInstall();
    writeJson(path.join(packageRoot, "dist", "extensions", "alpha", "package.json"), {
      dependencies: { "dep-missing": "1.0.0" },
    });
    const npm = fakeNpm();

    await maybeRepairBundledPluginRuntimeDeps({
      runtime: { error: vi.fn() } as unknown as RuntimeEnv,
      prompter: makePrompter(true),
      packageRoot,
    });

    const cwd = npm.calls[0]?.cwd;
    expect(cwd).toBeTruthy();
    if (!cwd) {
      return;
    }
    // A package.json in cwd is what stops npm from walking up into some other project.
    expect(npm.calls[0]?.cwdHadPackageJson).toBe(true);
    expect(cwd).not.toBe(packageRoot);
    expect(cwd).not.toBe(path.dirname(packageRoot));
    expect(isInside(packageRoot, cwd)).toBe(false);
    expect(isInside(cwd, packageRoot)).toBe(false);
    expect(fs.existsSync(cwd)).toBe(false);
  });

  it("leaves an npm global install intact while repairing its missing dep", async () => {
    // Measured on Windows 11 / npm 11.19: the nested `npm install` in the global prefix
    // removed the installed kaijibot package, because a global prefix has no package.json
    // that declares it.
    const { tree, packageRoot } = makeGlobalInstall();
    writeJson(path.join(packageRoot, "dist", "extensions", "alpha", "package.json"), {
      dependencies: { "dep-missing": "1.0.0" },
    });
    writeJson(path.join(packageRoot, "node_modules", "ws", "package.json"), {
      name: "ws",
      version: "8.20.0",
    });
    const runtime = { error: vi.fn() } as unknown as RuntimeEnv;
    fakeNpm();

    await maybeRepairBundledPluginRuntimeDeps({
      runtime,
      prompter: makePrompter(true),
      packageRoot,
    });

    expect(runtime.error).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(packageRoot, "package.json"))).toBe(true);
    expect(
      fs.existsSync(path.join(packageRoot, "dist", "extensions", "alpha", "package.json")),
    ).toBe(true);
    expect(fs.existsSync(path.join(packageRoot, "node_modules", "ws", "package.json"))).toBe(true);
    expect(fs.existsSync(path.join(packageRoot, "node_modules", "dep-missing"))).toBe(true);
    expect(fs.readdirSync(path.join(tree, "node_modules"))).toEqual(["kaijibot"]);
  });

  it("reports deps that npm did not stage instead of claiming success", async () => {
    const { packageRoot } = makeGlobalInstall();
    writeJson(path.join(packageRoot, "dist", "extensions", "alpha", "package.json"), {
      dependencies: { "dep-missing": "1.0.0" },
    });
    const runtime = { error: vi.fn() } as unknown as RuntimeEnv;
    const npm = fakeNpm({ installs: false });

    await maybeRepairBundledPluginRuntimeDeps({
      runtime,
      prompter: makePrompter(true),
      packageRoot,
    });

    expect(runtime.error).toHaveBeenCalledWith(expect.stringContaining("did not install"));
    expect(fs.existsSync(path.join(packageRoot, "node_modules"))).toBe(false);
    expect(fs.existsSync(npm.calls[0]?.cwd as string)).toBe(false);
  });

  it("removes the staging dir when npm fails", async () => {
    const { packageRoot } = makeGlobalInstall();
    writeJson(path.join(packageRoot, "dist", "extensions", "alpha", "package.json"), {
      dependencies: { "dep-missing": "1.0.0" },
    });
    const npm = fakeNpm({ code: 1, stderr: "npm error network" });

    await maybeRepairBundledPluginRuntimeDeps({
      runtime: { error: vi.fn() } as unknown as RuntimeEnv,
      prompter: makePrompter(true),
      packageRoot,
    });

    expect(npm.calls).toHaveLength(1);
    expect(fs.existsSync(npm.calls[0]?.cwd as string)).toBe(false);
    expect(fs.existsSync(path.join(packageRoot, "node_modules"))).toBe(false);
  });

  it("installs into the same place the postinstall does", async () => {
    const { packageRoot } = makeGlobalInstall();
    writeJson(path.join(packageRoot, "dist", "extensions", "alpha", "package.json"), {
      dependencies: { "dep-missing": "1.0.0" },
    });
    spawnSyncMock.mockImplementation(
      (_command: unknown, args: string[], opts: { cwd?: string }) => {
        const cwd = opts?.cwd ?? packageRoot;
        const specs = args
          .slice(args.indexOf("--package-lock=false") + 1)
          .filter((arg) => !arg.startsWith("--"));
        for (const spec of specs) {
          writeJson(
            path.join(cwd, "node_modules", ...depNameFromSpec(spec).split("/"), "package.json"),
            {
              name: depNameFromSpec(spec),
            },
          );
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    );
    const postinstallLog = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    runBundledPluginPostinstall({
      packageRoot,
      extensionsDir: path.join(packageRoot, "dist", "extensions"),
      log: postinstallLog,
    });
    const destination = path.join(packageRoot, "node_modules", "dep-missing", "package.json");
    expect(
      fs.existsSync(destination),
      postinstallLog.warn.mock.calls.map((call) => String(call[0])).join("\n"),
    ).toBe(true);
    expect(scanBundledPluginRuntimeDeps({ packageRoot }).missing).toEqual([]);

    fs.rmSync(path.join(packageRoot, "node_modules"), { recursive: true, force: true });
    fakeNpm();

    await maybeRepairBundledPluginRuntimeDeps({
      runtime: { error: vi.fn() } as unknown as RuntimeEnv,
      prompter: makePrompter(true),
      packageRoot,
    });

    expect(fs.existsSync(destination)).toBe(true);
    expect(scanBundledPluginRuntimeDeps({ packageRoot }).missing).toEqual([]);
  });

  it("reports a failed install instead of throwing", async () => {
    const { packageRoot } = makeGlobalInstall();
    writeJson(path.join(packageRoot, "dist", "extensions", "alpha", "package.json"), {
      dependencies: { "dep-missing": "1.0.0" },
    });
    const runtime = { error: vi.fn() } as unknown as RuntimeEnv;
    runCommandWithTimeoutMock.mockResolvedValue({
      stdout: "",
      stderr: "npm error 404 Not Found",
      code: 1,
      signal: null,
      killed: false,
      termination: "exit",
    });

    await expect(
      maybeRepairBundledPluginRuntimeDeps({
        runtime,
        prompter: makePrompter(true),
        packageRoot,
      }),
    ).resolves.toBeUndefined();

    expect(runtime.error).toHaveBeenCalledWith(expect.stringContaining("npm error 404 Not Found"));
  });

  it("agrees with the postinstall scan on what is missing", () => {
    const { tree, packageRoot } = makeGlobalInstall();
    const extensionsDir = path.join(packageRoot, "dist", "extensions");
    writeJson(path.join(extensionsDir, "alpha", "package.json"), {
      dependencies: { "dep-hoisted": "1.0.0" },
    });
    writeJson(path.join(extensionsDir, "beta", "package.json"), {
      dependencies: { "dep-staged": "2.0.0", "dep-missing": "3.0.0" },
    });
    writeJson(path.join(tree, "node_modules", "dep-hoisted", "package.json"), {
      name: "dep-hoisted",
      version: "1.0.0",
    });
    writeJson(path.join(extensionsDir, "beta", "node_modules", "dep-staged", "package.json"), {
      name: "dep-staged",
      version: "2.0.0",
    });

    const runtimeDeps = discoverBundledPluginRuntimeDeps({ extensionsDir });
    const postinstallMissing = findUnresolvableBundledPluginRuntimeDeps({
      runtimeDeps,
      extensionsDir,
      packageRoot,
    }).map((dep) => `${dep.name}@${dep.version}`);
    const doctorMissing = scanBundledPluginRuntimeDeps({ packageRoot }).missing.map(
      (dep) => `${dep.name}@${dep.version}`,
    );

    expect(postinstallMissing).toEqual(["dep-missing@3.0.0"]);
    expect(doctorMissing).toEqual(postinstallMissing);
  });
});
