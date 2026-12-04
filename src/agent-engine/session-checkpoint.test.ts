import type { AssistantMessageEvent, ToolCall } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import { SUMMARIZATION_SYSTEM_PROMPT } from "./compaction-utils.js";
import { DEFAULT_COMPACTION_SETTINGS } from "./compaction.js";
import { SessionManager } from "./session-store.js";
import { createEngineSession, type EngineSession, type EngineSessionOptions } from "./session.js";
import {
  createFakeStreamFn,
  createTestTool,
  errorResponse,
  FAKE_MODEL,
  textResponse,
  textToolResult,
  toolCallResponse,
} from "./test-helpers/fake-stream.js";
import type { LoopSessionEvent, StreamFn } from "./types.js";

/**
 * The `checkpoint` tool's compaction, between two steps of a run
 * (`agents.defaults.loop.checkpointTool`): the tool asks for it, the engine
 * summarizes the session with the tool's instructions, and the loop continues
 * from the summary. With nothing to cut, or when the summary fails, the loop
 * continues as it was.
 */

const INSTRUCTIONS = "Five sections, in order.";
/** The second turn's prompt; long enough that the cut lands on it. */
const LONG_PROMPT = "PARITY-CHECKPOINT-LINE ".repeat(600);
/** Small enough that the cut follows the sizes here, not the default window. */
const KEEP_LAST_EXCHANGE = { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 150 };

function ofType<T extends LoopSessionEvent["type"]>(
  events: LoopSessionEvent[],
  type: T,
): Extract<LoopSessionEvent, { type: T }>[] {
  return events.filter(
    (event): event is Extract<LoopSessionEvent, { type: T }> => event.type === type,
  );
}

const roles = (messages: Array<{ role: string }>): string[] =>
  messages.map((message) => message.role);

const checkpointCall: ToolCall = {
  type: "toolCall",
  id: "call-checkpoint",
  name: "checkpoint",
  arguments: {},
};

function createHarness(
  scripts: AssistantMessageEvent[][],
  overrides: Partial<EngineSessionOptions> = {},
) {
  const fake = createFakeStreamFn(scripts);
  let pending: string | undefined;
  const checkpoint = createTestTool("checkpoint", async () => {
    pending = INSTRUCTIONS;
    return textToolResult("Checkpoint taken");
  });
  const session = createEngineSession({
    model: FAKE_MODEL,
    thinkingLevel: "off",
    tools: [checkpoint],
    sessionManager: SessionManager.inMemory(),
    streamFn: fake.streamFn,
    retry: { baseDelayMs: 5 },
    compactionSettings: () => KEEP_LAST_EXCHANGE,
    takeCheckpointRequest: () => {
      const taken = pending;
      pending = undefined;
      return taken;
    },
    ...overrides,
  });
  const events: LoopSessionEvent[] = [];
  session.subscribe((event) => {
    events.push(event);
  });
  return { session, store: session.sessionManager as SessionManager, events, fake };
}

const messageEntries = (store: SessionManager) =>
  store.getEntries().filter((entry) => entry.type === "message");
const compactionEntries = (store: SessionManager) =>
  store.getEntries().filter((entry) => entry.type === "compaction");
const promptText = (fake: ReturnType<typeof createHarness>["fake"], index: number): string => {
  const content = fake.calls[index]?.context.messages[0]?.content;
  if (typeof content === "string") {
    return content;
  }
  return Array.isArray(content) && content[0]?.type === "text" ? content[0].text : "";
};

describe("a checkpoint between two steps of a run", () => {
  it("summarizes the earlier turns with the tool's instructions and continues from the summary", async () => {
    const { session, store, events, fake } = createHarness([
      textResponse("First answer"),
      toolCallResponse([checkpointCall]),
      textResponse("SUMMARY"),
      textResponse("Final answer"),
    ]);
    await session.prompt("first question");
    await session.prompt(LONG_PROMPT);

    // Turn 1; turn 2's tool call; one summary request; the answer from the summary
    expect(fake.calls).toHaveLength(4);
    expect(fake.calls[2]?.context.systemPrompt).toBe(SUMMARIZATION_SYSTEM_PROMPT);
    expect(promptText(fake, 2)).toContain(`Additional focus: ${INSTRUCTIONS}`);
    expect(promptText(fake, 2)).toContain("first question");
    expect(promptText(fake, 2)).toContain("First answer");
    expect(promptText(fake, 2)).not.toContain(LONG_PROMPT);
    expect(ofType(events, "compaction_start")).toMatchObject([{ reason: "checkpoint" }]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "checkpoint", aborted: false, willRetry: false, result: { summary: "SUMMARY" } },
    ]);
    // The cut landed on the second turn's prompt; the tool call and its result stay
    expect(compactionEntries(store)).toMatchObject([
      { summary: "SUMMARY", firstKeptEntryId: messageEntries(store).at(2)?.id, fromHook: false },
    ]);
    expect(roles(session.messages)).toEqual([
      "compactionSummary",
      "user",
      "assistant",
      "toolResult",
      "assistant",
    ]);
    expect(roles(fake.calls[3]?.context.messages ?? [])).toEqual([
      "user",
      "user",
      "assistant",
      "toolResult",
    ]);
    expect(session.isCompacting).toBe(false);
  });

  it("summarizes the first part of the turn when the checkpoint comes in the middle of one", async () => {
    // One turn, a large tool result, then the checkpoint: the turn is split, and
    // its first part is what the summary describes
    const fake = createFakeStreamFn([
      toolCallResponse([{ type: "toolCall", id: "call-read", name: "read", arguments: {} }]),
      toolCallResponse([checkpointCall]),
      textResponse("TURN PREFIX SUMMARY"),
      textResponse("Final answer"),
    ]);
    let pending: string | undefined;
    const session = createEngineSession({
      model: FAKE_MODEL,
      thinkingLevel: "off",
      tools: [
        createTestTool("read", async () => textToolResult("PARITY-CHECKPOINT-READ ".repeat(600))),
        createTestTool("checkpoint", async () => {
          pending = INSTRUCTIONS;
          return textToolResult("Checkpoint taken");
        }),
      ],
      sessionManager: SessionManager.inMemory(),
      streamFn: fake.streamFn,
      retry: { baseDelayMs: 5 },
      compactionSettings: () => KEEP_LAST_EXCHANGE,
      takeCheckpointRequest: () => {
        const taken = pending;
        pending = undefined;
        return taken;
      },
    });
    const events: LoopSessionEvent[] = [];
    session.subscribe((event) => {
      events.push(event);
    });
    const store = session.sessionManager as SessionManager;

    await session.prompt("read the notes, then take stock");

    expect(fake.calls).toHaveLength(4);
    // The summary request describes the first part of the turn, the large result included
    expect(promptText(fake, 2)).toContain("read the notes, then take stock");
    expect(promptText(fake, 2)).toContain("PARITY-CHECKPOINT-READ");
    expect(compactionEntries(store)).toMatchObject([
      {
        summary: expect.stringContaining("TURN PREFIX SUMMARY"),
        // The checkpoint's own request is the first entry kept
        firstKeptEntryId: messageEntries(store).at(3)?.id,
      },
    ]);
    expect(roles(session.messages)).toEqual([
      "compactionSummary",
      "assistant",
      "toolResult",
      "assistant",
    ]);
    // The answer is written from the summary; the large result left the context
    const finalRequest = JSON.stringify(fake.calls[3]?.context.messages);
    expect(finalRequest).toContain("TURN PREFIX SUMMARY");
    expect(finalRequest).not.toContain("PARITY-CHECKPOINT-READ");
    expect(ofType(events, "compaction_end")).toMatchObject([
      {
        reason: "checkpoint",
        aborted: false,
        result: { summary: expect.stringContaining("TURN PREFIX SUMMARY") },
      },
    ]);
  });

  it("asks no model when there is nothing to cut, and the loop goes on as it was", async () => {
    const { session, store, events, fake } = createHarness([
      toolCallResponse([checkpointCall]),
      textResponse("Final answer"),
    ]);
    await session.prompt("only question");

    expect(fake.calls).toHaveLength(2);
    expect(compactionEntries(store)).toHaveLength(0);
    expect(ofType(events, "compaction_start")).toMatchObject([{ reason: "checkpoint" }]);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "checkpoint", result: undefined, aborted: false, willRetry: false },
    ]);
    expect(roles(session.messages)).toEqual(["user", "assistant", "toolResult", "assistant"]);
  });

  it("reports a failed summary request and continues from the context as it was", async () => {
    const { session, store, events, fake } = createHarness([
      textResponse("First answer"),
      toolCallResponse([checkpointCall]),
      errorResponse("boom"),
      textResponse("Final answer"),
    ]);
    await session.prompt("first question");
    await session.prompt(LONG_PROMPT);

    expect(compactionEntries(store)).toHaveLength(0);
    expect(ofType(events, "compaction_end")).toMatchObject([
      {
        reason: "checkpoint",
        aborted: false,
        errorMessage: "Checkpoint compaction failed: Summarization failed: boom",
      },
    ]);
    expect(fake.calls).toHaveLength(4);
    // The context the tool call was answered from, plus the tool exchange
    expect(fake.calls[3]?.context.messages.slice(0, 3)).toEqual(fake.calls[1]?.context.messages);
    expect(roles(fake.calls[3]?.context.messages ?? [])).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "toolResult",
    ]);
    expect(session.isCompacting).toBe(false);
  });

  it("appends nothing when the compaction is aborted, and the loop goes on", async () => {
    const fake = createFakeStreamFn([
      textResponse("First answer"),
      toolCallResponse([checkpointCall]),
      textResponse("LATE SUMMARY"),
      textResponse("Final answer"),
    ]);
    let pending: string | undefined;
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
      model: FAKE_MODEL,
      thinkingLevel: "off",
      tools: [
        createTestTool("checkpoint", async () => {
          pending = INSTRUCTIONS;
          return textToolResult("Checkpoint taken");
        }),
      ],
      sessionManager: SessionManager.inMemory(),
      streamFn: aborting,
      retry: { baseDelayMs: 5 },
      compactionSettings: () => KEEP_LAST_EXCHANGE,
      takeCheckpointRequest: () => {
        const taken = pending;
        pending = undefined;
        return taken;
      },
    });
    const events: LoopSessionEvent[] = [];
    session.subscribe((event) => {
      events.push(event);
    });

    await session.prompt("first question");
    await session.prompt(LONG_PROMPT);

    expect(summarySignal?.aborted).toBe(true);
    expect(compactionEntries(session.sessionManager as SessionManager)).toHaveLength(0);
    expect(ofType(events, "compaction_end")).toMatchObject([
      { reason: "checkpoint", result: undefined, aborted: true, willRetry: false },
    ]);
    expect(fake.calls).toHaveLength(4);
    expect(fake.calls[3]?.context.messages.slice(0, 3)).toEqual(fake.calls[1]?.context.messages);
    expect(session.isCompacting).toBe(false);
  });
});
