// The common mocks first: they register the stubs the reply tests share, among them the model
// resolver, which this file then makes report a bot without a model.
import "./get-reply.test-runtime-mocks.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MissingAgentModelConfigError } from "../../agents/defaults.js";
import type { MsgContext } from "../templating.js";
import { loadGetReplyModuleForTest } from "./get-reply.test-loader.js";

/**
 * A bot may name no model of its own. A conversation of such a bot that was switched to a
 * vendor's agent (`/model <vendor>/<model>`) is answered there, by the dispatch — which never
 * comes here. KaijiBot's own commands in it (`/acp model`) go to KaijiBot's command layer, which
 * needs no model. The reply pipeline must not stop them at the model it resolves before anything
 * else.
 */

const mocks = vi.hoisted(() => ({
  resolveReplyDirectives: vi.fn(),
  handleInlineActions: vi.fn(),
  emitResetCommandHooks: vi.fn(),
  initSessionState: vi.fn(),
}));
vi.mock("./commands-core.js", () => ({
  emitResetCommandHooks: (...args: unknown[]) => mocks.emitResetCommandHooks(...args),
}));
vi.mock("./commands-core.runtime.js", () => ({
  emitResetCommandHooks: (...args: unknown[]) => mocks.emitResetCommandHooks(...args),
}));
vi.mock("./get-reply-directives.js", () => ({
  resolveReplyDirectives: (...args: unknown[]) => mocks.resolveReplyDirectives(...args),
}));
vi.mock("./get-reply-inline-actions.js", () => ({
  handleInlineActions: (...args: unknown[]) => mocks.handleInlineActions(...args),
}));
vi.mock("./session.js", () => ({
  initSessionState: (...args: unknown[]) => mocks.initSessionState(...args),
}));
// What the session store keeps for a conversation; nothing unless a test says otherwise.
const sessionMetaMocks = vi.hoisted(() => ({
  readAcpSessionEntry: vi.fn((_params: unknown): unknown => null),
}));
vi.mock("../../acp/runtime/session-meta.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../acp/runtime/session-meta.js")>();
  return {
    ...actual,
    readAcpSessionEntry: (params: unknown) => sessionMetaMocks.readAcpSessionEntry(params),
  };
});

let getReplyFromConfig: typeof import("./get-reply.js").getReplyFromConfig;
/** The common mocks' runner stub, which must never be asked to run a model here. */
let runPreparedReply: typeof import("./get-reply-run.js").runPreparedReply;
/** The common mocks' model resolver, made here to report a bot without a model. */
let resolveDefaultModel: typeof import("./directive-handling.defaults.js").resolveDefaultModel;

async function loadGetReplyRuntimeForTest() {
  // Imported after the common mocks registered: these are the stubs, not the real functions.
  ({ runPreparedReply } = await import("./get-reply-run.js"));
  ({ resolveDefaultModel } = await import("./directive-handling.defaults.js"));
  ({ getReplyFromConfig } = await loadGetReplyModuleForTest({ cacheKey: import.meta.url }));
}

function buildCommandContext(body: string): MsgContext {
  return {
    Provider: "telegram",
    Surface: "telegram",
    ChatType: "direct",
    Body: body,
    RawBody: body,
    CommandBody: body,
    BodyForCommands: body,
    CommandSource: "native",
    CommandAuthorized: true,
    SessionKey: "telegram:slash:123",
    CommandTargetSessionKey: "agent:main:telegram:direct:123",
    From: "telegram:123",
    To: "slash:123",
  };
}

function createContinueDirectivesResult(body: string) {
  return {
    kind: "continue" as const,
    result: {
      commandSource: body,
      command: {
        surface: "telegram",
        channel: "telegram",
        channelId: "telegram",
        ownerList: [],
        senderIsOwner: true,
        isAuthorizedSender: true,
        senderId: "123",
        abortKey: "telegram:slash:123",
        rawBodyNormalized: body,
        commandBodyNormalized: body,
        from: "telegram:123",
        to: "slash:123",
      },
      allowTextCommands: true,
      skillCommands: [],
      directives: {},
      cleanedBody: body,
      elevatedEnabled: false,
      elevatedAllowed: false,
      elevatedFailures: [],
      defaultActivation: "always",
      resolvedThinkLevel: undefined,
      resolvedVerboseLevel: "off",
      resolvedReasoningLevel: "off",
      resolvedElevatedLevel: "off",
      execOverrides: undefined,
      blockStreamingEnabled: false,
      blockReplyChunking: undefined,
      resolvedBlockStreamingBreak: undefined,
      provider: "",
      model: "",
      modelState: {
        resolveDefaultThinkingLevel: async () => undefined,
      },
      contextTokens: 0,
      inlineStatusRequested: false,
      directiveAck: undefined,
      perMessageQueueMode: undefined,
      perMessageQueueOptions: undefined,
    },
  };
}

describe("getReplyFromConfig on a bot that has no model of its own", () => {
  beforeEach(async () => {
    await loadGetReplyRuntimeForTest();
    vi.stubEnv("KAIJIBOT_ALLOW_SLOW_REPLY_TESTS", "1");
    mocks.resolveReplyDirectives.mockReset();
    mocks.handleInlineActions.mockReset();
    mocks.emitResetCommandHooks.mockReset();
    mocks.initSessionState.mockReset();
    sessionMetaMocks.readAcpSessionEntry.mockReset();
    sessionMetaMocks.readAcpSessionEntry.mockReturnValue(null);
    vi.mocked(runPreparedReply).mockClear();

    // No model configured, as the real resolver reports it.
    vi.mocked(resolveDefaultModel).mockReset();
    vi.mocked(resolveDefaultModel).mockImplementation(() => {
      throw new MissingAgentModelConfigError("resolveConfiguredModelRef");
    });

    mocks.initSessionState.mockResolvedValue({
      sessionCtx: buildCommandContext("/acp model"),
      sessionEntry: {},
      previousSessionEntry: undefined,
      sessionStore: {},
      sessionKey: "agent:main:telegram:direct:123",
      sessionId: "session-1",
      isNewSession: true,
      resetTriggered: false,
      systemSent: false,
      abortedLastRun: false,
      storePath: "/tmp/sessions.json",
      sessionScope: "per-sender",
      groupResolution: undefined,
      isGroup: false,
      triggerBodyNormalized: "/acp model",
      bodyStripped: "/acp model",
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("lets KaijiBot's own command through to the command layer, which answers without a model", async () => {
    mocks.resolveReplyDirectives.mockResolvedValue({
      kind: "reply",
      reply: { text: "- gemini-4-carbon-low — Gemini Carbon (Low) (current)" },
    });

    const reply = await getReplyFromConfig(buildCommandContext("/acp model"), undefined, {});

    expect(reply).toEqual({ text: "- gemini-4-carbon-low — Gemini Carbon (Low) (current)" });
    expect(mocks.resolveReplyDirectives).toHaveBeenCalledTimes(1);
    expect(runPreparedReply).not.toHaveBeenCalled();
  });

  it("still fails a message that is not a command with the missing model, before anything else", async () => {
    await expect(
      getReplyFromConfig(buildCommandContext("what is in the plan?"), undefined, {}),
    ).rejects.toBeInstanceOf(MissingAgentModelConfigError);

    expect(mocks.initSessionState).not.toHaveBeenCalled();
    expect(mocks.resolveReplyDirectives).not.toHaveBeenCalled();
  });

  it("runs a message of a bot without a model on the model its conversation was switched to — the way back from a vendor's agent", async () => {
    // The conversation was on the vendor's agent; `/model zai/glm-5.4` (the embedded path's own
    // directive) kept the choice with the conversation. The next message is the embedded loop's,
    // on that model — the bot's missing default is not what runs.
    const entry = {
      sessionId: "session-1",
      providerOverride: "zai",
      modelOverride: "glm-5.4",
      modelOverrideSource: "user" as const,
    };
    sessionMetaMocks.readAcpSessionEntry.mockReturnValue({ entry });
    mocks.initSessionState.mockResolvedValue({
      sessionCtx: buildCommandContext("what is in the plan?"),
      sessionEntry: entry,
      previousSessionEntry: undefined,
      sessionStore: { "agent:main:telegram:direct:123": entry },
      sessionKey: "agent:main:telegram:direct:123",
      sessionId: "session-1",
      isNewSession: false,
      resetTriggered: false,
      systemSent: false,
      abortedLastRun: false,
      storePath: "/tmp/sessions.json",
      sessionScope: "per-sender",
      groupResolution: undefined,
      isGroup: false,
      triggerBodyNormalized: "what is in the plan?",
      bodyStripped: "what is in the plan?",
    });
    const continueResult = createContinueDirectivesResult("what is in the plan?");
    mocks.resolveReplyDirectives.mockResolvedValue({
      ...continueResult,
      result: { ...continueResult.result, provider: "zai", model: "glm-5.4" },
    });
    mocks.handleInlineActions.mockResolvedValue({
      kind: "continue",
      directives: {},
      abortedLastRun: false,
    });

    await getReplyFromConfig(buildCommandContext("what is in the plan?"), undefined, {});

    expect(runPreparedReply).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "zai", model: "glm-5.4" }),
    );
  });

  it("fails a command turn that would reach the model the same way — the command layer is all it gains", async () => {
    mocks.resolveReplyDirectives.mockResolvedValue(createContinueDirectivesResult("/new continue"));
    mocks.handleInlineActions.mockResolvedValue({
      kind: "continue",
      directives: {},
      abortedLastRun: false,
    });

    await expect(
      getReplyFromConfig(buildCommandContext("/new continue"), undefined, {}),
    ).rejects.toBeInstanceOf(MissingAgentModelConfigError);

    // Fails before the model runs, not inside it: the runner is never asked for.
    expect(runPreparedReply).not.toHaveBeenCalled();
  });
});
