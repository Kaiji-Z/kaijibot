import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AcpRuntimeError } from "../../acp/runtime/errors.js";
import type { AcpSessionStoreEntry } from "../../acp/runtime/session-meta.js";
import { cleanAfterTurnWords } from "../../cognitive/entry/after-turn.js";
import type { KaijiBotConfig } from "../../config/config.js";
import { resolveDefaultSessionStorePath } from "../../config/sessions/paths.js";
import { onAgentEvent } from "../../infra/agent-events.js";
import type { SessionBindingRecord } from "../../infra/outbound/session-binding-service.js";
import type { MediaUnderstandingSkipError } from "../../media-understanding/errors.js";
import { stripPerTurnContext } from "../../shared/per-turn-context.js";
import { withFetchPreconnect } from "../../test-utils/fetch-mock.js";
import { resolveAcpAttachments } from "./dispatch-acp-attachments.js";
import type { ReplyDispatcher } from "./reply-dispatcher.js";
import { buildTestCtx } from "./test-ctx.js";
import { createAcpSessionMeta, createAcpTestConfig } from "./test-fixtures/acp-runtime.js";

const managerMocks = vi.hoisted(() => ({
  resolveSession: vi.fn(),
  runTurn: vi.fn(),
  getSessionStatus: vi.fn(),
  initializeSession: vi.fn(),
  closeSession: vi.fn(),
  getObservabilitySnapshot: vi.fn(() => ({
    turns: { queueDepth: 0 },
    runtimeCache: { activeSessions: 0 },
  })),
}));

const policyMocks = vi.hoisted(() => ({
  resolveAcpDispatchPolicyError: vi.fn<(cfg: KaijiBotConfig) => AcpRuntimeError | null>(() => null),
  resolveAcpAgentPolicyError: vi.fn<(cfg: KaijiBotConfig, agent: string) => AcpRuntimeError | null>(
    () => null,
  ),
}));

const routeMocks = vi.hoisted(() => ({
  routeReply: vi.fn(async (_params: unknown) => ({ ok: true, messageId: "mock" })),
}));

const channelPluginMocks = vi.hoisted(() => ({
  getChannelPlugin: vi.fn((channelId: string) => {
    if (channelId !== "discord" && channelId !== "slack" && channelId !== "telegram") {
      return undefined;
    }
    return {
      outbound: {
        shouldTreatDeliveredTextAsVisible: ({
          kind,
          text,
        }: {
          kind: "tool" | "block" | "final";
          text?: string;
        }) => kind === "block" && typeof text === "string" && text.trim().length > 0,
      },
    };
  }),
}));

const messageActionMocks = vi.hoisted(() => ({
  runMessageAction: vi.fn(async (_params: unknown) => ({ ok: true as const })),
}));

const ttsMocks = vi.hoisted(() => ({
  maybeApplyTtsToPayload: vi.fn(async (paramsUnknown: unknown) => {
    const params = paramsUnknown as { payload: unknown };
    return params.payload;
  }),
  resolveTtsConfig: vi.fn((_cfg: KaijiBotConfig) => ({ mode: "final" })),
}));

const mediaUnderstandingMocks = vi.hoisted(() => ({
  applyMediaUnderstanding: vi.fn(async (_params: unknown) => undefined),
}));

const sessionMetaMocks = vi.hoisted(() => ({
  readAcpSessionEntry: vi.fn<
    (params: { sessionKey: string; cfg?: KaijiBotConfig }) => AcpSessionStoreEntry | null
  >(() => null),
}));

const bindingServiceMocks = vi.hoisted(() => ({
  listBySession: vi.fn<(sessionKey: string) => SessionBindingRecord[]>(() => []),
  unbind: vi.fn<(input: unknown) => Promise<SessionBindingRecord[]>>(async () => []),
}));

const sessionKey = "agent:codex-acp:session-1";
const originalFetch = globalThis.fetch;
type MockTtsReply = Awaited<ReturnType<typeof ttsMocks.maybeApplyTtsToPayload>>;
let tryDispatchAcpReply: typeof import("./dispatch-acp.js").tryDispatchAcpReply;

/** What the finished turn teaches the cognitive layer goes through one entry; here it is a spy. */
const cognitiveMocks = vi.hoisted(() => ({
  fireAfterTurn: vi.fn(),
}));

/** The two pieces of KaijiBot's own reset, which a reset on a vendor's agent reuses; here they are spies. */
const resetMocks = vi.hoisted(() => ({
  initSessionState: vi.fn(),
  emitResetCommandHooks: vi.fn(),
}));

function createDispatcher(): {
  dispatcher: ReplyDispatcher;
  counts: Record<"tool" | "block" | "final", number>;
} {
  const counts = { tool: 0, block: 0, final: 0 };
  const dispatcher: ReplyDispatcher = {
    sendToolResult: vi.fn(() => true),
    sendBlockReply: vi.fn(() => true),
    sendFinalReply: vi.fn(() => true),
    waitForIdle: vi.fn(async () => {}),
    getQueuedCounts: vi.fn(() => counts),
    getFailedCounts: vi.fn(() => ({ tool: 0, block: 0, final: 0 })),
    markComplete: vi.fn(),
  };
  return { dispatcher, counts };
}

function setReadyAcpResolution() {
  managerMocks.resolveSession.mockReturnValue({
    kind: "ready",
    sessionKey,
    meta: createAcpSessionMeta(),
  });
}

function createAcpConfigWithVisibleToolTags(): KaijiBotConfig {
  return createAcpTestConfig({
    acp: {
      enabled: true,
      stream: {
        tagVisibility: {
          tool_call: true,
          tool_call_update: true,
        },
      },
    },
  });
}

async function runDispatch(params: {
  bodyForAgent: string;
  cfg?: KaijiBotConfig;
  dispatcher?: ReplyDispatcher;
  shouldRouteToOriginating?: boolean;
  originatingChannel?: string;
  originatingTo?: string;
  onReplyStart?: () => void;
  ctxOverrides?: Record<string, unknown>;
  sessionKeyOverride?: string;
  runIdOverride?: string;
  trigger?: string;
}) {
  const targetSessionKey = params.sessionKeyOverride ?? sessionKey;
  return tryDispatchAcpReply({
    ctx: buildTestCtx({
      Provider: "discord",
      Surface: "discord",
      SessionKey: targetSessionKey,
      BodyForAgent: params.bodyForAgent,
      ...params.ctxOverrides,
    }),
    cfg: params.cfg ?? createAcpTestConfig(),
    dispatcher: params.dispatcher ?? createDispatcher().dispatcher,
    sessionKey: targetSessionKey,
    inboundAudio: false,
    shouldRouteToOriginating: params.shouldRouteToOriginating ?? false,
    ...(params.shouldRouteToOriginating
      ? {
          originatingChannel: params.originatingChannel ?? "telegram",
          originatingTo: params.originatingTo ?? "telegram:thread-1",
        }
      : {}),
    shouldSendToolSummaries: true,
    bypassForCommand: false,
    ...(params.onReplyStart ? { onReplyStart: params.onReplyStart } : {}),
    ...(params.runIdOverride ? { runId: params.runIdOverride } : {}),
    ...(params.trigger ? { trigger: params.trigger } : {}),
    recordProcessed: vi.fn(),
    markIdle: vi.fn(),
  });
}

async function emitToolLifecycleEvents(
  onEvent: (event: unknown) => Promise<void>,
  toolCallId: string,
) {
  await onEvent({
    type: "tool_call",
    tag: "tool_call",
    toolCallId,
    status: "in_progress",
    title: "Run command",
    text: "Run command (in_progress)",
  });
  await onEvent({
    type: "tool_call",
    tag: "tool_call_update",
    toolCallId,
    status: "completed",
    title: "Run command",
    text: "Run command (completed)",
  });
  await onEvent({ type: "done" });
}

function mockToolLifecycleTurn(toolCallId: string) {
  managerMocks.runTurn.mockImplementation(
    async ({ onEvent }: { onEvent: (event: unknown) => Promise<void> }) => {
      await emitToolLifecycleEvents(onEvent, toolCallId);
    },
  );
}

function mockVisibleTextTurn(text = "visible") {
  managerMocks.runTurn.mockImplementationOnce(
    async ({ onEvent }: { onEvent: (event: unknown) => Promise<void> }) => {
      await onEvent({ type: "text_delta", text, tag: "agent_message_chunk" });
      await onEvent({ type: "done" });
    },
  );
}

function mockRoutedTextTurn(text: string) {
  managerMocks.runTurn.mockImplementation(
    async ({ onEvent }: { onEvent: (event: unknown) => Promise<void> }) => {
      await onEvent({ type: "text_delta", text, tag: "agent_message_chunk" });
      await onEvent({ type: "done" });
    },
  );
}

async function dispatchVisibleTurn(onReplyStart: () => void) {
  await runDispatch({
    bodyForAgent: "visible",
    dispatcher: createDispatcher().dispatcher,
    onReplyStart,
  });
}

function queueTtsReplies(...replies: MockTtsReply[]) {
  for (const reply of replies) {
    ttsMocks.maybeApplyTtsToPayload.mockResolvedValueOnce(reply);
  }
}

async function runRoutedAcpTextTurn(text: string) {
  mockRoutedTextTurn(text);
  const { dispatcher } = createDispatcher();
  const result = await runDispatch({
    bodyForAgent: "run acp",
    dispatcher,
    shouldRouteToOriginating: true,
  });
  return { result };
}

function expectRoutedPayload(callIndex: number, payload: Partial<MockTtsReply>) {
  expect(routeMocks.routeReply).toHaveBeenNthCalledWith(
    callIndex,
    expect.objectContaining({
      payload: expect.objectContaining(payload),
    }),
  );
}

describe("tryDispatchAcpReply", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.doMock("../../acp/control-plane/manager.js", () => ({
      getAcpSessionManager: () => managerMocks,
    }));
    vi.doMock("../../acp/policy.js", () => ({
      resolveAcpDispatchPolicyError: (cfg: KaijiBotConfig) =>
        policyMocks.resolveAcpDispatchPolicyError(cfg),
      resolveAcpAgentPolicyError: (cfg: KaijiBotConfig, agent: string) =>
        policyMocks.resolveAcpAgentPolicyError(cfg, agent),
    }));
    vi.doMock("./route-reply.js", () => ({
      routeReply: (params: unknown) => routeMocks.routeReply(params),
    }));
    vi.doMock("../../channels/plugins/index.js", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../../channels/plugins/index.js")>();
      return {
        ...actual,
        getChannelPlugin: (channelId: string) => channelPluginMocks.getChannelPlugin(channelId),
      };
    });
    vi.doMock("../../infra/outbound/message-action-runner.js", () => ({
      runMessageAction: (params: unknown) => messageActionMocks.runMessageAction(params),
    }));
    vi.doMock("../../tts/tts.js", () => ({
      maybeApplyTtsToPayload: (params: unknown) => ttsMocks.maybeApplyTtsToPayload(params),
      resolveTtsConfig: (cfg: KaijiBotConfig) => ttsMocks.resolveTtsConfig(cfg),
    }));
    vi.doMock("../../tts/tts.runtime.js", () => ({
      maybeApplyTtsToPayload: (params: unknown) => ttsMocks.maybeApplyTtsToPayload(params),
    }));
    vi.doMock("../../tts/status-config.js", () => ({
      resolveStatusTtsSnapshot: () => ({
        autoMode: "always",
        provider: "auto",
        maxLength: 1500,
        summarize: true,
      }),
    }));
    vi.doMock("./dispatch-acp-tts.runtime.js", () => ({
      maybeApplyTtsToPayload: (params: unknown) => ttsMocks.maybeApplyTtsToPayload(params),
    }));
    vi.doMock("../../media-understanding/apply.js", () => ({
      applyMediaUnderstanding: (params: unknown) =>
        mediaUnderstandingMocks.applyMediaUnderstanding(params),
    }));
    vi.doMock("../../acp/runtime/session-meta.js", () => ({
      readAcpSessionEntry: (params: { sessionKey: string; cfg?: KaijiBotConfig }) =>
        sessionMetaMocks.readAcpSessionEntry(params),
    }));
    vi.doMock("./dispatch-acp-session.runtime.js", () => ({
      readAcpSessionEntry: (params: { sessionKey: string; cfg?: KaijiBotConfig }) =>
        sessionMetaMocks.readAcpSessionEntry(params),
    }));
    vi.doMock("../../infra/outbound/session-binding-service.js", () => ({
      getSessionBindingService: () => ({
        listBySession: (targetSessionKey: string) =>
          bindingServiceMocks.listBySession(targetSessionKey),
        unbind: (input: unknown) => bindingServiceMocks.unbind(input),
      }),
    }));
    vi.doMock("./dispatch-acp-cognitive.runtime.js", () => ({
      fireAfterTurn: async (record: unknown, deps: unknown) =>
        cognitiveMocks.fireAfterTurn(record, deps),
    }));
    vi.doMock("./session.js", () => ({
      initSessionState: (params: unknown) => resetMocks.initSessionState(params),
    }));
    vi.doMock("./commands-reset-hooks.js", () => ({
      emitResetCommandHooks: (params: unknown) => resetMocks.emitResetCommandHooks(params),
    }));
    ({ tryDispatchAcpReply } = await import("./dispatch-acp.js"));
    managerMocks.resolveSession.mockReset();
    managerMocks.runTurn.mockReset();
    managerMocks.runTurn.mockImplementation(
      async ({ onEvent }: { onEvent?: (event: unknown) => Promise<void> }) => {
        await onEvent?.({ type: "done" });
      },
    );
    managerMocks.getObservabilitySnapshot.mockReset();
    managerMocks.getObservabilitySnapshot.mockReturnValue({
      turns: { queueDepth: 0 },
      runtimeCache: { activeSessions: 0 },
    });
    policyMocks.resolveAcpDispatchPolicyError.mockReset();
    policyMocks.resolveAcpDispatchPolicyError.mockReturnValue(null);
    policyMocks.resolveAcpAgentPolicyError.mockReset();
    policyMocks.resolveAcpAgentPolicyError.mockReturnValue(null);
    routeMocks.routeReply.mockReset();
    routeMocks.routeReply.mockResolvedValue({ ok: true, messageId: "mock" });
    channelPluginMocks.getChannelPlugin.mockClear();
    messageActionMocks.runMessageAction.mockReset();
    messageActionMocks.runMessageAction.mockResolvedValue({ ok: true as const });
    ttsMocks.maybeApplyTtsToPayload.mockClear();
    ttsMocks.resolveTtsConfig.mockReset();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "final" });
    mediaUnderstandingMocks.applyMediaUnderstanding.mockReset();
    mediaUnderstandingMocks.applyMediaUnderstanding.mockResolvedValue(undefined);
    sessionMetaMocks.readAcpSessionEntry.mockReset();
    sessionMetaMocks.readAcpSessionEntry.mockReturnValue(null);
    bindingServiceMocks.listBySession.mockReset();
    bindingServiceMocks.listBySession.mockReturnValue([]);
    bindingServiceMocks.unbind.mockReset();
    bindingServiceMocks.unbind.mockResolvedValue([]);
    globalThis.fetch = originalFetch;
    managerMocks.getSessionStatus.mockReset();
    managerMocks.getSessionStatus.mockResolvedValue({ runtimeStatus: undefined });
    managerMocks.initializeSession.mockReset();
    managerMocks.closeSession.mockReset();
    managerMocks.closeSession.mockResolvedValue({ runtimeClosed: true, metaCleared: true });
    cognitiveMocks.fireAfterTurn.mockReset();
    resetMocks.initSessionState.mockReset();
    resetMocks.emitResetCommandHooks.mockReset();
    resetMocks.emitResetCommandHooks.mockResolvedValue(undefined);
  });

  it("hands a finished turn to the cognitive layer: the user's words, the agent's answer, the tool calls", async () => {
    setReadyAcpResolution();
    managerMocks.runTurn.mockImplementation(
      async ({ onEvent }: { onEvent: (event: unknown) => Promise<void> }) => {
        await onEvent({
          type: "tool_call",
          toolCallId: "tc-1",
          status: "completed",
          title: "read_file",
          text: "read_file (completed)",
        });
        await onEvent({
          type: "text_delta",
          text: "The plan is empty.",
          tag: "agent_message_chunk",
        });
        await onEvent({ type: "done", stopReason: "end_turn" });
      },
    );

    await runDispatch({
      bodyForAgent: "what is in the plan?",
      ctxOverrides: { SenderId: "ou_lab" },
    });

    // The turn is handed over once, whole, after it is over — the same record the embedded
    // loop's own turn becomes, so the persona, the fragments and the evolution signal read it.
    expect(cognitiveMocks.fireAfterTurn).toHaveBeenCalledTimes(1);
    const [record, deps] = cognitiveMocks.fireAfterTurn.mock.calls[0] as [
      Record<string, unknown>,
      unknown,
    ];
    expect(record).toMatchObject({
      sessionKey,
      agentId: "codex",
      senderId: "ou_lab",
      trigger: "user",
      assistantText: "The plan is empty.",
      toolCalls: [{ toolName: "read_file" }],
    });
    // The user's words as the model got them — the turn's context in front (B4), which the
    // entry takes off before any reader asks what the user said.
    expect(record.userText).toMatch(/\n\nwhat is in the plan\?$/);
    expect(cleanAfterTurnWords(String(record.userText), String(record.assistantText))).toEqual({
      userText: "what is in the plan?",
      assistantText: "The plan is empty.",
    });
    expect(typeof record.started).toBe("number");
    expect(deps).toBeUndefined();
  });

  it("hands the vendor's agent the turn's cognitive context in front of the user's words — the corrections and the mode the embedded loop gets", async () => {
    setReadyAcpResolution();
    // A correction this user gave before, kept for who is speaking (the session's agent, the sender).
    const { CorrectionStore } = await import("../../cognitive/correction/store.js");
    const { resolveConfigDir } = await import("../../utils.js");
    await new CorrectionStore(resolveConfigDir()).addOrReinforce("codex-acp", "ou_lab", {
      id: "c-1",
      domain: "KaijiBot",
      trigger: "用户问配置文件在哪",
      mistake: "答成了 ~/.openclaw/openclaw.json",
      correction: "配置在 ~/.kaijibot/kaijibot.json",
      provenance: "user",
      reinforcedCount: 1,
      createdAt: 1,
      lastReinforced: Date.now(),
    });
    mockVisibleTextTurn("配置在 ~/.kaijibot/kaijibot.json");

    await runDispatch({ bodyForAgent: "配置文件在哪", ctxOverrides: { SenderId: "ou_lab" } });

    const turn = managerMocks.runTurn.mock.calls[0]?.[0] as { text: string };
    // The same order the embedded loop's turn has: the cognitive context, then the user's words.
    expect(turn.text).toMatch(
      /^[\s\S]*## Known Corrections[\s\S]*\n\n## Current Mode: [^\n]+\n[\s\S]*\n\n配置文件在哪$/,
    );
    expect(turn.text).toContain("配置在 ~/.kaijibot/kaijibot.json");
    // A vendor's agent has none of the embedded loop's tools, so the section that names them stays out.
    expect(turn.text).not.toContain("## Skill Evolution");
  });

  it("does not hand a heartbeat's turn to the write-back, and nothing of a turn that failed", async () => {
    setReadyAcpResolution();
    mockVisibleTextTurn("HEARTBEAT_OK");
    await runDispatch({ bodyForAgent: "Read HEARTBEAT.md if it exists.", trigger: "heartbeat" });
    // The entry keeps the trigger and judges it by the embedded loop's rule (a heartbeat's
    // words are the system's) — what the dispatcher must not do is call it a person's turn.
    const [heartbeatRecord] = cognitiveMocks.fireAfterTurn.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(cognitiveMocks.fireAfterTurn).toHaveBeenCalledTimes(1);
    expect(heartbeatRecord).toMatchObject({ trigger: "heartbeat", sessionKey });

    cognitiveMocks.fireAfterTurn.mockClear();
    managerMocks.runTurn.mockRejectedValueOnce(new Error("agent gone"));
    await runDispatch({ bodyForAgent: "hello", ctxOverrides: { SenderId: "ou_lab" } });
    expect(cognitiveMocks.fireAfterTurn).not.toHaveBeenCalled();
  });

  it("starts the ACP session of an ACP bot's main conversation on its first message, with no spawn before it", async () => {
    const mainKey = "agent:main:main";
    managerMocks.resolveSession.mockReturnValue({ kind: "none", sessionKey: mainKey });
    managerMocks.initializeSession.mockImplementation(async () => {
      managerMocks.resolveSession.mockReturnValue({
        kind: "ready",
        sessionKey: mainKey,
        meta: createAcpSessionMeta(),
      });
      return {
        runtime: {},
        handle: { sessionKey: mainKey, backend: "acpx", runtimeSessionName: "runtime:1" },
        meta: createAcpSessionMeta(),
      };
    });
    const cfg = createAcpTestConfig({
      agents: { list: [{ id: "main", runtime: { type: "acp" } }] },
    } as KaijiBotConfig);

    const result = await runDispatch({ bodyForAgent: "hello", cfg, sessionKeyOverride: mainKey });

    expect(managerMocks.initializeSession).toHaveBeenCalledTimes(1);
    expect(managerMocks.initializeSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionKey: mainKey, agent: "main", mode: "persistent" }),
    );
    expect(managerMocks.runTurn).toHaveBeenCalledTimes(1);
    expect(result).not.toBeNull();
  });

  it("leaves a bot that is not configured for ACP to the embedded loop", async () => {
    managerMocks.resolveSession.mockReturnValue({ kind: "none", sessionKey: "agent:main:main" });
    const result = await runDispatch({
      bodyForAgent: "hello",
      sessionKeyOverride: "agent:main:main",
    });
    expect(managerMocks.initializeSession).not.toHaveBeenCalled();
    expect(managerMocks.runTurn).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it("answers the first message with the reason when the ACP session cannot start", async () => {
    managerMocks.resolveSession.mockReturnValue({ kind: "none", sessionKey: "agent:main:main" });
    managerMocks.initializeSession.mockRejectedValue(
      new AcpRuntimeError("ACP_BACKEND_UNAVAILABLE", "Antigravity needs a sign-in."),
    );
    const cfg = createAcpTestConfig({
      agents: { list: [{ id: "main", runtime: { type: "acp" } }] },
    } as KaijiBotConfig);
    const { dispatcher } = createDispatcher();

    const result = await runDispatch({
      bodyForAgent: "hello",
      cfg,
      dispatcher,
      sessionKeyOverride: "agent:main:main",
    });

    expect(managerMocks.runTurn).not.toHaveBeenCalled();
    expect(dispatcher.sendFinalReply).toHaveBeenCalledWith(
      expect.objectContaining({
        isError: true,
        text: expect.stringContaining("sign-in"),
      }),
    );
    expect(result).not.toBeNull();
  });

  describe("a reset in the conversation of a bot configured to run on a vendor's agent", () => {
    const mainKey = "agent:main:main";
    const cfg = createAcpTestConfig({
      agents: { list: [{ id: "main", runtime: { type: "acp" } }] },
    } as KaijiBotConfig);
    const readyMeta = createAcpSessionMeta({
      backend: "antigravity",
      agent: "main",
      runtimeOptions: { model: "gemini-4-carbon-low" },
    });

    /** The conversation has its session; closing it makes the next resolution none, as with the real manager. */
    function mockSessionThatStartsFreshAfterClose() {
      let closed = false;
      managerMocks.resolveSession.mockImplementation(
        (): { kind: "ready" | "none"; sessionKey: string; meta?: typeof readyMeta } =>
          closed
            ? { kind: "none", sessionKey: mainKey }
            : { kind: "ready", sessionKey: mainKey, meta: readyMeta },
      );
      managerMocks.closeSession.mockImplementation(async () => {
        closed = true;
        return { runtimeClosed: true, metaCleared: true };
      });
      managerMocks.initializeSession.mockImplementation(async () => {
        closed = false;
        return {
          runtime: {},
          handle: {
            sessionKey: mainKey,
            backend: "antigravity",
            runtimeSessionName: "antigravity:s2",
          },
          meta: readyMeta,
        };
      });
    }

    function mockResetState(bodyStripped: string) {
      resetMocks.initSessionState.mockResolvedValue({
        sessionCtx: {},
        sessionEntry: { sessionId: "session-2" },
        previousSessionEntry: { sessionId: "session-1" },
        sessionStore: {},
        sessionKey: mainKey,
        sessionId: "session-2",
        isNewSession: true,
        resetTriggered: true,
        systemSent: false,
        abortedLastRun: false,
        storePath: "/tmp/sessions.json",
        sessionScope: "per-sender",
        groupResolution: undefined,
        isGroup: false,
        triggerBodyNormalized: "/new",
        bodyStripped,
      });
    }

    it("answers a bare /new with a new session on both sides: KaijiBot's, reset the usual way, and the vendor agent's", async () => {
      mockSessionThatStartsFreshAfterClose();
      mockResetState("");

      // The operator, whom the dispatcher marks as allowed to command. The turn's body carries
      // the envelope a turn is sent with; the command is read in the channel's clean text.
      const result = await runDispatch({
        bodyForAgent: "[Fri 2027-01-01 21:24 GMT+8] /new",
        cfg,
        sessionKeyOverride: mainKey,
        ctxOverrides: { CommandBody: "/new", BodyForCommands: "/new", CommandAuthorized: true },
      });

      expect(result).not.toBeNull();
      // KaijiBot's side: the same reset the embedded path runs, with its hooks.
      expect(resetMocks.initSessionState).toHaveBeenCalledTimes(1);
      expect(resetMocks.emitResetCommandHooks).toHaveBeenCalledWith(
        expect.objectContaining({ action: "new", sessionKey: mainKey }),
      );
      // The vendor's side: the session is closed and the turn starts a new one — with the model the
      // conversation was switched to, as a reset keeps the model choice on the embedded path.
      expect(managerMocks.closeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionKey: mainKey,
          discardPersistentState: true,
          clearMeta: true,
        }),
      );
      expect(managerMocks.initializeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionKey: mainKey,
          runtimeOptions: { model: "gemini-4-carbon-low" },
        }),
      );
      // What the vendor's agent is asked: the Session Startup prompt the embedded loop runs.
      expect(managerMocks.runTurn).toHaveBeenCalledTimes(1);
      expect(managerMocks.runTurn.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          text: expect.stringContaining("A new session was started via /new or /reset."),
        }),
      );
    });

    it("answers /new with a message with the message, on the new session", async () => {
      mockSessionThatStartsFreshAfterClose();
      mockResetState("what is in the plan?");

      await runDispatch({
        bodyForAgent: "[Fri 2027-01-01 21:24 GMT+8] /new what is in the plan?",
        cfg,
        sessionKeyOverride: mainKey,
        ctxOverrides: {
          CommandBody: "/new what is in the plan?",
          BodyForCommands: "/new what is in the plan?",
          CommandAuthorized: true,
        },
      });

      expect(managerMocks.closeSession).toHaveBeenCalledTimes(1);
      expect(managerMocks.initializeSession).toHaveBeenCalledTimes(1);
      const sent = String(managerMocks.runTurn.mock.calls[0]?.[0]?.text);
      expect(sent.endsWith("what is in the plan?")).toBe(true);
      expect(sent).not.toContain("/new");
    });

    it("ignores a reset from a sender who is not authorized, as the embedded path does — nothing is reset, nothing runs", async () => {
      mockSessionThatStartsFreshAfterClose();
      const result = await runDispatch({
        bodyForAgent: "/new",
        cfg,
        sessionKeyOverride: mainKey,
        ctxOverrides: {
          CommandBody: "/new",
          BodyForCommands: "/new",
          CommandAuthorized: false,
          ForceSenderIsOwnerFalse: true,
        },
      });

      expect(result).not.toBeNull();
      expect(resetMocks.initSessionState).not.toHaveBeenCalled();
      expect(managerMocks.closeSession).not.toHaveBeenCalled();
      expect(managerMocks.runTurn).not.toHaveBeenCalled();
    });

    it("leaves a reset in any other conversation alone — a session bound to a conversation is upstream's", async () => {
      setReadyAcpResolution();
      await runDispatch({ bodyForAgent: "/new" });

      expect(resetMocks.initSessionState).not.toHaveBeenCalled();
      expect(managerMocks.closeSession).not.toHaveBeenCalled();
      expect(managerMocks.runTurn).toHaveBeenCalledTimes(1);
    });
  });

  it("records the turn in the session transcript under the backend and model that did it", async () => {
    // The transcript follows the agent the ACP meta names (codex), as any session of its does.
    const storePath = resolveDefaultSessionStorePath("codex");
    await fs.mkdir(path.dirname(storePath), { recursive: true });
    await fs.writeFile(
      storePath,
      JSON.stringify({ [sessionKey]: { sessionId: "sess-acp-1", chatType: "direct" } }),
      "utf-8",
    );
    managerMocks.resolveSession.mockReturnValue({
      kind: "ready",
      sessionKey,
      meta: createAcpSessionMeta({ backend: "antigravity" }),
    });
    const quota = {
      readAt: 1,
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remainingFraction: 0.5,
            },
          ],
        },
      ],
    };
    managerMocks.getSessionStatus.mockResolvedValue({
      backend: "antigravity",
      runtimeStatus: { details: { model: "gemini-3-pro", quota } },
    });
    managerMocks.runTurn.mockImplementation(
      async ({ onEvent }: { onEvent: (event: unknown) => Promise<void> }) => {
        await onEvent({ type: "text_delta", text: "Let me check.", stream: "thought" });
        await onEvent({
          type: "tool_call",
          tag: "tool_call_update",
          toolCallId: "tc-1",
          status: "completed",
          title: "Run command",
          text: "Run command (completed)",
          output: "ok",
        });
        await onEvent({ type: "text_delta", text: "Done.", tag: "agent_message_chunk" });
        await onEvent({ type: "done", stopReason: "end_turn" });
      },
    );

    await runDispatch({ bodyForAgent: "run acp" });

    const store = JSON.parse(await fs.readFile(storePath, "utf-8")) as Record<
      string,
      { sessionFile?: string }
    >;
    const sessionFile = store[sessionKey]?.sessionFile;
    expect(sessionFile).toBeTruthy();
    const messages = (await fs.readFile(sessionFile ?? "", "utf-8"))
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { message?: Record<string, unknown> }).message)
      .filter((message): message is Record<string, unknown> => message != null);
    expect(messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "assistant",
    ]);
    // The stored turn is the one the model got — the cognitive context in front of the user's
    // words, as the embedded loop stores its turns; what a person reads is the words (the
    // display strips the context).
    expect(messages[0]?.content).toMatch(/\n\nrun acp$/);
    expect(stripPerTurnContext(String(messages[0]?.content))).toBe("run acp");
    expect(messages[1]).toMatchObject({
      stopReason: "toolUse",
      provider: "antigravity",
      model: "gemini-3-pro",
    });
    expect(messages[2]).toMatchObject({
      role: "toolResult",
      toolCallId: "tc-1",
      toolName: "Run command",
      isError: false,
    });
    expect(messages[3]).toMatchObject({
      stopReason: "stop",
      provider: "antigravity",
      model: "gemini-3-pro",
      content: [{ type: "text", text: "Done." }],
      quota,
    });
  });

  it("routes ACP block output to originating channel", async () => {
    setReadyAcpResolution();
    mockRoutedTextTurn("hello");

    const { dispatcher } = createDispatcher();
    const result = await runDispatch({
      bodyForAgent: "reply",
      dispatcher,
      shouldRouteToOriginating: true,
    });

    expect(result?.counts.block).toBe(1);
    expect(routeMocks.routeReply).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "telegram",
        to: "telegram:thread-1",
      }),
    );
    expect(dispatcher.sendBlockReply).not.toHaveBeenCalled();
  });

  it("edits ACP tool lifecycle updates in place when supported", async () => {
    setReadyAcpResolution();
    mockToolLifecycleTurn("call-1");
    routeMocks.routeReply.mockResolvedValueOnce({ ok: true, messageId: "tool-msg-1" });

    const { dispatcher } = createDispatcher();
    await runDispatch({
      bodyForAgent: "run tool",
      cfg: createAcpConfigWithVisibleToolTags(),
      dispatcher,
      shouldRouteToOriginating: true,
    });

    expect(routeMocks.routeReply).toHaveBeenCalledTimes(1);
    expect(messageActionMocks.runMessageAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "edit",
        params: expect.objectContaining({
          messageId: "tool-msg-1",
        }),
      }),
    );
  });

  it("falls back to new tool message when edit fails", async () => {
    setReadyAcpResolution();
    mockToolLifecycleTurn("call-2");
    routeMocks.routeReply
      .mockResolvedValueOnce({ ok: true, messageId: "tool-msg-2" })
      .mockResolvedValueOnce({ ok: true, messageId: "tool-msg-2-fallback" });
    messageActionMocks.runMessageAction.mockRejectedValueOnce(new Error("edit unsupported"));

    const { dispatcher } = createDispatcher();
    await runDispatch({
      bodyForAgent: "run tool",
      cfg: createAcpConfigWithVisibleToolTags(),
      dispatcher,
      shouldRouteToOriginating: true,
    });

    expect(messageActionMocks.runMessageAction).toHaveBeenCalledTimes(1);
    expect(routeMocks.routeReply).toHaveBeenCalledTimes(2);
  });

  it("starts reply lifecycle when ACP turn starts, including hidden-only turns", async () => {
    setReadyAcpResolution();
    const onReplyStart = vi.fn();
    const { dispatcher } = createDispatcher();

    managerMocks.runTurn.mockImplementationOnce(
      async ({ onEvent }: { onEvent: (event: unknown) => Promise<void> }) => {
        await onEvent({
          type: "status",
          tag: "usage_update",
          text: "usage updated: 1/100",
          used: 1,
          size: 100,
        });
        await onEvent({ type: "done" });
      },
    );
    await runDispatch({
      bodyForAgent: "hidden",
      dispatcher,
      onReplyStart,
    });
    expect(onReplyStart).toHaveBeenCalledTimes(1);

    mockVisibleTextTurn();
    await dispatchVisibleTurn(onReplyStart);
    expect(onReplyStart).toHaveBeenCalledTimes(2);
  });

  it("starts reply lifecycle once per turn when output is delivered", async () => {
    setReadyAcpResolution();
    const onReplyStart = vi.fn();

    mockVisibleTextTurn();
    await dispatchVisibleTurn(onReplyStart);

    expect(onReplyStart).toHaveBeenCalledTimes(1);
  });

  it("does not start reply lifecycle for empty ACP prompt", async () => {
    setReadyAcpResolution();
    const onReplyStart = vi.fn();
    const { dispatcher } = createDispatcher();

    await runDispatch({
      bodyForAgent: "   ",
      dispatcher,
      onReplyStart,
    });

    expect(managerMocks.runTurn).not.toHaveBeenCalled();
    expect(onReplyStart).not.toHaveBeenCalled();
  });

  it("skips media understanding for text-only ACP turns", async () => {
    setReadyAcpResolution();
    mockVisibleTextTurn("text only");

    await runDispatch({
      bodyForAgent: "plain text prompt",
    });

    expect(mediaUnderstandingMocks.applyMediaUnderstanding).not.toHaveBeenCalled();
  });

  it("forwards normalized image attachments into ACP turns", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "dispatch-acp-"));
    const imagePath = path.join(tempDir, "inbound.png");
    try {
      await fs.writeFile(imagePath, "image-bytes");
      const attachments = await resolveAcpAttachments({
        cfg: createAcpTestConfig({
          channels: {
            imessage: {
              attachmentRoots: [tempDir],
            },
          },
        }),
        ctx: buildTestCtx({
          Provider: "imessage",
          Surface: "imessage",
          MediaPath: imagePath,
          MediaType: "image/png",
        }),
        runtime: {
          MediaAttachmentCache: class {
            async getBuffer() {
              return {
                buffer: Buffer.from("image-bytes"),
                mime: "image/png",
                fileName: "inbound.png",
                size: "image-bytes".length,
              };
            }
          } as unknown as typeof import("./dispatch-acp-media.runtime.js").MediaAttachmentCache,
          isMediaUnderstandingSkipError: (_error: unknown): _error is MediaUnderstandingSkipError =>
            false,
          normalizeAttachments: (ctx) => [
            {
              path: ctx.MediaPath,
              mime: ctx.MediaType,
              index: 0,
            },
          ],
          resolveMediaAttachmentLocalRoots: () => [tempDir],
        },
      });

      expect(attachments).toEqual([
        {
          mediaType: "image/png",
          data: Buffer.from("image-bytes").toString("base64"),
        },
      ]);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("skips ACP attachments outside allowed inbound roots", async () => {
    setReadyAcpResolution();
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "dispatch-acp-"));
    const imagePath = path.join(tempDir, "outside-root.png");
    try {
      await fs.writeFile(imagePath, "image-bytes");
      managerMocks.runTurn.mockResolvedValue(undefined);

      await runDispatch({
        bodyForAgent: "   ",
        ctxOverrides: {
          MediaPath: imagePath,
          MediaType: "image/png",
        },
      });

      expect(managerMocks.runTurn).not.toHaveBeenCalled();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("skips file URL ACP attachments outside allowed inbound roots", async () => {
    setReadyAcpResolution();
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "dispatch-acp-"));
    const imagePath = path.join(tempDir, "outside-root.png");
    try {
      await fs.writeFile(imagePath, "image-bytes");
      managerMocks.runTurn.mockResolvedValue(undefined);

      await runDispatch({
        bodyForAgent: "   ",
        ctxOverrides: {
          MediaPath: `file://${imagePath}`,
          MediaType: "image/png",
        },
      });

      expect(managerMocks.runTurn).not.toHaveBeenCalled();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("skips relative ACP attachment paths that resolve outside allowed inbound roots", async () => {
    setReadyAcpResolution();
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "dispatch-acp-"));
    const imagePath = path.join(tempDir, "outside-root.png");
    try {
      await fs.writeFile(imagePath, "image-bytes");
      managerMocks.runTurn.mockResolvedValue(undefined);

      await runDispatch({
        bodyForAgent: "   ",
        ctxOverrides: {
          MediaPath: path.relative(process.cwd(), imagePath),
          MediaType: "image/png",
        },
      });

      expect(managerMocks.runTurn).not.toHaveBeenCalled();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("does not fall back to remote URLs when ACP local attachment paths are blocked", async () => {
    setReadyAcpResolution();
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "dispatch-acp-"));
    const imagePath = path.join(tempDir, "outside-root.png");
    const fetchSpy = vi.fn(
      async () =>
        new Response(Buffer.from("remote-image"), {
          headers: {
            "content-type": "image/png",
          },
        }),
    );
    globalThis.fetch = withFetchPreconnect(fetchSpy as typeof fetch);
    try {
      await fs.writeFile(imagePath, "image-bytes");
      managerMocks.runTurn.mockResolvedValue(undefined);

      await runDispatch({
        bodyForAgent: "   ",
        ctxOverrides: {
          MediaPath: imagePath,
          MediaUrl: "https://example.com/image.png",
          MediaType: "image/png",
        },
      });

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(managerMocks.runTurn).not.toHaveBeenCalled();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("skips ACP turns for non-image attachments when there is no text prompt", async () => {
    setReadyAcpResolution();
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "dispatch-acp-"));
    const docPath = path.join(tempDir, "inbound.pdf");
    const { dispatcher } = createDispatcher();
    const onReplyStart = vi.fn();
    try {
      await fs.writeFile(docPath, "pdf-bytes");

      await runDispatch({
        bodyForAgent: "   ",
        dispatcher,
        onReplyStart,
        ctxOverrides: {
          MediaPath: docPath,
          MediaType: "application/pdf",
        },
      });

      expect(managerMocks.runTurn).not.toHaveBeenCalled();
      expect(onReplyStart).not.toHaveBeenCalled();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("surfaces ACP policy errors as final error replies", async () => {
    setReadyAcpResolution();
    policyMocks.resolveAcpDispatchPolicyError.mockReturnValue(
      new AcpRuntimeError("ACP_DISPATCH_DISABLED", "ACP dispatch is disabled by policy."),
    );
    const { dispatcher } = createDispatcher();

    await runDispatch({
      bodyForAgent: "test",
      dispatcher,
    });

    expect(managerMocks.runTurn).not.toHaveBeenCalled();
    expect(dispatcher.sendFinalReply).toHaveBeenCalledWith(
      expect.objectContaining({
        isError: true,
        text: expect.stringContaining("ACP dispatch is disabled by policy."),
      }),
    );
    expect(bindingServiceMocks.unbind).not.toHaveBeenCalled();
  });

  it("does not unbind stale bindings when ACP dispatch is disabled by policy", async () => {
    managerMocks.resolveSession.mockReturnValue({
      kind: "stale",
      sessionKey,
      error: new AcpRuntimeError("ACP_SESSION_INIT_FAILED", "ACP metadata is missing."),
    });
    policyMocks.resolveAcpDispatchPolicyError.mockReturnValue(
      new AcpRuntimeError("ACP_DISPATCH_DISABLED", "ACP dispatch is disabled by policy."),
    );
    const { dispatcher } = createDispatcher();

    await runDispatch({
      bodyForAgent: "test",
      dispatcher,
    });

    expect(managerMocks.runTurn).not.toHaveBeenCalled();
    expect(bindingServiceMocks.unbind).not.toHaveBeenCalled();
    expect(dispatcher.sendFinalReply).toHaveBeenCalledWith(
      expect.objectContaining({
        isError: true,
        text: expect.stringContaining("ACP dispatch is disabled by policy."),
      }),
    );
  });

  it("unbinds stale bound conversations before surfacing stale ACP resolution errors", async () => {
    const aliasSessionKey = "main";
    const canonicalSessionKey = "agent:main:main";
    managerMocks.resolveSession.mockReturnValue({
      kind: "stale",
      sessionKey: canonicalSessionKey,
      error: new AcpRuntimeError("ACP_SESSION_INIT_FAILED", "ACP metadata is missing."),
    });
    bindingServiceMocks.unbind.mockResolvedValueOnce([
      {
        bindingId: "discord:default:thread-1",
        targetSessionKey: canonicalSessionKey,
        targetKind: "session",
        conversation: {
          channel: "discord",
          accountId: "default",
          conversationId: "thread-1",
        },
        status: "active",
        boundAt: 0,
      },
    ]);
    const { dispatcher } = createDispatcher();

    await runDispatch({
      bodyForAgent: "test",
      dispatcher,
      sessionKeyOverride: aliasSessionKey,
    });

    expect(managerMocks.runTurn).not.toHaveBeenCalled();
    expect(bindingServiceMocks.unbind).toHaveBeenCalledTimes(1);
    expect(bindingServiceMocks.unbind).toHaveBeenCalledWith({
      targetSessionKey: canonicalSessionKey,
      reason: "acp-session-init-failed",
    });
    expect(dispatcher.sendFinalReply).toHaveBeenCalledWith(
      expect.objectContaining({
        isError: true,
        text: expect.stringContaining("ACP metadata is missing."),
      }),
    );
  });

  it("does not unbind valid bindings on generic ACP runTurn init failure", async () => {
    setReadyAcpResolution();
    // Match the post-reset module instance so dispatch-acp preserves the ACP error code.
    const { AcpRuntimeError: FreshAcpRuntimeError } = await import("../../acp/runtime/errors.js");
    managerMocks.runTurn.mockRejectedValueOnce(
      new FreshAcpRuntimeError(
        "ACP_SESSION_INIT_FAILED",
        "Could not initialize ACP session runtime.",
      ),
    );
    const { dispatcher } = createDispatcher();

    await runDispatch({
      bodyForAgent: "test",
      dispatcher,
    });

    expect(bindingServiceMocks.unbind).not.toHaveBeenCalled();
    expect(dispatcher.sendFinalReply).toHaveBeenCalledWith(
      expect.objectContaining({
        isError: true,
        text: expect.stringContaining("Could not initialize ACP session runtime."),
      }),
    );
  });

  it("unbinds stale bindings on ACP runTurn missing-metadata failures", async () => {
    const aliasSessionKey = "main";
    const canonicalSessionKey = "agent:main:main";
    managerMocks.resolveSession.mockReturnValue({
      kind: "ready",
      sessionKey: canonicalSessionKey,
      meta: createAcpSessionMeta(),
    });
    const { AcpRuntimeError: FreshAcpRuntimeError } = await import("../../acp/runtime/errors.js");
    managerMocks.runTurn.mockRejectedValueOnce(
      new FreshAcpRuntimeError(
        "ACP_SESSION_INIT_FAILED",
        `ACP metadata is missing for ${canonicalSessionKey}. Recreate this ACP session with /acp spawn and rebind the thread.`,
      ),
    );
    bindingServiceMocks.unbind.mockResolvedValueOnce([
      {
        bindingId: "discord:default:thread-1",
        targetSessionKey: canonicalSessionKey,
        targetKind: "session",
        conversation: {
          channel: "discord",
          accountId: "default",
          conversationId: "thread-1",
        },
        status: "active",
        boundAt: 0,
      },
    ]);
    const { dispatcher } = createDispatcher();

    await runDispatch({
      bodyForAgent: "test",
      dispatcher,
      sessionKeyOverride: aliasSessionKey,
    });

    expect(bindingServiceMocks.unbind).toHaveBeenCalledTimes(1);
    expect(bindingServiceMocks.unbind).toHaveBeenCalledWith({
      targetSessionKey: canonicalSessionKey,
      reason: "acp-session-init-failed",
    });
    expect(dispatcher.sendFinalReply).toHaveBeenCalledWith(
      expect.objectContaining({
        isError: true,
        text: expect.stringContaining("ACP metadata is missing"),
      }),
    );
  });

  it("uses canonical session keys for bound-session identity notices", async () => {
    const aliasSessionKey = "main";
    const canonicalSessionKey = "agent:main:main";
    managerMocks.resolveSession.mockReturnValue({
      kind: "ready",
      sessionKey: canonicalSessionKey,
      meta: createAcpSessionMeta({
        identity: {
          state: "pending",
          source: "ensure",
          lastUpdatedAt: Date.now(),
          acpxRecordId: "rec-main",
        },
      }),
    });
    bindingServiceMocks.listBySession.mockImplementation((targetSessionKey: string) =>
      targetSessionKey === canonicalSessionKey
        ? [
            {
              bindingId: "discord:default:thread-1",
              targetSessionKey: canonicalSessionKey,
              targetKind: "session",
              conversation: {
                channel: "discord",
                accountId: "default",
                conversationId: "thread-1",
              },
              status: "active",
              boundAt: 0,
            },
          ]
        : [],
    );
    sessionMetaMocks.readAcpSessionEntry.mockImplementation(
      (params: { sessionKey: string; cfg?: KaijiBotConfig }) =>
        params.sessionKey === canonicalSessionKey
          ? {
              cfg: params.cfg ?? createAcpTestConfig(),
              storePath: "/tmp/kaijibot-session-store.json",
              sessionKey: canonicalSessionKey,
              storeSessionKey: canonicalSessionKey,
              acp: createAcpSessionMeta({
                identity: {
                  state: "resolved",
                  source: "status",
                  lastUpdatedAt: Date.now(),
                  acpxSessionId: "acpx-main",
                },
              }),
            }
          : null,
    );
    managerMocks.runTurn.mockResolvedValue(undefined);
    const { dispatcher } = createDispatcher();

    await runDispatch({
      bodyForAgent: "test",
      dispatcher,
      sessionKeyOverride: aliasSessionKey,
    });

    expect(bindingServiceMocks.listBySession).toHaveBeenCalledWith(canonicalSessionKey);
    expect(dispatcher.sendFinalReply).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("Session ids resolved."),
      }),
    );
    expect(dispatcher.sendFinalReply).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("acpx session id: acpx-main"),
      }),
    );
  });

  it("honors the configured default account when checking bound-session identity notices", async () => {
    const canonicalSessionKey = "agent:main:main";
    managerMocks.resolveSession.mockReturnValue({
      kind: "ready",
      sessionKey: canonicalSessionKey,
      meta: createAcpSessionMeta({
        identity: {
          state: "pending",
          source: "ensure",
          lastUpdatedAt: Date.now(),
          acpxRecordId: "rec-work",
        },
      }),
    });
    bindingServiceMocks.listBySession.mockImplementation((targetSessionKey: string) =>
      targetSessionKey === canonicalSessionKey
        ? [
            {
              bindingId: "discord:work:thread-1",
              targetSessionKey: canonicalSessionKey,
              targetKind: "session",
              conversation: {
                channel: "discord",
                accountId: "work",
                conversationId: "thread-1",
              },
              status: "active",
              boundAt: 0,
            },
          ]
        : [],
    );
    sessionMetaMocks.readAcpSessionEntry.mockImplementation(
      (params: { sessionKey: string; cfg?: KaijiBotConfig }) =>
        params.sessionKey === canonicalSessionKey
          ? {
              cfg: params.cfg ?? createAcpTestConfig(),
              storePath: "/tmp/kaijibot-session-store.json",
              sessionKey: canonicalSessionKey,
              storeSessionKey: canonicalSessionKey,
              acp: createAcpSessionMeta({
                identity: {
                  state: "resolved",
                  source: "status",
                  lastUpdatedAt: Date.now(),
                  acpxSessionId: "acpx-work",
                },
              }),
            }
          : null,
    );
    managerMocks.runTurn.mockResolvedValue(undefined);
    const { dispatcher } = createDispatcher();

    await runDispatch({
      bodyForAgent: "test",
      dispatcher,
      cfg: createAcpTestConfig({
        channels: {
          discord: {
            defaultAccount: "work",
          },
        },
      }),
      ctxOverrides: {
        Provider: "discord",
        Surface: "discord",
      },
      sessionKeyOverride: canonicalSessionKey,
    });

    expect(bindingServiceMocks.listBySession).toHaveBeenCalledWith(canonicalSessionKey);
    expect(dispatcher.sendFinalReply).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("Session ids resolved."),
      }),
    );
    expect(dispatcher.sendFinalReply).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("acpx session id: acpx-work"),
      }),
    );
  });

  it("does not deliver final fallback text when routed block text was already visible", async () => {
    setReadyAcpResolution();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "final" });
    queueTtsReplies({ text: "CODEX_OK" }, {} as ReturnType<typeof ttsMocks.maybeApplyTtsToPayload>);
    const { result } = await runRoutedAcpTextTurn("CODEX_OK");

    expect(result?.counts.block).toBe(1);
    expect(result?.counts.final).toBe(0);
    expect(routeMocks.routeReply).toHaveBeenCalledTimes(1);
  });

  it("does not deliver final fallback text when routed discord block text was already visible", async () => {
    setReadyAcpResolution();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "final" });
    queueTtsReplies(
      { text: "Received your test message." },
      {} as ReturnType<typeof ttsMocks.maybeApplyTtsToPayload>,
    );
    mockRoutedTextTurn("Received your test message.");

    const { dispatcher } = createDispatcher();
    const result = await runDispatch({
      bodyForAgent: "run acp",
      dispatcher,
      shouldRouteToOriginating: true,
      originatingChannel: "discord",
      originatingTo: "channel:1478836151241412759",
    });

    expect(result?.counts.block).toBe(1);
    expect(result?.counts.final).toBe(0);
    expect(routeMocks.routeReply).toHaveBeenCalledTimes(1);
    expect(routeMocks.routeReply).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "discord",
        to: "channel:1478836151241412759",
        payload: expect.objectContaining({ text: "Received your test message." }),
      }),
    );
  });

  it("does not deliver final fallback text when routed Slack block text was already visible", async () => {
    setReadyAcpResolution();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "final" });
    queueTtsReplies(
      { text: "Shared update." },
      {} as ReturnType<typeof ttsMocks.maybeApplyTtsToPayload>,
    );
    mockRoutedTextTurn("Shared update.");

    const { dispatcher } = createDispatcher();
    const result = await runDispatch({
      bodyForAgent: "run acp",
      dispatcher,
      shouldRouteToOriginating: true,
      originatingChannel: "slack",
      originatingTo: "channel:C123",
    });

    expect(result?.counts.block).toBe(1);
    expect(result?.counts.final).toBe(0);
    expect(routeMocks.routeReply).toHaveBeenCalledTimes(1);
    expect(routeMocks.routeReply).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "slack",
        to: "channel:C123",
        payload: expect.objectContaining({ text: "Shared update." }),
      }),
    );
  });

  it("does not deliver final fallback text when direct block text was already visible", async () => {
    setReadyAcpResolution();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "final" });
    queueTtsReplies({ text: "CODEX_OK" }, {} as ReturnType<typeof ttsMocks.maybeApplyTtsToPayload>);
    mockVisibleTextTurn("CODEX_OK");

    const { dispatcher, counts } = createDispatcher();
    const result = await runDispatch({
      bodyForAgent: "reply",
      dispatcher,
      ctxOverrides: {
        Provider: "telegram",
        Surface: "telegram",
      },
    });

    expect(result?.counts.block).toBe(0);
    expect(result?.counts.final).toBe(0);
    expect(counts.block).toBe(0);
    expect(counts.final).toBe(0);
    expect(dispatcher.sendBlockReply).toHaveBeenCalledWith(
      expect.objectContaining({ text: "CODEX_OK" }),
    );
    expect(dispatcher.sendFinalReply).not.toHaveBeenCalled();
  });

  it("does not deliver final fallback text when direct discord block text was already visible", async () => {
    setReadyAcpResolution();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "final" });
    queueTtsReplies(
      { text: "Received." },
      {} as ReturnType<typeof ttsMocks.maybeApplyTtsToPayload>,
    );
    mockVisibleTextTurn("Received.");

    const { dispatcher, counts } = createDispatcher();
    const result = await runDispatch({
      bodyForAgent: "reply",
      dispatcher,
      ctxOverrides: {
        Provider: "discord",
        Surface: "discord",
      },
    });

    expect(result?.counts.block).toBe(0);
    expect(result?.counts.final).toBe(0);
    expect(counts.block).toBe(0);
    expect(counts.final).toBe(0);
    expect(dispatcher.sendBlockReply).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Received." }),
    );
    expect(dispatcher.sendFinalReply).not.toHaveBeenCalled();
  });

  it("does not deliver final fallback text when direct Slack block text was already visible", async () => {
    setReadyAcpResolution();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "final" });
    queueTtsReplies(
      { text: "Slack says hi." },
      {} as ReturnType<typeof ttsMocks.maybeApplyTtsToPayload>,
    );
    mockVisibleTextTurn("Slack says hi.");

    const { dispatcher, counts } = createDispatcher();
    const result = await runDispatch({
      bodyForAgent: "reply",
      dispatcher,
      ctxOverrides: {
        Provider: "slack",
        Surface: "slack",
      },
    });

    expect(result?.counts.block).toBe(0);
    expect(result?.counts.final).toBe(0);
    expect(counts.block).toBe(0);
    expect(counts.final).toBe(0);
    expect(dispatcher.sendBlockReply).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Slack says hi." }),
    );
    expect(dispatcher.sendFinalReply).not.toHaveBeenCalled();
  });

  it("treats visible telegram ACP block delivery as a successful final response", async () => {
    setReadyAcpResolution();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "final" });
    queueTtsReplies({ text: "CODEX_OK" }, {} as ReturnType<typeof ttsMocks.maybeApplyTtsToPayload>);
    mockVisibleTextTurn("CODEX_OK");

    const { dispatcher } = createDispatcher();
    const result = await runDispatch({
      bodyForAgent: "reply",
      dispatcher,
      ctxOverrides: {
        Provider: "telegram",
        Surface: "telegram",
      },
    });

    expect(result?.queuedFinal).toBe(true);
    expect(dispatcher.sendBlockReply).toHaveBeenCalledWith(
      expect.objectContaining({ text: "CODEX_OK" }),
    );
    expect(dispatcher.sendFinalReply).not.toHaveBeenCalled();
  });

  it("preserves final fallback when direct block text is filtered by channels without a visibility override", async () => {
    setReadyAcpResolution();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "final" });
    queueTtsReplies({ text: "CODEX_OK" }, {} as ReturnType<typeof ttsMocks.maybeApplyTtsToPayload>);
    mockVisibleTextTurn("CODEX_OK");

    const { dispatcher, counts } = createDispatcher();
    const result = await runDispatch({
      bodyForAgent: "reply",
      dispatcher,
      ctxOverrides: {
        Provider: "whatsapp",
        Surface: "whatsapp",
      },
    });

    expect(result?.counts.block).toBe(0);
    expect(result?.counts.final).toBe(0);
    expect(counts.block).toBe(0);
    expect(counts.final).toBe(0);
    expect(dispatcher.sendBlockReply).toHaveBeenCalledWith(
      expect.objectContaining({ text: "CODEX_OK" }),
    );
    expect(dispatcher.sendFinalReply).toHaveBeenCalledWith(
      expect.objectContaining({ text: "CODEX_OK" }),
    );
  });

  it("falls back to final text when a later telegram ACP block delivery fails", async () => {
    setReadyAcpResolution();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "final" });
    queueTtsReplies(
      { text: "First chunk. " },
      { text: "Second chunk." },
      {} as ReturnType<typeof ttsMocks.maybeApplyTtsToPayload>,
    );
    const cfg = createAcpTestConfig({
      acp: {
        enabled: true,
        stream: {
          deliveryMode: "live",
          coalesceIdleMs: 0,
          maxChunkChars: 64,
        },
      },
    });
    managerMocks.runTurn.mockImplementation(
      async ({ onEvent }: { onEvent: (event: unknown) => Promise<void> }) => {
        await onEvent({ type: "text_delta", text: "First chunk. ", tag: "agent_message_chunk" });
        await onEvent({ type: "text_delta", text: "Second chunk.", tag: "agent_message_chunk" });
        await onEvent({ type: "done" });
      },
    );

    const { dispatcher } = createDispatcher();
    (dispatcher.sendBlockReply as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    const result = await runDispatch({
      bodyForAgent: "reply",
      cfg,
      dispatcher,
      ctxOverrides: {
        Provider: "telegram",
        Surface: "telegram",
      },
    });

    expect(dispatcher.sendBlockReply).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ text: "First chunk. " }),
    );
    expect(dispatcher.sendBlockReply).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ text: "Second chunk." }),
    );
    expect(dispatcher.sendFinalReply).toHaveBeenCalledWith(
      expect.objectContaining({ text: "First chunk. \nSecond chunk." }),
    );
    expect(result?.queuedFinal).toBe(true);
  });

  it("streams the agent's words as they come to the gateway's chat frames — the reply is not shown only once it is whole", async () => {
    // The gateway turns `assistant` agent events into its chat delta frames (server-chat.ts).
    // The dispatch emitted only the lifecycle, so a Control UI conversation with a vendor's
    // agent showed nothing until the answer was complete (lab gateway, 2027-01-01).
    setReadyAcpResolution();
    const cfg = createAcpTestConfig();
    managerMocks.runTurn.mockImplementation(
      async ({ onEvent }: { onEvent: (event: unknown) => Promise<void> }) => {
        await onEvent({ type: "text_delta", text: "你", tag: "agent_message_chunk" });
        await onEvent({ type: "text_delta", text: "好", tag: "agent_message_chunk" });
        await onEvent({ type: "text_delta", text: " (thinking)", stream: "thought" });
        await onEvent({ type: "done", stopReason: "end_turn" });
      },
    );
    type Seen = {
      runId: string;
      stream: string;
      text?: unknown;
      delta?: unknown;
      phase?: unknown;
    };
    const seen: Seen[] = [];
    const unsubscribe = onAgentEvent((event) => {
      const data = (event.data ?? {}) as Record<string, unknown>;
      seen.push({
        runId: event.runId,
        stream: event.stream,
        text: data.text,
        delta: data.delta,
        phase: data.phase,
      });
    });
    try {
      const { dispatcher } = createDispatcher();
      await runDispatch({
        bodyForAgent: "hello",
        cfg,
        dispatcher,
        runIdOverride: "run-a6-stream",
      });
      const own = seen.filter((event) => event.runId === "run-a6-stream");
      expect(
        own
          .filter((event) => event.stream === "assistant")
          .map((event) => [event.text, event.delta]),
      ).toEqual([
        ["你", "你"],
        ["你好", "好"],
      ]);
      // The run's start is the chat entry's own to announce; the dispatch ends the run.
      expect(
        own.flatMap((event) => (typeof event.phase === "string" ? [event.phase] : [])),
      ).toEqual(["end"]);
    } finally {
      unsubscribe();
    }
  });

  it("honors the configured default account for ACP projector chunking when AccountId is omitted", async () => {
    setReadyAcpResolution();
    const cfg = createAcpTestConfig({
      channels: {
        discord: {
          defaultAccount: "work",
          accounts: {
            work: {
              textChunkLimit: 5,
            },
          },
        },
      },
    });
    managerMocks.runTurn.mockImplementation(
      async ({ onEvent }: { onEvent: (event: unknown) => Promise<void> }) => {
        await onEvent({ type: "text_delta", text: "abcdef", tag: "agent_message_chunk" });
        await onEvent({ type: "done" });
      },
    );

    const { dispatcher } = createDispatcher();
    await runDispatch({
      bodyForAgent: "reply",
      cfg,
      dispatcher,
      ctxOverrides: {
        Provider: "discord",
        Surface: "discord",
      },
    });

    expect(dispatcher.sendBlockReply).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ text: "abcde" }),
    );
    expect(dispatcher.sendBlockReply).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ text: "f" }),
    );
  });

  it("does not add a second routed payload when routed block text was already visible", async () => {
    setReadyAcpResolution();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "final" });
    queueTtsReplies({ text: "Task completed" }, {
      mediaUrl: "https://example.com/final.mp3",
      audioAsVoice: true,
    } as MockTtsReply);
    const { result } = await runRoutedAcpTextTurn("Task completed");

    expect(result?.counts.block).toBe(1);
    expect(result?.counts.final).toBe(0);
    expect(routeMocks.routeReply).toHaveBeenCalledTimes(1);
    expectRoutedPayload(1, {
      text: "Task completed",
    });
  });

  it("skips fallback when TTS mode is all (blocks already processed with TTS)", async () => {
    setReadyAcpResolution();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "all" });
    const { result } = await runRoutedAcpTextTurn("Response");

    expect(result?.counts.block).toBe(1);
    expect(result?.counts.final).toBe(0);
    expect(routeMocks.routeReply).toHaveBeenCalledTimes(1);
  });

  it("skips final TTS and fallback when no block text was accumulated", async () => {
    setReadyAcpResolution();
    ttsMocks.resolveTtsConfig.mockReturnValue({ mode: "final" });

    managerMocks.runTurn.mockImplementation(
      async ({ onEvent }: { onEvent: (event: unknown) => Promise<void> }) => {
        await onEvent({ type: "done" });
      },
    );

    const { dispatcher } = createDispatcher();
    const result = await runDispatch({
      bodyForAgent: "run acp",
      dispatcher,
      shouldRouteToOriginating: true,
    });

    expect(result?.counts.block).toBe(0);
    expect(result?.counts.final).toBe(0);
    expect(routeMocks.routeReply).not.toHaveBeenCalled();
    expect(ttsMocks.maybeApplyTtsToPayload).not.toHaveBeenCalled();
  });
});
