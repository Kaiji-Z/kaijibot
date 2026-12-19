import { describe, expect, it } from "vitest";
import type { AgentEventPayload, GatewayFrame } from "../gateway/frames.ts";
import { applyBotsFrame, EMPTY_BOTS_STATE } from "../state/botsStore.ts";
import toolDoc from "../test-fixtures/frames/tool.json" with { type: "json" };
import type { RunView } from "./types.ts";

const EMPTY_RUNS: Record<string, RunView> = {};
import {
  applyAgentEvent,
  formatStepSummary,
  summarizeRun,
  type StepTranslator,
} from "./run-steps.ts";

// The fold of one runId's agent events (moved here from the store in T2.1): replaying the
// recorded `tool.json` yields two step views (the tool and its command mirror share one call
// id) but ONE summary command — and the zh-CN summary line is exactly 「运行了 1 条命令」.

const frames = (toolDoc as { frames: GatewayFrame[] }).frames.filter((f) => f.event === "agent");

function replayAgent(framesIn: GatewayFrame[]) {
  let state = EMPTY_BOTS_STATE;
  for (const frame of framesIn) {
    state = applyBotsFrame(state, frame);
  }
  return state;
}

const zh: StepTranslator = (key, vars) => {
  const table: Record<string, string> = {
    "step.summary.files": `处理了 ${vars?.count} 个文件`,
    "step.summary.commands": `运行了 ${vars?.count} 条命令`,
    "step.summary.searches": `搜索了 ${vars?.count} 次`,
    "step.summary.web": `看了 ${vars?.count} 个网页`,
    "step.summary.other": `其他 ${vars?.count} 步`,
    "step.summary.thinking": `想了 ${vars?.duration}`,
    "duration.s": `${vars?.n} 秒`,
    "duration.m": `${vars?.n} 分`,
    "duration.h": `${vars?.n} 小时`,
  };
  return table[key] ?? key;
};

describe("summarizeRun", () => {
  it("the recorded exec run folds into one command (call ids dedupe the command mirror)", () => {
    const state = replayAgent(frames);
    const runId = toolDoc.response.runId;
    const run = state.runs[runId];
    expect(run).toBeDefined();
    expect(run?.state).toBe("done");
    // The gateway mirrors each exec call as a `tool:…` and a `command:…` step view.
    expect(run?.steps).toHaveLength(2);
    const summary = summarizeRun(run!);
    expect(summary).toEqual({
      files: 0,
      commands: 1,
      searches: 0,
      web: 0,
      other: 0,
      thinkingMs: 0,
    });
    expect(formatStepSummary(summary, zh)).toBe("运行了 1 条命令");
  });

  it("a single-category summary prints only that category; an empty one prints nothing", () => {
    const empty = { files: 0, commands: 0, searches: 0, web: 0, other: 0, thinkingMs: 0 };
    expect(formatStepSummary(empty, zh)).toBe("");
    expect(formatStepSummary({ ...empty, files: 2, other: 1 }, zh)).toBe(
      "处理了 2 个文件 · 其他 1 步",
    );
    expect(formatStepSummary({ ...empty, files: 3, commands: 2, thinkingMs: 40_000 }, zh)).toBe(
      "处理了 3 个文件 · 运行了 2 条命令 · 想了 40 秒",
    );
  });
});

describe("thinking deltas (§5.11 performance rule)", () => {
  const agentEvent = (
    stream: string,
    data: Record<string, unknown>,
    ts: number,
  ): AgentEventPayload => ({
    runId: "r-t",
    sessionKey: "agent:main:main",
    stream,
    data,
    ts,
  });

  it("300 deltas write the store only once, and the next stream closes the span", () => {
    let runs = applyAgentEvent(EMPTY_RUNS, agentEvent("lifecycle", { phase: "start" }, 1000));
    runs = applyAgentEvent(runs, agentEvent("thinking", { delta: "…1" }, 1100));
    const stable = runs;
    for (let i = 0; i < 300; i += 1) {
      runs = applyAgentEvent(runs, agentEvent("thinking", { delta: `…${i}` }, 1200 + i));
    }
    expect(runs).toBe(stable); // the same object — no store write per delta
    runs = applyAgentEvent(runs, agentEvent("item", { itemId: "tool:c1", phase: "start" }, 1600));
    const run = runs["r-t"];
    expect(run?.thinkingFirstAt).toBe(1100);
    expect(run?.thinkingMs).toBe(500); // closed when the run moved on to the item stream
  });

  it("a run that ends mid-thinking closes its span at the lifecycle end", () => {
    let runs = applyAgentEvent(EMPTY_RUNS, agentEvent("lifecycle", { phase: "start" }, 1000));
    runs = applyAgentEvent(runs, agentEvent("thinking", { delta: "…" }, 1100));
    runs = applyAgentEvent(runs, agentEvent("thinking", { delta: "…" }, 1500));
    runs = applyAgentEvent(runs, agentEvent("lifecycle", { phase: "end" }, 2000));
    expect(runs["r-t"]?.thinkingMs).toBe(900);
  });
});
