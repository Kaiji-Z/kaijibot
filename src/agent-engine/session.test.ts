import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import type { ToolCall } from "@earendil-works/pi-ai/compat";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_COMPACTION_SETTINGS } from "./compaction.js";
import { COMPACTION_SUMMARY_PREFIX, COMPACTION_SUMMARY_SUFFIX } from "./session-messages.js";
import { SessionManager } from "./session-store.js";
import {
  DEFAULT_RETRY_SETTINGS,
  createEngineSession,
  type EngineSession,
  type EngineSessionOptions,
} from "./session.js";
import {
  createFakeStreamFn,
  createTestTool,
  errorResponse,
  FAKE_MODEL,
  fakeAssistantMessage,
  textResponse,
  textToolResult,
  toolCallResponse,
} from "./test-helpers/fake-stream.js";
import type {
  AgentMessage,
  LoopSessionEvent,
  Message,
  SessionEntry,
  StorableMessage,
  StreamFn,
} from "./types.js";

/** The reply layer recognizes a missing key by this first line (`buildMissingApiKeyFailureText`). */
const MISSING_KEY_PATTERN = /No API key found for provider "([^"]+)"/u;

const userMessage = (text: string): StorableMessage => ({
  role: "user",
  content: text,
  timestamp: 1,
});
const toolCall = (id: string, name: string): ToolCall => ({
  type: "toolCall",
  id,
  name,
  arguments: {},
});
const roles = (messages: Message[]): string[] => messages.map((message) => message.role);

function ofType<T extends LoopSessionEvent["type"]>(
  events: LoopSessionEvent[],
  type: T,
): Extract<LoopSessionEvent, { type: T }>[] {
  return events.filter(
    (event): event is Extract<LoopSessionEvent, { type: T }> => event.type === type,
  );
}

const entryTypes = (store: SessionManager): string[] =>
  store.getEntries().map((entry) => entry.type);
const storedMessages = (store: SessionManager): AgentMessage[] =>
  store
    .getEntries()
    .flatMap((entry: SessionEntry) => (entry.type === "message" ? [entry.message] : []));

function createHarness(
  fake: ReturnType<typeof createFakeStreamFn>,
  overrides: Partial<EngineSessionOptions> = {},
  store = SessionManager.inMemory(),
) {
  const session = createEngineSession({
    model: FAKE_MODEL,
    thinkingLevel: "off",
    tools: [],
    sessionManager: store,
    streamFn: fake.streamFn,
    retry: { baseDelayMs: 5 },
    ...overrides,
  });
  const events: LoopSessionEvent[] = [];
  session.subscribe((event) => {
    events.push(event);
  });
  return { session, store, events };
}

describe("EngineSession", () => {
  it("records the model and thinking level on a new store, then persists every message", async () => {
    const fake = createFakeStreamFn([textResponse("Hello")]);
    const { session, store, events } = createHarness(fake);

    await session.prompt("hi");

    expect(entryTypes(store)).toEqual([
      "model_change",
      "thinking_level_change",
      "message",
      "message",
    ]);
    expect(store.getEntries()[0]).toMatchObject({
      type: "model_change",
      provider: FAKE_MODEL.provider,
      modelId: FAKE_MODEL.id,
    });
    expect(store.getEntries()[1]).toMatchObject({
      type: "thinking_level_change",
      thinkingLevel: "off",
    });
    expect(storedMessages(store).map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(session.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(session.sessionId).toBe(store.getSessionId());
    expect(session.isStreaming).toBe(false);
    expect(ofType(events, "agent_end")).toMatchObject([{ willRetry: false }]);
  });

  it("restores the transcript of a store with history instead of recording a new session", () => {
    const store = SessionManager.inMemory();
    const oldAnswer = fakeAssistantMessage({ content: [{ type: "text", text: "old answer" }] });
    store.appendMessage(userMessage("old question"));
    store.appendMessage(oldAnswer);
    const { session } = createHarness(createFakeStreamFn([]), {}, store);

    expect(session.messages).toEqual([userMessage("old question"), oldAnswer]);
    // A transcript without a recorded thinking level gets one; no second model entry.
    expect(entryTypes(store)).toEqual(["message", "message", "thinking_level_change"]);

    const complete = SessionManager.inMemory();
    complete.appendModelChange(FAKE_MODEL.provider, FAKE_MODEL.id);
    complete.appendThinkingLevelChange("high");
    complete.appendMessage(userMessage("old question"));
    createHarness(createFakeStreamFn([]), {}, complete);
    expect(entryTypes(complete)).toEqual(["model_change", "thinking_level_change", "message"]);
  });

  it("ends a turn whose stream reports a missing key with that error, once, in the wording the reply layer parses", async () => {
    // No auth preflight, as in pi: the stream function raises it in the first turn.
    const missingKey =
      'No API key found for provider "parity". Auth store: /tmp/auth-profiles.json';
    const fake = createFakeStreamFn([errorResponse(missingKey), textResponse("never requested")]);
    const { session, store, events } = createHarness(fake);

    await session.prompt("hi");

    expect(fake.calls).toHaveLength(1);
    const final = session.messages.at(-1);
    expect(final).toMatchObject({
      role: "assistant",
      stopReason: "error",
      errorMessage: missingKey,
    });
    expect(storedMessages(store)).toEqual([expect.objectContaining({ role: "user" }), final]);
    expect(ofType(events, "agent_end")).toMatchObject([{ willRetry: false }]);
    // `buildMissingApiKeyFailureText` reads the provider from the first line.
    expect(
      MISSING_KEY_PATTERN.exec(
        final && final.role === "assistant" ? (final.errorMessage ?? "") : "",
      )?.[1],
    ).toBe("parity");
  });

  it("retries a transient failure with backoff and keeps every failed attempt in the store", async () => {
    const attempts = DEFAULT_RETRY_SETTINGS.maxRetries + 1;
    const fake = createFakeStreamFn(
      Array.from({ length: attempts }, () => errorResponse("500 parity boom")),
    );
    const { session, store, events } = createHarness(fake, { retry: { baseDelayMs: 5 } });

    await session.prompt("hi");

    expect(DEFAULT_RETRY_SETTINGS).toEqual({ enabled: true, maxRetries: 3, baseDelayMs: 2000 });
    expect(fake.calls).toHaveLength(4);
    expect(fake.calls.map((call) => roles(call.context.messages))).toEqual([
      ["user"],
      ["user"],
      ["user"],
      ["user"],
    ]);
    expect(
      ofType(events, "auto_retry_start").map((event) => [
        event.attempt,
        event.maxAttempts,
        event.delayMs,
      ]),
    ).toEqual([
      [1, 3, 5],
      [2, 3, 10],
      [3, 3, 20],
    ]);
    expect(ofType(events, "auto_retry_end")).toEqual([
      { type: "auto_retry_end", success: false, attempt: 3, finalError: "500 parity boom" },
    ]);
    expect(ofType(events, "agent_end").map((event) => event.willRetry)).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(storedMessages(store).map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "assistant",
      "assistant",
      "assistant",
    ]);
    // The model would see only the last failure.
    expect(session.agent.state.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
    ]);
  });

  it("stops retrying once an attempt succeeds", async () => {
    const fake = createFakeStreamFn([errorResponse("503 unavailable"), textResponse("back")]);
    const { session, store, events } = createHarness(fake);

    await session.prompt("hi");

    expect(fake.calls).toHaveLength(2);
    expect(roles(fake.calls[1]?.context.messages ?? [])).toEqual(["user"]);
    expect(ofType(events, "auto_retry_end")).toEqual([
      { type: "auto_retry_end", success: true, attempt: 1 },
    ]);
    expect(ofType(events, "agent_end").map((event) => event.willRetry)).toEqual([true, false]);
    expect(session.agent.state.messages.at(-1)).toMatchObject({
      role: "assistant",
      stopReason: "stop",
    });
    expect(storedMessages(store).map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "assistant",
    ]);
  });

  it.each([
    ["a provider quota error", "insufficient_quota: quota exceeded"],
    ["a context overflow", "prompt is too long: 213462 tokens > 200000 maximum"],
    ["an invalid request", "400 invalid request: bad role"],
  ])("does not retry %s", async (_label, errorMessage) => {
    const fake = createFakeStreamFn([errorResponse(errorMessage), textResponse("never requested")]);
    // A context overflow is not retried either: compaction handles it
    // (`session-compaction.test.ts`), so compaction is off here.
    const { session, store, events } = createHarness(fake, {
      compactionSettings: () => ({ ...DEFAULT_COMPACTION_SETTINGS, enabled: false }),
    });

    await session.prompt("hi");

    expect(fake.calls).toHaveLength(1);
    expect(ofType(events, "auto_retry_start")).toHaveLength(0);
    expect(ofType(events, "auto_retry_end")).toHaveLength(0);
    expect(ofType(events, "agent_end")).toMatchObject([{ willRetry: false }]);
    expect(storedMessages(store).map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(session.isStreaming).toBe(false);
  });

  it("cancels a pending retry on abort and reports it", async () => {
    const fake = createFakeStreamFn([
      errorResponse("500 parity boom"),
      textResponse("never requested"),
    ]);
    const { session, store, events } = createHarness(fake, { retry: { baseDelayMs: 60 } });

    const running = session.prompt("hi");
    await vi.waitFor(() => {
      expect(ofType(events, "auto_retry_start")).toHaveLength(1);
    });
    await session.abort();
    await running;

    expect(fake.calls).toHaveLength(1);
    expect(ofType(events, "auto_retry_end")).toEqual([
      { type: "auto_retry_end", success: false, attempt: 1, finalError: "Retry cancelled" },
    ]);
    expect(session.isStreaming).toBe(false);
    expect(storedMessages(store).map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  it("appends a custom message without starting a turn", async () => {
    const fake = createFakeStreamFn([textResponse("done")]);
    const { session, store, events } = createHarness(fake);

    await session.sendCustomMessage({
      customType: "parity-meta",
      content: "META-1",
      display: false,
    });

    expect(fake.calls).toHaveLength(0);
    expect(store.getEntries().at(-1)).toMatchObject({
      type: "custom_message",
      customType: "parity-meta",
      content: "META-1",
      display: false,
    });
    expect(ofType(events, "message_end").map((event) => event.message.role)).toEqual(["custom"]);

    // The next request carries it as a user message ahead of the prompt.
    await session.prompt("go");
    expect(fake.calls[0]?.context.messages).toEqual([
      expect.objectContaining({ role: "user", content: [{ type: "text", text: "META-1" }] }),
      expect.objectContaining({ role: "user", content: [{ type: "text", text: "go" }] }),
    ]);
  });

  it("starts a turn for a custom message that asks for one", async () => {
    const fake = createFakeStreamFn([textResponse("done")]);
    const { session, store } = createHarness(fake);

    await session.sendCustomMessage(
      { customType: "parity-meta", content: "META-1", display: false },
      { triggerTurn: true },
    );

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.context.messages).toEqual([
      expect.objectContaining({ role: "user", content: [{ type: "text", text: "META-1" }] }),
    ]);
    expect(entryTypes(store)).toEqual([
      "model_change",
      "thinking_level_change",
      "custom_message",
      "message",
    ]);
  });

  it("holds a custom message for the next prompt when told to", async () => {
    const fake = createFakeStreamFn([textResponse("done")]);
    const { session, store } = createHarness(fake);

    await session.sendCustomMessage(
      { customType: "parity-meta", content: "META-1", display: false },
      { deliverAs: "nextTurn" },
    );

    expect(entryTypes(store)).toEqual(["model_change", "thinking_level_change"]);
    await session.prompt("go");
    expect(fake.calls[0]?.context.messages?.map((message) => message.role)).toEqual([
      "user",
      "user",
    ]);
    expect(entryTypes(store)).toEqual([
      "model_change",
      "thinking_level_change",
      "message",
      "custom_message",
      "message",
    ]);
  });

  it("delivers a steering message queued mid-turn after the tool results", async () => {
    let live: EngineSession | undefined;
    const tool = createTestTool("tool", async () => {
      if (!live) {
        throw new Error("session not wired");
      }
      await live.steer("STEER-TEXT");
      return textToolResult("ok");
    });
    const fake = createFakeStreamFn([
      toolCallResponse([toolCall("c1", "tool")]),
      textResponse("done"),
    ]);
    const { session, store, events } = createHarness(fake, { tools: [tool] });
    live = session;

    await session.prompt("start");

    expect(roles(fake.calls[1]?.context.messages ?? [])).toEqual([
      "user",
      "assistant",
      "toolResult",
      "user",
    ]);
    expect(fake.calls[1]?.context.messages?.[3]).toEqual(
      expect.objectContaining({ role: "user", content: [{ type: "text", text: "STEER-TEXT" }] }),
    );
    expect(ofType(events, "queue_update").map((event) => [event.steering, event.followUp])).toEqual(
      [
        [["STEER-TEXT"], []],
        [[], []],
      ],
    );
    expect(storedMessages(store).map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "user",
      "assistant",
    ]);
  });

  it("queues messages sent mid-turn and refuses a plain second prompt", async () => {
    let live: EngineSession | undefined;
    const tool = createTestTool("tool", async () => {
      if (!live) {
        throw new Error("session not wired");
      }
      await expect(live.prompt("nope")).rejects.toThrow(/Specify streamingBehavior/u);
      await live.prompt("follow", { streamingBehavior: "followUp" });
      await live.sendCustomMessage({
        customType: "parity-meta",
        content: "STEER-META",
        display: false,
      });
      return textToolResult("ok");
    });
    const fake = createFakeStreamFn([
      toolCallResponse([toolCall("c1", "tool")]),
      textResponse("first answer"),
      textResponse("follow-up answer"),
    ]);
    const { session, store, events } = createHarness(fake, { tools: [tool] });
    live = session;

    await session.prompt("start");

    expect(fake.calls).toHaveLength(3);
    expect(roles(fake.calls[1]?.context.messages ?? [])).toEqual([
      "user",
      "assistant",
      "toolResult",
      "user",
    ]);
    expect(fake.calls[1]?.context.messages?.[3]).toEqual(
      expect.objectContaining({ content: [{ type: "text", text: "STEER-META" }] }),
    );
    expect(roles(fake.calls[2]?.context.messages ?? [])).toEqual([
      "user",
      "assistant",
      "toolResult",
      "user",
      "assistant",
      "user",
    ]);
    expect(fake.calls[2]?.context.messages?.[5]).toEqual(
      expect.objectContaining({ content: [{ type: "text", text: "follow" }] }),
    );
    expect(ofType(events, "queue_update").at(-1)).toEqual({
      type: "queue_update",
      steering: [],
      followUp: [],
    });
    expect(ofType(events, "agent_start")).toHaveLength(1);
    expect(entryTypes(store)).toEqual([
      "model_change",
      "thinking_level_change",
      "message",
      "message",
      "message",
      "custom_message",
      "message",
      "message",
      "message",
    ]);
  });

  it("abort ends the turn, persists the aborted reply and waits until the session is idle", async () => {
    const partial = fakeAssistantMessage({ content: [{ type: "text", text: "partial" }] });
    const aborted = fakeAssistantMessage({
      content: [{ type: "text", text: "partial" }],
      stopReason: "aborted",
    });
    const signals: Array<AbortSignal | undefined> = [];
    const streamFn: StreamFn = (_model, _context, options) => {
      signals.push(options?.signal);
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "start", partial });
      options?.signal?.addEventListener("abort", () => {
        stream.push({ type: "error", reason: "aborted", error: aborted });
      });
      return stream;
    };
    const { session, store } = createHarness(createFakeStreamFn([]), { streamFn });

    const running = session.prompt("abort me");
    await vi.waitFor(() => {
      expect(signals).toHaveLength(1);
    });
    await session.abort();
    await running;

    expect(signals[0]?.aborted).toBe(true);
    expect(session.isStreaming).toBe(false);
    expect(storedMessages(store)).toEqual([expect.objectContaining({ role: "user" }), aborted]);
    expect(session.messages.at(-1)).toEqual(aborted);
  });

  it("starts every prompt from the pinned base system prompt", async () => {
    const fake = createFakeStreamFn([textResponse("one"), textResponse("two")]);
    const { session } = createHarness(fake);
    session.setBaseSystemPrompt("PINNED");

    await session.prompt("one");
    // Whatever the previous turn left behind, the next one starts from the pin.
    session.agent.state.systemPrompt = "changed by a hook";
    await session.prompt("two");

    expect(fake.calls.map((call) => call.context.systemPrompt)).toEqual(["PINNED", "PINNED"]);
  });

  it("replays custom messages and compaction summaries from the store as user messages", async () => {
    const custom = SessionManager.inMemory();
    custom.appendCustomMessageEntry("parity-meta", "META-OLD", false);
    const firstFake = createFakeStreamFn([textResponse("done")]);
    const first = createHarness(firstFake, {}, custom);

    await first.session.prompt("next");

    expect(firstFake.calls[0]?.context.messages).toEqual([
      expect.objectContaining({ role: "user", content: [{ type: "text", text: "META-OLD" }] }),
      expect.objectContaining({ role: "user", content: [{ type: "text", text: "next" }] }),
    ]);

    const compacted = SessionManager.inMemory();
    const oldId = compacted.appendMessage(userMessage("old"));
    compacted.appendCompaction("SUMMARY-TEXT", oldId, 1000);
    const secondFake = createFakeStreamFn([textResponse("done")]);
    const second = createHarness(secondFake, {}, compacted);

    await second.session.prompt("after");

    expect(secondFake.calls[0]?.context.messages).toEqual([
      expect.objectContaining({
        role: "user",
        content: [
          {
            type: "text",
            text: COMPACTION_SUMMARY_PREFIX + "SUMMARY-TEXT" + COMPACTION_SUMMARY_SUFFIX,
          },
        ],
      }),
      userMessage("old"),
      expect.objectContaining({ role: "user", content: [{ type: "text", text: "after" }] }),
    ]);
  });

  it("clamps the thinking level to what the model supports and records the clamped one", () => {
    const plain = SessionManager.inMemory();
    const first = createHarness(createFakeStreamFn([]), { thinkingLevel: "high" }, plain);

    // A model without reasoning has a single level.
    expect(first.session.agent.state.thinkingLevel).toBe("off");
    expect(plain.getEntries()[1]).toMatchObject({
      type: "thinking_level_change",
      thinkingLevel: "off",
    });

    const capped = SessionManager.inMemory();
    const second = createHarness(
      createFakeStreamFn([]),
      {
        model: { ...FAKE_MODEL, reasoning: true, thinkingLevelMap: { xhigh: null } },
        thinkingLevel: "xhigh",
      },
      capped,
    );

    // An unsupported level steps down to the nearest one below.
    expect(second.session.agent.state.thinkingLevel).toBe("high");
    expect(capped.getEntries()[1]).toMatchObject({
      type: "thinking_level_change",
      thinkingLevel: "high",
    });
  });

  it("can be disposed more than once without throwing", () => {
    const { session } = createHarness(createFakeStreamFn([]));

    session.dispose();

    expect(() => session.dispose()).not.toThrow();
    expect(session.isStreaming).toBe(false);
  });
});
