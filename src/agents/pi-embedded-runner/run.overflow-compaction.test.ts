import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { emitAgentEvent, onAgentEvent } from "../../infra/agent-events.js";
import {
  makeAttemptResult,
  makeCompactionSuccess,
  makeOverflowError,
  mockOverflowRetrySuccess,
  queueOverflowAttemptWithOversizedToolOutput,
} from "./run.overflow-compaction.fixture.js";
import {
  loadRunOverflowCompactionHarness,
  mockedCoerceToFailoverError,
  mockedCompactDirect,
  mockedContextEngine,
  mockedDescribeFailoverError,
  mockedEvaluateContextWindowGuard,
  mockedGlobalHookRunner,
  mockedPickFallbackThinkingLevel,
  mockedResolveContextWindowInfo,
  mockedResolveFailoverStatus,
  mockedRunContextEngineMaintenance,
  mockedRunEmbeddedAttempt,
  mockedSessionLikelyHasOversizedToolResults,
  mockedTruncateOversizedToolResultsInSession,
  overflowBaseRunParams,
  resetRunOverflowCompactionHarnessMocks,
} from "./run.overflow-compaction.harness.js";
import type { EmbeddedRunAttemptResult } from "./run/types.js";

let runEmbeddedPiAgent: typeof import("./run.js").runEmbeddedPiAgent;

describe("runEmbeddedPiAgent overflow compaction trigger routing", () => {
  beforeAll(async () => {
    ({ runEmbeddedPiAgent } = await loadRunOverflowCompactionHarness());
  });

  beforeEach(() => {
    resetRunOverflowCompactionHarnessMocks();
  });

  it("passes precomputed legacy before_agent_start result into the attempt", async () => {
    const legacyResult = {
      modelOverride: "legacy-model",
      prependContext: "legacy context",
    };
    mockedGlobalHookRunner.hasHooks.mockImplementation(
      (hookName) => hookName === "before_agent_start",
    );
    mockedGlobalHookRunner.runBeforeAgentStart.mockResolvedValueOnce(legacyResult);
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(makeAttemptResult({ promptError: null }));

    await runEmbeddedPiAgent({
      sessionId: "test-session",
      sessionKey: "test-key",
      sessionFile: "/tmp/session.json",
      workspaceDir: "/tmp/workspace",
      prompt: "hello",
      timeoutMs: 30000,
      runId: "run-legacy-pass-through",
    });

    expect(mockedGlobalHookRunner.runBeforeAgentStart).toHaveBeenCalledTimes(1);
    expect(mockedRunEmbeddedAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        legacyBeforeAgentStartResult: legacyResult,
      }),
    );
  });

  it("passes resolved auth profile into run attempts for context-engine afterTurn propagation", async () => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(makeAttemptResult({ promptError: null }));

    await runEmbeddedPiAgent({
      ...overflowBaseRunParams,
      runId: "run-auth-profile-passthrough",
    });

    expect(mockedRunEmbeddedAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        authProfileId: "test-profile",
        authProfileIdSource: "auto",
      }),
    );
  });

  it("blocks undersized models before dispatching a provider attempt", async () => {
    mockedResolveContextWindowInfo.mockReturnValue({
      tokens: 800,
      source: "model",
    });
    mockedEvaluateContextWindowGuard.mockReturnValue({
      shouldWarn: true,
      shouldBlock: true,
      tokens: 800,
      source: "model",
    });

    await expect(
      runEmbeddedPiAgent({
        ...overflowBaseRunParams,
        runId: "run-small-context",
      }),
    ).rejects.toThrow("Model context window too small (800 tokens). Minimum is 1000.");

    expect(mockedRunEmbeddedAttempt).not.toHaveBeenCalled();
  });

  it("passes trigger=overflow when retrying compaction after context overflow", async () => {
    mockOverflowRetrySuccess({
      runEmbeddedAttempt: mockedRunEmbeddedAttempt,
      compactDirect: mockedCompactDirect,
    });

    await runEmbeddedPiAgent(overflowBaseRunParams);

    expect(mockedCompactDirect).toHaveBeenCalledTimes(1);
    expect(mockedCompactDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "test-session",
        sessionFile: "/tmp/session.json",
        runtimeContext: expect.objectContaining({
          trigger: "overflow",
          authProfileId: "test-profile",
        }),
      }),
    );
  });

  it("threads prompt-cache runtime context into overflow compaction", async () => {
    mockedRunEmbeddedAttempt
      .mockResolvedValueOnce(
        makeAttemptResult({
          promptError: makeOverflowError(),
          promptCache: {
            retention: "short",
            lastCallUsage: {
              input: 150000,
              cacheRead: 32000,
              total: 182000,
            },
            observation: {
              broke: false,
              cacheRead: 32000,
            },
            lastCacheTouchAt: 1_700_000_000_000,
          },
        }),
      )
      .mockResolvedValueOnce(makeAttemptResult({ promptError: null }));
    mockedCompactDirect.mockResolvedValueOnce(
      makeCompactionSuccess({
        summary: "Compacted session",
        tokensBefore: 150000,
        tokensAfter: 80000,
      }),
    );

    await runEmbeddedPiAgent(overflowBaseRunParams);

    expect(mockedCompactDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeContext: expect.objectContaining({
          trigger: "overflow",
          promptCache: expect.objectContaining({
            retention: "short",
            lastCallUsage: expect.objectContaining({
              input: 150000,
              cacheRead: 32000,
            }),
            observation: expect.objectContaining({
              broke: false,
              cacheRead: 32000,
            }),
            lastCacheTouchAt: 1_700_000_000_000,
          }),
        }),
      }),
    );
  });

  it("passes observed overflow token counts into compaction when providers report them", async () => {
    const overflowError = new Error(
      '400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 277403 tokens > 200000 maximum"}}',
    );

    mockedRunEmbeddedAttempt
      .mockResolvedValueOnce(makeAttemptResult({ promptError: overflowError }))
      .mockResolvedValueOnce(makeAttemptResult({ promptError: null }));
    mockedCompactDirect.mockResolvedValueOnce(
      makeCompactionSuccess({
        summary: "Compacted session",
        firstKeptEntryId: "entry-8",
        tokensBefore: 277403,
      }),
    );

    const result = await runEmbeddedPiAgent(overflowBaseRunParams);

    expect(mockedCompactDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        currentTokenCount: 277403,
      }),
    );
    expect(result.meta.error).toBeUndefined();
  });

  it("does not reset compaction attempt budget after successful tool-result truncation", async () => {
    const overflowError = queueOverflowAttemptWithOversizedToolOutput(
      mockedRunEmbeddedAttempt,
      makeOverflowError(),
    );
    mockedRunEmbeddedAttempt
      .mockResolvedValueOnce(makeAttemptResult({ promptError: overflowError }))
      .mockResolvedValueOnce(makeAttemptResult({ promptError: overflowError }))
      .mockResolvedValueOnce(makeAttemptResult({ promptError: overflowError }));

    mockedCompactDirect
      .mockResolvedValueOnce({
        ok: false,
        compacted: false,
        reason: "nothing to compact",
      })
      .mockResolvedValueOnce(
        makeCompactionSuccess({
          summary: "Compacted 2",
          firstKeptEntryId: "entry-5",
          tokensBefore: 160000,
        }),
      )
      .mockResolvedValueOnce(
        makeCompactionSuccess({
          summary: "Compacted 3",
          firstKeptEntryId: "entry-7",
          tokensBefore: 140000,
        }),
      );

    mockedSessionLikelyHasOversizedToolResults.mockReturnValue(true);
    mockedTruncateOversizedToolResultsInSession.mockResolvedValueOnce({
      truncated: true,
      truncatedCount: 1,
    });

    const result = await runEmbeddedPiAgent(overflowBaseRunParams);

    expect(mockedCompactDirect).toHaveBeenCalledTimes(3);
    expect(mockedTruncateOversizedToolResultsInSession).toHaveBeenCalledTimes(1);
    expect(mockedRunEmbeddedAttempt).toHaveBeenCalledTimes(4);
    expect(result.meta.error?.kind).toBe("context_overflow");
  });

  it("fires compaction hooks during overflow recovery for ownsCompaction engines", async () => {
    mockedContextEngine.info.ownsCompaction = true;
    mockedGlobalHookRunner.hasHooks.mockImplementation(
      (hookName) => hookName === "before_compaction" || hookName === "after_compaction",
    );
    mockedRunEmbeddedAttempt
      .mockResolvedValueOnce(makeAttemptResult({ promptError: makeOverflowError() }))
      .mockResolvedValueOnce(makeAttemptResult({ promptError: null }));
    mockedCompactDirect.mockResolvedValueOnce({
      ok: true,
      compacted: true,
      result: {
        summary: "engine-owned compaction",
        tokensAfter: 50,
      },
    });

    await runEmbeddedPiAgent(overflowBaseRunParams);

    expect(mockedGlobalHookRunner.runBeforeCompaction).toHaveBeenCalledWith(
      { messageCount: -1, sessionFile: "/tmp/session.json" },
      expect.objectContaining({
        sessionKey: "test-key",
      }),
    );
    expect(mockedGlobalHookRunner.runAfterCompaction).toHaveBeenCalledWith(
      {
        messageCount: -1,
        compactedCount: -1,
        tokenCount: 50,
        sessionFile: "/tmp/session.json",
      },
      expect.objectContaining({
        sessionKey: "test-key",
      }),
    );
  });

  it("runs maintenance after successful overflow-recovery compaction", async () => {
    mockedContextEngine.info.ownsCompaction = true;
    mockedRunEmbeddedAttempt
      .mockResolvedValueOnce(makeAttemptResult({ promptError: makeOverflowError() }))
      .mockResolvedValueOnce(makeAttemptResult({ promptError: null }));
    mockedCompactDirect.mockResolvedValueOnce({
      ok: true,
      compacted: true,
      result: {
        summary: "engine-owned compaction",
        tokensAfter: 50,
      },
    });

    await runEmbeddedPiAgent(overflowBaseRunParams);

    expect(mockedRunContextEngineMaintenance).toHaveBeenCalledWith(
      expect.objectContaining({
        contextEngine: mockedContextEngine,
        sessionId: "test-session",
        sessionKey: "test-key",
        sessionFile: "/tmp/session.json",
        reason: "compaction",
        runtimeContext: expect.objectContaining({
          trigger: "overflow",
          authProfileId: "test-profile",
        }),
      }),
    );
  });

  it("guards thrown engine-owned overflow compaction attempts", async () => {
    mockedContextEngine.info.ownsCompaction = true;
    mockedGlobalHookRunner.hasHooks.mockImplementation(
      (hookName) => hookName === "before_compaction" || hookName === "after_compaction",
    );
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(
      makeAttemptResult({ promptError: makeOverflowError() }),
    );
    mockedCompactDirect.mockRejectedValueOnce(new Error("engine boom"));

    const result = await runEmbeddedPiAgent(overflowBaseRunParams);

    expect(mockedCompactDirect).toHaveBeenCalledTimes(1);
    expect(mockedGlobalHookRunner.runBeforeCompaction).toHaveBeenCalledTimes(1);
    expect(mockedGlobalHookRunner.runAfterCompaction).not.toHaveBeenCalled();
    expect(result.meta.error?.kind).toBe("context_overflow");
    expect(result.payloads?.[0]?.isError).toBe(true);
  });

  it("returns retry_limit when repeated retries never converge", async () => {
    mockedRunEmbeddedAttempt.mockClear();
    mockedCompactDirect.mockClear();
    mockedPickFallbackThinkingLevel.mockReset();
    mockedPickFallbackThinkingLevel.mockReturnValue(null);
    mockedRunEmbeddedAttempt.mockResolvedValue(
      makeAttemptResult({
        promptError: new Error("unsupported reasoning mode"),
      }),
    );
    mockedPickFallbackThinkingLevel.mockReturnValue("low");

    const result = await runEmbeddedPiAgent(overflowBaseRunParams);

    expect(mockedRunEmbeddedAttempt).toHaveBeenCalledTimes(32);
    expect(mockedCompactDirect).not.toHaveBeenCalled();
    expect(result.meta.error?.kind).toBe("retry_limit");
    expect(result.payloads?.[0]?.isError).toBe(true);
  });

  it("normalizes abort-wrapped prompt errors before handing off to model fallback", async () => {
    const promptError = Object.assign(new Error("request aborted"), {
      name: "AbortError",
      cause: {
        error: {
          code: 429,
          message: "Resource has been exhausted (e.g. check quota).",
          status: "RESOURCE_EXHAUSTED",
        },
      },
    });
    const normalized = Object.assign(new Error("Resource has been exhausted (e.g. check quota)."), {
      name: "FailoverError",
      reason: "rate_limit",
      status: 429,
    });

    mockedRunEmbeddedAttempt.mockResolvedValue(makeAttemptResult({ promptError }));
    mockedCoerceToFailoverError.mockReturnValue(normalized);
    mockedDescribeFailoverError.mockImplementation((err: unknown) => ({
      message: err instanceof Error ? err.message : String(err),
      reason: err === normalized ? "rate_limit" : undefined,
      status: err === normalized ? 429 : undefined,
      code: undefined,
    }));
    mockedResolveFailoverStatus.mockReturnValue(429);

    await expect(
      runEmbeddedPiAgent({
        ...overflowBaseRunParams,
        config: {
          agents: {
            defaults: {
              model: {
                fallbacks: ["openai/gpt-5.2"],
              },
            },
          },
        },
      }),
    ).rejects.toBe(normalized);

    expect(mockedCoerceToFailoverError).toHaveBeenCalledWith(
      promptError,
      expect.objectContaining({
        provider: "anthropic",
        model: "test-model",
        profileId: "test-profile",
      }),
    );
    expect(mockedResolveFailoverStatus).toHaveBeenCalledWith("rate_limit");
  });
});

// The recovery window (chat-parity B1, found in the lab 2026-12-28): an attempt that tripped the
// context precheck never called the loop, so no `agent_start` told the clients the turn was on.
// The runner recovered the context — three compaction rounds, 51 s — while the Control UI showed
// the conversation as idle: no stop key, no sign of work.
describe("runEmbeddedPiAgent tells clients a turn in context recovery is on", () => {
  const collect = (runId: string) => {
    const seen: Array<{
      stream: string;
      phase: unknown;
      startedAt: unknown;
      endedAt: unknown;
      error: unknown;
      loopNeverRan: unknown;
    }> = [];
    const unsubscribe = onAgentEvent((evt) => {
      if (evt.runId === runId) {
        seen.push({
          stream: evt.stream,
          phase: evt.data.phase,
          startedAt: evt.data.startedAt,
          endedAt: evt.data.endedAt,
          error: evt.data.error,
          loopNeverRan: evt.data.loopNeverRan,
        });
      }
    });
    return { seen, unsubscribe };
  };

  const queueRecovery = (source: EmbeddedRunAttemptResult["promptErrorSource"]) => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(
      makeAttemptResult({ promptError: makeOverflowError(), promptErrorSource: source }),
    );
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(makeAttemptResult({ promptError: null }));
    mockedCompactDirect.mockResolvedValueOnce(
      makeCompactionSuccess({
        summary: "Compacted session",
        firstKeptEntryId: "entry-5",
        tokensBefore: 150000,
      }),
    );
  };

  it("an attempt that tripped the precheck: a lifecycle start first, then what the recovery does", async () => {
    const runId = "run-recovery-precheck";
    const { seen, unsubscribe } = collect(runId);
    const callbacks: Array<{ stream: string; phase: unknown }> = [];
    try {
      queueRecovery("precheck");

      await runEmbeddedPiAgent({
        ...overflowBaseRunParams,
        runId,
        onAgentEvent: (evt) => {
          callbacks.push({ stream: evt.stream, phase: evt.data.phase });
        },
      });

      expect(mockedCompactDirect).toHaveBeenCalledTimes(1);
      expect(seen.map(({ stream, phase }) => ({ stream, phase }))).toEqual([
        { stream: "lifecycle", phase: "start" },
        { stream: "compaction", phase: "start" },
        { stream: "compaction", phase: "end" },
      ]);
      expect(typeof seen[0]?.startedAt).toBe("number");
      expect(callbacks).toEqual([
        { stream: "lifecycle", phase: "start" },
        { stream: "compaction", phase: "start" },
        { stream: "compaction", phase: "end" },
      ]);
    } finally {
      unsubscribe();
    }
  });

  it("an overflow the model reported: the loop already started, so the start is not sent again", async () => {
    const runId = "run-recovery-prompt-error";
    const { seen, unsubscribe } = collect(runId);
    try {
      queueRecovery("prompt");

      await runEmbeddedPiAgent({ ...overflowBaseRunParams, runId });

      expect(seen.map(({ stream, phase }) => ({ stream, phase }))).toEqual([
        { stream: "compaction", phase: "start" },
        { stream: "compaction", phase: "end" },
      ]);
    } finally {
      unsubscribe();
    }
  });

  it("a recovery that compacts nothing still says the compaction ended", async () => {
    const runId = "run-recovery-nothing-compacted";
    const { seen, unsubscribe } = collect(runId);
    try {
      mockedRunEmbeddedAttempt.mockResolvedValueOnce(
        makeAttemptResult({
          promptError: makeOverflowError(),
          promptErrorSource: "precheck",
        }),
      );
      mockedCompactDirect.mockResolvedValueOnce({
        ok: false,
        compacted: false,
        reason: "nothing to compact",
      });

      const result = await runEmbeddedPiAgent({ ...overflowBaseRunParams, runId });

      expect(result.meta.error?.kind).toBe("context_overflow");
      // This recovery gives up, so the run it announced ends with it (the test below says how).
      expect(seen.map(({ stream, phase }) => ({ stream, phase }))).toEqual([
        { stream: "lifecycle", phase: "start" },
        { stream: "compaction", phase: "start" },
        { stream: "compaction", phase: "end" },
        { stream: "lifecycle", phase: "error" },
      ]);
    } finally {
      unsubscribe();
    }
  });

  // The start is a promise that the run will be told ended. The loop keeps it for its own runs;
  // a recovery that gives up ends the run here — found in the lab 2026-12-28, after the start
  // was added: nothing ended the run, the Control UI held the turn as on with a stop key that
  // led nowhere, and the reply path's notice never reached the page. `loopNeverRan` tells the
  // chat.send handler that the reply path's last words are still the answer to deliver.
  it("a recovery that gives up ends the run it announced", async () => {
    const runId = "run-recovery-gives-up";
    const { seen, unsubscribe } = collect(runId);
    const callbacks: Array<{ stream: string; phase: unknown; loopNeverRan: unknown }> = [];
    try {
      mockedRunEmbeddedAttempt.mockResolvedValueOnce(
        makeAttemptResult({
          promptError: makeOverflowError(),
          promptErrorSource: "precheck",
        }),
      );
      mockedCompactDirect.mockResolvedValueOnce({
        ok: false,
        compacted: false,
        reason: "nothing to compact",
      });

      const result = await runEmbeddedPiAgent({
        ...overflowBaseRunParams,
        runId,
        onAgentEvent: (evt) => {
          callbacks.push({
            stream: evt.stream,
            phase: evt.data.phase,
            loopNeverRan: evt.data.loopNeverRan,
          });
        },
      });

      expect(result.meta.error?.kind).toBe("context_overflow");
      const terminal = seen.at(-1);
      expect(terminal).toMatchObject({ stream: "lifecycle", phase: "error", loopNeverRan: true });
      expect(typeof terminal?.endedAt).toBe("number");
      // The headline of the payload: the caller resets the conversation and says so itself.
      expect(terminal?.error).toBe("Context overflow: prompt too large for the model.");
      expect(result.payloads?.[0]?.text).toBe(
        "Context overflow: prompt too large for the model. " +
          "Try /reset (or /new) to start a fresh session, or use a larger-context model.",
      );
      expect(callbacks.at(-1)).toEqual({ stream: "lifecycle", phase: "error", loopNeverRan: true });
    } finally {
      unsubscribe();
    }
  });

  it("once the loop has started, the end is its own to report", async () => {
    const runId = "run-recovery-then-loop";
    const { seen, unsubscribe } = collect(runId);
    try {
      mockedRunEmbeddedAttempt.mockResolvedValueOnce(
        makeAttemptResult({
          promptError: makeOverflowError(),
          promptErrorSource: "precheck",
        }),
      );
      mockedCompactDirect.mockResolvedValueOnce(
        makeCompactionSuccess({
          summary: "Compacted session",
          firstKeptEntryId: "entry-5",
          tokensBefore: 150000,
        }),
      );
      // The attempt whose prompt went through: the loop's own start (said on the bus and to the
      // runner's callback, as the loop's handler does), then the model's overflow.
      mockedRunEmbeddedAttempt.mockImplementationOnce(async (attemptParams: unknown) => {
        const { runId: attemptRunId, onAgentEvent } = attemptParams as {
          runId?: string;
          onAgentEvent?: (evt: { stream: string; data: Record<string, unknown> }) => void;
        };
        emitAgentEvent({
          runId: attemptRunId ?? runId,
          stream: "lifecycle",
          data: { phase: "start", startedAt: Date.now() },
        });
        onAgentEvent?.({ stream: "lifecycle", data: { phase: "start" } });
        return makeAttemptResult({
          promptError: makeOverflowError(),
          promptErrorSource: "prompt",
        });
      });
      mockedCompactDirect.mockResolvedValueOnce({
        ok: false,
        compacted: false,
        reason: "nothing to compact",
      });

      const result = await runEmbeddedPiAgent({ ...overflowBaseRunParams, runId });

      expect(result.meta.error?.kind).toBe("context_overflow");
      expect(seen.filter(({ stream }) => stream === "lifecycle").map(({ phase }) => phase)).toEqual(
        ["start", "start"],
      );
    } finally {
      unsubscribe();
    }
  });

  it("a recovery that throws ends the run it announced too", async () => {
    const runId = "run-recovery-throws";
    const { seen, unsubscribe } = collect(runId);
    try {
      mockedRunEmbeddedAttempt.mockResolvedValueOnce(
        makeAttemptResult({
          promptError: makeOverflowError(),
          promptErrorSource: "precheck",
          messagesSnapshot: [
            {
              role: "toolResult",
              content: [{ type: "text", text: "x".repeat(80_000) }],
            } as unknown as EmbeddedRunAttemptResult["messagesSnapshot"][number],
          ],
        }),
      );
      mockedCompactDirect.mockResolvedValueOnce({
        ok: false,
        compacted: false,
        reason: "nothing to compact",
      });
      mockedSessionLikelyHasOversizedToolResults.mockReturnValue(true);
      mockedTruncateOversizedToolResultsInSession.mockRejectedValueOnce(
        new Error("truncate exploded"),
      );

      await expect(runEmbeddedPiAgent({ ...overflowBaseRunParams, runId })).rejects.toThrow(
        "truncate exploded",
      );

      const terminal = seen.at(-1);
      expect(terminal).toMatchObject({
        stream: "lifecycle",
        phase: "error",
        loopNeverRan: true,
        error: "truncate exploded",
      });
      expect(typeof terminal?.endedAt).toBe("number");
    } finally {
      unsubscribe();
    }
  });
});

describe("runEmbeddedPiAgent: a turn stopped while its context is being recovered (2026-12-28)", () => {
  beforeEach(() => {
    resetRunOverflowCompactionHarnessMocks();
  });

  // A stop pressed while the overflow compaction is in flight: the run must end as an aborted
  // run — no context_overflow error on the result (the reply path resets the conversation and
  // delivers its notice on that error, after the user had already stopped the turn), no
  // payload, the announced run closed with an `end` as an aborted loop run ends, and the
  // abort signal handed to the compaction so the request in flight can be cancelled.
  it("ends as aborted, not as an overflow, and the compaction sees the signal", async () => {
    const runId = "run-recovery-aborted";
    const abort = new AbortController();
    const seen: Array<{ stream: string; phase: unknown }> = [];
    const callbacks: Array<{ stream: string; phase: unknown }> = [];
    const unsubscribe = onAgentEvent((evt) => {
      if (evt.runId === runId) {
        seen.push({ stream: evt.stream, phase: evt.data.phase });
      }
    });
    try {
      mockedRunEmbeddedAttempt.mockResolvedValueOnce(
        makeAttemptResult({
          promptError: makeOverflowError(),
          promptErrorSource: "precheck",
        }),
      );
      mockedCompactDirect.mockImplementationOnce(async () => {
        abort.abort();
        return { ok: false, compacted: false, reason: "AbortError: aborted" };
      });

      const result = await runEmbeddedPiAgent({
        ...overflowBaseRunParams,
        runId,
        abortSignal: abort.signal,
        onAgentEvent: (evt) => {
          callbacks.push({ stream: evt.stream, phase: evt.data.phase });
        },
      });

      expect(result.meta.aborted).toBe(true);
      expect(result.meta.error).toBeUndefined();
      expect(result.payloads).toBeUndefined();
      expect(mockedCompactDirect).toHaveBeenCalledWith(
        expect.objectContaining({
          runtimeContext: expect.objectContaining({ abortSignal: abort.signal }),
        }),
      );
      expect(seen).toEqual([
        { stream: "lifecycle", phase: "start" },
        { stream: "compaction", phase: "start" },
        { stream: "compaction", phase: "end" },
        { stream: "lifecycle", phase: "end" },
      ]);
      expect(callbacks).toEqual(seen);
    } finally {
      unsubscribe();
    }
  });

  it("ends as aborted even when the recovery compaction reported success", async () => {
    const runId = "run-recovery-aborted-compacted";
    const abort = new AbortController();
    try {
      mockedRunEmbeddedAttempt.mockResolvedValueOnce(
        makeAttemptResult({
          promptError: makeOverflowError(),
          promptErrorSource: "precheck",
        }),
      );
      mockedCompactDirect.mockImplementationOnce(async () => {
        abort.abort();
        return makeCompactionSuccess({
          summary: "Compacted session",
          firstKeptEntryId: "entry-5",
        });
      });

      const result = await runEmbeddedPiAgent({
        ...overflowBaseRunParams,
        runId,
        abortSignal: abort.signal,
      });

      expect(result.meta.aborted).toBe(true);
      expect(result.meta.error).toBeUndefined();
      expect(result.payloads).toBeUndefined();
      expect(mockedRunEmbeddedAttempt).toHaveBeenCalledTimes(1);
    } finally {
      // no bus subscription in this test
    }
  });
});
