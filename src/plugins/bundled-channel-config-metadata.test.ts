import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { bundledPluginRoot } from "../../test/helpers/bundled-plugin-paths.js";
import type { ChannelConfigRuntimeParseResult } from "../channels/plugins/types.plugin.js";
import { captureEnv, withEnv } from "../test-utils/env.js";
import { collectBundledChannelConfigs } from "./bundled-channel-config-metadata.js";
import { listBundledPluginMetadata } from "./bundled-plugin-metadata.js";
import { loadPluginManifest, type PluginManifest } from "./manifest.js";
import {
  cleanupTrackedTempDirs,
  makeTrackedTempDir,
  mkdirSafeDir,
} from "./test-helpers/fs-fixtures.js";

const LEGACY_LOADER_ENV = "KAIJIBOT_CHANNEL_CONFIG_LOADER_LEGACY";
const SURFACE_DECLARATION_LEGACY_ENV = "KAIJIBOT_CHANNEL_CONFIG_SURFACE_LEGACY";
const EVALUATION_COUNTER_PREFIX = "__kaijibotChannelConfigSurfaceEvaluations:";
const nativeFirstSupported =
  process.platform !== "win32" && typeof (process.versions as { bun?: string }).bun !== "string";

// Each test states its case whatever the process was started with: a rollback switch exported
// in the shell neither turns the default tests red nor skips them.
let restoreLoaderSwitches: ReturnType<typeof captureEnv> | undefined;

beforeEach(() => {
  restoreLoaderSwitches = captureEnv([LEGACY_LOADER_ENV, SURFACE_DECLARATION_LEGACY_ENV]);
  delete process.env[LEGACY_LOADER_ENV];
  delete process.env[SURFACE_DECLARATION_LEGACY_ENV];
});

afterEach(() => {
  restoreLoaderSwitches?.restore();
});

const trackedTempDirs: string[] = [];
let fixtureIndex = 0;

// A module evaluated by the transpiling loader runs inside a CommonJS wrapper, where
// `require` and `__filename` exist; evaluated by Node's ESM loader it has neither.
const EVALUATED_BY_EXPRESSION = 'typeof require === "function" && typeof __filename === "string"';

// The dependency tags every evaluation of its module body, so two loaders evaluating
// the file twice produce two different instances.
function writeDepModuleSource(counterKey: string): string {
  return `const key = ${JSON.stringify(counterKey)};
const previous = globalThis[key] ?? 0;
globalThis[key] = previous + 1;
export const instanceTag = \`evaluation-\${previous + 1}\`;
export const evaluatedBy = (${EVALUATED_BY_EXPRESSION}) ? "transpiler" : "node";
`;
}

const ERASABLE_ENTRY_SOURCE = `import { evaluatedBy as depEvaluatedBy, instanceTag as depInstanceTag } from "./dep.mjs";

export const DemoConfigSchema = {
  safeParse(value: unknown) {
    const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    return {
      success: true,
      data: {
        ...record,
        entryEvaluatedBy: (${EVALUATED_BY_EXPRESSION}) ? "transpiler" : "node",
        depEvaluatedBy,
        depInstanceTag,
      },
    };
  },
};
`;

// Node's type stripping refuses an enum; only a transpiling loader can evaluate this entry.
const ENUM_ENTRY_SOURCE = `import { evaluatedBy as depEvaluatedBy, instanceTag as depInstanceTag } from "./dep.mjs";

enum Mode {
  A = "a",
  B = "b",
}

export const EnumModeConfigSchema = {
  safeParse(value: unknown) {
    const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    return {
      success: true,
      data: {
        ...record,
        mode: Mode.B,
        entryEvaluatedBy: (${EVALUATED_BY_EXPRESSION}) ? "transpiler" : "node",
        depEvaluatedBy,
        depInstanceTag,
      },
    };
  },
};
`;

type DepModule = {
  instanceTag: string;
  evaluatedBy: string;
};

type SurfaceFixture = {
  pluginDir: string;
  depModulePath: string;
  manifest: PluginManifest;
};

function writeSurfaceFixture(entrySource: string): SurfaceFixture {
  fixtureIndex += 1;
  const pluginDir = makeTrackedTempDir("kaijibot-channel-config-surface-", trackedTempDirs);
  const sourceDir = path.join(pluginDir, "src");
  mkdirSafeDir(sourceDir);
  fs.writeFileSync(
    path.join(pluginDir, "package.json"),
    JSON.stringify({ name: "demo-channel-surface", type: "module" }),
    "utf-8",
  );
  fs.writeFileSync(
    path.join(sourceDir, "dep.mjs"),
    writeDepModuleSource(`${EVALUATION_COUNTER_PREFIX}${fixtureIndex}`),
  );
  fs.writeFileSync(path.join(sourceDir, "config-schema.ts"), entrySource);
  return {
    pluginDir,
    depModulePath: path.join(sourceDir, "dep.mjs"),
    manifest: { channels: ["demo"] } as unknown as PluginManifest,
  };
}

function loadDepWithNode(fixture: SurfaceFixture): DepModule {
  return createRequire(import.meta.url)(fixture.depModulePath) as DepModule;
}

function collectDemoSurface(fixture: SurfaceFixture) {
  return collectBundledChannelConfigs({
    pluginDir: fixture.pluginDir,
    manifest: fixture.manifest,
  })?.demo;
}

function parseSurface(
  surface: ReturnType<typeof collectDemoSurface> | undefined,
  value: unknown,
): Record<string, unknown> {
  const parsed = surface?.runtime?.safeParse(value);
  if (!parsed?.success) {
    throw new Error(`demo surface did not parse: ${JSON.stringify(parsed)}`);
  }
  return parsed.data as Record<string, unknown>;
}

const LOADER_SPECIFIC_FIELDS = ["entryEvaluatedBy", "depEvaluatedBy", "depInstanceTag"];

function withoutLoaderSpecificFields(result: ChannelConfigRuntimeParseResult | undefined) {
  if (!result?.success) {
    return result;
  }
  const data = { ...(result.data as Record<string, unknown>) };
  for (const field of LOADER_SPECIFIC_FIELDS) {
    delete data[field];
  }
  return { ...result, data };
}

const FEISHU_PARSE_SAMPLES: readonly unknown[] = [
  {},
  {
    enabled: true,
    appId: "cli_demo",
    appSecret: { source: "env", provider: "env", id: "FEISHU_SECRET" },
  },
  { domain: "https://example.invalid", connectionMode: "webhook" },
  { connectionMode: "carrier-pigeon" },
  { dmPolicy: "open", allowFrom: ["ou_demo"] },
];

afterAll(() => {
  cleanupTrackedTempDirs(trackedTempDirs);
});

describe("collectBundledChannelConfigs", () => {
  it.skipIf(!nativeFirstSupported)(
    "lets Node load a surface and its dependencies when it can, on the canonical module graph",
    () => {
      const fixture = writeSurfaceFixture(ERASABLE_ENTRY_SOURCE);

      const data = parseSurface(collectDemoSurface(fixture), { enabled: true });
      const nodeInstance = loadDepWithNode(fixture);

      expect(data).toMatchObject({
        enabled: true,
        entryEvaluatedBy: "node",
        depEvaluatedBy: "node",
      });
      // Node already held the instance, so requiring the file natively reuses it.
      expect(nodeInstance.evaluatedBy).toBe("node");
      expect(data.depInstanceTag).toBe(nodeInstance.instanceTag);
    },
  );

  it("sends every surface module through the transpiler when the legacy loader is selected", () => {
    const fixture = writeSurfaceFixture(ERASABLE_ENTRY_SOURCE);

    const data = withEnv({ [LEGACY_LOADER_ENV]: "1" }, () =>
      parseSurface(collectDemoSurface(fixture), { enabled: true }),
    );

    expect(data).toMatchObject({
      enabled: true,
      entryEvaluatedBy: "transpiler",
      depEvaluatedBy: "transpiler",
    });
  });

  it.skipIf(!nativeFirstSupported)(
    "collects the same surface with the native-first and the legacy loader",
    () => {
      const fixture = writeSurfaceFixture(ERASABLE_ENTRY_SOURCE);

      const legacy = withEnv({ [LEGACY_LOADER_ENV]: "1" }, () => collectDemoSurface(fixture));
      const nativeFirst = collectDemoSurface(fixture);

      expect(nativeFirst?.schema).toEqual(legacy?.schema);
      expect(nativeFirst?.runtime).toBeDefined();
      expect(legacy?.runtime).toBeDefined();
      for (const sample of [{ enabled: true }, { enabled: "not-a-boolean" }]) {
        expect(withoutLoaderSpecificFields(nativeFirst?.runtime?.safeParse(sample))).toEqual(
          withoutLoaderSpecificFields(legacy?.runtime?.safeParse(sample)),
        );
      }
    },
  );

  it.skipIf(!nativeFirstSupported)(
    "transpiles only the entry when Node's type stripping rejects it, and still lets Node load the dependencies",
    () => {
      const fixture = writeSurfaceFixture(ENUM_ENTRY_SOURCE);

      const data = parseSurface(collectDemoSurface(fixture), { enabled: true });

      expect(data).toMatchObject({
        enabled: true,
        mode: "b",
        entryEvaluatedBy: "transpiler",
        depEvaluatedBy: "node",
      });
    },
  );

  it.skipIf(!nativeFirstSupported)(
    "collects the bundled Feishu surface identically with both loaders",
    () => {
      const pluginDir = path.resolve(bundledPluginRoot("feishu"));
      const manifestResult = loadPluginManifest(pluginDir, false);
      if (!manifestResult.ok) {
        throw new Error(`feishu manifest did not load: ${JSON.stringify(manifestResult)}`);
      }
      const collect = () =>
        collectBundledChannelConfigs({ pluginDir, manifest: manifestResult.manifest })?.feishu;

      const legacy = withEnv({ [LEGACY_LOADER_ENV]: "1" }, collect);
      const nativeFirst = collect();

      expect(JSON.stringify(nativeFirst?.schema ?? null).length).toBeGreaterThan(1000);
      expect(nativeFirst?.schema).toEqual(legacy?.schema);
      expect(nativeFirst?.uiHints).toEqual(legacy?.uiHints);
      for (const sample of FEISHU_PARSE_SAMPLES) {
        expect(nativeFirst?.runtime?.safeParse(sample)).toEqual(legacy?.runtime?.safeParse(sample));
      }
      // The surface is the real Feishu schema: its defaults and its webhook rule both apply.
      expect(nativeFirst?.runtime?.safeParse({})).toMatchObject({
        success: true,
        data: { domain: "feishu", connectionMode: "websocket", typingIndicator: true },
      });
      expect(nativeFirst?.runtime?.safeParse({ connectionMode: "webhook" })).toMatchObject({
        success: false,
      });
    },
    120_000,
  );

  describe("for a plugin that declares it has no channel config surface", () => {
    type DeclaredEmptyFixture = SurfaceFixture & {
      counterKey: string;
      evaluations: () => number | undefined;
    };

    // The public surface of such a plugin can be its whole runtime. This file stands in for it
    // and counts every evaluation of its module body.
    function writeDeclaredEmptyFixture(
      manifestFields: Record<string, unknown> = {},
    ): DeclaredEmptyFixture {
      fixtureIndex += 1;
      const pluginDir = makeTrackedTempDir("kaijibot-channel-config-no-surface-", trackedTempDirs);
      const counterKey = `${EVALUATION_COUNTER_PREFIX}${fixtureIndex}`;
      fs.writeFileSync(
        path.join(pluginDir, "package.json"),
        JSON.stringify({ name: "demo-channel-no-surface", type: "module" }),
        "utf-8",
      );
      fs.writeFileSync(path.join(pluginDir, "api.mjs"), writeDepModuleSource(counterKey));
      return {
        pluginDir,
        depModulePath: path.join(pluginDir, "api.mjs"),
        manifest: {
          id: "demo",
          channels: ["demo"],
          noChannelConfigSurface: true,
          ...manifestFields,
        } as unknown as PluginManifest,
        counterKey,
        evaluations: () =>
          (globalThis as Record<string, unknown>)[counterKey] as number | undefined,
      };
    }

    it("loads no surface module and still finds no schema", () => {
      const fixture = writeDeclaredEmptyFixture();

      expect(collectDemoSurface(fixture)).toBeUndefined();
      expect(fixture.evaluations()).toBeUndefined();
    });

    it("keeps the channel configs the manifest itself declares", () => {
      const schema = { type: "object", properties: { enabled: { type: "boolean" } } };
      const fixture = writeDeclaredEmptyFixture({ channelConfigs: { demo: { schema } } });

      expect(collectDemoSurface(fixture)?.schema).toEqual(schema);
      expect(fixture.evaluations()).toBeUndefined();
    });

    it("probes the public surfaces again when the legacy switch is set", () => {
      const fixture = writeDeclaredEmptyFixture();

      const collected = withEnv({ [SURFACE_DECLARATION_LEGACY_ENV]: "1" }, () =>
        collectBundledChannelConfigs({ pluginDir: fixture.pluginDir, manifest: fixture.manifest }),
      );

      // The probed surface exports no schema, which is why declaring its absence changes nothing.
      expect(collected).toBeUndefined();
      expect(fixture.evaluations()).toBe(1);
    });
  });
});

describe("bundled channel manifests that declare no config surface", () => {
  const DEDICATED_SURFACE_FILES = [
    ...["ts", "js", "mts", "mjs", "cts", "cjs"].map((extension) =>
      path.join("src", `config-schema.${extension}`),
    ),
    ...["channel-config-api", "runtime-api"].flatMap((basename) =>
      ["ts", "js", "mts", "mjs", "cts", "cjs"].map((extension) => `${basename}.${extension}`),
    ),
  ];

  it("belong to plugins that really have none", () => {
    const bundledPluginsDir = path.dirname(path.resolve(bundledPluginRoot("feishu")));
    const declaring: string[] = [];
    const offenders: string[] = [];
    const bundled = listBundledPluginMetadata({
      includeChannelConfigs: false,
      includeSyntheticChannelConfigs: false,
    });

    for (const entry of bundled) {
      const manifest = entry.manifest as PluginManifest & { noChannelConfigSurface?: boolean };
      if (!manifest.noChannelConfigSurface) {
        continue;
      }
      declaring.push(entry.manifest.id);
      const pluginDir = path.join(bundledPluginsDir, entry.dirName);
      for (const relativePath of DEDICATED_SURFACE_FILES) {
        if (fs.existsSync(path.join(pluginDir, relativePath))) {
          offenders.push(`${entry.dirName}/${relativePath}`);
        }
      }
      // A schema may also ride on the public barrel; an export would be named for it.
      const barrelPath = path.join(pluginDir, "api.ts");
      if (
        fs.existsSync(barrelPath) &&
        /\w*ConfigSchema\b/u.test(fs.readFileSync(barrelPath, "utf8"))
      ) {
        offenders.push(`${entry.dirName}/api.ts exports a config schema`);
      }
    }

    expect(offenders).toEqual([]);
    // Not vacuous: WeChat's channel config is validated by core and has no surface of its own.
    expect(declaring).toContain("wechat");
  });
});
