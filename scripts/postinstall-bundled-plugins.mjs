#!/usr/bin/env node
// Runs after install to restore bundled extension runtime deps.
// Installed builds can lazy-load bundled plugin code through root dist chunks, so
// runtime dependencies declared in dist/extensions/*/package.json must resolve the
// way Node resolves them for the plugin's own code: from a copy staged inside the
// plugin dir, the package's own node_modules, or the tree that owns the install.
// A missing one is installed in a staging dir and copied into the package's
// node_modules. Source checkouts resolve bundled plugin deps from the workspace
// root, so stale plugin-local node_modules must not linger under extensions/*
// and shadow the root graph.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveNpmRunner } from "./npm-runner.mjs";

export const BUNDLED_PLUGIN_INSTALL_TARGETS = [];

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_EXTENSIONS_DIR = join(__dirname, "..", "dist", "extensions");
const DEFAULT_PACKAGE_ROOT = join(__dirname, "..");
const DISABLE_POSTINSTALL_ENV = "KAIJIBOT_DISABLE_BUNDLED_PLUGIN_POSTINSTALL";

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function dependencySentinelPath(depName) {
  return join("node_modules", ...depName.split("/"), "package.json");
}

function collectRuntimeDeps(packageJson) {
  return {
    ...packageJson.dependencies,
    ...packageJson.optionalDependencies,
  };
}

export function discoverBundledPluginRuntimeDeps(params = {}) {
  const extensionsDir = params.extensionsDir ?? DEFAULT_EXTENSIONS_DIR;
  const pathExists = params.existsSync ?? existsSync;
  const readDir = params.readdirSync ?? readdirSync;
  const readJsonFile = params.readJson ?? readJson;
  const deps = new Map(
    BUNDLED_PLUGIN_INSTALL_TARGETS.map((target) => [
      target.name,
      {
        name: target.name,
        version: target.version,
        sentinelPath: dependencySentinelPath(target.name),
        pluginIds: [...(target.pluginIds ?? [])],
      },
    ]),
  );

  if (!pathExists(extensionsDir)) {
    return [...deps.values()].toSorted((a, b) => a.name.localeCompare(b.name));
  }

  for (const entry of readDir(extensionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const pluginId = entry.name;
    const packageJsonPath = join(extensionsDir, pluginId, "package.json");
    if (!pathExists(packageJsonPath)) {
      continue;
    }
    try {
      const packageJson = readJsonFile(packageJsonPath);
      for (const [name, version] of Object.entries(collectRuntimeDeps(packageJson))) {
        const existing = deps.get(name);
        if (existing) {
          if (existing.version !== version) {
            continue;
          }
          if (!existing.pluginIds.includes(pluginId)) {
            existing.pluginIds.push(pluginId);
          }
          continue;
        }
        deps.set(name, {
          name,
          version,
          sentinelPath: dependencySentinelPath(name),
          pluginIds: [pluginId],
        });
      }
    } catch {
      // Ignore malformed plugin manifests; runtime will surface those separately.
    }
  }

  return [...deps.values()]
    .map((dep) => ({
      ...dep,
      pluginIds: [...dep.pluginIds].toSorted((a, b) => a.localeCompare(b)),
    }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

export function createNestedNpmInstallEnv(env = process.env) {
  const nextEnv = { ...env };
  delete nextEnv.npm_config_global;
  delete nextEnv.npm_config_location;
  delete nextEnv.npm_config_prefix;
  return nextEnv;
}

/**
 * Locate an installed package the way Node resolves it for code inside `startDir`:
 * the nearest `node_modules/<name>` walking up the directory tree. Returns the
 * package directory, or null when nothing resolves.
 */
export function resolveInstalledDepDir(params) {
  const pathExists = params.existsSync ?? existsSync;
  const manifestSegments = ["node_modules", ...params.depName.split("/"), "package.json"];
  let dir = params.startDir;
  for (;;) {
    const manifestPath = join(dir, ...manifestSegments);
    if (pathExists(manifestPath)) {
      return dirname(manifestPath);
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

/**
 * Bundled runtime deps that at least one declaring plugin cannot resolve.
 * A dep is present when it resolves from every plugin dir that declares it (the
 * package root for entries without plugin ids).
 */
export function findUnresolvableBundledPluginRuntimeDeps(params = {}) {
  const pathExists = params.existsSync ?? existsSync;
  const packageRoot = params.packageRoot ?? DEFAULT_PACKAGE_ROOT;
  const extensionsDir = params.extensionsDir ?? DEFAULT_EXTENSIONS_DIR;
  const runtimeDeps =
    params.runtimeDeps ??
    discoverBundledPluginRuntimeDeps({ extensionsDir, existsSync: pathExists });
  return runtimeDeps.filter((dep) => {
    const origins =
      dep.pluginIds.length > 0
        ? dep.pluginIds.map((pluginId) => join(extensionsDir, pluginId))
        : [packageRoot];
    return origins.some(
      (origin) =>
        resolveInstalledDepDir({ startDir: origin, depName: dep.name, existsSync: pathExists }) ===
        null,
    );
  });
}

// npm reifies the tree of whichever project owns its cwd: packages that project does not
// depend on are removed. Inside the install that holds this package, that either deletes
// the package itself (measured on Windows 11 / npm 11.19: `npm install` run from the global
// prefix removed the installed kaijibot, which a global prefix does not declare) or fails
// while reading that tree ("Cannot read properties of null (reading 'edgesOut')"). So npm
// works in an empty staging dir, and only its result is copied into the package.
const STAGE_DIR_PREFIX = "kaijibot-bundled-deps-";
// A package.json in the staging dir is what stops npm from walking up into some other project.
const STAGE_PACKAGE_JSON = {
  name: "kaijibot-bundled-plugin-deps",
  version: "0.0.0-private",
  private: true,
};
const STAGED_NPM_ARGS = [
  "install",
  "--omit=dev",
  "--no-save",
  "--package-lock=false",
  // Keep every transitive dependency inside the package that needs it, so a copied
  // directory does not depend on what else is installed next to it.
  "--install-strategy=nested",
];
const STAGED_NPM_INSTALL_TIMEOUT_MS = 600_000;

/**
 * Copy what npm staged into the package's own node_modules, where Node resolves it from
 * the bundled plugins like the package's own dependencies. A package that is already
 * there wins and is never overwritten.
 */
function copyStagedPackages(params) {
  const pathExists = params.existsSync ?? existsSync;
  const readDir = params.readdirSync ?? readdirSync;
  const makeDir = params.mkdirSync ?? mkdirSync;
  const copy = params.cpSync ?? cpSync;
  const stageNodeModules = join(params.stageDir, "node_modules");
  const targetNodeModules = join(params.packageRoot, "node_modules");
  const copyPackage = (source, target) => {
    if (pathExists(target)) {
      return;
    }
    makeDir(dirname(target), { recursive: true });
    copy(source, target, { recursive: true });
  };
  if (!pathExists(stageNodeModules)) {
    return;
  }
  for (const entry of readDir(stageNodeModules, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || !entry.isDirectory()) {
      continue;
    }
    if (entry.name.startsWith("@")) {
      for (const scoped of readDir(join(stageNodeModules, entry.name), { withFileTypes: true })) {
        if (!scoped.name.startsWith(".") && scoped.isDirectory()) {
          copyPackage(
            join(stageNodeModules, entry.name, scoped.name),
            join(targetNodeModules, entry.name, scoped.name),
          );
        }
      }
      continue;
    }
    copyPackage(join(stageNodeModules, entry.name), join(targetNodeModules, entry.name));
  }
}

function formatSpawnFailure(result) {
  const output = [result.stderr, result.stdout].filter(Boolean).join("\n").trim();
  if (output) {
    return output;
  }
  return result.error?.message || "npm install failed";
}

export function isSourceCheckoutRoot(params) {
  const pathExists = params.existsSync ?? existsSync;
  return (
    pathExists(join(params.packageRoot, ".git")) &&
    pathExists(join(params.packageRoot, "src")) &&
    pathExists(join(params.packageRoot, "extensions"))
  );
}

export function pruneBundledPluginSourceNodeModules(params = {}) {
  const extensionsDir = params.extensionsDir ?? join(DEFAULT_PACKAGE_ROOT, "extensions");
  const pathExists = params.existsSync ?? existsSync;
  const readDir = params.readdirSync ?? readdirSync;
  const removePath = params.rmSync ?? rmSync;

  if (!pathExists(extensionsDir)) {
    return;
  }

  for (const entry of readDir(extensionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      continue;
    }

    const pluginDir = join(extensionsDir, entry.name);
    if (!pathExists(join(pluginDir, "package.json"))) {
      continue;
    }

    removePath(join(pluginDir, "node_modules"), { recursive: true, force: true });
  }
}

function shouldRunBundledPluginPostinstall(params) {
  if (params.env?.[DISABLE_POSTINSTALL_ENV]?.trim()) {
    return false;
  }
  if (!params.existsSync(params.extensionsDir)) {
    return false;
  }
  return true;
}

export function runBundledPluginPostinstall(params = {}) {
  const env = params.env ?? process.env;
  const extensionsDir = params.extensionsDir ?? DEFAULT_EXTENSIONS_DIR;
  const packageRoot = params.packageRoot ?? DEFAULT_PACKAGE_ROOT;
  const spawn = params.spawnSync ?? spawnSync;
  const pathExists = params.existsSync ?? existsSync;
  const log = params.log ?? console;
  if (env?.[DISABLE_POSTINSTALL_ENV]?.trim()) {
    return;
  }
  if (isSourceCheckoutRoot({ packageRoot, existsSync: pathExists })) {
    try {
      pruneBundledPluginSourceNodeModules({
        extensionsDir: join(packageRoot, "extensions"),
        existsSync: pathExists,
        readdirSync: params.readdirSync,
        rmSync: params.rmSync,
      });
    } catch (e) {
      log.warn(`[postinstall] could not prune bundled plugin source node_modules: ${String(e)}`);
    }
    return;
  }
  if (
    !shouldRunBundledPluginPostinstall({
      env,
      extensionsDir,
      packageRoot,
      existsSync: pathExists,
    })
  ) {
    return;
  }
  const runtimeDeps =
    params.runtimeDeps ??
    discoverBundledPluginRuntimeDeps({ extensionsDir, existsSync: pathExists });
  const findMissing = () =>
    findUnresolvableBundledPluginRuntimeDeps({
      runtimeDeps,
      extensionsDir,
      packageRoot,
      existsSync: pathExists,
    });
  const missing = findMissing();

  if (missing.length === 0) {
    return;
  }

  const missingSpecs = missing.map((dep) => `${dep.name}@${dep.version}`);
  try {
    const nestedEnv = createNestedNpmInstallEnv(env);
    const npmRunner =
      params.npmRunner ??
      resolveNpmRunner({
        env: nestedEnv,
        execPath: params.execPath,
        existsSync: pathExists,
        platform: params.platform,
        comSpec: params.comSpec,
        npmArgs: [...STAGED_NPM_ARGS, ...missingSpecs],
      });
    const stageDir = (params.mkdtempSync ?? mkdtempSync)(
      join(params.tmpdir ?? tmpdir(), STAGE_DIR_PREFIX),
    );
    try {
      (params.writeFileSync ?? writeFileSync)(
        join(stageDir, "package.json"),
        JSON.stringify(STAGE_PACKAGE_JSON),
      );
      const result = spawn(npmRunner.command, npmRunner.args, {
        cwd: stageDir,
        encoding: "utf8",
        env: npmRunner.env ?? nestedEnv,
        stdio: "pipe",
        timeout: STAGED_NPM_INSTALL_TIMEOUT_MS,
        shell: npmRunner.shell,
        windowsVerbatimArguments: npmRunner.windowsVerbatimArguments,
      });
      if (result.status !== 0) {
        throw new Error(formatSpawnFailure(result));
      }
      const notStaged = missing.filter(
        (dep) =>
          !pathExists(join(stageDir, "node_modules", ...dep.name.split("/"), "package.json")),
      );
      if (notStaged.length > 0) {
        throw new Error(
          `npm exited 0 but did not install: ${notStaged
            .map((dep) => `${dep.name}@${dep.version}`)
            .join(", ")}`,
        );
      }
      copyStagedPackages({
        stageDir,
        packageRoot,
        existsSync: pathExists,
        readdirSync: params.readdirSync,
        mkdirSync: params.mkdirSync,
        cpSync: params.cpSync,
      });
    } finally {
      try {
        (params.rmSync ?? rmSync)(stageDir, { recursive: true, force: true });
      } catch {
        // Best-effort: the OS temp dir is cleaned up on its own schedule.
      }
    }
    const stillMissing = findMissing();
    if (stillMissing.length > 0) {
      throw new Error(
        `installed the bundled plugin deps but these are still unresolvable: ${stillMissing
          .map((dep) => `${dep.name}@${dep.version}`)
          .join(", ")}`,
      );
    }
    log.log(`[postinstall] installed bundled plugin deps: ${missingSpecs.join(", ")}`);
  } catch (e) {
    // Non-fatal: doctor retries the same install (`kaijibot doctor --fix`).
    log.warn(`[postinstall] could not install bundled plugin deps: ${String(e)}`);
    log.warn("[postinstall] run `kaijibot doctor --fix` after the install finishes.");
  }
}

const DISABLE_LARK_SKILLS_ENV = "KAIJIBOT_DISABLE_LARK_SKILLS_INSTALL";
const SKILLS_INSTALL_TIMEOUT_MS = 120_000;

function areLarkSkillsInstalledInDir(skillsDir, pathExists, readDir) {
  if (!pathExists(skillsDir)) {
    return false;
  }
  try {
    return readDir(skillsDir, { withFileTypes: true }).some(
      (e) =>
        e.isDirectory() &&
        e.name.startsWith("lark-") &&
        pathExists(join(skillsDir, e.name, "SKILL.md")),
    );
  } catch {
    return false;
  }
}

/**
 * Install lark-cli skills (~28 lark-* SKILL.md files) to ~/.agents/skills/.
 *
 * Runs `npx -y skills add larksuite/cli -g --all` — the same command a user
 * would run manually.  On Windows `shell: true` is required because npx is a
 * .cmd batch script that cmd.exe must resolve.
 */
export function installLarkCliSkills(params = {}) {
  const env = params.env ?? process.env;
  const packageRoot = params.packageRoot ?? DEFAULT_PACKAGE_ROOT;
  const spawn = params.spawnSync ?? spawnSync;
  const pathExists = params.existsSync ?? existsSync;
  const readDir = params.readdirSync ?? readdirSync;
  const log = params.log ?? console;
  const skillsDir = params.skillsDir ?? join(homedir(), ".agents", "skills");
  const platform = params.platform ?? process.platform;

  if (env?.[DISABLE_LARK_SKILLS_ENV]?.trim()) {
    return;
  }
  if (isSourceCheckoutRoot({ packageRoot, existsSync: pathExists })) {
    return;
  }
  if (areLarkSkillsInstalledInDir(skillsDir, pathExists, readDir)) {
    return;
  }

  try {
    const cleanEnv = createNestedNpmInstallEnv(env);
    const useShell = platform === "win32";
    const npxArgs = ["-y", "skills", "add", "larksuite/cli", "-g", "--all"];

    const result = spawn("npx", npxArgs, {
      cwd: homedir(),
      encoding: "utf8",
      env: cleanEnv,
      stdio: "pipe",
      timeout: SKILLS_INSTALL_TIMEOUT_MS,
      ...(useShell ? { shell: true } : {}),
    });

    if (result.error) {
      throw new Error(`npx skills add failed: ${result.error.message}`);
    }
    if (result.status !== 0) {
      const output = [result.stderr, result.stdout].filter(Boolean).join("\n").trim();
      throw new Error(`npx skills add exited ${result.status}: ${output || "no output"}`);
    }

    // Verify installation actually produced lark-* skills.
    if (!areLarkSkillsInstalledInDir(skillsDir, pathExists, readDir)) {
      throw new Error("npx skills add reported success but no lark-* skills found in " + skillsDir);
    }

    log.log("[postinstall] installed lark-cli skills to ~/.agents/skills/");
  } catch (e) {
    // Non-fatal: skills are optional, user can install manually.
    log.error(`[postinstall] could not install lark-cli skills: ${String(e)}`);
    log.error("[postinstall] install manually: npx -y skills add larksuite/cli -g --all");
  }
}

/**
 * Whether this file is Node's entry point, compared by real path. Node resolves the entry
 * through symlinks and junctions for `import.meta.url` but not for `process.argv[1]`: on a
 * machine whose profile dir is a junction (measured on Windows 11: `C:\Users` -> `d:\users`)
 * the URL comparison never held, and every npm install ran a postinstall that did nothing.
 */
export function isMainEntry(params = {}) {
  const entry = params.argv1 ?? process.argv[1];
  if (!entry) {
    return false;
  }
  const realpath = params.realpathSync ?? realpathSync.native ?? realpathSync;
  const samePath = (left, right) =>
    process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
  try {
    return samePath(
      realpath(resolve(entry)),
      realpath(fileURLToPath(params.moduleUrl ?? import.meta.url)),
    );
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  runBundledPluginPostinstall();
  installLarkCliSkills();
}
