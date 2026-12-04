import type { AssistantMessageEvent, Usage } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_COMPACTION_SETTINGS,
  DEFAULT_CONTEXT_BUDGET_CAP_TOKENS,
  effectiveContextWindow,
  resolveCompactionTrigger,
  resolveDynamicContextBudget,
  type CompactionSettings,
} from "./compaction-trigger.js";
import { SessionManager } from "./session-store.js";
import { createEngineSession, type EngineSessionOptions } from "./session.js";
import {
  createFakeStreamFn,
  FAKE_MODEL,
  fakeAssistantMessage,
  fakeUsage,
  textResponse,
} from "./test-helpers/fake-stream.js";
import type { LoopSessionEvent } from "./types.js";

/**
 * `agents.defaults.loop.contextBudgetTokens`: a context budget smaller than the
 * model's window. The window here is a million tokens, as glm-5.3's is: without
 * the budget nothing below would ever compact.
 */

const HUGE_WINDOW_MODEL = { ...FAKE_MODEL, contextWindow: 1_000_000 };
const SMALL_WINDOW_MODEL = { ...FAKE_MODEL, contextWindow: 32_000 };
const BUDGET = 60_000;
const OVERFLOW_ERROR = "prompt is too long: 40000 tokens > 32000 maximum";

/** Small enough that the last exchange of the scripts below is all that is kept. */
const KEEP_LAST_EXCHANGE: CompactionSettings = {
  ...DEFAULT_COMPACTION_SETTINGS,
  keepRecentTokens: 150,
};
const SECOND_EXCHANGE_TEXT = "second ".repeat(50);

function reportedResponse(text: string, usage: Usage): AssistantMessageEvent[] {
  const final = fakeAssistantMessage({ content: [{ type: "text", text }], usage });
  return [
    { type: "start", partial: fakeAssistantMessage({ content: [] }) },
    { type: "done", reason: "stop", message: final },
  ];
}

function ofType<T extends LoopSessionEvent["type"]>(
  events: LoopSessionEvent[],
  type: T,
): Extract<LoopSessionEvent, { type: T }>[] {
  return events.filter(
    (event): event is Extract<LoopSessionEvent, { type: T }> => event.type === type,
  );
}

function createHarness(
  scripts: AssistantMessageEvent[][],
  overrides: Partial<EngineSessionOptions> = {},
) {
  const fake = createFakeStreamFn(scripts);
  const session = createEngineSession({
    model: HUGE_WINDOW_MODEL,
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

describe("resolveDynamicContextBudget", () => {
  it("computes min(floor(contextWindow * 0.8), 400_000) across window sizes", () => {
    expect(resolveDynamicContextBudget(128_000)).toBe(102_400);
    expect(resolveDynamicContextBudget(200_000)).toBe(160_000);
    expect(resolveDynamicContextBudget(1_000_000)).toBe(400_000);
    expect(resolveDynamicContextBudget(1_048_576)).toBe(DEFAULT_CONTEXT_BUDGET_CAP_TOKENS);
  });
});

describe("effectiveContextWindow", () => {
  it("is the model's window without a budget", () => {
    expect(effectiveContextWindow(1_000_000, DEFAULT_COMPACTION_SETTINGS)).toBe(1_000_000);
  });

  it("is the budget when it is the smaller one", () => {
    expect(
      effectiveContextWindow(1_000_000, {
        ...DEFAULT_COMPACTION_SETTINGS,
        contextBudgetTokens: BUDGET,
      }),
    ).toBe(BUDGET);
    expect(
      effectiveContextWindow(32_000, {
        ...DEFAULT_COMPACTION_SETTINGS,
        contextBudgetTokens: BUDGET,
      }),
    ).toBe(32_000);
  });

  it("ignores a budget that is not a positive number", () => {
    expect(
      effectiveContextWindow(1_000_000, { ...DEFAULT_COMPACTION_SETTINGS, contextBudgetTokens: 0 }),
    ).toBe(1_000_000);
  });
});

describe("a context budget on the engine's threshold", () => {
  it("compacts a turn that ends above the budget, on a window it would never reach", async () => {
    const { session, store, events, fake } = createHarness(
      [
        textResponse("First answer"),
        reportedResponse(SECOND_EXCHANGE_TEXT, fakeUsage(45_000, 100)),
        textResponse("SUMMARY"),
      ],
      { compactionSettings: () => ({ ...KEEP_LAST_EXCHANGE, contextBudgetTokens: BUDGET }) },
    );
    await session.prompt("first question");
    await session.prompt(SECOND_EXCHANGE_TEXT);

    // The second turn's request, then one summary request of the first exchange
    expect(fake.calls).toHaveLength(3);
    expect(JSON.stringify(fake.calls[2]?.context.messages)).toContain("first question");
    const secondQuestion = store
      .getEntries()
      .filter((entry) => entry.type === "message")
      .at(2);
    expect(store.getEntries().filter((entry) => entry.type === "compaction")).toMatchObject([
      { summary: "SUMMARY", firstKeptEntryId: secondQuestion?.id, tokensBefore: 45_100 },
    ]);
    expect(ofType(events, "compaction_start")).toMatchObject([{ reason: "threshold" }]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "threshold", aborted: false, willRetry: false, result: { summary: "SUMMARY" } },
    ]);
  });

  it("leaves the same turn alone without a budget", async () => {
    const { session, store, events, fake } = createHarness(
      [
        textResponse("First answer"),
        reportedResponse(SECOND_EXCHANGE_TEXT, fakeUsage(45_000, 100)),
      ],
      { compactionSettings: () => KEEP_LAST_EXCHANGE },
    );
    await session.prompt("first question");
    await session.prompt(SECOND_EXCHANGE_TEXT);

    expect(fake.calls).toHaveLength(2);
    expect(store.getEntries().some((entry) => entry.type === "compaction")).toBe(false);
    expect(ofType(events, "compaction_start")).toEqual([]);
  });

  it("asks no model for a summary when there is nothing to cut", async () => {
    // One short exchange reporting a large context: everything is within the
    // recent window, so a summary would describe nothing and save nothing.
    const withBudget = createHarness([reportedResponse("Only answer", fakeUsage(45_000, 100))], {
      compactionSettings: () => ({ ...DEFAULT_COMPACTION_SETTINGS, contextBudgetTokens: BUDGET }),
    });
    await withBudget.session.prompt("question");
    expect(withBudget.fake.calls).toHaveLength(1);
    expect(withBudget.store.getEntries().some((entry) => entry.type === "compaction")).toBe(false);
    expect(ofType(withBudget.events, "compaction_end")).toMatchObject([
      { reason: "threshold", result: undefined },
    ]);
  });

  it("keeps pi's behavior without a budget: the summary of nothing is still asked", async () => {
    // Parity scenario S10, on a small window.
    const { session, fake } = createHarness(
      [reportedResponse("Only answer", fakeUsage(20_000, 100)), textResponse("SUMMARY")],
      {
        model: SMALL_WINDOW_MODEL,
      },
    );
    await session.prompt("question");
    expect(fake.calls).toHaveLength(2);
  });

  it("judges an overflow the provider reported on the model's window, not the budget", () => {
    const message = {
      ...fakeAssistantMessage({
        content: [],
        stopReason: "error",
        errorMessage: OVERFLOW_ERROR,
      }),
      provider: SMALL_WINDOW_MODEL.provider,
      model: SMALL_WINDOW_MODEL.id,
    };
    const trigger = resolveCompactionTrigger({
      message,
      messages: [message],
      branch: [],
      model: SMALL_WINDOW_MODEL,
      settings: { ...DEFAULT_COMPACTION_SETTINGS, contextBudgetTokens: 20_000 },
      skipAbortedCheck: false,
      overflowRecoveryAttempted: false,
    });
    expect(trigger).toEqual({ kind: "overflow", alreadyAttempted: false });
  });
});
