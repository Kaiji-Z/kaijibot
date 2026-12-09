import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadPluginManifest, type PluginManifest } from "./manifest.js";
import { cleanupTrackedTempDirs, makeTrackedTempDir } from "./test-helpers/fs-fixtures.js";

const trackedTempDirs: string[] = [];

const BASE_MANIFEST = {
  id: "demo-channel",
  channels: ["demo"],
  configSchema: { type: "object", additionalProperties: false, properties: {} },
};

function loadManifestWith(field: Record<string, unknown> = {}): PluginManifest {
  const pluginDir = makeTrackedTempDir("kaijibot-manifest-no-surface-", trackedTempDirs);
  fs.writeFileSync(
    path.join(pluginDir, "kaijibot.plugin.json"),
    `${JSON.stringify({ ...BASE_MANIFEST, ...field }, null, 2)}\n`,
    "utf-8",
  );
  const result = loadPluginManifest(pluginDir, false);
  if (!result.ok) {
    throw new Error(`manifest did not load: ${JSON.stringify(result)}`);
  }
  return result.manifest;
}

afterAll(() => {
  cleanupTrackedTempDirs(trackedTempDirs);
});

describe("PluginManifest noChannelConfigSurface", () => {
  it("is read when the manifest says exactly true", () => {
    const manifest = loadManifestWith({ noChannelConfigSurface: true });

    expect(manifest).toMatchObject({
      noChannelConfigSurface: true,
      id: "demo-channel",
      channels: ["demo"],
    });
  });

  it("is left out for every other value, and when the manifest is silent", () => {
    for (const value of [false, "true", 1, null, {}]) {
      const label = JSON.stringify(value);

      expect(loadManifestWith({ noChannelConfigSurface: value }), label).not.toHaveProperty(
        "noChannelConfigSurface",
      );
    }

    const silent = loadManifestWith();

    expect(silent).not.toHaveProperty("noChannelConfigSurface");
    expect(silent).toMatchObject(BASE_MANIFEST);
  });
});
