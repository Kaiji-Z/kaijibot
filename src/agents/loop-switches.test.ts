import { describe, expect, it } from "vitest";
import type { KaijiBotConfig } from "../config/config.js";
import { resolveLoopSwitches } from "./loop-switches.js";

describe("resolveLoopSwitches", () => {
  it("has every switch off without a config, without agents, without the block", () => {
    const off = {
      stableSystemPrompt: false,
      contextBudgetTokens: undefined,
      checkpointTool: false,
      stepBudget: undefined,
      visibleToolErrors: false,
      untrustedMarking: false,
      webFetchExtract: false,
      webSearchCompact: false,
      heavyTurnHints: false,
      routineStepsLowEffort: false,
    };
    expect(resolveLoopSwitches(undefined)).toEqual(off);
    expect(resolveLoopSwitches({} as KaijiBotConfig)).toEqual(off);
    expect(resolveLoopSwitches({ agents: { defaults: {} } } as KaijiBotConfig)).toEqual(off);
  });

  it("turns stableSystemPrompt on only for true", () => {
    const withLoop = (loop: Record<string, unknown>): KaijiBotConfig =>
      ({ agents: { defaults: { loop } } }) as unknown as KaijiBotConfig;
    expect(resolveLoopSwitches(withLoop({ stableSystemPrompt: true })).stableSystemPrompt).toBe(
      true,
    );
    expect(resolveLoopSwitches(withLoop({ stableSystemPrompt: false })).stableSystemPrompt).toBe(
      false,
    );
    expect(resolveLoopSwitches(withLoop({})).stableSystemPrompt).toBe(false);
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
