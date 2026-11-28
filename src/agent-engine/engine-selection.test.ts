import { describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.js";
import { withTempHomeConfig } from "../config/test-helpers.js";
import { resolveLoopEngine } from "./engine-selection.js";

describe("loop engine selection (agents.defaults.nativeLoop)", () => {
  it("keeps pi unless the flag is explicitly true", () => {
    expect(resolveLoopEngine(undefined)).toBe("pi");
    expect(resolveLoopEngine({})).toBe("pi");
    expect(resolveLoopEngine({ agents: {} })).toBe("pi");
    expect(resolveLoopEngine({ agents: { defaults: {} } })).toBe("pi");
    expect(resolveLoopEngine({ agents: { defaults: { nativeLoop: false } } })).toBe("pi");
    expect(resolveLoopEngine({ agents: { defaults: { nativeLoop: true } } })).toBe("native");
  });

  it("reads the flag through the real config-loading path", async () => {
    await withTempHomeConfig({ agents: { defaults: { nativeLoop: true } } }, async () => {
      const cfg = loadConfig();

      expect(cfg.agents?.defaults?.nativeLoop).toBe(true);
      expect(resolveLoopEngine(cfg)).toBe("native");
    });
  });

  it("leaves the flag unset by default", async () => {
    await withTempHomeConfig({ agents: { defaults: { thinkingDefault: "high" } } }, async () => {
      const cfg = loadConfig();

      expect(cfg.agents?.defaults?.nativeLoop).toBeUndefined();
      expect(resolveLoopEngine(cfg)).toBe("pi");
    });
  });
});
