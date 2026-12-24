import { describe, expect, it } from "vitest";
import { readConfigFileSnapshot, validateConfigObject } from "./config.js";
import { withTempHome, writeKaijiBotConfig } from "./test-helpers.js";

describe("legacy provider-shaped config snapshots", () => {
  it("accepts a string map of voice aliases and migrates it into talk.providers", async () => {
    await withTempHome(async (home) => {
      await writeKaijiBotConfig(home, {
        talk: {
          voiceAliases: {
            Clawd: "VoiceAlias1234567890",
            Roger: "CwhRBWXzGAHq8TQ4Fs17",
          },
        },
      });

      const snap = await readConfigFileSnapshot();

      expect(snap.valid).toBe(true);
      // The legacyIssue with path "talk" was previously raised by the upstream
      // elevenlabs plugin's legacyConfigRules; KaijiBot does not bundle that
      // plugin, so only the migration behavior is guarded here.
      expect(snap.legacyIssues.some((issue) => issue.path === "talk")).toBe(false);
      expect(snap.sourceConfig.talk?.providers?.elevenlabs?.voiceAliases).toEqual({
        Clawd: "VoiceAlias1234567890",
        Roger: "CwhRBWXzGAHq8TQ4Fs17",
      });
    });
  });

  it("rejects legacy provider-shaped talk sections in plain validation (must migrate to talk.providers)", () => {
    const res = validateConfigObject({
      talk: {
        voiceAliases: {
          Clawd: "VoiceAlias1234567890",
        },
      },
    });
    expect(res.ok).toBe(false);
  });
});
