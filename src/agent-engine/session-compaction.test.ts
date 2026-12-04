import {
  createAssistantMessageEventStream,
  type AssistantMessageEvent,
  type ToolCall,
  type Usage,
} from "@earendil-works/pi-ai/compat";
import { describe, expect, it, vi } from "vitest";
import { SUMMARIZATION_SYSTEM_PROMPT } from "./compaction-utils.js";
import { DEFAULT_COMPACTION_SETTINGS, SummaryIncompleteError } from "./compaction.js";
import type { BeforeCompactEvent } from "./session-compaction.js";
import { SessionManager } from "./session-store.js";
import { createEngineSession, type EngineSession, type EngineSessionOptions } from "./session.js";
import {
  createFakeStreamFn,
  createTestTool,
  cutoffResponse,
  errorResponse,
  FAKE_MODEL,
  fakeAssistantMessage,
  fakeUsage,
  textResponse,
  textToolResult,
} from "./test-helpers/fake-stream.js";
import type { LoopSessionEvent, SessionEntry, StreamFn } from "./types.js";

/** Small enough that a reply reporting 20000 tokens leaves less than the reserve. */
const SMALL_WINDOW_MODEL = { ...FAKE_MODEL, contextWindow: 32_000 };
const OVERFLOW_ERROR = "prompt is too long: 40000 tokens > 32000 maximum";

/**
 * A reply with the usage the provider reports for it. A provider ends an
 * aborted reply with an error event.
 */
function reportedResponse(
  text: string,
  usage: Usage,
  stopReason: "stop" | "aborted" = "stop",
): AssistantMessageEvent[] {
  const final = fakeAssistantMessage({
    content: text ? [{ type: "text", text }] : [],
    usage,
    stopReason,
  });
  return stopReason === "stop"
    ? [
        { type: "start", partial: fakeAssistantMessage({ content: [] }) },
        { type: "done", reason: "stop", message: final },
      ]
    : [{ type: "error", reason: stopReason, error: final }];
}

function ofType<T extends LoopSessionEvent["type"]>(
  events: LoopSessionEvent[],
  type: T,
): Extract<LoopSessionEvent, { type: T }>[] {
  return events.filter(
    (event): event is Extract<LoopSessionEvent, { type: T }> => event.type === type,
  );
}

/** A failed request carrying the usage of the large context it reported. */
function largeToolCallResponse(): AssistantMessageEvent[] {
  const final = {
    ...fakeAssistantMessage({
      content: [toolCall("call-1", "read")],
      usage: fakeUsage(20_000, 10),
    }),
    stopReason: "toolUse" as const,
  };
  return [
    { type: "start", partial: fakeAssistantMessage({ content: [] }) },
    { type: "done", reason: "toolUse", message: final },
  ];
}

const toolCall = (id: string, name: string): ToolCall => ({
  type: "toolCall",
  id,
  name,
  arguments: {},
});

/**
 * A failed request timestamped after any compaction the test performs: a
 * reply from before the latest compaction is never compacted on.
 */
function lateError(errorMessage: string): AssistantMessageEvent[] {
  const failure = {
    ...fakeAssistantMessage({ content: [], stopReason: "error", errorMessage }),
    timestamp: Date.now() + 60_000,
  };
  return [{ type: "error", reason: "error", error: failure }];
}

const entryTypes = (store: SessionManager): string[] =>
  store.getEntries().map((entry) => entry.type);

const compactionEntries = (store: SessionManager): SessionEntry[] =>
  store.getEntries().filter((entry) => entry.type === "compaction");

const roles = (messages: Array<{ role: string }>): string[] =>
  messages.map((message) => message.role);

function createHarness(
  scripts: AssistantMessageEvent[][],
  overrides: Partial<EngineSessionOptions> = {},
) {
  const fake = createFakeStreamFn(scripts);
  const session = createEngineSession({
    model: SMALL_WINDOW_MODEL,
    thinkingLevel: "off",
    tools: [],
    sessionManager: SessionManager.inMemory(),
    streamFn: fake.streamFn,
    retry: { baseDelayMs: 5 },
    ...overrides,
  });
  const events: LoopSessionEvent[] = [];
  session.subscribe((event) => {
    events.push(event);
  });
  return { session, store: session.sessionManager as SessionManager, events, fake };
}

describe("EngineSession compaction", () => {
  it("compacts when a turn ends on a context larger than the window minus the reserve", async () => {
    const { session, store, events, fake } = createHarness([
      reportedResponse("First answer", fakeUsage(20_000, 100)),
      textResponse("SUMMARY"),
    ]);
    // What the runner reads to extend a run's timeout: the session is
    // compacting while the summary request is in flight.
    const compactingAtSummary: boolean[] = [];
    const inner = session.agent.streamFn;
    session.agent.streamFn = (model, context, options) => {
      if (context.systemPrompt === SUMMARIZATION_SYSTEM_PROMPT) {
        compactingAtSummary.push(session.isCompacting);
      }
      return inner(model, context, options);
    };

    await session.prompt("first question");

    // The turn's request, then one summary request through the same stream function
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1]?.context.systemPrompt).toBe(SUMMARIZATION_SYSTEM_PROMPT);
    expect(fake.calls[1]?.options?.maxTokens).toBe(4_096);
    expect(compactingAtSummary).toEqual([true]);
    expect(session.isCompacting).toBe(false);
    // The exchange is too short to cut anything, so everything stays and the
    // summary describes an empty conversation
    expect(entryTypes(store)).toEqual([
      "model_change",
      "thinking_level_change",
      "message",
      "message",
      "compaction",
    ]);
    // The settings entries ahead of the first message move with it
    expect(compactionEntries(store)).toMatchObject([
      {
        summary: "SUMMARY",
        firstKeptEntryId: store.getEntries()[0]?.id,
        tokensBefore: 20_100,
        fromHook: false,
        details: { readFiles: [], modifiedFiles: [] },
      },
    ]);
    expect(roles(session.messages)).toEqual(["compactionSummary", "user", "assistant"]);
    expect(ofType(events, "compaction_start")).toMatchObject([{ reason: "threshold" }]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      {
        reason: "threshold",
        aborted: false,
        willRetry: false,
        result: { summary: "SUMMARY", tokensBefore: 20_100 },
      },
    ]);
  });

  it("leaves a turn under the reserve alone", async () => {
    const { session, store, events, fake } = createHarness([
      reportedResponse("Small answer", fakeUsage(100, 5)),
    ]);

    await session.prompt("question");

    expect(fake.calls).toHaveLength(1);
    expect(compactionEntries(store)).toHaveLength(0);
    expect(ofType(events, "compaction_start")).toEqual([]);
  });

  it("does nothing while compaction is disabled", async () => {
    const { session, store, fake } = createHarness(
      [reportedResponse("Big", fakeUsage(20_000, 100))],
      {
        compactionSettings: () => ({ ...DEFAULT_COMPACTION_SETTINGS, enabled: false }),
      },
    );

    await session.prompt("question");

    expect(fake.calls).toHaveLength(1);
    expect(compactionEntries(store)).toHaveLength(0);
  });

  it("hands the summary request the credentials the caller resolves", async () => {
    const requested: string[] = [];
    const auth = async (model: { id: string }) => {
      requested.push(model.id);
      return { apiKey: "resolved-key", headers: { "x-tenant": "7" } };
    };
    const { session, fake } = createHarness(
      [reportedResponse("Big", fakeUsage(20_000, 100)), textResponse("SUMMARY")],
      { compactionAuth: auth },
    );

    await session.prompt("question");

    expect(requested).toEqual([FAKE_MODEL.id]);
    expect(fake.calls[1]?.options).toMatchObject({
      apiKey: "resolved-key",
      headers: { "x-tenant": "7" },
      maxTokens: 4_096,
    });
  });

  it("compacts and runs the turn again when the model reports a context overflow, once per turn", async () => {
    const { session, store, events, fake } = createHarness([
      errorResponse(OVERFLOW_ERROR),
      textResponse("SUMMARY"),
      textResponse("Recovered"),
    ]);

    await session.prompt("question");

    expect(fake.calls).toHaveLength(3);
    // The error reply stays in the session; the retry starts from the summary
    expect(entryTypes(store)).toEqual([
      "model_change",
      "thinking_level_change",
      "message",
      "message",
      "compaction",
      "message",
    ]);
    expect(roles(session.messages)).toEqual(["compactionSummary", "user", "assistant"]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "overflow", aborted: false, willRetry: true },
    ]);
  });

  it("gives up after one overflow recovery, until the next prompt", async () => {
    const { session, store, events, fake } = createHarness([
      lateError(OVERFLOW_ERROR),
      textResponse("SUMMARY 1"),
      lateError(OVERFLOW_ERROR),
      lateError(OVERFLOW_ERROR),
      textResponse("SUMMARY 2"),
      textResponse("Recovered"),
    ]);

    await session.prompt("first question");
    // The retried request overflows again: no second compaction in this turn
    expect(fake.calls).toHaveLength(3);
    expect(compactionEntries(store)).toHaveLength(1);
    expect(session.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "error" });

    await session.prompt("second question");
    // A new turn starts with a fresh recovery attempt
    expect(fake.calls).toHaveLength(6);
    expect(compactionEntries(store)).toHaveLength(2);
    expect(session.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "stop" });
    const GAVE_UP =
      "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.";
    // The check before the second prompt sees the failed reply again and
    // reports the give-up once more; the turn then starts afresh
    expect(
      ofType(events, "compaction_end").map((event) => event.errorMessage ?? "recovered"),
    ).toEqual(["recovered", GAVE_UP, GAVE_UP, "recovered"]);
  });

  it("compacts before the next prompt when an aborted reply left a large context", async () => {
    const { session, store, events, fake } = createHarness([
      reportedResponse("", fakeUsage(20_000, 0), "aborted"),
      textResponse("SUMMARY"),
      reportedResponse("Second answer", fakeUsage(10, 1)),
    ]);

    await session.prompt("first question");
    // An aborted reply is left alone at the end of its run
    expect(fake.calls).toHaveLength(1);

    await session.prompt("second question");

    expect(fake.calls).toHaveLength(3);
    expect(fake.calls[1]?.context.systemPrompt).toBe(SUMMARIZATION_SYSTEM_PROMPT);
    expect(compactionEntries(store)).toHaveLength(1);
    expect(ofType(events, "compaction_start")).toMatchObject([{ reason: "threshold" }]);
    // The new request starts from the summary
    expect(roles(fake.calls[2]?.context.messages ?? [])).toEqual([
      "user",
      "user",
      "assistant",
      "user",
    ]);
  });

  it("sizes a failed reply from the last one that reported usage, so persistent errors still compact", async () => {
    // A tool call reported a large context; the request made after its tool
    // results failed without reporting anything.
    const { session, store, events, fake } = createHarness(
      [largeToolCallResponse(), lateError("Bad Gateway"), textResponse("SUMMARY")],
      {
        tools: [createTestTool("read", async () => textToolResult("ok"))],
      },
    );

    await session.prompt("question");

    expect(fake.calls).toHaveLength(3);
    expect(fake.calls[2]?.context.systemPrompt).toBe(SUMMARIZATION_SYSTEM_PROMPT);
    expect(compactionEntries(store)).toHaveLength(1);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "threshold", aborted: false, willRetry: false },
    ]);
    // Nothing is cut from a threshold compaction: the failed reply stays
    expect(roles(session.messages)).toEqual([
      "compactionSummary",
      "user",
      "assistant",
      "toolResult",
      "assistant",
    ]);
  });

  it("reports a failed summary request and leaves the session as it was", async () => {
    const { session, store, events, fake } = createHarness([
      reportedResponse("First answer", fakeUsage(20_000, 100)),
      errorResponse("boom"),
    ]);

    await session.prompt("question");

    expect(compactionEntries(store)).toHaveLength(0);
    expect(roles(session.messages)).toEqual(["user", "assistant"]);
    expect(session.isCompacting).toBe(false);
    expect(ofType(events, "compaction_end")).toMatchObject([
      {
        reason: "threshold",
        aborted: false,
        errorMessage: "Auto-compaction failed: Summarization failed: boom",
      },
    ]);
    expect(fake.calls).toHaveLength(2);
  });

  it("aborts an in-flight compaction and appends nothing", async () => {
    const fake = createFakeStreamFn([
      reportedResponse("First answer", fakeUsage(20_000, 100)),
      textResponse("LATE SUMMARY"),
    ]);
    let session: EngineSession;
    let summarySignal: AbortSignal | undefined;
    const aborting: StreamFn = (model, context, options) => {
      const stream = fake.streamFn(model, context, options);
      if (context.systemPrompt === SUMMARIZATION_SYSTEM_PROMPT) {
        summarySignal = options?.signal;
        session.abortCompaction();
      }
      return stream;
    };
    session = createEngineSession({
      model: SMALL_WINDOW_MODEL,
      thinkingLevel: "off",
      tools: [],
      sessionManager: SessionManager.inMemory(),
      streamFn: aborting,
    });
    const events: LoopSessionEvent[] = [];
    session.subscribe((event) => {
      events.push(event);
    });

    await session.prompt("question");

    expect(summarySignal?.aborted).toBe(true);
    expect(compactionEntries(session.sessionManager as SessionManager)).toHaveLength(0);
    expect(roles(session.messages)).toEqual(["user", "assistant"]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "threshold", aborted: true, willRetry: false },
    ]);
  });

  it("stops when the beforeCompact hook cancels, and tells it what would be summarized", async () => {
    const seen: BeforeCompactEvent[] = [];
    const { session, store, events, fake } = createHarness(
      [reportedResponse("First answer", fakeUsage(20_000, 100))],
      {
        beforeCompact: (event) => {
          seen.push(event);
          return { cancel: true };
        },
      },
    );

    await session.prompt("first question");

    expect(fake.calls).toHaveLength(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      type: "session_before_compact",
      preparation: {
        tokensBefore: 20_100,
        firstKeptEntryId: store.getEntries()[0]?.id,
        messagesToSummarize: [],
        turnPrefixMessages: [],
        isSplitTurn: false,
      },
      customInstructions: undefined,
    });
    expect(seen[0]?.branchEntries.map((entry) => entry.type)).toEqual([
      "model_change",
      "thinking_level_change",
      "message",
      "message",
    ]);
    expect(seen[0]?.signal.aborted).toBe(false);
    expect(compactionEntries(store)).toHaveLength(0);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "threshold", result: undefined, aborted: true, willRetry: false },
    ]);
  });

  it("appends the compaction the beforeCompact hook provides instead of asking for a summary", async () => {
    const { session, store, events, fake } = createHarness(
      [reportedResponse("First answer", fakeUsage(20_000, 100))],
      {
        beforeCompact: (event) => ({
          compaction: {
            summary: "HOOK SUMMARY",
            firstKeptEntryId: event.preparation.firstKeptEntryId,
            tokensBefore: event.preparation.tokensBefore,
            details: { readFiles: ["notes.txt"], modifiedFiles: ["plan.md"] },
          },
        }),
      },
    );

    await session.prompt("first question");

    expect(fake.calls).toHaveLength(1);
    expect(compactionEntries(store)).toMatchObject([
      {
        summary: "HOOK SUMMARY",
        tokensBefore: 20_100,
        fromHook: true,
        details: { readFiles: ["notes.txt"], modifiedFiles: ["plan.md"] },
      },
    ]);
    expect(roles(session.messages)).toEqual(["compactionSummary", "user", "assistant"]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      {
        reason: "threshold",
        aborted: false,
        result: { summary: "HOOK SUMMARY", tokensBefore: 20_100 },
      },
    ]);
  });

  it("fails the compaction when the beforeCompact hook rejects", async () => {
    const { session, store, events, fake } = createHarness(
      [reportedResponse("First answer", fakeUsage(20_000, 100))],
      {
        beforeCompact: async () => {
          throw new Error("hook failed");
        },
      },
    );

    await session.prompt("first question");

    expect(fake.calls).toHaveLength(1);
    expect(compactionEntries(store)).toHaveLength(0);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "threshold", aborted: false, errorMessage: "Auto-compaction failed: hook failed" },
    ]);
  });

  it("appends nothing from the hook once the compaction was aborted", async () => {
    const fake = createFakeStreamFn([reportedResponse("First answer", fakeUsage(20_000, 100))]);
    let session: EngineSession;
    session = createEngineSession({
      model: SMALL_WINDOW_MODEL,
      thinkingLevel: "off",
      tools: [],
      sessionManager: SessionManager.inMemory(),
      streamFn: fake.streamFn,
      beforeCompact: (event) => {
        session.abortCompaction();
        return {
          compaction: {
            summary: "TOO LATE",
            firstKeptEntryId: event.preparation.firstKeptEntryId,
            tokensBefore: event.preparation.tokensBefore,
          },
        };
      },
    });
    const events: LoopSessionEvent[] = [];
    session.subscribe((event) => {
      events.push(event);
    });

    await session.prompt("question");

    expect(compactionEntries(session.sessionManager as SessionManager)).toHaveLength(0);
    expect(roles(session.messages)).toEqual(["user", "assistant"]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "threshold", result: undefined, aborted: true, willRetry: false },
    ]);
  });
});

/**
 * A requested compaction on a two-exchange session. The second exchange is
 * 400-character messages (about 200 tokens), so a 150-token keep setting cuts
 * exactly what precedes it.
 */
const KEEP_LAST_EXCHANGE = { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 150 };
const SECOND_EXCHANGE_TEXT = "second ".repeat(50);

function createManualCompactionHarness(
  scripts: AssistantMessageEvent[][],
  overrides: Partial<EngineSessionOptions> = {},
) {
  const harness = createHarness(scripts, {
    compactionSettings: () => KEEP_LAST_EXCHANGE,
    ...overrides,
  });
  return harness;
}

describe("EngineSession compact()", () => {
  it("summarizes what precedes the recent exchange and continues from the summary", async () => {
    const { session, store, events, fake } = createManualCompactionHarness([
      textResponse("First answer"),
      textResponse(SECOND_EXCHANGE_TEXT),
      textResponse("MANUAL SUMMARY"),
      textResponse("Third answer"),
    ]);
    await session.prompt("first question");
    await session.prompt(SECOND_EXCHANGE_TEXT);

    const result = await session.compact("keep the decisions");

    // One summary request, with the instructions and the summarized exchange only
    expect(fake.calls).toHaveLength(3);
    const summaryRequest = fake.calls[2]?.context;
    expect(summaryRequest?.systemPrompt).toBe(SUMMARIZATION_SYSTEM_PROMPT);
    expect(summaryRequest?.messages).toHaveLength(1);
    const promptText = JSON.stringify(summaryRequest?.messages[0]);
    expect(promptText).toContain("Additional focus: keep the decisions");
    expect(promptText).toContain("first question");
    expect(promptText).toContain("First answer");
    expect(promptText).not.toContain(SECOND_EXCHANGE_TEXT);
    // The second question's entry is the first one kept
    const secondQuestion = store
      .getEntries()
      .filter((entry) => entry.type === "message")
      .at(2);
    expect(secondQuestion).toMatchObject({ message: { role: "user" } });
    expect(compactionEntries(store)).toMatchObject([
      {
        summary: expect.stringContaining("MANUAL SUMMARY"),
        firstKeptEntryId: secondQuestion?.id,
        fromHook: false,
      },
    ]);
    expect(result).toMatchObject({
      summary: expect.stringContaining("MANUAL SUMMARY"),
      firstKeptEntryId: secondQuestion?.id,
    });
    expect(roles(session.messages)).toEqual(["compactionSummary", "user", "assistant"]);
    expect(ofType(events, "compaction_start")).toMatchObject([{ reason: "manual" }]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "manual", aborted: false, willRetry: false, result: { summary: result.summary } },
    ]);

    // The next prompt starts from the summary
    await session.prompt("third question");
    expect(roles(fake.calls[3]?.context.messages ?? [])).toEqual([
      "user",
      "user",
      "assistant",
      "user",
    ]);
  });

  it("rejects with Already compacted once the branch ends with a compaction", async () => {
    const { session, store, events, fake } = createManualCompactionHarness([
      textResponse("First answer"),
      textResponse(SECOND_EXCHANGE_TEXT),
      textResponse("MANUAL SUMMARY"),
    ]);
    await session.prompt("first question");
    await session.prompt(SECOND_EXCHANGE_TEXT);
    await session.compact();

    await expect(session.compact()).rejects.toThrow("Already compacted");

    expect(fake.calls).toHaveLength(3);
    expect(compactionEntries(store)).toHaveLength(1);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "manual", aborted: false },
      {
        reason: "manual",
        result: undefined,
        aborted: false,
        errorMessage: "Compaction failed: Already compacted",
      },
    ]);
  });

  it("rejects when the entries carry no ids to cut at", async () => {
    const { session, store, events, fake } = createManualCompactionHarness([
      textResponse("First answer"),
    ]);
    await session.prompt("first question");
    // A session that needs migration: pi's store leaves the ids empty
    const withoutIds = store.getBranch().map((entry) => ({ ...entry, id: "" }));
    vi.spyOn(store, "getBranch").mockReturnValue(withoutIds);

    await expect(session.compact()).rejects.toThrow("Nothing to compact (session too small)");

    expect(fake.calls).toHaveLength(1);
    expect(compactionEntries(store)).toHaveLength(0);
    expect(ofType(events, "compaction_end")).toMatchObject([
      {
        reason: "manual",
        aborted: false,
        errorMessage: "Compaction failed: Nothing to compact (session too small)",
      },
    ]);
  });

  it("summarizes an empty conversation when nothing precedes what it keeps", async () => {
    // pi's own behavior (findings list F10): a session too small to cut is
    // still "compacted", for an empty conversation, and nothing leaves the context
    const { session, store, events, fake } = createManualCompactionHarness([
      textResponse("First answer"),
      textResponse("MANUAL SUMMARY"),
    ]);
    await session.prompt("first question");

    const result = await session.compact();

    expect(fake.calls).toHaveLength(2);
    const promptText = JSON.stringify(fake.calls[1]?.context.messages[0]);
    expect(promptText).toContain("<conversation>\\n\\n</conversation>");
    expect(result).toMatchObject({
      summary: expect.stringContaining("MANUAL SUMMARY"),
      // The settings entries ahead of the first message move with it
      firstKeptEntryId: store.getEntries()[0]?.id,
    });
    expect(roles(session.messages)).toEqual(["compactionSummary", "user", "assistant"]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "manual", aborted: false, result: { summary: result.summary } },
    ]);
  });

  it("hands the custom instructions to the beforeCompact hook, which may cancel", async () => {
    const seen: BeforeCompactEvent[] = [];
    const { session, store, events, fake } = createManualCompactionHarness(
      [textResponse("First answer"), textResponse(SECOND_EXCHANGE_TEXT)],
      {
        beforeCompact: (event) => {
          seen.push(event);
          return { cancel: true };
        },
      },
    );
    await session.prompt("first question");
    await session.prompt(SECOND_EXCHANGE_TEXT);

    await expect(session.compact("focus on decisions")).rejects.toThrow("Compaction cancelled");

    expect(seen).toMatchObject([
      { type: "session_before_compact", customInstructions: "focus on decisions" },
    ]);
    expect(seen[0]?.preparation.messagesToSummarize.map((message) => message.role)).toEqual([
      "user",
      "assistant",
    ]);
    expect(seen[0]?.signal.aborted).toBe(false);
    expect(fake.calls).toHaveLength(2);
    expect(compactionEntries(store)).toHaveLength(0);
    expect(roles(session.messages)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "manual", result: undefined, aborted: true, willRetry: false },
    ]);
    // As in pi's event, the property is present and empty
    expect(ofType(events, "compaction_end")[0]?.errorMessage).toBeUndefined();
  });

  it("appends the compaction the beforeCompact hook provides instead of asking for a summary", async () => {
    const { session, store, events, fake } = createManualCompactionHarness(
      [textResponse("First answer"), textResponse(SECOND_EXCHANGE_TEXT)],
      {
        beforeCompact: (event) => ({
          compaction: {
            summary: "HOOK SUMMARY",
            firstKeptEntryId: event.preparation.firstKeptEntryId,
            tokensBefore: event.preparation.tokensBefore,
            details: { readFiles: ["notes.txt"], modifiedFiles: [] },
          },
        }),
      },
    );
    await session.prompt("first question");
    await session.prompt(SECOND_EXCHANGE_TEXT);

    const result = await session.compact();

    expect(result).toEqual({
      summary: "HOOK SUMMARY",
      firstKeptEntryId: store.getEntries().find((entry) => entry.type === "compaction")
        ?.firstKeptEntryId,
      tokensBefore: expect.any(Number),
      details: { readFiles: ["notes.txt"], modifiedFiles: [] },
    });
    expect(fake.calls).toHaveLength(2);
    expect(compactionEntries(store)).toMatchObject([{ summary: "HOOK SUMMARY", fromHook: true }]);
    expect(roles(session.messages)).toEqual(["compactionSummary", "user", "assistant"]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "manual", aborted: false, result: { summary: "HOOK SUMMARY" } },
    ]);
  });

  it("aborts an in-flight compaction and appends nothing", async () => {
    const fake = createFakeStreamFn([
      textResponse("First answer"),
      textResponse(SECOND_EXCHANGE_TEXT),
      textResponse("LATE SUMMARY"),
    ]);
    let session: EngineSession;
    let summarySignal: AbortSignal | undefined;
    const aborting: StreamFn = (model, context, options) => {
      const stream = fake.streamFn(model, context, options);
      if (context.systemPrompt === SUMMARIZATION_SYSTEM_PROMPT) {
        summarySignal = options?.signal;
        session.abortCompaction();
      }
      return stream;
    };
    session = createEngineSession({
      model: SMALL_WINDOW_MODEL,
      thinkingLevel: "off",
      tools: [],
      sessionManager: SessionManager.inMemory(),
      streamFn: aborting,
      compactionSettings: () => KEEP_LAST_EXCHANGE,
    });
    const events: LoopSessionEvent[] = [];
    session.subscribe((event) => {
      events.push(event);
    });
    await session.prompt("first question");
    await session.prompt(SECOND_EXCHANGE_TEXT);

    await expect(session.compact()).rejects.toThrow("Compaction cancelled");

    expect(summarySignal?.aborted).toBe(true);
    expect(compactionEntries(session.sessionManager as SessionManager)).toHaveLength(0);
    expect(roles(session.messages)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "manual", result: undefined, aborted: true, willRetry: false },
    ]);
  });

  it("reports a failed summary request and leaves the session as it was", async () => {
    const { session, store, events, fake } = createManualCompactionHarness([
      textResponse("First answer"),
      textResponse(SECOND_EXCHANGE_TEXT),
      errorResponse("boom"),
    ]);
    await session.prompt("first question");
    await session.prompt(SECOND_EXCHANGE_TEXT);

    await expect(session.compact()).rejects.toThrow("Summarization failed: boom");

    // The two turns and the one failed summary request
    expect(fake.calls).toHaveLength(3);
    expect(compactionEntries(store)).toHaveLength(0);
    expect(roles(session.messages)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(session.isCompacting).toBe(false);
    expect(ofType(events, "compaction_end")).toMatchObject([
      {
        reason: "manual",
        aborted: false,
        errorMessage: "Compaction failed: Summarization failed: boom",
      },
    ]);
  });

  it("is compacting while its summary request is in flight", async () => {
    const fake = createFakeStreamFn([
      textResponse("First answer"),
      textResponse(SECOND_EXCHANGE_TEXT),
      textResponse("MANUAL SUMMARY"),
    ]);
    const compactingAtSummary: boolean[] = [];
    let session: EngineSession;
    const recording: StreamFn = (model, context, options) => {
      if (context.systemPrompt === SUMMARIZATION_SYSTEM_PROMPT) {
        compactingAtSummary.push(session.isCompacting);
      }
      return fake.streamFn(model, context, options);
    };
    session = createEngineSession({
      model: SMALL_WINDOW_MODEL,
      thinkingLevel: "off",
      tools: [],
      sessionManager: SessionManager.inMemory(),
      streamFn: recording,
      compactionSettings: () => KEEP_LAST_EXCHANGE,
    });
    await session.prompt("first question");
    await session.prompt(SECOND_EXCHANGE_TEXT);
    expect(session.isCompacting).toBe(false);

    await session.compact();

    expect(compactingAtSummary).toEqual([true]);
    expect(session.isCompacting).toBe(false);
  });

  it("aborts a running turn first, and does not persist what it had streamed", async () => {
    const fake = createFakeStreamFn([textResponse("First answer"), textResponse("MANUAL SUMMARY")]);
    const abortedPartial = fakeAssistantMessage({
      content: [{ type: "text", text: "partial answer" }],
      stopReason: "aborted",
    });
    let session: EngineSession;
    const abortable: StreamFn = (model, context, options) => {
      const isSummary = context.systemPrompt === SUMMARIZATION_SYSTEM_PROMPT;
      if (isSummary || fake.calls.length === 0) {
        return fake.streamFn(model, context, options);
      }
      // A real transport only sees the abort once the request is under way
      const stream = createAssistantMessageEventStream();
      options?.signal?.addEventListener("abort", () => {
        stream.push({ type: "error", reason: "aborted", error: abortedPartial });
      });
      return stream;
    };
    session = createEngineSession({
      model: SMALL_WINDOW_MODEL,
      thinkingLevel: "off",
      tools: [],
      sessionManager: SessionManager.inMemory(),
      streamFn: abortable,
      compactionSettings: () => KEEP_LAST_EXCHANGE,
    });
    await session.prompt("first question");
    const running = session.prompt(SECOND_EXCHANGE_TEXT);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(session.isStreaming).toBe(true);

    const result = await session.compact();
    await running;

    // The second question was stored when its turn began; the aborted reply never was
    expect(entryTypes(session.sessionManager as SessionManager)).toEqual([
      "model_change",
      "thinking_level_change",
      "message",
      "message",
      "message",
      "compaction",
    ]);
    expect(JSON.stringify(session.messages)).not.toContain("partial answer");
    expect(result.summary).toContain("MANUAL SUMMARY");
    expect(session.isStreaming).toBe(false);
  });

  it("stays disconnected from the agent when it was disposed during the compaction", async () => {
    const scripts = [textResponse("First answer"), textResponse(SECOND_EXCHANGE_TEXT)];
    const run = async (disposeInHook: boolean) => {
      let session: EngineSession;
      const harness = createHarness(
        scripts.map((script) => [...script]),
        {
          compactionSettings: () => KEEP_LAST_EXCHANGE,
          beforeCompact: () => {
            if (disposeInHook) {
              session.dispose();
            }
            return { cancel: true };
          },
        },
      );
      session = harness.session;
      const resubscriptions = vi.spyOn(session.agent, "subscribe");
      await session.prompt("first question");
      await session.prompt(SECOND_EXCHANGE_TEXT);
      await expect(session.compact()).rejects.toThrow("Compaction cancelled");
      return resubscriptions;
    };

    // An undisposed session hears the agent again; a disposed one does not
    expect((await run(false)).mock.calls.length).toBe(1);
    expect((await run(true)).mock.calls.length).toBe(0);
  });
});

describe("EngineSession compaction with the summary truncation guard", () => {
  // An output limit above the whole reserve, so a retry has more room than pi's request.
  const ROOMY = { ...SMALL_WINDOW_MODEL, maxTokens: 100_000 };
  const GUARDED = { ...DEFAULT_COMPACTION_SETTINGS, summaryTruncationGuard: true };
  const guarded = (scripts: AssistantMessageEvent[][]) =>
    createHarness(scripts, { model: ROOMY, compactionSettings: () => GUARDED });
  /** The summaries the session stored, in order. */
  const storedSummaries = (store: SessionManager): string[] =>
    compactionEntries(store).flatMap((entry) =>
      entry.type === "compaction" ? [String(entry.summary)] : [],
    );

  it("asks again for a summary the model cut off, and stores only the whole one", async () => {
    const { session, store, events, fake } = guarded([
      reportedResponse("First answer", fakeUsage(20_000, 100)),
      cutoffResponse("half a summ"),
      textResponse("WHOLE"),
    ]);

    await session.prompt("first question");

    expect(storedSummaries(store)).toEqual([expect.stringContaining("WHOLE")]);
    expect(storedSummaries(store)[0]).not.toContain("half a summ");
    expect(fake.calls.slice(1).map((call) => call.options?.maxTokens)).toEqual([13_107, 16_384]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "threshold", aborted: false },
    ]);
    expect(ofType(events, "compaction_end")[0]?.errorMessage).toBeUndefined();
  });

  it("fails the compaction and keeps the history when the summary is cut off again", async () => {
    const { session, store, events, fake } = guarded([
      reportedResponse("First answer", fakeUsage(20_000, 100)),
      cutoffResponse("half a summ"),
      cutoffResponse("half a summ"),
    ]);

    await session.prompt("first question");

    expect(compactionEntries(store)).toHaveLength(0);
    expect(roles(session.messages)).toEqual(["user", "assistant"]);
    expect(session.isCompacting).toBe(false);
    expect(ofType(events, "compaction_end")).toMatchObject([
      {
        reason: "threshold",
        aborted: false,
        errorMessage:
          "Auto-compaction failed: Summarization hit the output cap (16384 tokens); " +
          "the summary would be cut short",
      },
    ]);
    expect(fake.calls).toHaveLength(3);
  });

  it("rejects a requested compaction whose summary is cut off, and appends nothing", async () => {
    const { session, store, events, fake } = guarded([
      reportedResponse("First answer", fakeUsage(100, 10)),
      cutoffResponse("half a summ"),
      cutoffResponse("half a summ"),
    ]);

    await session.prompt("first question");
    expect(compactionEntries(store)).toHaveLength(0);

    await expect(session.compact()).rejects.toBeInstanceOf(SummaryIncompleteError);

    expect(compactionEntries(store)).toHaveLength(0);
    expect(ofType(events, "compaction_end")).toMatchObject([
      {
        reason: "manual",
        aborted: false,
        errorMessage:
          "Compaction failed: Summarization hit the output cap (16384 tokens); " +
          "the summary would be cut short",
      },
    ]);
    expect(fake.calls).toHaveLength(3);
  });

  it("stores a cut-off summary as it came while the guard is off, as pi 0.79.4 did", async () => {
    const { session, store, events, fake } = createHarness(
      [reportedResponse("First answer", fakeUsage(20_000, 100)), cutoffResponse("half a summ")],
      { model: ROOMY },
    );

    await session.prompt("first question");

    const stored = storedSummaries(store);
    expect(stored).toEqual([expect.stringContaining("half a summ")]);
    expect(ofType(events, "compaction_end")[0]?.errorMessage).toBeUndefined();
    expect(fake.calls).toHaveLength(2);
  });
});
