import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import {
  declaredEffortsToPiLevels,
  resolveThinkingCapability,
  resolveRequestThinking,
  tierForPiLevel,
  wireEffortForLevel,
} from "./capability.js";
import {
  isThinkingLevelRejectionMessage,
  maybeCapabilityThinkingFallback,
  pickCapabilityDowngrade,
  recordThinkingRejection,
} from "./downgrade.js";
import { ThinkingEvidenceStore } from "./evidence.js";
import {
  escalateTier,
  snapPiLevel,
  deriveSupportedLevels,
  deriveCanTurnOff,
  PI_LEVEL_ORDER,
} from "./tiers.js";

function makeModel(overrides: Partial<Model<Api>> = {}): Model<Api> {
  return {
    id: "glm-5.3-flash",
    name: "GLM-5.3 Flash",
    api: "openai-completions",
    provider: "zai",
    baseUrl: "https://api.z.ai/api/coding/paas/v4",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1048576,
    maxTokens: 131072,
    thinkingLevelMap: { off: "low", minimal: "low", low: "low", medium: "high", xhigh: "max" },
    ...overrides,
  } as Model<Api>;
}

describe("thinking-levels tiers", () => {
  it("snaps to the nearest supported level, ties toward the cheaper level", () => {
    expect(snapPiLevel("medium", ["low", "high", "max"])).toBe("low");
    expect(snapPiLevel("xhigh", ["low", "high"])).toBe("high");
    expect(snapPiLevel("minimal", ["low", "medium"])).toBe("low");
    expect(snapPiLevel("off", ["low"])).toBe("low");
    expect(snapPiLevel("medium", [])).toBeUndefined();
    expect(snapPiLevel("high", ["high"])).toBe("high");
  });

  it("derives the supported ladder from the map (null hides, absent passes, string names effort)", () => {
    const ladder = deriveSupportedLevels({
      off: "low",
      minimal: "low",
      low: "low",
      medium: "high",
      xhigh: "max",
    });
    expect(ladder).toEqual(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
    expect(
      deriveSupportedLevels({
        low: null,
        high: null,
        max: null,
        minimal: null,
        xhigh: null,
        off: null,
        medium: null,
      }),
    ).toEqual([]);
    expect(deriveSupportedLevels(undefined)).toEqual([...PI_LEVEL_ORDER]);
    expect(deriveSupportedLevels({ medium: "high" }, ["medium"])).toEqual([
      "off",
      "minimal",
      "low",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("derives can-turn-off from the off entry (string off = forced thinking)", () => {
    expect(deriveCanTurnOff({ off: "low" })).toBe(false);
    expect(deriveCanTurnOff({ off: null })).toBe(true);
    expect(deriveCanTurnOff(undefined)).toBe(true);
  });

  it("escalates canonical tiers only upward and caps at high", () => {
    expect(escalateTier("low")).toBe("medium");
    expect(escalateTier("medium")).toBe("high");
    expect(escalateTier("high")).toBe("high");
  });
});

describe("thinking-levels capability", () => {
  it("resolves the GLM-5.3-flash ladder from the declared map with forced thinking", () => {
    const capability = resolveThinkingCapability({
      provider: "zai",
      modelId: "glm-5.3-flash",
      model: makeModel(),
    });
    expect(capability.canTurnOff).toBe(false);
    expect(capability.canThink).toBe(true);
    expect(capability.source).toBe("catalog");
    expect(capability.supportedLevels).toContain("medium");
    expect(capability.tierMap).toEqual({ low: "low", medium: "high", high: "max" });
  });

  it("marks a model that cannot reason: there is nothing to route", () => {
    const capability = resolveThinkingCapability({
      provider: "openai",
      modelId: "gpt-4o-mini",
      model: makeModel({
        id: "gpt-4o-mini",
        provider: "openai",
        reasoning: false,
        thinkingLevelMap: undefined,
      }),
    });
    expect(capability.canThink).toBe(false);
  });

  it("takes the reasoning flag from a catalog entry when the model is not in the pi catalog", () => {
    const declaredFalse = resolveThinkingCapability({
      provider: "customprov",
      modelId: "local-7b",
      reasoning: false,
    });
    expect(declaredFalse.source).toBe("fallback");
    expect(declaredFalse.canThink).toBe(false);
    expect(
      resolveThinkingCapability({ provider: "customprov", modelId: "local-7b", reasoning: true })
        .canThink,
    ).toBe(true);
  });

  it("falls back to today's behavior for unknown models (everything passes through, off allowed)", () => {
    const capability = resolveThinkingCapability({
      provider: "unknown-provider",
      modelId: "mystery-model",
    });
    expect(capability.source).toBe("fallback");
    expect(capability.canTurnOff).toBe(true);
    // An unknown model is not assumed to be unable to reason.
    expect(capability.canThink).toBe(true);
    expect(capability.supportedLevels).toEqual(["off", "minimal", "low", "medium", "high"]);
    expect(capability.tierMap).toBeUndefined();
  });

  it("hides rejected levels from the ladder (runtime evidence outranks the catalog)", () => {
    const dir = mkdtempSync(join(tmpdir(), "thinking-evidence-"));
    try {
      const store = new ThinkingEvidenceStore({ filePath: join(dir, "evidence.json") });
      void store.recordRejection("zai", "glm-5.3-flash", "medium", {
        httpStatus: 400,
        providerCode: "1210",
      });
      const capability = resolveThinkingCapability({
        provider: "zai",
        modelId: "glm-5.3-flash",
        model: makeModel(),
        evidence: store,
      });
      expect(capability.source).toBe("runtime-evidence");
      expect(capability.supportedLevels).not.toContain("medium");
      expect(capability.rejectedLevels).toEqual(["medium"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("maps canonical tiers: auto mode consults the declared tier map, explicit mode does not", () => {
    const capability = resolveThinkingCapability({
      provider: "zai",
      modelId: "glm-5.3-flash",
      model: makeModel(),
    });
    expect(resolveRequestThinking(capability, "high", { mode: "auto" })).toMatchObject({
      level: "max",
    });
    expect(resolveRequestThinking(capability, "medium", { mode: "auto" })).toMatchObject({
      level: "high",
    });
    expect(resolveRequestThinking(capability, "low", { mode: "auto" })).toMatchObject({
      level: "low",
    });
    // Explicit mode: same names the loop passes today — high stays high.
    expect(resolveRequestThinking(capability, "high", { mode: "explicit" })).toMatchObject({
      level: "high",
    });
    expect(resolveRequestThinking(capability, "medium", { mode: "explicit" })).toMatchObject({
      level: "medium",
    });
    expect(resolveRequestThinking(capability, "low", { mode: "explicit" })).toMatchObject({
      level: "low",
    });
  });

  it("resolves adaptive to the default level, never off, on models without native adaptive", () => {
    const capability = resolveThinkingCapability({
      provider: "zai",
      modelId: "glm-5.3-flash",
      model: makeModel(),
    });
    const result = resolveRequestThinking(capability, "adaptive");
    expect(result).toMatchObject({ level: "low", snapped: false });
    expect((result as { level: string }).level).not.toBe("off");
  });

  it("resolves off to off only when the model can turn thinking off; otherwise the default effort", () => {
    const forced = resolveThinkingCapability({
      provider: "zai",
      modelId: "glm-5.3-flash",
      model: makeModel(),
    });
    expect(resolveRequestThinking(forced, "off")).toMatchObject({ level: "low" });
    const switchable = resolveThinkingCapability({
      provider: "zai",
      modelId: "glm-5.2",
      model: makeModel({
        id: "glm-5.2",
        thinkingLevelMap: { off: null, low: "low", medium: "high", xhigh: "max" },
      }),
    });
    expect(resolveRequestThinking(switchable, "off")).toEqual({ level: "off" });
  });

  it("snaps unexpressable tiers onto the supported ladder with the model default as floor", () => {
    const narrow = resolveThinkingCapability({
      provider: "test",
      modelId: "narrow",
      model: makeModel({
        id: "narrow",
        provider: "test",
        thinkingLevelMap: {
          off: null,
          minimal: null,
          medium: null,
          xhigh: null,
          max: null,
          low: "low",
          high: "high",
        },
      }),
    });
    // Equal distance snaps toward the cheaper level (frozen rule, §5): on a
    // {low, high} ladder, medium sits exactly between and lands on low.
    expect(resolveRequestThinking(narrow, "medium")).toMatchObject({ level: "low", snapped: true });
    expect(resolveRequestThinking(narrow, "xhigh")).toMatchObject({ level: "high", snapped: true });
  });

  it("maps a pi level to the wire effort (string entry, absent = pass-through, null = unsupported)", () => {
    const model = makeModel();
    expect(wireEffortForLevel(model, "medium")).toBe("high");
    expect(wireEffortForLevel(model, "high")).toBe("high");
    expect(wireEffortForLevel(model, "max")).toBe("max");
    expect(
      wireEffortForLevel(makeModel({ thinkingLevelMap: { high: null } }), "high"),
    ).toBeUndefined();
  });

  it("reads the canonical tier back off a pi level through the declared tier map", () => {
    const capability = resolveThinkingCapability({
      provider: "zai",
      modelId: "glm-5.3-flash",
      model: makeModel(),
    });
    expect(capability.tierMap).toEqual({ low: "low", medium: "high", high: "max" });
    expect(tierForPiLevel(capability, "low")).toBe("low");
    expect(tierForPiLevel(capability, "high")).toBe("medium"); // not the top tier
    expect(tierForPiLevel(capability, "max")).toBe("high");
    // A level the map does not name takes the coarse reading.
    expect(tierForPiLevel(capability, "xhigh")).toBe("high");
    expect(tierForPiLevel(capability, "medium")).toBe("medium");
  });

  it("reads the tier off the level name on a model without a tier map", () => {
    const capability = resolveThinkingCapability({ provider: "demo", modelId: "demo-1" });
    expect(capability.tierMap).toBeUndefined();
    expect(tierForPiLevel(capability, "minimal")).toBe("low");
    expect(tierForPiLevel(capability, "medium")).toBe("medium");
    expect(tierForPiLevel(capability, "xhigh")).toBe("high");
  });

  it("gives thinking off and unknown levels no tier", () => {
    expect(tierForPiLevel({}, "off")).toBeUndefined();
    expect(tierForPiLevel({}, "adaptive")).toBeUndefined();
  });
});

describe("thinking-levels downgrade", () => {
  const capability = resolveThinkingCapability({
    provider: "zai",
    modelId: "glm-5.3-flash",
    model: makeModel(),
  });

  it("detects thinking-parameter rejection messages", () => {
    expect(isThinkingLevelRejectionMessage("reasoning is mandatory for this model")).toBe(true);
    expect(isThinkingLevelRejectionMessage('Reasoning effort "medium" is not supported')).toBe(
      true,
    );
    expect(isThinkingLevelRejectionMessage("rate limit exceeded")).toBe(false);
    expect(isThinkingLevelRejectionMessage(undefined)).toBe(false);
  });

  it("downgrades a refused level to the nearest strictly-lower supported level", () => {
    const decision = pickCapabilityDowngrade({
      capability,
      attempted: new Set(["medium"]),
      errorMessage: "Reasoning effort medium is not supported",
    });
    expect(decision).toMatchObject({ level: "low", from: "medium", reason: "capability-ladder" });
  });

  it("honors a declared supported-values list from the error before ladder snapping", () => {
    const decision = pickCapabilityDowngrade({
      capability,
      attempted: new Set(["high"]),
      errorMessage: "supported values are: ['low', 'high', 'max']",
    });
    expect(decision).toMatchObject({ level: "low", reason: "declared-supported-values" });
  });

  it("falls back to thinking-off only when the model allows it and off was not tried", () => {
    const decision = pickCapabilityDowngrade({
      capability,
      attempted: new Set(["medium", "low"]),
      errorMessage: "Reasoning effort low is not supported",
    });
    // Forced-thinking family: off is unavailable, so the only strictly-lower
    // level left below "low" is "minimal".
    expect(decision).toMatchObject({ level: "minimal" });
    const switchable = resolveThinkingCapability({
      provider: "test",
      modelId: "plain",
      model: makeModel({ id: "plain", provider: "test", thinkingLevelMap: { off: null } }),
    });
    const offDecision = pickCapabilityDowngrade({
      capability: switchable,
      attempted: new Set(["medium", "low", "minimal"]),
      errorMessage: "not supported",
    });
    expect(offDecision).toMatchObject({ level: "off", reason: "thinking-off-fallback" });
  });

  it("gives up (undefined) when nothing lower is available", () => {
    const decision = pickCapabilityDowngrade({
      capability,
      attempted: new Set(["medium", "low", "minimal"]),
      errorMessage: "Reasoning effort minimal is not supported",
    });
    expect(decision).toBeUndefined();
  });

  it("never downgrades without rejection evidence (the retry sites also run on success)", async () => {
    // The runner's post-attempt sites execute after SUCCESSFUL attempts too
    // (no assistant error message). There the legacy picker returned undefined
    // and the run must not be rerun — a downgrade here would double-execute
    // every flag-on turn (observed in the think-b-auto eval arm, 2026-12-11).
    const noMessage = await maybeCapabilityThinkingFallback({
      capability,
      provider: "zai",
      modelId: "glm-5.3-flash",
      message: undefined,
      attempted: new Set(["low"]),
    });
    expect(noMessage).toBeUndefined();
    const nonThinkingError = await maybeCapabilityThinkingFallback({
      capability,
      provider: "zai",
      modelId: "glm-5.3-flash",
      message: "rate limit exceeded",
      attempted: new Set(["low"]),
    });
    expect(nonThinkingError).toBeUndefined();
    const realRejection = await maybeCapabilityThinkingFallback({
      capability,
      provider: "zai",
      modelId: "glm-5.3-flash",
      message: "Reasoning effort low is not supported",
      attempted: new Set(["low"]),
    });
    expect(realRejection).toBeDefined();
  });

  it("records rejections with TTL and hides the level until it expires", async () => {
    const dir = mkdtempSync(join(tmpdir(), "thinking-evidence-"));
    try {
      const filePath = join(dir, "evidence.json");
      let now = 1_000_000;
      const store = new ThinkingEvidenceStore({ filePath, ttlMs: 1000, now: () => now });
      const recorded = await recordThinkingRejection(store, {
        provider: "zai",
        modelId: "glm-5.3-flash",
        level: "medium",
        errorMessage: "HTTP 400 code 1210: reasoning effort medium is not supported",
        httpStatus: 400,
      });
      expect(recorded).toBe(true);
      expect(store.activeRejections("zai", "glm-5.3-flash")).toHaveLength(1);

      // Re-recording refreshes the TTL; a non-matching message records nothing.
      now += 500;
      await recordThinkingRejection(store, {
        provider: "zai",
        modelId: "glm-5.3-flash",
        level: "medium",
        errorMessage: "unrelated network blip",
      });
      expect(store.activeRejections("zai", "glm-5.3-flash")).toHaveLength(1);

      // TTL expiry releases the level.
      now += 2000;
      expect(store.activeRejections("zai", "glm-5.3-flash")).toHaveLength(0);

      // Persisted across store instances.
      const reloaded = new ThinkingEvidenceStore({
        filePath,
        ttlMs: 100_000,
        now: () => 1_000_000,
      });
      expect(reloaded.activeRejections("zai", "glm-5.3-flash")).toHaveLength(1);
      const persisted = JSON.parse(readFileSync(filePath, "utf8")) as {
        entries: Record<string, unknown>;
      };
      expect(Object.keys(persisted.entries)).toContain("zai::glm-5.3-flash");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("thinking-levels capability (host declaration)", () => {
  it("derives the ladder, default and source from an OpenRouter declaration", () => {
    const capability = resolveThinkingCapability({
      provider: "openrouter",
      // Not in the pi-ai catalog: the declaration is the only source.
      modelId: "acme/declared-only",
      sourceDeclaration: { supportedEfforts: ["xhigh", "high", "none"], defaultEffort: "high" },
    });
    // Ladder-ascending; "none" is a disable, not a ladder level.
    expect(capability.supportedLevels).toEqual(["high", "xhigh"]);
    expect(capability.canTurnOff).toBe(true);
    expect(capability.defaultLevel).toBe("high");
    expect(capability.source).toBe("declaration");
  });

  it("marks a mandatory declaration unable to turn thinking off", () => {
    const capability = resolveThinkingCapability({
      provider: "openrouter",
      modelId: "acme/mandatory-only",
      sourceDeclaration: {
        supportedEfforts: ["high", "medium", "low", "minimal"],
        mandatory: true,
      },
    });
    expect(capability.canTurnOff).toBe(false);
    expect(capability.supportedLevels).toEqual(["minimal", "low", "medium", "high"]);
    expect(capability.defaultLevel).toBe("medium");
  });

  it("never overrides a catalog thinkingLevelMap with the declaration", () => {
    const capability = resolveThinkingCapability({
      provider: "openrouter",
      modelId: "acme/mapped",
      model: {
        // Null entries hide levels; absent keys would keep them.
        thinkingLevelMap: {
          off: null,
          minimal: null,
          low: "low",
          medium: null,
          high: "high",
          xhigh: null,
          max: null,
        },
        reasoning: true,
      } as never,
      sourceDeclaration: { supportedEfforts: ["high"], mandatory: true, defaultEffort: "high" },
    });
    expect(capability.source).toBe("catalog");
    expect(capability.canTurnOff).toBe(true);
    expect(capability.supportedLevels).toEqual(["low", "high"]);
  });

  it("keeps the gateway-accepts-any form from narrowing the ladder", () => {
    const capability = resolveThinkingCapability({
      provider: "openrouter",
      modelId: "acme/any-effort",
      sourceDeclaration: { supportedEfforts: null },
    });
    expect(capability.source).toBe("declaration");
    expect(capability.supportedLevels).toEqual(["off", "minimal", "low", "medium", "high"]);
  });

  it("maps declared wire efforts onto the pi ladder", () => {
    expect(
      declaredEffortsToPiLevels(["max", "xhigh", "high", "medium", "low", "minimal", "none"]),
    ).toEqual(["minimal", "low", "medium", "high", "xhigh", "max"]);
  });
});

describe("thinking-levels capability (wire dialect)", () => {
  it("attaches the documented dialect to the capability", () => {
    const zai = resolveThinkingCapability({ provider: "zai", modelId: "glm-5.3-flash" });
    expect(zai.unsupportedBehaviour).toBe("reject");

    const deepseek = resolveThinkingCapability({
      provider: "deepseek",
      modelId: "deepseek-flash",
    });
    expect(deepseek.unsupportedBehaviour).toBe("map");
    expect(deepseek.remap).toMatchObject({ medium: "high", xhigh: "high" });

    const qwen = resolveThinkingCapability({ provider: "qwen", modelId: "qwen4-max" });
    expect(qwen.unsupportedBehaviour).toBe("map");
    expect(qwen.remap).toMatchObject({ max: "xhigh" });

    const unknown = resolveThinkingCapability({ provider: "openai", modelId: "gpt-5.2" });
    expect(unknown.unsupportedBehaviour).toBeUndefined();
  });

  it("records where the default level came from", () => {
    const declared = resolveThinkingCapability({
      provider: "openrouter",
      modelId: "acme/declared-only",
      sourceDeclaration: { supportedEfforts: ["xhigh", "high", "none"], defaultEffort: "high" },
    });
    expect(declared.defaultLevelSource).toBe("declaration");

    const offNamed = resolveThinkingCapability({
      provider: "acme",
      modelId: "acme/alwaysthinks",
      model: { thinkingLevelMap: { off: "low", low: "low" }, reasoning: true } as never,
    });
    expect(offNamed.defaultLevelSource).toBe("catalog-off");
  });

  it("lets a declaration override the builtin dialect", () => {
    const capability = resolveThinkingCapability({
      provider: "deepseek",
      modelId: "deepseek-flash",
      sourceDeclaration: { unsupportedBehaviour: "reject" },
    });
    expect(capability.unsupportedBehaviour).toBe("reject");
    expect(capability.remap).toMatchObject({ medium: "high" });
  });
});
