import { describe, expect, it } from "vitest";
import type { KaijiBotConfig } from "../config/types.js";
import { resolveSoulPreset } from "./bootstrap-files.js";

describe("resolveSoulPreset", () => {
  it("returns per-agent soul preset when agent has one in list", () => {
    const config = {
      agents: {
        list: [{ id: "main", soul: { preset: "intj" } }],
      },
    } as unknown as KaijiBotConfig;

    const result = resolveSoulPreset(config, "main");
    expect(result).toBe("intj");
  });

  // Soul preset inheritance was removed on purpose (3a7c3113 "per-agent only,
  // no defaults/root fallback") — defaults/root values must be ignored.
  it("ignores agents.defaults.soul when agent has no own preset", () => {
    const config = {
      agents: {
        defaults: { soul: { preset: "entp" } },
        list: [{ id: "main" }],
      },
    } as unknown as KaijiBotConfig;

    const result = resolveSoulPreset(config, "main");
    expect(result).toBeUndefined();
  });

  it("ignores global soul.preset when no per-agent preset is set", () => {
    const config = {
      soul: { preset: "infj" },
    } as unknown as KaijiBotConfig;

    const result = resolveSoulPreset(config, "main");
    expect(result).toBeUndefined();
  });

  it("per-agent preset wins even when defaults and global soul are present", () => {
    const config = {
      soul: { preset: "infj" },
      agents: {
        defaults: { soul: { preset: "entp" } },
        list: [{ id: "main", soul: { preset: "intj" } }],
      },
    } as unknown as KaijiBotConfig;

    const result = resolveSoulPreset(config, "main");
    expect(result).toBe("intj");
  });

  it("ignores both agents.defaults.soul and global soul.preset for an unlisted agent", () => {
    const config = {
      soul: { preset: "infj" },
      agents: {
        defaults: { soul: { preset: "entp" } },
      },
    } as unknown as KaijiBotConfig;

    const result = resolveSoulPreset(config, "main");
    expect(result).toBeUndefined();
  });

  it("returns undefined when no soul preset anywhere", () => {
    const config = {} as KaijiBotConfig;

    const result = resolveSoulPreset(config, "main");
    expect(result).toBeUndefined();
  });

  it("returns undefined when config is undefined", () => {
    const result = resolveSoulPreset(undefined, "main");
    expect(result).toBeUndefined();
  });

  it("resolves agentId from sessionKey when agentId is not provided", () => {
    const config = {
      agents: {
        list: [{ id: "main", soul: { preset: "intj" } }],
      },
    } as unknown as KaijiBotConfig;

    // sessionKey format: feishu:ou_xxx:main  or similar
    const result = resolveSoulPreset(config, undefined, "feishu:ou_test:main");
    expect(result).toBe("intj");
  });

  it("ignores global soul.preset when agentId is not in the list", () => {
    const config = {
      soul: { preset: "infj" },
      agents: {
        list: [{ id: "other" }],
      },
    } as unknown as KaijiBotConfig;

    const result = resolveSoulPreset(config, "main");
    expect(result).toBeUndefined();
  });
});
