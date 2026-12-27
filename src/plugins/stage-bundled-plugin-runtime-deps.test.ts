import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupTrackedTempDirs, makeTrackedTempDir } from "./test-helpers/fs-fixtures.js";

type StageRuntimeDepsInstallParams = {
  packageJson: Record<string, unknown>;
};

type SpawnOptions = { cwd?: string; env?: NodeJS.ProcessEnv };
type SpawnResult = { status: number | null; stdout?: string; stderr?: string; error?: Error };
type SpawnCall = { command: string; args: string[]; options: SpawnOptions };
type SpawnImpl = (command: string, args: string[], options: SpawnOptions) => SpawnResult;

type StageBundledPluginRuntimeDeps = (params?: {
  cwd?: string;
  repoRoot?: string;
  installAttempts?: number;
  installPluginRuntimeDepsImpl?: (params: StageRuntimeDepsInstallParams) => void;
  spawnImpl?: SpawnImpl;
}) => void;

async function loadStageBundledPluginRuntimeDeps(): Promise<StageBundledPluginRuntimeDeps> {
  const moduleUrl = new URL("../../scripts/stage-bundled-plugin-runtime-deps.mjs", import.meta.url);
  const loaded = (await import(moduleUrl.href)) as {
    stageBundledPluginRuntimeDeps: StageBundledPluginRuntimeDeps;
  };
  return loaded.stageBundledPluginRuntimeDeps;
}

const tempDirs: string[] = [];

function makeRepoRoot(prefix: string): string {
  return makeTrackedTempDir(prefix, tempDirs);
}

function writeRepoFile(repoRoot: string, relativePath: string, value: string) {
  const fullPath = path.join(repoRoot, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, value, "utf8");
}

afterEach(() => {
  cleanupTrackedTempDirs(tempDirs);
  vi.unstubAllEnvs();
});

/** A bundled plugin whose runtime dependency is not installed at the repo root, so the
 * staging step has to ask npm for it. */
function writeNpmStagedPlugin(repoRoot: string): void {
  writeRepoFile(
    repoRoot,
    "dist/extensions/diffs/package.json",
    JSON.stringify(
      {
        name: "@kaijibot/diffs",
        version: "2026.4.10",
        dependencies: { "some-runtime-dep": "^1.0.0" },
        kaijibot: { bundle: { stageRuntimeDependencies: true } },
      },
      null,
      2,
    ),
  );
}

/** Stands in for npm: records every call and answers with what `reply` returns. */
function makeSpawnImpl(reply: (call: SpawnCall) => SpawnResult): {
  calls: SpawnCall[];
  spawnImpl: SpawnImpl;
} {
  const calls: SpawnCall[] = [];
  const spawnImpl: SpawnImpl = (command, args, options) => {
    const call = { command, args, options: options ?? {} };
    calls.push(call);
    return reply(call);
  };
  return { calls, spawnImpl };
}

/** What npm leaves behind once it installed the one dependency; the staging step reads it. */
function npmInstalledTheDependency(call: SpawnCall): SpawnResult {
  fs.mkdirSync(path.join(call.options.cwd ?? "", "node_modules", "some-runtime-dep"), {
    recursive: true,
  });
  return { status: 0 };
}

// CI: dynamically imports scripts/stage-bundled-plugin-runtime-deps.mjs which is not packaged on CI.
describe.skipIf(process.env.CI)("stageBundledPluginRuntimeDeps", () => {
  it("drops Lark SDK type cargo while keeping runtime entrypoints", () => {
    const repoRoot = makeRepoRoot("kaijibot-stage-bundled-runtime-deps-");

    writeRepoFile(
      repoRoot,
      "dist/extensions/feishu/package.json",
      JSON.stringify(
        {
          name: "@kaijibot/feishu",
          version: "2026.4.10",
          dependencies: {
            "@larksuiteoapi/node-sdk": "^1.60.0",
          },
          kaijibot: {
            bundle: {
              stageRuntimeDependencies: true,
            },
          },
        },
        null,
        2,
      ),
    );

    writeRepoFile(
      repoRoot,
      "node_modules/@larksuiteoapi/node-sdk/package.json",
      JSON.stringify(
        {
          name: "@larksuiteoapi/node-sdk",
          version: "1.60.0",
          main: "./lib/index.js",
          module: "./es/index.js",
          types: "./types",
        },
        null,
        2,
      ),
    );
    writeRepoFile(
      repoRoot,
      "node_modules/@larksuiteoapi/node-sdk/lib/index.js",
      "export const runtime = true;\n",
    );
    writeRepoFile(
      repoRoot,
      "node_modules/@larksuiteoapi/node-sdk/es/index.js",
      "export const moduleRuntime = true;\n",
    );
    writeRepoFile(
      repoRoot,
      "node_modules/@larksuiteoapi/node-sdk/types/index.d.ts",
      "export interface HugeTypeSurface {}\n",
    );

    return loadStageBundledPluginRuntimeDeps().then((stageBundledPluginRuntimeDeps) => {
      stageBundledPluginRuntimeDeps({ repoRoot });

      const stagedRoot = path.join(
        repoRoot,
        "dist",
        "extensions",
        "feishu",
        "node_modules",
        "@larksuiteoapi",
        "node-sdk",
      );
      expect(fs.existsSync(path.join(stagedRoot, "lib", "index.js"))).toBe(true);
      expect(fs.existsSync(path.join(stagedRoot, "es", "index.js"))).toBe(true);
      expect(fs.existsSync(path.join(stagedRoot, "types"))).toBe(false);
    });
  });

  it("strips non-runtime dependency sections before temp npm staging", async () => {
    const repoRoot = makeRepoRoot("kaijibot-stage-bundled-runtime-manifest-");
    writeRepoFile(
      repoRoot,
      "dist/extensions/amazon-bedrock/package.json",
      JSON.stringify(
        {
          name: "@kaijibot/amazon-bedrock-provider",
          version: "2026.4.10",
          dependencies: {
            "some-runtime-dep": "^1.0.0",
          },
          devDependencies: {
            "@kaijibot/plugin-sdk": "workspace:*",
          },
          peerDependencies: {
            kaijibot: "^0.0.0",
          },
          peerDependenciesMeta: {
            kaijibot: {
              optional: true,
            },
          },
          kaijibot: {
            bundle: {
              stageRuntimeDependencies: true,
            },
          },
        },
        null,
        2,
      ),
    );

    const stageBundledPluginRuntimeDeps = await loadStageBundledPluginRuntimeDeps();
    const installs: Array<Record<string, unknown>> = [];
    stageBundledPluginRuntimeDeps({
      repoRoot,
      installAttempts: 1,
      installPluginRuntimeDepsImpl(params: { packageJson: Record<string, unknown> }) {
        installs.push(params.packageJson);
      },
    });

    expect(installs).toHaveLength(1);
    expect(installs[0]?.dependencies).toEqual({ "some-runtime-dep": "^1.0.0" });
    expect(installs[0]?.devDependencies).toBeUndefined();
    expect(installs[0]?.peerDependencies).toBeUndefined();
    expect(installs[0]?.peerDependenciesMeta).toBeUndefined();
  });

  // pnpm hands a script every `.npmrc` setting as `npm_config_*`; a user-level `allow-scripts`
  // among them. npm takes an env-level allow-scripts policy for a command-line one and refuses
  // it in a project-scoped install (EALLOWSCRIPTS), so the staged install died on every machine
  // whose `~/.npmrc` carries that line (2026-12-27: `pnpm build` under pnpm 10.32 / npm 11.21).
  it("the staged npm install does not inherit an allow-scripts policy from the script env", async () => {
    vi.stubEnv("npm_config_allow_scripts", "@anthropic-ai/claude-code,@xai-official/grok");
    vi.stubEnv("npm_config_registry", "https://registry.npmmirror.com/");
    const repoRoot = makeRepoRoot("kaijibot-stage-bundled-npm-env-");
    writeNpmStagedPlugin(repoRoot);
    const { calls, spawnImpl } = makeSpawnImpl(npmInstalledTheDependency);

    const stageBundledPluginRuntimeDeps = await loadStageBundledPluginRuntimeDeps();
    stageBundledPluginRuntimeDeps({ repoRoot, spawnImpl });

    expect(calls).toHaveLength(1);
    const env = calls[0]?.options.env;
    expect(env).toBeDefined();
    expect(
      Object.keys(env ?? {}).filter((key) => /^npm_config_allow[-_]scripts$/i.test(key)),
    ).toEqual([]);
    // Only the policy is dropped; a registry the script env names still reaches npm.
    expect(env?.npm_config_registry).toBe("https://registry.npmmirror.com/");
    expect(calls[0]?.args).toContain("--ignore-scripts");
    expect(calls[0]?.args).not.toContain("--silent");
    expect(
      fs.existsSync(
        path.join(repoRoot, "dist", "extensions", "diffs", "node_modules", "some-runtime-dep"),
      ),
    ).toBe(true);
  });

  it("a failed staged install reports what npm said", async () => {
    const repoRoot = makeRepoRoot("kaijibot-stage-bundled-npm-error-");
    writeNpmStagedPlugin(repoRoot);
    const { spawnImpl } = makeSpawnImpl(() => ({
      status: 1,
      stderr:
        "npm error code EALLOWSCRIPTS\n" +
        "npm error --allow-scripts is not allowed in project-scoped installs.\n" +
        "npm error A complete log of this run can be found in: /tmp/npm-debug-0.log",
    }));

    const stageBundledPluginRuntimeDeps = await loadStageBundledPluginRuntimeDeps();
    expect(() =>
      stageBundledPluginRuntimeDeps({ repoRoot, installAttempts: 1, spawnImpl }),
    ).toThrow(
      /failed to stage bundled runtime deps for diffs[\s\S]*EALLOWSCRIPTS[\s\S]*npm-debug-0\.log/,
    );
  });

  it("a staged install npm could not start reports why", async () => {
    const repoRoot = makeRepoRoot("kaijibot-stage-bundled-npm-spawn-");
    writeNpmStagedPlugin(repoRoot);
    const { spawnImpl } = makeSpawnImpl(() => ({
      status: null,
      error: new Error("spawnSync npm EAGAIN"),
    }));

    const stageBundledPluginRuntimeDeps = await loadStageBundledPluginRuntimeDeps();
    expect(() =>
      stageBundledPluginRuntimeDeps({ repoRoot, installAttempts: 1, spawnImpl }),
    ).toThrow(/failed to stage bundled runtime deps for diffs[\s\S]*EAGAIN/);
  });
});
