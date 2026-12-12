import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import type { ThinkLevel } from "../../auto-reply/thinking.shared.js";
import {
  isUserTurnForAutoThinking,
  resolveAutoThinkLevelForTurn,
  resolveRunnerEntryThinkLevel,
} from "./auto.js";

describe("resolveAutoThinkLevelForTurn", () => {
  it("flag off falls back to the legacy adaptive semantic without routing", () => {
    const r = resolveAutoThinkLevelForTurn({
      autoEnabled: false,
      text: "帮我把这个系统做整体架构重构，先给方案",
      provider: "zai",
      modelId: "glm-5.3-flash",
    });
    expect(r.level).toBe("adaptive");
    expect(r.decision).toBeUndefined();
  });

  it("flag on routes a simple turn to the low tier level", () => {
    const r = resolveAutoThinkLevelForTurn({
      autoEnabled: true,
      text: "今天天气不错，帮我记一下明天下午三点开会",
      provider: "zai",
      modelId: "glm-5.3-flash",
    });
    expect(r.decision?.tier).toBe("low");
    expect(r.level).toBe("low");
    expect(r.decision?.source).toBe("catalog");
    expect(r.decision?.reason.length).toBeGreaterThan(0);
    expect(Array.isArray(r.decision?.signals)).toBe(true);
  });

  it("flag on maps the medium tier through the declared tierMap (GLM-5.3 medium → high)", () => {
    const r = resolveAutoThinkLevelForTurn({
      autoEnabled: true,
      text: "为什么这个服务跑得快，负载一高就很慢？帮我分析下性能",
      provider: "zai",
      modelId: "glm-5.3",
    });
    expect(r.decision?.tier).toBe("medium");
    expect(r.decision?.tierMapped).toBe(true);
    expect(r.level).toBe("high");
  });

  it("the high tier lands on max and is spelled xhigh for the user level", () => {
    const r = resolveAutoThinkLevelForTurn({
      autoEnabled: true,
      text: "帮我把这个 8 万行的服务做整体架构重构，先给方案",
      provider: "zai",
      modelId: "glm-5.3-flash",
    });
    expect(r.decision?.tier).toBe("high");
    expect(r.decision?.piLevel).toBe("max");
    expect(r.level).toBe("xhigh");
  });

  it("an unknown model falls back to the tier as-is (conservative pass-through)", () => {
    const r = resolveAutoThinkLevelForTurn({
      autoEnabled: true,
      text: "为什么这个服务跑得快，负载一高就很慢",
      provider: "unknownprov",
      modelId: "mystery-1",
    });
    expect(r.decision?.tier).toBe("medium");
    expect(r.decision?.source).toBe("fallback");
    expect(r.decision?.tierMapped).toBe(false);
    expect(r.level).toBe("medium");
  });

  it("a model that cannot reason stays at off on every tier", () => {
    // "auto" is the default for everyone, so it must never hand a thinking
    // level to a model that does not reason: that model keeps the "off" it
    // always ran at, whatever the tier.
    const nonReasoning = {
      id: "gpt-4o-mini",
      name: "GPT-4o mini",
      api: "openai-completions",
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 16384,
    } as Model<Api>;
    for (const text of ["在吗", "帮我把这个 8 万行的服务做整体架构重构，先给方案"]) {
      const r = resolveAutoThinkLevelForTurn({
        autoEnabled: true,
        text,
        provider: "openai",
        modelId: "gpt-4o-mini",
        model: nonReasoning,
      });
      expect(r.level).toBe("off");
      expect(r.decision?.level).toBe("off");
    }
  });

  it("a catalog entry that says the model cannot reason keeps it at off", () => {
    // The reply chain and the CLI hold a gateway catalog entry, not the pi
    // Model; the declared flag must reach the same guard.
    const r = resolveAutoThinkLevelForTurn({
      autoEnabled: true,
      text: "帮我把这个 8 万行的服务做整体架构重构，先给方案",
      provider: "customprov",
      modelId: "local-7b",
      modelReasoning: false,
    });
    expect(r.level).toBe("off");
    expect(r.decision?.tier).toBe("high");
    expect(r.decision?.level).toBe("off");
  });

  it("a bare continuation without context takes medium (frozen rule)", () => {
    const r = resolveAutoThinkLevelForTurn({
      autoEnabled: true,
      text: "继续",
      provider: "zai",
      modelId: "glm-5.3-flash",
    });
    expect(r.decision?.tier).toBe("medium");
    expect(r.level).toBe("high");
  });

  it("a continuation stem inherits the previous turn's tier", () => {
    const r = resolveAutoThinkLevelForTurn({
      autoEnabled: true,
      text: "继续，把第二步展开",
      provider: "zai",
      modelId: "glm-5.3-flash",
      prevTurnTier: "low",
    });
    expect(r.decision?.tier).toBe("low");
    expect(r.level).toBe("low");
  });

  it("a non-user turn never routes, even with the flag on", () => {
    const r = resolveAutoThinkLevelForTurn({
      autoEnabled: true,
      userTurn: false,
      text: "帮我把这个系统做整体架构重构，先给方案",
      provider: "zai",
      modelId: "glm-5.3-flash",
    });
    expect(r.level).toBe("adaptive");
    expect(r.decision).toBeUndefined();
  });

  it("a non-user turn keeps its pre-auto level instead of being raised", () => {
    // "auto" is the user-turn default; a heartbeat / proactive / system turn
    // must still run at the level it ran at before (here: the model's low).
    for (const autoEnabled of [true, false]) {
      const r = resolveAutoThinkLevelForTurn({
        autoEnabled,
        userTurn: false,
        nonUserLevel: "low",
        text: "帮我把这个系统做整体架构重构，先给方案",
        provider: "zai",
        modelId: "glm-5.3-flash",
      });
      expect(r.level).toBe("low");
      expect(r.decision).toBeUndefined();
    }
  });

  it("a user turn is never answered with the non-user level", () => {
    const r = resolveAutoThinkLevelForTurn({
      autoEnabled: true,
      userTurn: true,
      nonUserLevel: "high",
      text: "在吗",
      provider: "zai",
      modelId: "glm-5.3-flash",
    });
    expect(r.decision?.tier).toBe("low");
    expect(r.level).toBe("low");
  });
});

describe("isUserTurnForAutoThinking", () => {
  it("direct channel turns are user turns (provenance undefined)", () => {
    expect(isUserTurnForAutoThinking({})).toBe(true);
    expect(isUserTurnForAutoThinking({ isHeartbeat: false, provenanceKind: "external_user" })).toBe(
      true,
    );
  });

  it("heartbeats are never user turns — heartbeat beats flag-on", () => {
    expect(isUserTurnForAutoThinking({ isHeartbeat: true })).toBe(false);
    expect(isUserTurnForAutoThinking({ isHeartbeat: true, provenanceKind: "external_user" })).toBe(
      false,
    );
  });

  it("internal-system and inter-session provenance are never user turns", () => {
    expect(isUserTurnForAutoThinking({ provenanceKind: "internal_system" })).toBe(false);
    expect(isUserTurnForAutoThinking({ provenanceKind: "inter_session" })).toBe(false);
  });
});

describe("resolveRunnerEntryThinkLevel", () => {
  it("coerces a leftover auto to the legacy adaptive at the runner boundary", () => {
    expect(resolveRunnerEntryThinkLevel("auto")).toBe("adaptive");
  });

  it("keeps every other level untouched", () => {
    const levels: ThinkLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "adaptive"];
    for (const level of levels) {
      expect(resolveRunnerEntryThinkLevel(level)).toBe(level);
    }
  });
});
