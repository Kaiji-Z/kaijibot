import type {
  AssistantMessage,
  ToolCall,
  ToolResultMessage,
  Usage,
} from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import {
  calculateContextTokens,
  estimateContextTokens,
  estimateTokens,
  resolveCompactionTrigger,
  shouldCompact,
} from "./compaction-trigger.js";
import {
  SUMMARIZATION_SYSTEM_PROMPT,
  computeFileLists,
  createFileOps,
  serializeConversation,
} from "./compaction-utils.js";
import {
  DEFAULT_COMPACTION_SETTINGS,
  SUMMARIZATION_PROMPT,
  TURN_PREFIX_SUMMARIZATION_PROMPT,
  UPDATE_SUMMARIZATION_PROMPT,
  SummaryIncompleteError,
  compact,
  findCutPoint,
  prepareCompaction,
  type CompactionPreparation,
  type SummaryRequest,
} from "./compaction.js";
import { SessionManager } from "./session-store.js";
import {
  createFakeStreamFn,
  cutoffResponse,
  errorResponse,
  FAKE_MODEL,
  fakeAssistantMessage,
  fakeUsage,
  textResponse,
  type FakeStreamFn,
} from "./test-helpers/fake-stream.js";
import type { AgentMessage, SessionEntry, StreamFn, UserMessage } from "./types.js";

const user = (text: string, timestamp = 1): UserMessage => ({
  role: "user",
  content: text,
  timestamp,
});

function assistantReply(
  params: {
    text?: string;
    usage?: Usage;
    stopReason?: AssistantMessage["stopReason"];
    errorMessage?: string;
    timestamp?: number;
    model?: string;
    toolCalls?: ToolCall[];
  } = {},
): AssistantMessage {
  return {
    role: "assistant",
    content: params.toolCalls
      ? params.toolCalls
      : params.text === undefined
        ? []
        : [{ type: "text", text: params.text }],
    api: FAKE_MODEL.api,
    provider: FAKE_MODEL.provider,
    model: params.model ?? FAKE_MODEL.id,
    usage: params.usage ?? fakeUsage(1, 1),
    stopReason: params.stopReason ?? "stop",
    errorMessage: params.errorMessage,
    timestamp: params.timestamp ?? 2,
  };
}

const toolResult = (text: string, timestamp = 3): ToolResultMessage => ({
  role: "toolResult",
  toolCallId: "call-1",
  toolName: "read",
  content: [{ type: "text", text }],
  isError: false,
  timestamp,
});

const readCall = (path: string): ToolCall => ({
  type: "toolCall",
  id: "call-1",
  name: "read",
  arguments: { path },
});

const editCall = (path: string): ToolCall => ({
  type: "toolCall",
  id: "call-2",
  name: "edit",
  arguments: { path },
});

/** An in-memory session holding exactly these messages. */
function sessionOf(...messages: AgentMessage[]): SessionManager {
  const store = SessionManager.inMemory();
  for (const message of messages) {
    if (
      message.role === "user" ||
      message.role === "assistant" ||
      message.role === "toolResult" ||
      message.role === "custom"
    ) {
      store.appendMessage(message);
    }
  }
  return store;
}

/** The text a message carries; "" for tool calls only and for messages without text. */
function textOf(message: AgentMessage): string {
  const content =
    message.role === "assistant"
      ? message.content
      : message.role === "user" || message.role === "toolResult" || message.role === "custom"
        ? message.content
        : undefined;
  if (content === undefined) {
    return "";
  }
  if (typeof content === "string") {
    return content;
  }
  const texts: string[] = [];
  for (const block of content) {
    if (block.type === "text") {
      texts.push(block.text);
    }
  }
  return texts.join("");
}

const WINDOW_32K = { ...FAKE_MODEL, contextWindow: 32_000 };
const OVERFLOW_ERROR = "prompt is too long: 40000 tokens > 32000 maximum";

describe("shouldCompact", () => {
  const settings = { ...DEFAULT_COMPACTION_SETTINGS, reserveTokens: 16_384 };

  it("asks for a compaction once the context leaves less than the reserve", () => {
    // 32000 - 16384 = 15616
    expect(shouldCompact(15_616, 32_000, settings)).toBe(false);
    expect(shouldCompact(15_617, 32_000, settings)).toBe(true);
  });

  it("never does while disabled", () => {
    expect(shouldCompact(1_000_000, 32_000, { ...settings, enabled: false })).toBe(false);
  });
});

describe("token estimation", () => {
  it("prefers the reported total and adds the parts when there is none", () => {
    const usage = { ...fakeUsage(10, 5), cacheRead: 2, cacheWrite: 3 };
    expect(calculateContextTokens(usage)).toBe(15);
    expect(calculateContextTokens({ ...usage, totalTokens: 0 })).toBe(20);
  });

  it("estimates four characters per token and 4800 per image", () => {
    expect(estimateTokens(user("abcd"))).toBe(1);
    expect(
      estimateTokens({
        role: "user",
        content: [
          { type: "text", text: "abcd" },
          { type: "image", data: "", mimeType: "image/png" },
        ],
        timestamp: 1,
      }),
    ).toBe(1_201);
    // "abcd" + "abc" + "read" + {"path":"x"} = 23 characters
    expect(
      estimateTokens({
        ...assistantReply(),
        content: [
          { type: "text", text: "abcd" },
          { type: "thinking", thinking: "abc" },
          readCall("x"),
        ],
      }),
    ).toBe(6);
    expect(estimateTokens(toolResult("abcd"))).toBe(1);
    expect(
      estimateTokens({
        role: "compactionSummary",
        summary: "abcd",
        tokensBefore: 1,
        timestamp: 1,
      }),
    ).toBe(1);
  });

  it("starts from the last assistant usage that can be trusted", () => {
    const estimate = estimateContextTokens([
      user("hello"),
      assistantReply({ usage: fakeUsage(100, 10) }),
      assistantReply({ stopReason: "error", errorMessage: "HTTP 503" }),
      user("ab cd"),
    ]);

    expect(estimate).toEqual({
      tokens: 112,
      usageTokens: 110,
      trailingTokens: 2,
      lastUsageIndex: 1,
    });
  });

  it("estimates every message when no reply reported usage", () => {
    expect(
      estimateContextTokens([user("abcd"), assistantReply({ stopReason: "aborted" })]),
    ).toEqual({ tokens: 1, usageTokens: 0, trailingTokens: 1, lastUsageIndex: null });
  });
});

describe("findCutPoint", () => {
  it("never cuts at a tool result, even when the budget runs out on it", () => {
    const store = sessionOf(user("q".repeat(400)));
    store.appendMessage(assistantReply({ toolCalls: [readCall("notes.md")] }));
    store.appendMessage(toolResult("r".repeat(400)));
    store.appendMessage(assistantReply({ text: "final" }));
    const entries = store.getBranch();

    // The budget is spent on the tool result (index 2); the cut moves to the
    // next valid point, the assistant after it, which splits the turn.
    expect(findCutPoint(entries, 0, entries.length, 50)).toEqual({
      firstKeptEntryIndex: 3,
      turnStartIndex: 0,
      isSplitTurn: true,
    });
  });

  it("cuts at a user message without splitting the turn", () => {
    const store = sessionOf(user("q".repeat(400)), assistantReply({ text: "a" }));
    store.appendMessage(user("next"));
    store.appendMessage(assistantReply({ text: "ok" }));
    const entries = store.getBranch();

    // Two tokens ("ok" and "next") are kept, so the cut lands on the question
    expect(findCutPoint(entries, 0, entries.length, 2)).toEqual({
      firstKeptEntryIndex: 2,
      turnStartIndex: -1,
      isSplitTurn: false,
    });
    // One token less, and the cut falls on the answer inside the first turn
    expect(findCutPoint(entries, 0, entries.length, 3)).toEqual({
      firstKeptEntryIndex: 1,
      turnStartIndex: 0,
      isSplitTurn: true,
    });
  });

  it("moves the entries that are not messages with what follows them", () => {
    const store = sessionOf(user("q".repeat(400)), assistantReply({ text: "a" }));
    store.appendCustomEntry("note");
    store.appendMessage(user("next"));
    store.appendMessage(assistantReply({ text: "ok" }));
    const entries = store.getBranch();
    expect(entries[2]?.type).toBe("custom");

    expect(findCutPoint(entries, 0, entries.length, 2).firstKeptEntryIndex).toBe(2);
  });

  it("keeps everything from the start when there is nothing to cut", () => {
    const store = SessionManager.inMemory();
    store.appendCustomEntry("note");
    const entries = store.getBranch();

    expect(findCutPoint(entries, 0, entries.length, 10)).toEqual({
      firstKeptEntryIndex: 0,
      turnStartIndex: -1,
      isSplitTurn: false,
    });
  });
});

describe("resolveCompactionTrigger", () => {
  const decide = (overrides: Partial<Parameters<typeof resolveCompactionTrigger>[0]> = {}) =>
    resolveCompactionTrigger({
      message: assistantReply({ usage: fakeUsage(20_000, 100) }),
      messages: [user("first question"), assistantReply({ usage: fakeUsage(20_000, 100) })],
      branch: [],
      model: WINDOW_32K,
      settings: DEFAULT_COMPACTION_SETTINGS,
      skipAbortedCheck: true,
      overflowRecoveryAttempted: false,
      ...overrides,
    });

  it("asks for a threshold compaction once the reported context passes the reserve", () => {
    expect(decide()).toEqual({ kind: "threshold" });
    expect(decide({ message: assistantReply({ usage: fakeUsage(15_616, 0) }) })).toEqual({
      kind: "none",
    });
    expect(decide({ message: assistantReply({ usage: fakeUsage(15_617, 0) }) })).toEqual({
      kind: "threshold",
    });
  });

  it("does nothing while compaction is disabled", () => {
    expect(decide({ settings: { ...DEFAULT_COMPACTION_SETTINGS, enabled: false } })).toEqual({
      kind: "none",
    });
  });

  it("leaves an aborted reply alone at the end of a run and measures it before a prompt", () => {
    const aborted = assistantReply({ usage: fakeUsage(20_000, 0), stopReason: "aborted" });

    expect(decide({ message: aborted })).toEqual({ kind: "none" });
    expect(decide({ message: aborted, skipAbortedCheck: false })).toEqual({ kind: "threshold" });
  });

  it("treats a context overflow as one only for the model that reported it", () => {
    const overflow = assistantReply({ stopReason: "error", errorMessage: OVERFLOW_ERROR });

    expect(decide({ message: overflow })).toEqual({ kind: "overflow", alreadyAttempted: false });
    expect(decide({ message: overflow, overflowRecoveryAttempted: true })).toEqual({
      kind: "overflow",
      alreadyAttempted: true,
    });
    // A reply that silently used more than the window counts as an overflow too
    expect(decide({ message: assistantReply({ usage: fakeUsage(40_000, 5) }) })).toEqual({
      kind: "overflow",
      alreadyAttempted: false,
    });
    const small = [user("q"), assistantReply({ usage: fakeUsage(10, 0) })];
    expect(decide({ message: { ...overflow, model: "other-model" }, messages: small })).toEqual({
      kind: "none",
    });
  });

  it("ignores a reply from before the latest compaction", () => {
    const store = sessionOf(user("q"), assistantReply({ usage: fakeUsage(20_000, 0) }));
    store.appendCompaction("OLD", store.getBranch()[0]?.id ?? "", 20_000);
    const branch = store.getBranch();

    expect(decide({ message: assistantReply({ timestamp: 2 }), branch })).toEqual({
      kind: "none",
    });
    expect(
      decide({
        message: assistantReply({
          usage: fakeUsage(20_000, 0),
          timestamp: Date.now() + 60_000,
        }),
        branch,
      }),
    ).toEqual({ kind: "threshold" });
  });

  it("sizes an error reply from the last reply that reported usage", () => {
    const failure = assistantReply({ stopReason: "error", errorMessage: "HTTP 503" });
    const reported = assistantReply({ usage: fakeUsage(20_000, 0) });
    const store = sessionOf(user("q"));
    store.appendCompaction("OLD", store.getBranch()[0]?.id ?? "", 20_000);

    expect(decide({ message: failure, messages: [user("q"), reported, failure] })).toEqual({
      kind: "threshold",
    });
    // No reply ever reported usage: nothing to go by
    expect(decide({ message: failure, messages: [user("q"), failure] })).toEqual({
      kind: "none",
    });
    // Usage from before a compaction describes the old, larger context
    expect(
      decide({
        message: failure,
        messages: [user("q"), reported, failure],
        branch: store.getBranch(),
      }),
    ).toEqual({ kind: "none" });
  });
});

describe("prepareCompaction", () => {
  it("keeps a session that is too short to cut, so there is nothing to summarize", () => {
    const store = sessionOf(
      user("first question"),
      assistantReply({ text: "First answer", usage: fakeUsage(20_000, 100) }),
    );
    const branch = store.getBranch();

    const preparation = prepareCompaction(branch, DEFAULT_COMPACTION_SETTINGS);

    expect(preparation).toMatchObject({
      firstKeptEntryId: branch[0]?.id,
      messagesToSummarize: [],
      turnPrefixMessages: [],
      isSplitTurn: false,
      tokensBefore: 20_100,
      previousSummary: undefined,
      fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      settings: DEFAULT_COMPACTION_SETTINGS,
    });
  });

  it("has nothing to do when the branch ends with a compaction", () => {
    const store = sessionOf(user("q"));
    store.appendCompaction("OLD", store.getBranch()[0]?.id ?? "", 10);

    expect(prepareCompaction(store.getBranch(), DEFAULT_COMPACTION_SETTINGS)).toBeUndefined();
  });

  it("summarizes only what came since the previous compaction, updating its summary", () => {
    const store = sessionOf(user("q1"), assistantReply({ text: "a1" }));
    const secondQuestion = store.appendMessage(user("q2"));
    store.appendMessage(assistantReply({ text: "a2" }));
    store.appendCompaction("OLD SUMMARY", secondQuestion, 10, {
      readFiles: ["old.md"],
      modifiedFiles: ["gone.md"],
    });
    store.appendMessage(user("q3"));
    store.appendMessage(
      assistantReply({ toolCalls: [readCall("notes.md"), editCall("notes.md")] }),
    );
    store.appendMessage(toolResult("r"));
    const lastQuestion = store.appendMessage(user("q4"));
    store.appendMessage(assistantReply({ text: "a4" }));

    // One token ("a4") is kept, so the cut lands on the question before it
    const preparation = prepareCompaction(store.getBranch(), {
      ...DEFAULT_COMPACTION_SETTINGS,
      keepRecentTokens: 2,
    });

    expect(preparation).toMatchObject({
      firstKeptEntryId: lastQuestion,
      previousSummary: "OLD SUMMARY",
      isSplitTurn: false,
    });
    // The compaction entry itself is never summarized
    expect(preparation?.messagesToSummarize.map(textOf)).toEqual(["q2", "a2", "q3", "", "r"]);
    // The files of the previous compaction carry over
    expect([...(preparation?.fileOps.read ?? [])]).toEqual(["old.md", "notes.md"]);
    expect([...(preparation?.fileOps.edited ?? [])]).toEqual(["gone.md", "notes.md"]);
  });

  it("describes the cut-away part of a split turn separately", () => {
    const store = sessionOf(user("q".repeat(400)));
    store.appendMessage(assistantReply({ toolCalls: [readCall("notes.md")] }));
    store.appendMessage(toolResult("r".repeat(400)));
    store.appendMessage(assistantReply({ text: "final" }));

    const preparation = prepareCompaction(store.getBranch(), {
      ...DEFAULT_COMPACTION_SETTINGS,
      keepRecentTokens: 50,
    });

    expect(preparation).toMatchObject({ isSplitTurn: true, messagesToSummarize: [] });
    expect(preparation?.turnPrefixMessages.map(textOf)).toEqual([
      "q".repeat(400),
      "",
      "r".repeat(400),
    ]);
    // The tool call sits in the turn prefix, so its file is recorded
    expect([...(preparation?.fileOps.read ?? [])]).toEqual(["notes.md"]);
  });
});

function preparation(overrides: Partial<CompactionPreparation> = {}): CompactionPreparation {
  return {
    firstKeptEntryId: "kept-1",
    messagesToSummarize: [],
    turnPrefixMessages: [],
    isSplitTurn: false,
    tokensBefore: 42,
    previousSummary: undefined,
    fileOps: createFileOps(),
    settings: DEFAULT_COMPACTION_SETTINGS,
    ...overrides,
  };
}

function request(streamFn: StreamFn, overrides: Partial<SummaryRequest> = {}): SummaryRequest {
  return {
    model: FAKE_MODEL,
    reserveTokens: 16_384,
    signal: new AbortController().signal,
    thinkingLevel: "off",
    streamFn,
    ...overrides,
  };
}

/** The text of the request's only user message. */
function promptText(fake: FakeStreamFn, index = 0): string {
  const call = fake.calls[index];
  const content = call?.context.messages[0]?.content;
  return Array.isArray(content) && content[0]?.type === "text" ? content[0].text : "";
}

describe("compact", () => {
  const conversation = [user("hello"), assistantReply({ text: "hi there", timestamp: 5 })];

  it("asks the model for a structured summary of the conversation as text", async () => {
    const fake = createFakeStreamFn([textResponse("SUMMARY")]);

    const result = await compact(
      preparation({ messagesToSummarize: conversation }),
      request(fake.streamFn, { apiKey: "key", headers: { "x-test": "1" } }),
    );

    const call = fake.calls[0];
    expect(call?.context.systemPrompt).toBe(SUMMARIZATION_SYSTEM_PROMPT);
    const text = promptText(fake);
    expect(
      text.startsWith(
        "<conversation>\n[User]: hello\n\n[Assistant]: hi there\n</conversation>\n\n",
      ),
    ).toBe(true);
    expect(text).toContain(
      "The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.\n\nUse this EXACT format:",
    );
    expect(
      text.endsWith(
        "Keep each section concise. Preserve exact file paths, function names, and error messages.",
      ),
    ).toBe(true);
    // 80% of the reserve, capped at what the model can answer in
    expect(call?.options).toMatchObject({
      maxTokens: 4_096,
      apiKey: "key",
      headers: { "x-test": "1" },
    });
    expect(call?.options?.reasoning).toBeUndefined();
    expect(result).toEqual({
      summary: "SUMMARY",
      firstKeptEntryId: "kept-1",
      tokensBefore: 42,
      details: { readFiles: [], modifiedFiles: [] },
    });
  });

  it("updates the previous summary instead of writing a new one", async () => {
    const fake = createFakeStreamFn([textResponse("UPDATED")]);

    await compact(
      preparation({ messagesToSummarize: conversation, previousSummary: "OLD" }),
      request(fake.streamFn),
    );

    expect(
      promptText(fake).startsWith(
        "<conversation>\n[User]: hello\n\n[Assistant]: hi there\n</conversation>\n\n<previous-summary>\nOLD\n</previous-summary>\n\nThe messages above are NEW conversation messages to incorporate into the existing summary",
      ),
    ).toBe(true);
  });

  it("adds the focus the caller asked for and lists the files at the end", async () => {
    const fake = createFakeStreamFn([textResponse("SUMMARY")]);
    const fileOps = createFileOps();
    fileOps.read.add("z.txt");
    fileOps.read.add("a.txt");
    fileOps.written.add("b.txt");
    fileOps.edited.add("a.txt");

    const result = await compact(
      preparation({ messagesToSummarize: conversation, fileOps }),
      request(fake.streamFn),
      "the migration",
    );

    expect(promptText(fake)).toContain("\n\nAdditional focus: the migration");
    expect(result.summary).toBe(
      "SUMMARY\n\n<read-files>\nz.txt\n</read-files>\n\n<modified-files>\na.txt\nb.txt\n</modified-files>",
    );
    expect(result.details).toEqual({ readFiles: ["z.txt"], modifiedFiles: ["a.txt", "b.txt"] });
  });

  it("adds the focus to the prefix summary of a split turn too", async () => {
    const fake = createFakeStreamFn([textResponse("HISTORY"), textResponse("PREFIX")]);

    await compact(
      preparation({
        messagesToSummarize: conversation,
        turnPrefixMessages: [user("the part that was cut")],
        isSplitTurn: true,
      }),
      request(fake.streamFn),
      "five sections",
    );

    expect(promptText(fake)).toContain("\n\nAdditional focus: five sections");
    expect(promptText(fake, 1).endsWith("\n\nAdditional focus: five sections")).toBe(true);
  });

  it("summarizes the prefix of a split turn in a second, shorter request", async () => {
    const fake = createFakeStreamFn([textResponse("HISTORY"), textResponse("PREFIX")]);

    const result = await compact(
      preparation({
        messagesToSummarize: conversation,
        turnPrefixMessages: [user("the part that was cut")],
        isSplitTurn: true,
        previousSummary: "OLD",
      }),
      request(fake.streamFn, { model: { ...FAKE_MODEL, maxTokens: 100_000 } }),
    );

    expect(fake.calls.map((call) => call.options?.maxTokens)).toEqual([13_107, 8_192]);
    expect(promptText(fake).startsWith("<conversation>\n[User]: hello")).toBe(true);
    const prefix = promptText(fake, 1);
    expect(
      prefix.startsWith(
        "<conversation>\n[User]: the part that was cut\n</conversation>\n\nThis is the PREFIX of a turn",
      ),
    ).toBe(true);
    expect(
      prefix.endsWith("Be concise. Focus on what's needed to understand the kept suffix."),
    ).toBe(true);
    expect(result.summary).toBe("HISTORY\n\n---\n\n**Turn Context (split turn):**\n\nPREFIX");
  });

  it("says so when there was no history before a split turn", async () => {
    const fake = createFakeStreamFn([textResponse("PREFIX")]);

    const result = await compact(
      preparation({ turnPrefixMessages: [user("cut")], isSplitTurn: true }),
      request(fake.streamFn),
    );

    expect(fake.calls).toHaveLength(1);
    expect(result.summary).toBe(
      "No prior history.\n\n---\n\n**Turn Context (split turn):**\n\nPREFIX",
    );
  });

  it("fails with the model's reason when the summary request errors", async () => {
    const fake = createFakeStreamFn([errorResponse("boom")]);

    await expect(
      compact(preparation({ messagesToSummarize: conversation }), request(fake.streamFn)),
    ).rejects.toThrow("Summarization failed: boom");
  });

  it("sends the thinking level for a reasoning model", async () => {
    const fake = createFakeStreamFn([textResponse("SUMMARY")]);

    await compact(
      preparation({ messagesToSummarize: conversation }),
      request(fake.streamFn, {
        model: { ...FAKE_MODEL, reasoning: true },
        thinkingLevel: "high",
      }),
    );

    expect(fake.calls[0]?.options?.reasoning).toBe("high");
  });
});

describe("a summary the model cut off at its output limit", () => {
  const conversation = [user("hello"), assistantReply({ text: "hi there", timestamp: 5 })];
  // An output limit above the whole reserve, so it is not what bounds a retry.
  const roomy = { ...FAKE_MODEL, maxTokens: 100_000 };
  /** The guard on, in a turn that thinks: the case the guard is for. */
  const guarded = (fake: FakeStreamFn): SummaryRequest => ({
    ...request(fake.streamFn, { model: { ...roomy, reasoning: true }, thinkingLevel: "high" }),
    summaryTruncationGuard: true,
  });

  it("is used as it came while the guard is off, as pi 0.79.4 did", async () => {
    const fake = createFakeStreamFn([cutoffResponse("## Goal\nhalf a summ")]);

    const result = await compact(
      preparation({ messagesToSummarize: conversation }),
      request(fake.streamFn, { model: roomy }),
    );

    expect(result.summary).toContain("## Goal\nhalf a summ");
    expect(fake.calls).toHaveLength(1);
  });

  it("is asked again without reasoning and with the whole reserve", async () => {
    const fake = createFakeStreamFn([
      cutoffResponse("## Goal\nhalf a summ"),
      textResponse("WHOLE"),
    ]);

    const result = await compact(preparation({ messagesToSummarize: conversation }), guarded(fake));

    expect(result.summary).toContain("WHOLE");
    expect(result.summary).not.toContain("half a summ");
    // pi's request first: 80% of the reserve, at the turn's thinking level
    expect(fake.calls[0]?.options).toMatchObject({ maxTokens: 13_107, reasoning: "high" });
    // Then the same request with reasoning off and the whole reserve to write in
    expect(fake.calls[1]?.options).toMatchObject({ maxTokens: 16_384 });
    expect(fake.calls[1]?.options?.reasoning).toBeUndefined();
    expect(fake.calls[1]?.context.systemPrompt).toBe(SUMMARIZATION_SYSTEM_PROMPT);
    expect(promptText(fake, 1)).toBe(promptText(fake));
  });

  it("counts a summary that came back without text as cut off too", async () => {
    const fake = createFakeStreamFn([textResponse("  \n"), textResponse("WHOLE")]);

    const result = await compact(preparation({ messagesToSummarize: conversation }), guarded(fake));

    expect(result.summary).toContain("WHOLE");
    expect(fake.calls).toHaveLength(2);
  });

  it("asks for the prefix of a split turn again as well", async () => {
    const fake = createFakeStreamFn([
      textResponse("HISTORY"),
      cutoffResponse("PRE"),
      textResponse("PREFIX"),
    ]);

    const result = await compact(
      preparation({
        messagesToSummarize: conversation,
        turnPrefixMessages: [user("the part that was cut")],
        isSplitTurn: true,
      }),
      guarded(fake),
    );

    expect(result.summary).toBe("HISTORY\n\n---\n\n**Turn Context (split turn):**\n\nPREFIX");
    // The prefix had half the reserve to itself; its retry gets the whole of it
    expect(fake.calls.map((call) => call.options?.maxTokens)).toEqual([13_107, 8_192, 16_384]);
  });

  it("fails the compaction when the summary is cut off again", async () => {
    const fake = createFakeStreamFn([
      cutoffResponse("## Goal\nhalf"),
      cutoffResponse("## Goal\nhalf"),
    ]);

    const attempt = compact(preparation({ messagesToSummarize: conversation }), guarded(fake));

    await expect(attempt).rejects.toBeInstanceOf(SummaryIncompleteError);
    await expect(attempt).rejects.toThrow("Summarization hit the output cap (16384 tokens)");
    expect(fake.calls).toHaveLength(2);
  });

  it("fails it as well when the retry comes back without text", async () => {
    const fake = createFakeStreamFn([textResponse(""), textResponse("")]);

    const attempt = compact(preparation({ messagesToSummarize: conversation }), guarded(fake));

    await expect(attempt).rejects.toThrow("Summarization returned no text");
    expect(fake.calls).toHaveLength(2);
  });

  it("does not ask again when a retry could differ in nothing", async () => {
    // Thinking is off already, and the model's output limit is below the whole reserve.
    const fake = createFakeStreamFn([cutoffResponse("half")]);

    const attempt = compact(
      preparation({ messagesToSummarize: conversation }),
      request(fake.streamFn, { summaryTruncationGuard: true }),
    );

    await expect(attempt).rejects.toThrow("Summarization hit the output cap (4096 tokens)");
    expect(fake.calls).toHaveLength(1);
  });

  it("asks again when only the room grows", async () => {
    const fake = createFakeStreamFn([cutoffResponse("half"), textResponse("WHOLE")]);

    const result = await compact(
      preparation({ messagesToSummarize: conversation }),
      request(fake.streamFn, {
        model: roomy,
        reserveTokens: 8_192,
        summaryTruncationGuard: true,
      }),
    );

    expect(result.summary).toContain("WHOLE");
    expect(fake.calls.map((call) => call.options?.maxTokens)).toEqual([6_553, 8_192]);
  });

  it("does not ask again for a request that was aborted", async () => {
    const partial = fakeAssistantMessage({
      content: [{ type: "text", text: "half" }],
      stopReason: "aborted",
    });
    const fake = createFakeStreamFn([
      [
        { type: "start", partial: fakeAssistantMessage({ content: [] }) },
        { type: "error", reason: "aborted", error: partial },
      ],
    ]);

    const result = await compact(preparation({ messagesToSummarize: conversation }), guarded(fake));

    // The caller sees the abort and appends nothing; there is nothing to retry
    expect(result.summary).toContain("half");
    expect(fake.calls).toHaveLength(1);
  });
});

describe("serializeConversation", () => {
  it("labels each speaker and truncates long tool results", () => {
    const long = "x".repeat(2_050);

    expect(
      serializeConversation([
        user("a question"),
        {
          ...assistantReply(),
          content: [
            { type: "text", text: "an answer" },
            {
              type: "toolCall",
              id: "c",
              name: "read",
              arguments: { path: "a", n: 2 },
            },
          ],
        },
        toolResult(long),
      ]),
    ).toBe(
      [
        "[User]: a question",
        "[Assistant]: an answer",
        '[Assistant tool calls]: read(path="a", n=2)',
        `[Tool result]: ${"x".repeat(2_000)}\n\n[... 50 more characters truncated]`,
      ].join("\n\n"),
    );
  });
});

describe("computeFileLists", () => {
  it("keeps the read list to files nobody modified, both sorted", () => {
    const fileOps = createFileOps();
    fileOps.read.add("b");
    fileOps.read.add("a");
    fileOps.written.add("b");

    expect(computeFileLists(fileOps)).toEqual({ readFiles: ["a"], modifiedFiles: ["b"] });
  });
});

describe("cut points of entries that are not messages", () => {
  it("cuts at a custom message, which starts its own turn", () => {
    const entries: SessionEntry[] = [
      {
        type: "custom_message",
        id: "c1",
        parentId: null,
        timestamp: "2026-01-01T00:00:00.000Z",
        customType: "note",
        content: "n",
        display: true,
      },
    ];

    expect(findCutPoint(entries, 0, 1, 1)).toEqual({
      firstKeptEntryIndex: 0,
      turnStartIndex: 0,
      isSplitTurn: true,
    });
  });
});

describe("structured compaction prompts (5 required slots)", () => {
  it("covers goals/constraints, decisions/facts, file/data pointers, failed attempts, and progress/next steps in all templates", () => {
    for (const template of [SUMMARIZATION_PROMPT, UPDATE_SUMMARIZATION_PROMPT]) {
      expect(template).toContain("## Goal");
      expect(template).toContain("## Constraints & Preferences");
      expect(template).toContain("## Key Decisions & Verified Facts");
      expect(template).toContain("## Failed Attempts & Lessons");
      expect(template).toContain("## File & Data Pointers");
      expect(template).toContain("## Progress");
      expect(template).toContain("## Next Steps");
    }

    expect(TURN_PREFIX_SUMMARIZATION_PROMPT).toContain("## Original Request & Constraints");
    expect(TURN_PREFIX_SUMMARIZATION_PROMPT).toContain("## Early Progress & Key Decisions");
    expect(TURN_PREFIX_SUMMARIZATION_PROMPT).toContain("## Failed Attempts & Lessons");
    expect(TURN_PREFIX_SUMMARIZATION_PROMPT).toContain("## File & Data Pointers");
    expect(TURN_PREFIX_SUMMARIZATION_PROMPT).toContain("## Next Steps & Context for Suffix");
  });
});
