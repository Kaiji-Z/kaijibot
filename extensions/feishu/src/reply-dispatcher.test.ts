import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type StreamingSessionStub = {
  active: boolean;
  start: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  render: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  isActive: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
  getPhase: ReturnType<typeof vi.fn>;
  getMessageId: ReturnType<typeof vi.fn>;
};

const resolveFeishuAccountMock = vi.hoisted(() => vi.fn());
const getFeishuRuntimeMock = vi.hoisted(() => vi.fn());
const sendMessageFeishuMock = vi.hoisted(() => vi.fn());
const sendMarkdownCardFeishuMock = vi.hoisted(() => vi.fn());
const sendStructuredCardFeishuMock = vi.hoisted(() => vi.fn());
const sendMediaFeishuMock = vi.hoisted(() => vi.fn());
const createFeishuClientMock = vi.hoisted(() => vi.fn());
const resolveReceiveIdTypeMock = vi.hoisted(() => vi.fn());
const createReplyDispatcherWithTypingMock = vi.hoisted(() => vi.fn());
const addTypingIndicatorMock = vi.hoisted(() =>
  vi.fn(async () => ({ messageId: "om_msg", reactionId: "re_1" })),
);
const removeTypingIndicatorMock = vi.hoisted(() => vi.fn(async () => {}));
const streamingInstances = vi.hoisted((): StreamingSessionStub[] => []);

function mergeStreamingText(
  previousText: string | undefined,
  nextText: string | undefined,
): string {
  const previous = typeof previousText === "string" ? previousText : "";
  const next = typeof nextText === "string" ? nextText : "";
  if (!next) {
    return previous;
  }
  if (!previous || next === previous) {
    return next;
  }
  if (next.startsWith(previous) || next.includes(previous)) {
    return next;
  }
  if (previous.startsWith(next) || previous.includes(next)) {
    return previous;
  }
  const maxOverlap = Math.min(previous.length, next.length);
  for (let overlap = maxOverlap; overlap > 0; overlap -= 1) {
    if (previous.slice(-overlap) === next.slice(0, overlap)) {
      return `${previous}${next.slice(overlap)}`;
    }
  }
  return `${previous}${next}`;
}

vi.mock("./accounts.js", () => ({
  resolveFeishuAccount: resolveFeishuAccountMock,
  resolveFeishuRuntimeAccount: resolveFeishuAccountMock,
}));
vi.mock("./runtime.js", () => ({ getFeishuRuntime: getFeishuRuntimeMock }));
vi.mock("./send.js", () => ({
  sendMessageFeishu: sendMessageFeishuMock,
  sendMarkdownCardFeishu: sendMarkdownCardFeishuMock,
  sendStructuredCardFeishu: sendStructuredCardFeishuMock,
}));
vi.mock("./media.js", () => ({ sendMediaFeishu: sendMediaFeishuMock }));
vi.mock("./client.js", () => ({ createFeishuClient: createFeishuClientMock }));
vi.mock("./targets.js", () => ({ resolveReceiveIdType: resolveReceiveIdTypeMock }));
vi.mock("./typing.js", () => ({
  addTypingIndicator: addTypingIndicatorMock,
  removeTypingIndicator: removeTypingIndicatorMock,
}));
vi.mock("./streaming-card.js", () => {
  return {
    mergeStreamingText,
    FeishuStreamingSession: class {
      active = false;
      private _phase = "idle";
      private _messageId: string | null = null;
      start = vi.fn(async () => {
        this.active = true;
        this._phase = "streaming";
        this._messageId = "om_card_msg";
      });
      update = vi.fn(async () => {});
      render = vi.fn(async () => {});
      close = vi.fn(async () => {
        this.active = false;
        this._phase = "completed";
      });
      abort = vi.fn((reason?: string) => {
        this.active = false;
        this._phase = reason === "abort" ? "aborted" : "terminated";
      });
      isActive = vi.fn(() => this.active);
      getPhase = vi.fn(() => this._phase);
      getMessageId = vi.fn(() => this._messageId);

      constructor() {
        streamingInstances.push(this as unknown as StreamingSessionStub);
      }
    },
  };
});

import { createFeishuReplyDispatcher } from "./reply-dispatcher.js";

describe("createFeishuReplyDispatcher streaming behavior", () => {
  type ReplyDispatcherArgs = Parameters<typeof createFeishuReplyDispatcher>[0];

  beforeEach(() => {
    vi.clearAllMocks();
    streamingInstances.length = 0;
    sendMediaFeishuMock.mockResolvedValue(undefined);
    sendStructuredCardFeishuMock.mockResolvedValue(undefined);

    resolveFeishuAccountMock.mockReturnValue({
      accountId: "main",
      appId: "app_id",
      appSecret: "app_secret",
      domain: "feishu",
      config: {
        renderMode: "auto",
        streaming: true,
      },
    });

    resolveReceiveIdTypeMock.mockReturnValue("chat_id");
    createFeishuClientMock.mockReturnValue({});

    createReplyDispatcherWithTypingMock.mockImplementation((opts) => ({
      dispatcher: {},
      replyOptions: {},
      markDispatchIdle: vi.fn(),
      _opts: opts,
    }));

    getFeishuRuntimeMock.mockReturnValue({
      channel: {
        text: {
          resolveTextChunkLimit: vi.fn(() => 4000),
          resolveChunkMode: vi.fn(() => "line"),
          resolveMarkdownTableMode: vi.fn(() => "preserve"),
          convertMarkdownTables: vi.fn((text) => text),
          chunkTextWithMode: vi.fn((text) => [text]),
        },
        reply: {
          createReplyDispatcherWithTyping: createReplyDispatcherWithTypingMock,
          resolveHumanDelayConfig: vi.fn(() => undefined),
        },
      },
    });
  });

  function setupNonStreamingAutoDispatcher() {
    resolveFeishuAccountMock.mockReturnValue({
      accountId: "main",
      appId: "app_id",
      appSecret: "app_secret",
      domain: "feishu",
      config: {
        renderMode: "auto",
        streaming: false,
      },
    });

    createFeishuReplyDispatcher({
      cfg: {} as never,
      agentId: "agent",
      runtime: { log: vi.fn(), error: vi.fn() } as never,
      chatId: "oc_chat",
    });

    return createReplyDispatcherWithTypingMock.mock.calls[0]?.[0];
  }

  function createRuntimeLogger() {
    return { log: vi.fn(), error: vi.fn() } as never;
  }

  function createDispatcherHarness(overrides: Partial<ReplyDispatcherArgs> = {}) {
    const result = createFeishuReplyDispatcher({
      cfg: {} as never,
      agentId: "agent",
      runtime: {} as never,
      chatId: "oc_chat",
      ...overrides,
    });

    return {
      result,
      options: createReplyDispatcherWithTypingMock.mock.calls.at(-1)?.[0],
    };
  }

  it("skips typing indicator when account typingIndicator is disabled", async () => {
    resolveFeishuAccountMock.mockReturnValue({
      accountId: "main",
      appId: "app_id",
      appSecret: "app_secret",
      domain: "feishu",
      config: {
        renderMode: "auto",
        streaming: true,
        typingIndicator: false,
      },
    });

    createFeishuReplyDispatcher({
      cfg: {} as never,
      agentId: "agent",
      runtime: {} as never,
      chatId: "oc_chat",
      replyToMessageId: "om_parent",
    });

    const options = createReplyDispatcherWithTypingMock.mock.calls[0]?.[0];
    await options.onReplyStart?.();

    expect(addTypingIndicatorMock).not.toHaveBeenCalled();
  });

  it("skips typing indicator for stale replayed messages", async () => {
    createFeishuReplyDispatcher({
      cfg: {} as never,
      agentId: "agent",
      runtime: {} as never,
      chatId: "oc_chat",
      replyToMessageId: "om_parent",
      messageCreateTimeMs: Date.now() - 3 * 60_000,
    });

    const options = createReplyDispatcherWithTypingMock.mock.calls[0]?.[0];
    await options.onReplyStart?.();

    expect(addTypingIndicatorMock).not.toHaveBeenCalled();
  });

  it("treats second-based timestamps as stale for typing suppression", async () => {
    createFeishuReplyDispatcher({
      cfg: {} as never,
      agentId: "agent",
      runtime: {} as never,
      chatId: "oc_chat",
      replyToMessageId: "om_parent",
      messageCreateTimeMs: Math.floor((Date.now() - 3 * 60_000) / 1000),
    });

    const options = createReplyDispatcherWithTypingMock.mock.calls[0]?.[0];
    await options.onReplyStart?.();

    expect(addTypingIndicatorMock).not.toHaveBeenCalled();
  });

  it("keeps typing indicator for fresh messages", async () => {
    createFeishuReplyDispatcher({
      cfg: {} as never,
      agentId: "agent",
      runtime: {} as never,
      chatId: "oc_chat",
      replyToMessageId: "om_parent",
      messageCreateTimeMs: Date.now() - 30_000,
    });

    const options = createReplyDispatcherWithTypingMock.mock.calls[0]?.[0];
    await options.onReplyStart?.();

    expect(addTypingIndicatorMock).toHaveBeenCalledTimes(1);
    expect(addTypingIndicatorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: "om_parent",
      }),
    );
  });

  it("keeps auto mode plain text on non-streaming send path", async () => {
    const { options } = createDispatcherHarness();
    await options.deliver({ text: "plain text" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(0);
    expect(sendMessageFeishuMock).toHaveBeenCalledTimes(1);
    expect(sendMarkdownCardFeishuMock).not.toHaveBeenCalled();
  });

  it("suppresses internal block payload delivery", async () => {
    const { options } = createDispatcherHarness();
    await options.deliver({ text: "internal reasoning chunk" }, { kind: "block" });

    expect(streamingInstances).toHaveLength(0);
    expect(sendMessageFeishuMock).not.toHaveBeenCalled();
    expect(sendMarkdownCardFeishuMock).not.toHaveBeenCalled();
    expect(sendMediaFeishuMock).not.toHaveBeenCalled();
  });

  it("sets disableBlockStreaming in replyOptions to prevent silent reply drops", async () => {
    const result = createFeishuReplyDispatcher({
      cfg: {} as never,
      agentId: "agent",
      runtime: {} as never,
      chatId: "oc_chat",
    });

    expect(result.replyOptions).toHaveProperty("disableBlockStreaming", true);
  });

  it("uses streaming session for auto mode markdown payloads", async () => {
    const { options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
      rootId: "om_root_topic",
    });
    await options.deliver({ text: "```ts\nconst x = 1\n```" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(1);
    expect(streamingInstances[0].start).toHaveBeenCalledTimes(1);
    expect(streamingInstances[0].start).toHaveBeenCalledWith(
      "oc_chat",
      "chat_id",
      expect.objectContaining({
        replyToMessageId: undefined,
        replyInThread: undefined,
        rootId: "om_root_topic",
        header: { title: "agent", template: "blue" },
        note: "Agent: agent",
      }),
    );
    expect(streamingInstances[0].close).toHaveBeenCalledTimes(1);
    expect(sendMessageFeishuMock).not.toHaveBeenCalled();
    expect(sendMarkdownCardFeishuMock).not.toHaveBeenCalled();
  });

  it("closes streaming with block text when final reply is missing", async () => {
    const { options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
    });
    await options.deliver({ text: "```md\npartial answer\n```" }, { kind: "block" });
    await options.onIdle?.();

    expect(streamingInstances).toHaveLength(1);
    expect(streamingInstances[0].start).toHaveBeenCalledTimes(1);
    expect(streamingInstances[0].close).toHaveBeenCalledTimes(1);
    expect(streamingInstances[0].close).toHaveBeenCalledWith("```md\npartial answer\n```", {
      note: "Agent: agent",
    });
  });

  it("delivers distinct final payloads after streaming close", async () => {
    const { options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
    });
    await options.deliver({ text: "```md\n完整回复第一段\n```" }, { kind: "final" });
    await options.deliver({ text: "```md\n完整回复第一段 + 第二段\n```" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(2);
    expect(streamingInstances[0].close).toHaveBeenCalledTimes(1);
    expect(streamingInstances[0].close).toHaveBeenCalledWith("```md\n完整回复第一段\n```", {
      note: "Agent: agent",
    });
    expect(streamingInstances[1].close).toHaveBeenCalledTimes(1);
    expect(streamingInstances[1].close).toHaveBeenCalledWith(
      "```md\n完整回复第一段 + 第二段\n```",
      {
        note: "Agent: agent",
      },
    );
    expect(sendMessageFeishuMock).not.toHaveBeenCalled();
    expect(sendMarkdownCardFeishuMock).not.toHaveBeenCalled();
  });

  it("skips exact duplicate final text after streaming close", async () => {
    const { options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
    });
    await options.deliver({ text: "```md\n同一条回复\n```" }, { kind: "final" });
    await options.deliver({ text: "```md\n同一条回复\n```" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(1);
    expect(streamingInstances[0].close).toHaveBeenCalledTimes(1);
    expect(streamingInstances[0].close).toHaveBeenCalledWith("```md\n同一条回复\n```", {
      note: "Agent: agent",
    });
    expect(sendMessageFeishuMock).not.toHaveBeenCalled();
    expect(sendMarkdownCardFeishuMock).not.toHaveBeenCalled();
  });

  it("does not reopen a card for a final payload the closed streaming card already showed", async () => {
    const runtime = createRuntimeLogger();
    const { result, options } = createDispatcherHarness({
      runtime,
      allowReasoningPreview: true,
    });

    await options.onReplyStart?.();
    // The card opens on the reasoning preview; both assistant texts of the run
    // stream into it before the run ends.
    result.replyOptions.onReasoningStream?.({ text: "Reasoning:\n_thinking_" });
    result.replyOptions.onPartialReply?.({ text: "我先查一下最新的文档。" });
    result.replyOptions.onPartialReply?.({ text: "查完了，结论是……完整回答正文。" });
    result.replyOptions.onReasoningEnd?.();

    // Final payloads arrive in message order; the first one closes the card with
    // everything that streamed, so the second must not open a second card.
    await options.deliver({ text: "我先查一下最新的文档。" }, { kind: "final" });
    await options.deliver({ text: "查完了，结论是……完整回答正文。" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(1);
    const closeArg = streamingInstances[0].close.mock.calls[0][0] as string;
    expect(closeArg).toContain("我先查一下最新的文档。");
    expect(closeArg).toContain("查完了，结论是……完整回答正文。");
    expect(sendMessageFeishuMock).not.toHaveBeenCalled();
    expect(sendStructuredCardFeishuMock).not.toHaveBeenCalled();

    const logLines = (runtime as unknown as { log: ReturnType<typeof vi.fn> }).log.mock.calls.map(
      (call: unknown[]) => String(call[0]),
    );
    expect(
      logLines.some((line) => /route=skipped-shown-in-card len=\d+ fp=[0-9a-f]{10}$/.test(line)),
    ).toBe(true);
  });

  it("still opens a new card for a final payload the closed card never showed", async () => {
    const { result, options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
      allowReasoningPreview: true,
    });

    await options.onReplyStart?.();
    result.replyOptions.onReasoningStream?.({ text: "Reasoning:\n_thinking_" });
    result.replyOptions.onPartialReply?.({ text: "我先查一下最新的文档。" });
    result.replyOptions.onReasoningEnd?.();

    await options.deliver({ text: "我先查一下最新的文档。" }, { kind: "final" });
    await options.deliver({ text: "```ts\nconsole.log('never streamed')\n```" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(2);
    expect(streamingInstances[1].close).toHaveBeenCalledWith(
      "```ts\nconsole.log('never streamed')\n```",
      { note: "Agent: agent" },
    );
  });

  it("keeps delivering a short final payload that the card text merely contains", async () => {
    const { result, options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
      allowReasoningPreview: true,
    });

    await options.onReplyStart?.();
    result.replyOptions.onReasoningStream?.({ text: "Reasoning:\n_thinking_" });
    result.replyOptions.onPartialReply?.({ text: "这个回答很长，里面恰好包含好的两个字。" });
    result.replyOptions.onReasoningEnd?.();

    await options.deliver({ text: "这个回答很长，里面恰好包含好的两个字。" }, { kind: "final" });
    await options.deliver({ text: "好的" }, { kind: "final" });

    expect(sendMessageFeishuMock).toHaveBeenCalledTimes(1);
    expect(sendMessageFeishuMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "好的" }),
    );
  });

  it("forgets the shown card text when the next reply starts", async () => {
    const { result, options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
      allowReasoningPreview: true,
    });

    await options.onReplyStart?.();
    result.replyOptions.onReasoningStream?.({ text: "Reasoning:\n_thinking_" });
    result.replyOptions.onPartialReply?.({ text: "上一轮回复的完整正文内容。" });
    result.replyOptions.onReasoningEnd?.();
    await options.deliver({ text: "上一轮回复的完整正文内容。" }, { kind: "final" });

    await options.onReplyStart?.();
    await options.deliver({ text: "上一轮回复的完整正文内容。" }, { kind: "final" });

    expect(sendMessageFeishuMock).toHaveBeenCalledTimes(1);
  });

  it("prints the run's thinking level on the streaming card note", async () => {
    const { result, options } = createDispatcherHarness({ allowReasoningPreview: true });

    result.replyOptions.onModelSelected({
      provider: "zai",
      model: "glm-5.3-flash",
      thinkLevel: "xhigh",
    });
    await options.onReplyStart?.();
    result.replyOptions.onReasoningStream?.({ text: "Reasoning:\n_thinking_" });

    expect(streamingInstances).toHaveLength(1);
    expect(streamingInstances[0].start).toHaveBeenCalledWith(
      "oc_chat",
      "chat_id",
      expect.objectContaining({ note: expect.stringMatching(/\| Provider: zai \| Think: xhigh$/) }),
    );
  });

  it("prints start→final once the run moved the level (in-run escalation)", async () => {
    const { result, options } = createDispatcherHarness({ allowReasoningPreview: true });

    result.replyOptions.onModelSelected({
      provider: "zai",
      model: "glm-5.3-flash",
      thinkLevel: "high",
    });
    await options.onReplyStart?.();
    result.replyOptions.onReasoningStream?.({ text: "Reasoning:\n_thinking_" });
    result.replyOptions.onPartialReply?.({ text: "这是升级之后才给出的完整回答正文。" });
    result.replyOptions.onReasoningEnd?.();
    // The run reports its final level before the final reply is delivered.
    result.replyOptions.onRunMeta({ thinkLevelFinal: "xhigh" });
    await options.deliver({ text: "这是升级之后才给出的完整回答正文。" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(1);
    expect(streamingInstances[0].close).toHaveBeenCalledWith(
      expect.stringContaining("这是升级之后才给出的完整回答正文。"),
      expect.objectContaining({ note: expect.stringMatching(/\| Think: high→xhigh$/) }),
    );
  });

  it("prints a single level when the run did not move it", async () => {
    const { result, options } = createDispatcherHarness({ allowReasoningPreview: true });

    result.replyOptions.onModelSelected({
      provider: "zai",
      model: "glm-5.3-flash",
      thinkLevel: "low",
    });
    await options.onReplyStart?.();
    result.replyOptions.onReasoningStream?.({ text: "Reasoning:\n_thinking_" });
    result.replyOptions.onPartialReply?.({ text: "这一轮没有升级档位，回答正文完整。" });
    result.replyOptions.onReasoningEnd?.();
    result.replyOptions.onRunMeta({ thinkLevelFinal: "low" });
    await options.deliver({ text: "这一轮没有升级档位，回答正文完整。" }, { kind: "final" });

    expect(streamingInstances[0].close).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ note: expect.stringMatching(/\| Think: low$/) }),
    );
  });

  it("forgets the previous run's final level when the next run selects a model", async () => {
    const { result, options } = createDispatcherHarness({ allowReasoningPreview: true });

    result.replyOptions.onModelSelected({
      provider: "zai",
      model: "glm-5.3-flash",
      thinkLevel: "high",
    });
    result.replyOptions.onRunMeta({ thinkLevelFinal: "xhigh" });

    result.replyOptions.onModelSelected({
      provider: "zai",
      model: "glm-5.3-flash",
      thinkLevel: "low",
    });
    await options.onReplyStart?.();
    result.replyOptions.onReasoningStream?.({ text: "Reasoning:\n_thinking_" });

    expect(streamingInstances[0].start).toHaveBeenCalledWith(
      "oc_chat",
      "chat_id",
      expect.objectContaining({ note: expect.stringMatching(/\| Think: low$/) }),
    );
  });

  it("suppresses duplicate final text while still sending media", async () => {
    const options = setupNonStreamingAutoDispatcher();
    await options.deliver({ text: "plain final" }, { kind: "final" });
    await options.deliver(
      { text: "plain final", mediaUrl: "https://example.com/a.png" },
      { kind: "final" },
    );

    expect(sendMessageFeishuMock).toHaveBeenCalledTimes(1);
    expect(sendMessageFeishuMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: "plain final",
      }),
    );
    expect(sendMediaFeishuMock).toHaveBeenCalledTimes(1);
    expect(sendMediaFeishuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaUrl: "https://example.com/a.png",
      }),
    );
  });

  it("keeps distinct non-streaming final payloads", async () => {
    const options = setupNonStreamingAutoDispatcher();
    await options.deliver({ text: "notice header" }, { kind: "final" });
    await options.deliver({ text: "actual answer body" }, { kind: "final" });

    expect(sendMessageFeishuMock).toHaveBeenCalledTimes(2);
    expect(sendMessageFeishuMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ text: "notice header" }),
    );
    expect(sendMessageFeishuMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ text: "actual answer body" }),
    );
  });

  it("treats block updates as delta chunks", async () => {
    resolveFeishuAccountMock.mockReturnValue({
      accountId: "main",
      appId: "app_id",
      appSecret: "app_secret",
      domain: "feishu",
      config: {
        renderMode: "card",
        streaming: true,
      },
    });

    const { result, options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
    });
    await options.onReplyStart?.();
    await result.replyOptions.onPartialReply?.({ text: "hello" });
    await options.deliver({ text: "lo world" }, { kind: "block" });
    await options.onIdle?.();

    expect(streamingInstances).toHaveLength(1);
    expect(streamingInstances[0].close).toHaveBeenCalledTimes(1);
    expect(streamingInstances[0].close).toHaveBeenCalledWith("hellolo world", {
      note: "Agent: agent",
    });
  });

  it("sends media-only payloads as attachments", async () => {
    const { options } = createDispatcherHarness();
    await options.deliver({ mediaUrl: "https://example.com/a.png" }, { kind: "final" });

    expect(sendMediaFeishuMock).toHaveBeenCalledTimes(1);
    expect(sendMediaFeishuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "oc_chat",
        mediaUrl: "https://example.com/a.png",
      }),
    );
    expect(sendMessageFeishuMock).not.toHaveBeenCalled();
    expect(sendMarkdownCardFeishuMock).not.toHaveBeenCalled();
  });

  it("falls back to legacy mediaUrl when mediaUrls is an empty array", async () => {
    const { options } = createDispatcherHarness();
    await options.deliver(
      { text: "caption", mediaUrl: "https://example.com/a.png", mediaUrls: [] },
      { kind: "final" },
    );

    expect(sendMessageFeishuMock).toHaveBeenCalledTimes(1);
    expect(sendMediaFeishuMock).toHaveBeenCalledTimes(1);
    expect(sendMediaFeishuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaUrl: "https://example.com/a.png",
      }),
    );
  });

  it("sends attachments after streaming final markdown replies", async () => {
    const { options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
    });
    await options.deliver(
      { text: "```ts\nconst x = 1\n```", mediaUrls: ["https://example.com/a.png"] },
      { kind: "final" },
    );

    expect(streamingInstances).toHaveLength(1);
    expect(streamingInstances[0].start).toHaveBeenCalledTimes(1);
    expect(streamingInstances[0].close).toHaveBeenCalledTimes(1);
    expect(sendMediaFeishuMock).toHaveBeenCalledTimes(1);
    expect(sendMediaFeishuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaUrl: "https://example.com/a.png",
      }),
    );
  });

  it("passes replyInThread to sendMessageFeishu for plain text", async () => {
    const { options } = createDispatcherHarness({
      replyToMessageId: "om_msg",
      replyInThread: true,
    });
    await options.deliver({ text: "plain text" }, { kind: "final" });

    expect(sendMessageFeishuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        replyToMessageId: "om_msg",
        replyInThread: true,
      }),
    );
  });

  it("passes replyInThread to sendStructuredCardFeishu for card text", async () => {
    resolveFeishuAccountMock.mockReturnValue({
      accountId: "main",
      appId: "app_id",
      appSecret: "app_secret",
      domain: "feishu",
      config: {
        renderMode: "card",
        streaming: false,
      },
    });

    const { options } = createDispatcherHarness({
      replyToMessageId: "om_msg",
      replyInThread: true,
    });
    await options.deliver({ text: "card text" }, { kind: "final" });

    expect(sendStructuredCardFeishuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        replyToMessageId: "om_msg",
        replyInThread: true,
      }),
    );
  });

  it("streams reasoning content as blockquote before answer", async () => {
    const { result, options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
      allowReasoningPreview: true,
    });

    await options.onReplyStart?.();
    // Core agent sends pre-formatted text from formatReasoningMessage
    result.replyOptions.onReasoningStream?.({ text: "Reasoning:\n_thinking step 1_" });
    result.replyOptions.onReasoningStream?.({
      text: "Reasoning:\n_thinking step 1_\n_step 2_",
    });
    result.replyOptions.onPartialReply?.({ text: "answer part" });
    result.replyOptions.onReasoningEnd?.();
    await options.deliver({ text: "answer part final" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(1);
    const updateCalls = streamingInstances[0].update.mock.calls.map((c: unknown[]) =>
      String(c[0] ?? ""),
    );
    const reasoningUpdate = updateCalls.find((c) => c.includes("Thinking"));
    expect(reasoningUpdate).toContain("> 💭 **Thinking**");
    // formatReasoningPrefix strips "Reasoning:" prefix and italic markers
    expect(reasoningUpdate).toContain("> thinking step");
    expect(reasoningUpdate).not.toContain("Reasoning:");
    expect(reasoningUpdate).not.toMatch(/> _.*_/);

    const combinedUpdate = updateCalls.find((c) => c.includes("Thinking") && c.includes("---"));
    expect(combinedUpdate).toBeDefined();

    expect(streamingInstances[0].close).toHaveBeenCalledTimes(1);
    const closeArg = streamingInstances[0].close.mock.calls[0][0] as string;
    expect(closeArg).toContain("> 💭 **Thinking**");
    expect(closeArg).toContain("---");
    expect(closeArg).toContain("answer part final");
  });

  it("provides onReasoningStream and onReasoningEnd when reasoning previews are allowed", () => {
    const { result } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
      allowReasoningPreview: true,
    });

    expect(result.replyOptions.onReasoningStream).toBeTypeOf("function");
    expect(result.replyOptions.onReasoningEnd).toBeTypeOf("function");
  });

  it("omits reasoning callbacks unless reasoning previews are allowed", () => {
    const { result } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
    });

    expect(result.replyOptions.onReasoningStream).toBeUndefined();
    expect(result.replyOptions.onReasoningEnd).toBeUndefined();
  });

  it("omits reasoning callbacks when streaming is disabled", () => {
    resolveFeishuAccountMock.mockReturnValue({
      accountId: "main",
      appId: "app_id",
      appSecret: "app_secret",
      domain: "feishu",
      config: {
        renderMode: "auto",
        streaming: false,
      },
    });

    const { result } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
    });

    expect(result.replyOptions.onReasoningStream).toBeUndefined();
    expect(result.replyOptions.onReasoningEnd).toBeUndefined();
  });

  it("renders reasoning-only card when no answer text arrives", async () => {
    const { result, options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
      allowReasoningPreview: true,
    });

    await options.onReplyStart?.();
    result.replyOptions.onReasoningStream?.({ text: "Reasoning:\n_deep thought_" });
    result.replyOptions.onReasoningEnd?.();
    await options.onIdle?.();

    expect(streamingInstances).toHaveLength(1);
    expect(streamingInstances[0].close).toHaveBeenCalledTimes(1);
    const closeArg = streamingInstances[0].close.mock.calls[0][0] as string;
    expect(closeArg).toContain("> 💭 **Thinking**");
    expect(closeArg).toContain("> deep thought");
    expect(closeArg).not.toContain("Reasoning:");
    expect(closeArg).not.toContain("---");
  });

  it("ignores empty reasoning payloads", async () => {
    const { result, options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
      allowReasoningPreview: true,
    });

    await options.onReplyStart?.();
    result.replyOptions.onReasoningStream?.({ text: "" });
    result.replyOptions.onPartialReply?.({ text: "```ts\ncode\n```" });
    await options.deliver({ text: "```ts\ncode\n```" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(1);
    const closeArg = streamingInstances[0].close.mock.calls[0][0] as string;
    expect(closeArg).not.toContain("Thinking");
    expect(closeArg).toBe("```ts\ncode\n```");
  });

  it("deduplicates final text by raw answer payload, not combined card text", async () => {
    const { result, options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
      allowReasoningPreview: true,
    });

    await options.onReplyStart?.();
    result.replyOptions.onReasoningStream?.({ text: "Reasoning:\n_thought_" });
    result.replyOptions.onReasoningEnd?.();
    await options.deliver({ text: "```ts\nfinal answer\n```" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(1);
    expect(streamingInstances[0].close).toHaveBeenCalledTimes(1);

    // Deliver the same raw answer text again — should be deduped
    await options.deliver({ text: "```ts\nfinal answer\n```" }, { kind: "final" });

    // No second streaming session since the raw answer text matches
    expect(streamingInstances).toHaveLength(1);
  });

  it("passes replyToMessageId and replyInThread to streaming.start()", async () => {
    const { options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
      replyToMessageId: "om_msg",
      replyInThread: true,
    });
    await options.deliver({ text: "```ts\nconst x = 1\n```" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(1);
    expect(streamingInstances[0].start).toHaveBeenCalledWith(
      "oc_chat",
      "chat_id",
      expect.objectContaining({
        replyToMessageId: "om_msg",
        replyInThread: true,
        header: { title: "agent", template: "blue" },
        note: "Agent: agent",
      }),
    );
  });

  it("disables streaming for thread replies and keeps reply metadata", async () => {
    const { options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
      replyToMessageId: "om_msg",
      replyInThread: false,
      threadReply: true,
      rootId: "om_root_topic",
    });
    await options.deliver({ text: "```ts\nconst x = 1\n```" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(0);
    expect(sendStructuredCardFeishuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        replyToMessageId: "om_msg",
        replyInThread: true,
      }),
    );
  });

  it("passes replyInThread to media attachments", async () => {
    const { options } = createDispatcherHarness({
      replyToMessageId: "om_msg",
      replyInThread: true,
    });
    await options.deliver({ mediaUrl: "https://example.com/a.png" }, { kind: "final" });

    expect(sendMediaFeishuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        replyToMessageId: "om_msg",
        replyInThread: true,
      }),
    );
  });

  it("recovers streaming after start() throws (HTTP 400)", async () => {
    const errorMock = vi.fn();
    let shouldFailStart = true;

    // Intercept streaming instance creation to make first start() reject
    const origPush = streamingInstances.push.bind(streamingInstances);
    streamingInstances.push = (...args: StreamingSessionStub[]) => {
      if (shouldFailStart) {
        args[0].start = vi
          .fn()
          .mockRejectedValue(new Error("Create card request failed with HTTP 400"));
        shouldFailStart = false;
      }
      return origPush(...args);
    };

    try {
      createFeishuReplyDispatcher({
        cfg: {} as never,
        agentId: "agent",
        runtime: { log: vi.fn(), error: errorMock } as never,
        chatId: "oc_chat",
      });

      const options = createReplyDispatcherWithTypingMock.mock.calls[0]?.[0];

      // First deliver with markdown triggers startStreaming - which will fail
      await options.deliver({ text: "```ts\nconst x = 1\n```" }, { kind: "block" });

      // Wait for the async error to propagate
      await vi.waitFor(() => {
        expect(errorMock).toHaveBeenCalledWith(expect.stringContaining("streaming start failed"));
      });

      // Second deliver should create a NEW streaming session (not stuck)
      await options.deliver({ text: "```ts\nconst y = 2\n```" }, { kind: "final" });

      // Two instances created: first failed, second succeeded and closed
      expect(streamingInstances).toHaveLength(2);
      expect(streamingInstances[1].start).toHaveBeenCalled();
      expect(streamingInstances[1].close).toHaveBeenCalled();
    } finally {
      streamingInstances.push = origPush;
    }
  });

  /** Make the next streaming session's close() reject, as the real session does when
   *  its final content write fails. Restores the instance registry afterwards. */
  async function withFailingStreamingClose(run: () => Promise<void>) {
    const origPush = streamingInstances.push.bind(streamingInstances);
    let failNext = true;
    streamingInstances.push = (...args: StreamingSessionStub[]) => {
      if (failNext) {
        args[0].close = vi.fn().mockRejectedValueOnce(new Error("Card PUT failed with HTTP 500"));
        failNext = false;
      }
      return origPush(...args);
    };
    try {
      await run();
    } finally {
      streamingInstances.push = origPush;
    }
  }

  it("never rejects from onIdle when the streaming card cannot be closed", async () => {
    await withFailingStreamingClose(async () => {
      const errorMock = vi.fn();
      const { options } = createDispatcherHarness({
        runtime: { log: vi.fn(), error: errorMock } as never,
      });
      await options.deliver({ text: "```md\npartial answer\n```" }, { kind: "block" });

      // The core dispatcher invokes onIdle/onError without awaiting them, so a
      // rejection here would be unhandled and terminate the gateway.
      await expect(options.onIdle()).resolves.toBeUndefined();
      expect(errorMock).toHaveBeenCalledWith(
        expect.stringContaining(
          "streaming card close failed: Error: Card PUT failed with HTTP 500",
        ),
      );
    });
  });

  it("rejects the final deliver when the streaming card cannot be closed", async () => {
    await withFailingStreamingClose(async () => {
      const { options } = createDispatcherHarness({ runtime: createRuntimeLogger() });
      const finalPayload = { text: "```ts\nconst x = 1\n```" };

      await expect(options.deliver(finalPayload, { kind: "final" })).rejects.toThrow(
        "streaming card final update failed: Error: Card PUT failed with HTTP 500",
      );

      // The text never reached the card, so a repeated final payload must not be
      // skipped as an already-delivered duplicate.
      await options.deliver(finalPayload, { kind: "final" });
      expect(streamingInstances).toHaveLength(2);
      expect(streamingInstances[1].close).toHaveBeenCalledTimes(1);
    });
  });

  it("exposes abort and getPhase on streaming session instances", async () => {
    const { options } = createDispatcherHarness({
      runtime: createRuntimeLogger(),
    });
    await options.deliver({ text: "```ts\nconst x = 1\n```" }, { kind: "final" });

    expect(streamingInstances).toHaveLength(1);
    expect(streamingInstances[0].abort).toBeTypeOf("function");
    expect(streamingInstances[0].getPhase).toBeTypeOf("function");
    expect(streamingInstances[0].getMessageId).toBeTypeOf("function");
  });

  it("sanitizes text for card table limit before static card send", async () => {
    resolveFeishuAccountMock.mockReturnValue({
      accountId: "main",
      appId: "app_id",
      appSecret: "app_secret",
      domain: "feishu",
      config: {
        renderMode: "card",
        streaming: false,
      },
    });

    const tables = Array.from({ length: 5 }, (_, i) => `| h${i} |\n|---|\n| v${i} |`).join("\n\n");
    const { options } = createDispatcherHarness();
    await options.deliver({ text: tables }, { kind: "final" });

    expect(sendStructuredCardFeishuMock).toHaveBeenCalledTimes(1);
    const sentText = sendStructuredCardFeishuMock.mock.calls[0][0].text as string;
    const codeBlockCount = (sentText.match(/```/g) ?? []).length;
    expect(codeBlockCount).toBeGreaterThan(0);
  });
});

describe("createFeishuReplyDispatcher progress panel", () => {
  function mockAccount(config: Record<string, unknown> = {}) {
    resolveFeishuAccountMock.mockReturnValue({
      accountId: "main",
      appId: "app_id",
      appSecret: "app_secret",
      domain: "feishu",
      config: {
        renderMode: "auto",
        streaming: true,
        ...config,
      },
    });
  }

  async function drain(times = 10) {
    for (let i = 0; i < times; i += 1) {
      await Promise.resolve();
    }
  }

  function itemEvent(overrides: Record<string, string | undefined> = {}) {
    return {
      itemId: "tool:1",
      kind: "tool",
      title: "Search repo",
      name: "search",
      phase: "start",
      status: "running",
      ...overrides,
    };
  }

  function createProgressHarness(config: Record<string, unknown> = {}) {
    mockAccount(config);
    const result = createFeishuReplyDispatcher({
      cfg: {} as never,
      agentId: "agent",
      runtime: { log: vi.fn(), error: vi.fn() } as never,
      chatId: "oc_chat",
    });
    const options = createReplyDispatcherWithTypingMock.mock.calls.at(-1)?.[0];
    return { result, options };
  }

  // The sibling "streaming behavior" describe owns the shared beforeEach;
  // this suite needs its own cleanup so streaming instances don't leak across tests.
  beforeEach(() => {
    vi.clearAllMocks();
    streamingInstances.length = 0;
    sendMediaFeishuMock.mockResolvedValue(undefined);
    sendStructuredCardFeishuMock.mockResolvedValue(undefined);
    resolveReceiveIdTypeMock.mockReturnValue("chat_id");
    createFeishuClientMock.mockReturnValue({});
    createReplyDispatcherWithTypingMock.mockImplementation((opts) => ({
      dispatcher: {},
      replyOptions: {},
      markDispatchIdle: vi.fn(),
      _opts: opts,
    }));
    getFeishuRuntimeMock.mockReturnValue({
      channel: {
        text: {
          resolveTextChunkLimit: vi.fn(() => 4000),
          resolveChunkMode: vi.fn(() => "line"),
          resolveMarkdownTableMode: vi.fn(() => "preserve"),
          convertMarkdownTables: vi.fn((text: string) => text),
          chunkTextWithMode: vi.fn((text: string) => [text]),
        },
        reply: {
          createReplyDispatcherWithTyping: createReplyDispatcherWithTypingMock,
          resolveHumanDelayConfig: vi.fn(() => undefined),
        },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("omits onItemEvent when progressIndicator is disabled", () => {
    const { result } = createProgressHarness({ progressIndicator: false });
    expect(result.replyOptions.onItemEvent).toBeUndefined();
  });

  it("wires onItemEvent when progress is enabled by default", () => {
    const { result } = createProgressHarness();
    expect(typeof result.replyOptions.onItemEvent).toBe("function");
  });

  it("does not create a streaming card before the delay threshold", async () => {
    vi.useFakeTimers();
    const { result, options } = createProgressHarness({ progressIndicatorDelaySeconds: 5 });
    await options.onReplyStart?.();

    result.replyOptions.onItemEvent?.(itemEvent());
    await drain();
    expect(streamingInstances).toHaveLength(0);

    vi.advanceTimersByTime(4_000);
    result.replyOptions.onItemEvent?.(itemEvent({ itemId: "tool:2" }));
    await drain();
    expect(streamingInstances).toHaveLength(0);
  });

  it("starts the card with a progress panel after the threshold", async () => {
    vi.useFakeTimers();
    const { result, options } = createProgressHarness({ progressIndicatorDelaySeconds: 5 });
    await options.onReplyStart?.();

    result.replyOptions.onItemEvent?.(itemEvent());
    await drain();
    vi.advanceTimersByTime(6_000);
    result.replyOptions.onItemEvent?.(itemEvent({ itemId: "tool:2", title: "Write summary" }));
    await drain();

    expect(streamingInstances).toHaveLength(1);
    expect(streamingInstances[0].start).toHaveBeenCalledWith(
      "oc_chat",
      "chat_id",
      expect.objectContaining({
        initialContent: expect.stringContaining("Working"),
      }),
    );
    const rendered = streamingInstances[0].render.mock.calls.map((call) => String(call[0]));
    expect(rendered.at(-1)).toContain("Write summary");
  });

  it("never engages without item events even past the threshold", async () => {
    vi.useFakeTimers();
    const { result, options } = createProgressHarness({ progressIndicatorDelaySeconds: 5 });
    await options.onReplyStart?.();
    vi.advanceTimersByTime(60_000);
    await options.onIdle?.();
    expect(streamingInstances).toHaveLength(0);
    void result;
  });

  it("renders streamed text with a running-step footer once text starts", async () => {
    vi.useFakeTimers();
    const { result, options } = createProgressHarness({ progressIndicatorDelaySeconds: 5 });
    await options.onReplyStart?.();

    result.replyOptions.onItemEvent?.(itemEvent({ title: "Run tests" }));
    vi.advanceTimersByTime(6_000);
    result.replyOptions.onItemEvent?.(itemEvent({ itemId: "tool:2" }));
    await drain();

    result.replyOptions.onPartialReply?.({ text: "The answer begins" });
    await drain();

    const rendered = streamingInstances[0].render.mock.calls.map((call) => String(call[0]));
    expect(rendered.at(-1)).toContain("The answer begins");
    expect(rendered.at(-1)).toContain("🔧");
    expect(streamingInstances[0].update).not.toHaveBeenCalled();
  });

  it("closes a silent progress card with the Done fallback", async () => {
    vi.useFakeTimers();
    const { result, options } = createProgressHarness({ progressIndicatorDelaySeconds: 5 });
    await options.onReplyStart?.();

    result.replyOptions.onItemEvent?.(itemEvent());
    vi.advanceTimersByTime(6_000);
    result.replyOptions.onItemEvent?.(itemEvent({ itemId: "tool:2" }));
    await drain();
    expect(streamingInstances).toHaveLength(1);

    await options.onIdle?.();
    expect(streamingInstances[0].close).toHaveBeenCalledWith(
      "✅ Done",
      expect.objectContaining({ replaceFinal: true }),
    );
  });

  it("replaces the panel with the final reply text", async () => {
    vi.useFakeTimers();
    const { result, options } = createProgressHarness({ progressIndicatorDelaySeconds: 5 });
    await options.onReplyStart?.();

    result.replyOptions.onItemEvent?.(itemEvent());
    vi.advanceTimersByTime(6_000);
    result.replyOptions.onItemEvent?.(itemEvent({ itemId: "tool:2" }));
    await drain();

    await options.deliver({ text: "```ts\nconst x = 1;\n```" }, { kind: "final" });

    const closeCall = streamingInstances[0].close.mock.calls.at(-1);
    expect(String(closeCall?.[0])).toContain("const x = 1");
    expect(closeCall?.[1]).toMatchObject({ replaceFinal: true });
  });

  it("keeps the elapsed time ticking on the slow ticker", async () => {
    vi.useFakeTimers();
    const { result, options } = createProgressHarness({ progressIndicatorDelaySeconds: 5 });
    await options.onReplyStart?.();

    result.replyOptions.onItemEvent?.(itemEvent());
    vi.advanceTimersByTime(6_000);
    result.replyOptions.onItemEvent?.(itemEvent({ itemId: "tool:2" }));
    await drain();

    streamingInstances[0].render.mockClear();
    vi.advanceTimersByTime(31_000);
    await drain();
    expect(streamingInstances[0].render).toHaveBeenCalled();

    // Ticker stops after close.
    await options.onIdle?.();
    streamingInstances[0].render.mockClear();
    vi.advanceTimersByTime(90_000);
    await drain();
    expect(streamingInstances[0].render).not.toHaveBeenCalled();
    void result;
  });

  it("throttles item-event renders to the minimum interval", async () => {
    vi.useFakeTimers();
    const { result, options } = createProgressHarness({ progressIndicatorDelaySeconds: 5 });
    await options.onReplyStart?.();

    result.replyOptions.onItemEvent?.(itemEvent());
    vi.advanceTimersByTime(6_000);
    result.replyOptions.onItemEvent?.(itemEvent({ itemId: "tool:2", title: "Step two" }));
    await drain();
    streamingInstances[0].render.mockClear();

    // Second event 100ms later: below the 2s minimum interval → throttled.
    vi.advanceTimersByTime(100);
    result.replyOptions.onItemEvent?.(itemEvent({ itemId: "tool:3", title: "Step three" }));
    await drain();
    expect(streamingInstances[0].render).not.toHaveBeenCalled();

    // After the interval elapses, the next event renders again.
    vi.advanceTimersByTime(2_000);
    result.replyOptions.onItemEvent?.(itemEvent({ itemId: "tool:4", title: "Step four" }));
    await drain();
    expect(streamingInstances[0].render).toHaveBeenCalledTimes(1);
    void result;
  });

  it("hands the typing reaction off to the progress card at engage", async () => {
    vi.useFakeTimers();
    mockAccount({ progressIndicatorDelaySeconds: 5 });
    const result = createFeishuReplyDispatcher({
      cfg: {} as never,
      agentId: "agent",
      runtime: { log: vi.fn(), error: vi.fn() } as never,
      chatId: "oc_chat",
      replyToMessageId: "om_parent",
    });
    const options = createReplyDispatcherWithTypingMock.mock.calls.at(-1)?.[0];

    // Pre-engage window: the reaction is the only indicator.
    await options.onReplyStart?.();
    expect(addTypingIndicatorMock).toHaveBeenCalledTimes(1);
    expect(removeTypingIndicatorMock).not.toHaveBeenCalled();

    result.replyOptions.onItemEvent?.(itemEvent());
    vi.advanceTimersByTime(6_000);
    await result.replyOptions.onItemEvent?.(itemEvent({ itemId: "tool:2" }));
    await drain();

    expect(streamingInstances).toHaveLength(1);
    // Engage removed the existing reaction.
    expect(removeTypingIndicatorMock).toHaveBeenCalledTimes(1);

    // Later typing restart attempts are suppressed while the card is live.
    await options.onReplyStart?.();
    expect(addTypingIndicatorMock).toHaveBeenCalledTimes(1);
  });

  it("logs a rate-limited typing removal at engage instead of throwing", async () => {
    vi.useFakeTimers();
    mockAccount({ progressIndicatorDelaySeconds: 5 });
    const logMock = vi.fn();
    const result = createFeishuReplyDispatcher({
      cfg: {} as never,
      agentId: "agent",
      runtime: { log: logMock, error: vi.fn() } as never,
      chatId: "oc_chat",
      replyToMessageId: "om_parent",
    });
    const options = createReplyDispatcherWithTypingMock.mock.calls.at(-1)?.[0];
    await options.onReplyStart?.();

    const backoff = Object.assign(new Error("Feishu API backoff: code 99991400"), {
      code: 99991400,
    });
    removeTypingIndicatorMock.mockRejectedValueOnce(backoff);
    result.replyOptions.onItemEvent?.(itemEvent());
    vi.advanceTimersByTime(6_000);

    // The core fires onItemEvent without awaiting it: a rejection here would be
    // unhandled and terminate the gateway mid-reply.
    await expect(
      result.replyOptions.onItemEvent?.(itemEvent({ itemId: "tool:2" })),
    ).resolves.toBeUndefined();
    expect(streamingInstances).toHaveLength(1);
    expect(logMock).toHaveBeenCalledWith(
      "feishu typing action=stop failed: Error: Feishu API backoff: code 99991400",
    );
  });

  it("keeps the typing reaction when the card never engages", async () => {
    vi.useFakeTimers();
    mockAccount({ progressIndicatorDelaySeconds: 5 });
    const result = createFeishuReplyDispatcher({
      cfg: {} as never,
      agentId: "agent",
      runtime: { log: vi.fn(), error: vi.fn() } as never,
      chatId: "oc_chat",
      replyToMessageId: "om_parent",
    });
    const options = createReplyDispatcherWithTypingMock.mock.calls.at(-1)?.[0];

    await options.onReplyStart?.();
    expect(addTypingIndicatorMock).toHaveBeenCalledTimes(1);

    // No item events: progress never engages, the reaction stays untouched.
    vi.advanceTimersByTime(60_000);
    await options.onIdle?.();
    expect(removeTypingIndicatorMock).toHaveBeenCalledTimes(1); // typing stop at run end only
    expect(streamingInstances).toHaveLength(0);
    void result;
  });
});
