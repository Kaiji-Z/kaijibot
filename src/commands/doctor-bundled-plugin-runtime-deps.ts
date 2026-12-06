import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatCliCommand } from "../cli/command-format.js";
import { resolveKaijiBotPackageRootSync } from "../infra/kaijibot-root.js";
import { runCommandWithTimeout } from "../process/exec.js";
import type { RuntimeEnv } from "../runtime.js";
import { note } from "../terminal/note.js";
import type { DoctorPrompter } from "./doctor-prompter.js";

type RuntimeDepEntry = {
  name: string;
  version: string;
  pluginIds: string[];
};

type RuntimeDepConflict = {
  name: string;
  versions: string[];
  pluginIdsByVersion: Map<string, string[]>;
};

function isSourceCheckoutRoot(packageRoot: string): boolean {
  return (
    fs.existsSync(path.join(packageRoot, ".git")) &&
    fs.existsSync(path.join(packageRoot, "src")) &&
    fs.existsSync(path.join(packageRoot, "extensions"))
  );
}

/** A dep is resolvable when Node would find it for the plugin's own code: the nearest
 * `node_modules/<name>` walking up from `startDir`. Returns the package dir or null. */
function resolveInstalledDepDir(params: { startDir: string; depName: string }): string | null {
  const manifestSegments = ["node_modules", ...params.depName.split("/"), "package.json"];
  let dir = params.startDir;
  for (;;) {
    const manifestPath = path.join(dir, ...manifestSegments);
    if (fs.existsSync(manifestPath)) {
      return path.dirname(manifestPath);
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

/**
 * A dep counts as installed when every plugin that declares it can resolve it. It may
 * sit in a plugin-local node_modules (staged at build time), under the package root, or
 * hoisted next to the package (npm/pnpm/yarn installs).
 */
function isRuntimeDepResolvable(
  dep: RuntimeDepEntry,
  params: { packageRoot: string; extensionsDir: string },
): boolean {
  const origins =
    dep.pluginIds.length > 0
      ? dep.pluginIds.map((pluginId) => path.join(params.extensionsDir, pluginId))
      : [params.packageRoot];
  return origins.every(
    (origin) => resolveInstalledDepDir({ startDir: origin, depName: dep.name }) !== null,
  );
}

function collectRuntimeDeps(packageJson: Record<string, unknown>): Record<string, unknown> {
  return {
    ...(packageJson.dependencies as Record<string, unknown> | undefined),
    ...(packageJson.optionalDependencies as Record<string, unknown> | undefined),
  };
}

function collectBundledPluginRuntimeDeps(params: { extensionsDir: string }): {
  deps: RuntimeDepEntry[];
  conflicts: RuntimeDepConflict[];
} {
  const versionMap = new Map<string, Map<string, Set<string>>>();

  for (const entry of fs.readdirSync(params.extensionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const pluginId = entry.name;
    const packageJsonPath = path.join(params.extensionsDir, pluginId, "package.json");
    if (!fs.existsSync(packageJsonPath)) {
      continue;
    }
    try {
      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8")) as Record<
        string,
        unknown
      >;
      for (const [name, rawVersion] of Object.entries(collectRuntimeDeps(packageJson))) {
        if (typeof rawVersion !== "string" || rawVersion.trim() === "") {
          continue;
        }
        const version = rawVersion.trim();
        const byVersion = versionMap.get(name) ?? new Map<string, Set<string>>();
        const pluginIds = byVersion.get(version) ?? new Set<string>();
        pluginIds.add(pluginId);
        byVersion.set(version, pluginIds);
        versionMap.set(name, byVersion);
      }
    } catch {
      // Ignore malformed plugin manifests; doctor will surface those separately.
    }
  }

  const deps: RuntimeDepEntry[] = [];
  const conflicts: RuntimeDepConflict[] = [];
  for (const [name, byVersion] of versionMap.entries()) {
    if (byVersion.size === 1) {
      const [version, pluginIds] = [...byVersion.entries()][0] ?? [];
      if (version) {
        deps.push({
          name,
          version,
          pluginIds: [...pluginIds].toSorted((a, b) => a.localeCompare(b)),
        });
      }
      continue;
    }
    const versions = [...byVersion.keys()].toSorted((a, b) => a.localeCompare(b));
    const pluginIdsByVersion = new Map<string, string[]>();
    for (const [version, pluginIds] of byVersion.entries()) {
      pluginIdsByVersion.set(
        version,
        [...pluginIds].toSorted((a, b) => a.localeCompare(b)),
      );
    }
    conflicts.push({
      name,
      versions,
      pluginIdsByVersion,
    });
  }

  return {
    deps: deps.toSorted((a, b) => a.name.localeCompare(b.name)),
    conflicts: conflicts.toSorted((a, b) => a.name.localeCompare(b.name)),
  };
}

export function scanBundledPluginRuntimeDeps(params: { packageRoot: string }): {
  missing: RuntimeDepEntry[];
  conflicts: RuntimeDepConflict[];
} {
  if (isSourceCheckoutRoot(params.packageRoot)) {
    return { missing: [], conflicts: [] };
  }
  const extensionsDir = path.join(params.packageRoot, "dist", "extensions");
  if (!fs.existsSync(extensionsDir)) {
    return { missing: [], conflicts: [] };
  }
  const { deps, conflicts } = collectBundledPluginRuntimeDeps({ extensionsDir });
  const missing = deps.filter(
    (dep) => !isRuntimeDepResolvable(dep, { packageRoot: params.packageRoot, extensionsDir }),
  );
  return { missing, conflicts };
}

const BUNDLED_DEPS_INSTALL_TIMEOUT_MS = 600_000;
const STAGE_DIR_PREFIX = "kaijibot-bundled-deps-";
// A package.json in the staging dir is what stops npm from walking up into some other project.
const STAGE_PACKAGE_JSON = {
  name: "kaijibot-bundled-plugin-deps",
  version: "0.0.0-private",
  private: true,
};

function depNameFromSpec(spec: string): string {
  const separator = spec.lastIndexOf("@");
  return separator > 0 ? spec.slice(0, separator) : spec;
}

/**
 * npm reifies the tree of whichever project owns its cwd: packages that project does not
 * depend on are removed. Inside the install that holds this package, that either deletes the
 * package itself (measured on Windows 11 / npm 11.19: `npm install` run from the global
 * prefix removed the installed kaijibot) or fails while reading that tree ("Cannot read
 * properties of null (reading 'edgesOut')"). So npm works in an empty staging dir, and only
 * its result is copied into the package.
 */
function createBundledDepStageDir(): string {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), STAGE_DIR_PREFIX));
  fs.writeFileSync(path.join(stageDir, "package.json"), JSON.stringify(STAGE_PACKAGE_JSON));
  return stageDir;
}

/**
 * Copy what npm staged into the package's own node_modules, where Node resolves it from the
 * bundled plugins like the package's own dependencies. A package that is already there wins
 * and is never overwritten.
 */
function copyStagedPackages(stageDir: string, packageRoot: string): void {
  const stageNodeModules = path.join(stageDir, "node_modules");
  const targetNodeModules = path.join(packageRoot, "node_modules");
  if (!fs.existsSync(stageNodeModules)) {
    return;
  }
  const copyPackage = (source: string, target: string) => {
    if (fs.existsSync(target)) {
      return;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(source, target, { recursive: true });
  };
  for (const entry of fs.readdirSync(stageNodeModules, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || !entry.isDirectory()) {
      continue;
    }
    if (entry.name.startsWith("@")) {
      for (const scoped of fs.readdirSync(path.join(stageNodeModules, entry.name), {
        withFileTypes: true,
      })) {
        if (!scoped.name.startsWith(".") && scoped.isDirectory()) {
          copyPackage(
            path.join(stageNodeModules, entry.name, scoped.name),
            path.join(targetNodeModules, entry.name, scoped.name),
          );
        }
      }
      continue;
    }
    copyPackage(path.join(stageNodeModules, entry.name), path.join(targetNodeModules, entry.name));
  }
}

async function installBundledRuntimeDeps(params: {
  packageRoot: string;
  missingSpecs: string[];
  env: NodeJS.ProcessEnv;
}): Promise<void> {
  const stageDir = createBundledDepStageDir();
  try {
    // The shared runner resolves `npm` to node + npm-cli.js on Windows, where spawning
    // npm.cmd without a shell is ENOENT. Its env is merged over process.env, so npm's
    // global-install context is dropped by overriding those keys with undefined.
    const result = await runCommandWithTimeout(
      [
        "npm",
        "install",
        "--omit=dev",
        "--no-save",
        "--package-lock=false",
        // Keep every transitive dependency inside the package that needs it, so a copied
        // directory does not depend on what else is installed next to it.
        "--install-strategy=nested",
        "--ignore-scripts",
        "--legacy-peer-deps",
        ...params.missingSpecs,
      ],
      {
        cwd: stageDir,
        env: {
          ...params.env,
          npm_config_global: undefined,
          npm_config_location: undefined,
          npm_config_prefix: undefined,
        },
        timeoutMs: BUNDLED_DEPS_INSTALL_TIMEOUT_MS,
      },
    );
    if (result.code !== 0) {
      const output = [result.stderr, result.stdout].filter(Boolean).join("\n").trim();
      throw new Error(output || "npm install failed");
    }
    const notStaged = params.missingSpecs.filter(
      (spec) =>
        !fs.existsSync(
          path.join(stageDir, "node_modules", ...depNameFromSpec(spec).split("/"), "package.json"),
        ),
    );
    if (notStaged.length > 0) {
      throw new Error(`npm exited 0 but did not install: ${notStaged.join(", ")}`);
    }
    copyStagedPackages(stageDir, params.packageRoot);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

export async function maybeRepairBundledPluginRuntimeDeps(params: {
  runtime: RuntimeEnv;
  prompter: DoctorPrompter;
  env?: NodeJS.ProcessEnv;
  packageRoot?: string | null;
  installDeps?: (params: { packageRoot: string; missingSpecs: string[] }) => Promise<void> | void;
}): Promise<void> {
  const packageRoot =
    params.packageRoot ??
    resolveKaijiBotPackageRootSync({
      argv1: process.argv[1],
      cwd: process.cwd(),
      moduleUrl: import.meta.url,
    });
  if (!packageRoot) {
    return;
  }

  const { missing, conflicts } = scanBundledPluginRuntimeDeps({ packageRoot });
  if (conflicts.length > 0) {
    const conflictLines = conflicts.flatMap((conflict) => [
      `- ${conflict.name}: ${conflict.versions.join(", ")}`,
      ...conflict.versions.flatMap((version) => {
        const pluginIds = conflict.pluginIdsByVersion.get(version) ?? [];
        return pluginIds.length > 0 ? [`  - ${version}: ${pluginIds.join(", ")}`] : [];
      }),
    ]);
    note(
      [
        "Bundled plugin runtime deps use conflicting versions.",
        ...conflictLines,
        `Update bundled plugins and rerun ${formatCliCommand("kaijibot doctor")}.`,
      ].join("\n"),
      "Bundled plugins",
    );
  }

  if (missing.length === 0) {
    return;
  }

  const missingSpecs = missing.map((dep) => `${dep.name}@${dep.version}`);
  note(
    [
      "Bundled plugin runtime deps are missing.",
      ...missing.map((dep) => `- ${dep.name}@${dep.version} (used by ${dep.pluginIds.join(", ")})`),
      `Fix: run ${formatCliCommand("kaijibot doctor --fix")} to install them.`,
    ].join("\n"),
    "Bundled plugins",
  );

  const shouldRepair =
    params.prompter.shouldRepair ||
    (await params.prompter.confirmAutoFix({
      message: "Install missing bundled plugin runtime deps now?",
      initialValue: true,
    }));
  if (!shouldRepair) {
    return;
  }

  try {
    const install =
      params.installDeps ??
      ((installParams) =>
        installBundledRuntimeDeps({
          packageRoot: installParams.packageRoot,
          missingSpecs: installParams.missingSpecs,
          env: params.env ?? process.env,
        }));
    await install({ packageRoot, missingSpecs });
    const stillMissing = scanBundledPluginRuntimeDeps({ packageRoot }).missing;
    if (stillMissing.length > 0) {
      throw new Error(
        `these deps are still unresolvable after the install: ${stillMissing
          .map((dep) => `${dep.name}@${dep.version}`)
          .join(", ")}`,
      );
    }
    note(`Installed bundled plugin deps: ${missingSpecs.join(", ")}`, "Bundled plugins");
  } catch (error) {
    params.runtime.error(`Failed to install bundled plugin runtime deps: ${String(error)}`);
  }
}
