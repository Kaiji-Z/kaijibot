import { describe, expect, it } from "vitest";
import type { KaijiBotConfig } from "../config/config.js";
import { resolveEffectiveContextBudget, resolveLoopSwitches } from "./loop-switches.js";

describe("resolveLoopSwitches", () => {
  it("enables validated switches by default and keeps opt-in switches off", () => {
    const defaults = {
      stableSystemPrompt: true,
      contextBudgetTokens: undefined,
      contextBudgetDisabled: false,
      checkpointTool: true,
      stepBudget: undefined,
      visibleToolErrors: true,
      untrustedMarking: true,
      webFetchExtract: true,
      webSearchCompact: false,
      heavyTurnHints: true,
      routineStepsLowEffort: false,
      summaryTruncationGuard: true,
    };
    expect(resolveLoopSwitches(undefined)).toEqual(defaults);
    expect(resolveLoopSwitches({} as KaijiBotConfig)).toEqual(defaults);
    expect(resolveLoopSwitches({ agents: { defaults: {} } } as KaijiBotConfig)).toEqual(defaults);
  });

  it("allows explicitly turning switches off", () => {
    const withLoop = (loop: Record<string, unknown>): KaijiBotConfig =>
      ({ agents: { defaults: { loop } } }) as unknown as KaijiBotConfig;
    expect(resolveLoopSwitches(withLoop({ stableSystemPrompt: false })).stableSystemPrompt).toBe(
      false,
    );
    expect(resolveLoopSwitches(withLoop({ contextBudgetTokens: 0 })).contextBudgetDisabled).toBe(
      true,
    );
    expect(resolveLoopSwitches(withLoop({ checkpointTool: false })).checkpointTool).toBe(false);
    expect(resolveLoopSwitches(withLoop({ webFetchExtract: false })).webFetchExtract).toBe(false);
    expect(
      resolveLoopSwitches(withLoop({ summaryTruncationGuard: false })).summaryTruncationGuard,
    ).toBe(false);
  });

  it("resolves dynamic dual-track budget, explicit override, and 0-disable", () => {
    const unset = resolveLoopSwitches(undefined);
    expect(resolveEffectiveContextBudget(unset, 128_000)).toBe(102_400);
    expect(resolveEffectiveContextBudget(unset, 200_000)).toBe(160_000);
    expect(resolveEffectiveContextBudget(unset, 1_000_000)).toBe(400_000);

    const override = resolveLoopSwitches({
      agents: { defaults: { loop: { contextBudgetTokens: 60_000 } } },
    } as unknown as KaijiBotConfig);
    expect(resolveEffectiveContextBudget(override, 1_000_000)).toBe(60_000);

    const disabled = resolveLoopSwitches({
      agents: { defaults: { loop: { contextBudgetTokens: 0 } } },
    } as unknown as KaijiBotConfig);
    expect(resolveEffectiveContextBudget(disabled, 1_000_000)).toBeUndefined();
  });

  it("resolves stepBudget defaults when enabled and respects custom values", () => {
    const empty = {
      agents: { defaults: { loop: { stepBudget: {} } } },
    } as unknown as KaijiBotConfig;
    expect(resolveLoopSwitches(empty).stepBudget).toEqual({ soft: 100, hard: 150 });

    const custom = {
      agents: { defaults: { loop: { stepBudget: { soft: 3, hard: 5 } } } },
    } as unknown as KaijiBotConfig;
    expect(resolveLoopSwitches(custom).stepBudget).toEqual({ soft: 3, hard: 5 });
  });
});
