import fs from "node:fs";
import { describe, expect, it } from "vitest";
import channelEntry from "./channel-entry.js";
import entry from "./index.js";
import { feishuPlugin } from "./src/channel.js";

describe("feishu channel entry", () => {
  // A config read settles the channel by what its entries state and leaves the plugin unloaded,
  // so what they state has to be what the plugin reports.
  it("states on each channel entry that its plugin has no doctor", () => {
    expect(feishuPlugin.doctor).toBeUndefined();
    expect(entry.doctor).toBeNull();
    expect(channelEntry.doctor).toBeNull();
  });

  // A config read merges the setup plugin into the channel's, so the statement has to hold for
  // that plugin too. Its reference is read from the sources: loading it here would mean
  // transpiling the whole plugin. The build smoke loads both plugins for real.
  it("points its setup entry at the plugin the channel entry states a doctor for", () => {
    const pluginReference = (file: string) =>
      fs.readFileSync(new URL(file, import.meta.url), "utf8").match(/plugin:\s*\{[^}]*\}/u)?.[0];

    expect(pluginReference("./setup-entry.ts")).toContain('specifier: "./api.js"');
    expect(pluginReference("./setup-entry.ts")).toBe(pluginReference("./channel-entry.ts"));
  });
});
