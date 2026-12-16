import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeAttemptResult } from "./run.overflow-compaction.fixture.js";
import {
  loadRunOverflowCompactionHarness,
  mockedPickFallbackThinkingLevel,
  mockedRunEmbeddedAttempt,
  overflowBaseRunParams,
  resetRunOverflowCompactionHarnessMocks,
} from "./run.overflow-compaction.harness.js";

let runEmbeddedPiAgent: typeof import("./run.js").runEmbeddedPiAgent;

function attemptCall(index: number): { thinkLevel?: string; thinkingAutoRouted?: boolean } {
  return mockedRunEmbeddedAttempt.mock.calls[index]?.[0] as ReturnType<typeof attemptCall>;
}

describe("runEmbeddedPiAgent final thinking level", () => {
  beforeAll(async () => {
    ({ runEmbeddedPiAgent } = await loadRunOverflowCompactionHarness());
  });

  beforeEach(() => {
    resetRunOverflowCompactionHarnessMocks();
  });

  it("tells the attempt when the auto router chose the level (the escalation gate)", async () => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(makeAttemptResult());

    await runEmbeddedPiAgent({
      ...overflowBaseRunParams,
      runId: "run-auto-routed",
      thinkLevel: "high",
      thinkingAutoRouted: true,
    });

    expect(attemptCall(0)).toMatchObject({ thinkLevel: "high", thinkingAutoRouted: true });
  });

  it("leaves the gate closed for a run whose level was not routed", async () => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(makeAttemptResult());

    await runEmbeddedPiAgent({
      ...overflowBaseRunParams,
      runId: "run-explicit",
      thinkLevel: "high",
    });

    expect(attemptCall(0)).toMatchObject({ thinkLevel: "high" });
    expect(attemptCall(0).thinkingAutoRouted).toBeUndefined();
  });

  it("reports the level of the attempt's last model call, spelled the user-facing way", async () => {
    // Escalation inside the attempt: the run started at high, the answer came at max.
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(makeAttemptResult({ finalThinkLevel: "max" }));

    const result = await runEmbeddedPiAgent({
      ...overflowBaseRunParams,
      runId: "run-escalated",
      thinkLevel: "high",
      thinkingAutoRouted: true,
    });

    expect(result.meta.agentMeta?.thinkLevelFinal).toBe("xhigh");
  });

  it("reports a level lowered inside the attempt, not only a raised one", async () => {
    // routineStepsLowEffort runs follow-up steps at low whatever the run started at.
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(makeAttemptResult({ finalThinkLevel: "low" }));

    const result = await runEmbeddedPiAgent({
      ...overflowBaseRunParams,
      runId: "run-lowered",
      thinkLevel: "xhigh",
    });

    expect(result.meta.agentMeta?.thinkLevelFinal).toBe("low");
  });

  it("falls back to the level the run started at when the attempt made no model call", async () => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(makeAttemptResult());

    const result = await runEmbeddedPiAgent({
      ...overflowBaseRunParams,
      runId: "run-no-call",
      thinkLevel: "medium",
    });

    expect(result.meta.agentMeta?.thinkLevelFinal).toBe("medium");
  });

  it("reports the level a downgrade retry moved the run to", async () => {
    mockedRunEmbeddedAttempt
      .mockResolvedValueOnce(
        makeAttemptResult({
          promptError: new Error("unsupported value: 'xhigh' is not supported"),
        }),
      )
      .mockResolvedValueOnce(makeAttemptResult({ finalThinkLevel: "medium" }));
    // The static ladder answers only a level rejection; anything else ends the run.
    mockedPickFallbackThinkingLevel.mockImplementation((params?: unknown) => {
      const message = (params as { message?: string } | undefined)?.message;
      return message?.includes("unsupported") ? "medium" : null;
    });

    const result = await runEmbeddedPiAgent({
      ...overflowBaseRunParams,
      runId: "run-downgraded",
      thinkLevel: "xhigh",
    });

    expect(mockedRunEmbeddedAttempt).toHaveBeenCalledTimes(2);
    expect(attemptCall(1)).toMatchObject({ thinkLevel: "medium" });
    expect(result.meta.agentMeta?.thinkLevelFinal).toBe("medium");
  });
});
