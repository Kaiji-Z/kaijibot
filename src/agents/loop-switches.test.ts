import { describe, expect, it } from "vitest";
import type { KaijiBotConfig } from "../config/config.js";
import { DEFAULT_CONTEXT_BUDGET_TOKENS, resolveLoopSwitches } from "./loop-switches.js";

describe("resolveLoopSwitches", () => {
  it("enables validated switches by default and keeps opt-in switches off", () => {
    const defaults = {
      stableSystemPrompt: true,
      contextBudgetTokens: DEFAULT_CONTEXT_BUDGET_TOKENS,
      checkpointTool: true,
      stepBudget: undefined,
      visibleToolErrors: true,
      untrustedMarking: true,
      webFetchExtract: true,
      webSearchCompact: false,
      heavyTurnHints: true,
      routineStepsLowEffort: false,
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
    expect(resolveLoopSwitches(withLoop({ contextBudgetTokens: 0 })).contextBudgetTokens).toBe(
      undefined,
    );
    expect(resolveLoopSwitches(withLoop({ checkpointTool: false })).checkpointTool).toBe(false);
    expect(resolveLoopSwitches(withLoop({ webFetchExtract: false })).webFetchExtract).toBe(false);
  });

  it("passes the context budget through as it is set", () => {
    const cfg = {
      agents: { defaults: { loop: { contextBudgetTokens: 60_000 } } },
    } as unknown as KaijiBotConfig;
    expect(resolveLoopSwitches(cfg).contextBudgetTokens).toBe(60_000);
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
