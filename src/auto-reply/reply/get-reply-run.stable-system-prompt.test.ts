/**
 * `agents.defaults.loop.stableSystemPrompt`: what changes from turn to turn
 * must not sit in the system prompt (the provider's cache holds only while
 * that prompt is byte-identical), so the switch carries it in the user message
 * instead. These tests read what `runPreparedReply` hands the agent runner:
 * the system-prompt additions and the two prompt bodies.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const personaLoad = vi.hoisted(() => vi.fn());

vi.mock("../../agents/auth-profiles/session-override.js", () => ({
  resolveSessionAuthProfileOverride: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../agents/pi-embedded.runtime.js", () => ({
  abortEmbeddedPiRun: vi.fn().mockReturnValue(false),
  isEmbeddedPiRunActive: vi.fn().mockReturnValue(false),
  isEmbeddedPiRunStreaming: vi.fn().mockReturnValue(false),
  resolveActiveEmbeddedRunSessionId: vi.fn().mockReturnValue(undefined),
  resolveEmbeddedSessionLane: vi.fn().mockReturnValue("session:session-key"),
  waitForEmbeddedPiRunEnd: vi.fn().mockResolvedValue(true),
}));

vi.mock("../../config/sessions/group.js", () => ({
  resolveGroupSessionKey: vi.fn().mockReturnValue(undefined),
}));

vi.mock("../../config/sessions/paths.js", () => ({
  resolveSessionFilePath: vi.fn().mockReturnValue("/tmp/session.jsonl"),
  resolveSessionFilePathOptions: vi.fn().mockReturnValue({}),
}));

vi.mock("../../config/config.js", () => ({
  readConfigFileSnapshot: vi.fn().mockResolvedValue({ resolved: { agents: { list: [] } } }),
}));

vi.mock("../../config/sessions/store.runtime.js", () => ({
  updateSessionStore: vi.fn(),
}));

vi.mock("../../globals.js", () => ({
  logVerbose: vi.fn(),
}));

vi.mock("../../process/command-queue.js", () => ({
  clearCommandLane: vi.fn().mockReturnValue(0),
  getQueueSize: vi.fn().mockReturnValue(0),
}));

vi.mock("../../routing/session-key.js", () => ({
  normalizeMainKey: vi.fn().mockReturnValue("main"),
  normalizeAgentId: vi.fn().mockImplementation((id?: string) => id ?? "default"),
}));

vi.mock("../../utils.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils.js")>()),
  resolveConfigDir: vi.fn().mockReturnValue("/tmp/kaijibot-test"),
}));

vi.mock("../../utils/provider-utils.js", () => ({
  isReasoningTagProvider: vi.fn().mockReturnValue(false),
}));

vi.mock("../command-detection.js", () => ({
  hasControlCommand: vi.fn().mockReturnValue(false),
}));

vi.mock("./agent-runner.runtime.js", () => ({
  runReplyAgent: vi.fn().mockResolvedValue({ text: "ok" }),
}));

vi.mock("./auto-recall.js", () => ({
  buildAutoRecallContext: vi.fn().mockResolvedValue("## Recalled Memory\nORION-RECALLED"),
}));

vi.mock("./body.js", () => ({
  applySessionHints: vi.fn().mockImplementation(async ({ baseBody }) => baseBody),
}));

vi.mock("./groups.js", () => ({
  buildGroupIntro: vi.fn().mockReturnValue("## Group Intro\nLurking until mentioned."),
  buildGroupChatContext: vi.fn().mockReturnValue("## Group Chat\nname, participants"),
}));

vi.mock("./inbound-meta.js", () => ({
  buildInboundMetaSystemPrompt: vi.fn().mockReturnValue("## Inbound Context (trusted metadata)"),
  buildInboundUserContextPrefix: vi.fn().mockReturnValue("[Conversation info]"),
}));

vi.mock("./queue/settings.js", () => ({
  resolveQueueSettings: vi.fn().mockReturnValue({ mode: "followup" }),
}));

vi.mock("./route-reply.runtime.js", () => ({
  routeReply: vi.fn(),
}));

vi.mock("./session-updates.runtime.js", () => ({
  ensureSkillSnapshot: vi.fn().mockImplementation(async ({ sessionEntry, systemSent }) => ({
    sessionEntry,
    systemSent,
    skillsSnapshot: undefined,
  })),
}));

vi.mock("./session-system-events.js", () => ({
  drainFormattedSystemEvents: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./typing-mode.js", () => ({
  resolveTypingMode: vi.fn().mockReturnValue("off"),
}));

// The cognitive layer, as markers: what matters here is where its text ends up.
vi.mock("../../cognitive/context-writer.js", () => ({
  buildCognitiveModePrompt: vi.fn().mockReturnValue({
    prompt: "## Persona\nInterested: ORION-PERSONA",
    turnContext: "## Mode\ntask",
    classification: { mode: "task", confidence: 0.9 },
  }),
  shouldBuildHandshake: vi.fn().mockReturnValue(false),
}));

vi.mock("../../cognitive/insight/llm-engine.js", () => ({
  looksLikeImperativeInjection: vi.fn().mockReturnValue(false),
}));

vi.mock("../../cognitive/persona/store.js", () => ({
  PersonaStore: class {
    load = personaLoad;
    update = vi.fn();
  },
}));

vi.mock("../../cognitive/identity.js", () => ({
  resolveCognitiveUserId: vi.fn().mockReturnValue("u1"),
}));

vi.mock("../../cognitive/correction/store.js", () => ({
  CorrectionStore: class {
    listActive = vi.fn().mockResolvedValue([]);
  },
}));

vi.mock("../../cognitive/context-manifest.js", () => ({
  buildContextManifest: vi.fn().mockReturnValue({ mode: "task" }),
}));

let runPreparedReply: typeof import("./get-reply-run.js").runPreparedReply;
let runReplyAgent: typeof import("./agent-runner.runtime.js").runReplyAgent;
let replyRunTesting: typeof import("./reply-run-registry.js").__testing;

type Params = Parameters<typeof runPreparedReply>[0];

const PERSONA = {
  identity: { displayName: "ORION" },
  coreTraits: {},
  interests: {},
  recentFocus: [],
  rapport: { trustScore: 0.5 },
  lifecycle: { lastActiveAt: 0 },
  feedbackProfile: {},
};

function params(overrides: Partial<Params> = {}): Params {
  return {
    ctx: {
      Body: "hello",
      RawBody: "hello",
      CommandBody: "hello",
      OriginatingChannel: "feishu",
      Provider: "feishu",
      ChatType: "direct",
      SenderId: "u1",
    },
    sessionCtx: {
      Body: "hello",
      BodyStripped: "hello",
      Provider: "feishu",
      ChatType: "direct",
      OriginatingChannel: "feishu",
      SenderId: "u1",
    },
    cfg: {
      session: {},
      channels: {},
      agents: { defaults: { loop: { stableSystemPrompt: true } } },
      cognitive: { enabled: true },
    },
    agentId: "main",
    agentDir: "/tmp/agent",
    agentCfg: {},
    sessionCfg: {},
    commandAuthorized: true,
    command: {
      surface: "feishu",
      channel: "feishu",
      isAuthorizedSender: true,
      abortKey: "session-key",
      ownerList: [],
      senderIsOwner: false,
      rawBodyNormalized: "",
      commandBodyNormalized: "",
    } as never,
    commandSource: "",
    allowTextCommands: true,
    directives: {
      hasThinkDirective: false,
      thinkLevel: undefined,
    } as never,
    defaultActivation: "always",
    resolvedThinkLevel: "high",
    resolvedVerboseLevel: "off",
    resolvedReasoningLevel: "off",
    resolvedElevatedLevel: "off",
    elevatedEnabled: false,
    elevatedAllowed: false,
    blockStreamingEnabled: false,
    resolvedBlockStreamingBreak: "message_end",
    modelState: {
      resolveDefaultThinkingLevel: async () => "medium",
    } as never,
    provider: "zai",
    model: "glm-5.3-flash",
    typing: {
      onReplyStart: vi.fn().mockResolvedValue(undefined),
      cleanup: vi.fn(),
    } as never,
    defaultProvider: "zai",
    defaultModel: "glm-5.3-flash",
    timeoutMs: 30_000,
    isNewSession: true,
    resetTriggered: false,
    systemSent: true,
    sessionKey: "agent:main:u1",
    workspaceDir: "/tmp/workspace",
    abortedLastRun: false,
    ...overrides,
  };
}

function handedToRunner(): { systemPrompt: string; prompt: string; queued: string } {
  const call = vi.mocked(runReplyAgent).mock.calls[0]?.[0];
  if (!call) {
    throw new Error("the agent runner was not called");
  }
  return {
    systemPrompt: call.followupRun.run.extraSystemPrompt ?? "",
    prompt: call.commandBody,
    queued: call.followupRun.prompt,
  };
}

/** True when each part appears in `text`, in this order. */
function order(text: string, parts: string[]): boolean {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    if (at < 0) {
      return false;
    }
    from = at + part.length;
  }
  return true;
}

describe("stableSystemPrompt", () => {
  beforeAll(async () => {
    ({ runPreparedReply } = await import("./get-reply-run.js"));
    ({ runReplyAgent } = await import("./agent-runner.runtime.js"));
    ({ __testing: replyRunTesting } = await import("./reply-run-registry.js"));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    replyRunTesting.resetReplyRunRegistry();
    personaLoad.mockResolvedValue(PERSONA);
  });

  it("carries the cognitive section in the user message, not in the system prompt, when on", async () => {
    await runPreparedReply(params());
    const handed = handedToRunner();

    expect(handed.systemPrompt).not.toContain("ORION-PERSONA");
    expect(handed.systemPrompt).toContain("## Inbound Context (trusted metadata)");
    // Inbound envelope, mode, then the cognitive section, then what the user wrote: a turn
    // starts with the bytes it used to start with.
    expect(order(handed.prompt, ["[Conversation info]", "## Mode", "ORION-PERSONA", "hello"])).toBe(
      true,
    );
    expect(order(handed.queued, ["[Conversation info]", "## Mode", "ORION-PERSONA", "hello"])).toBe(
      true,
    );
  });

  it("leaves the layout as it was when off", async () => {
    const cfg = { ...params().cfg, agents: { defaults: {} } };
    await runPreparedReply(params({ cfg }));
    const handed = handedToRunner();

    expect(handed.systemPrompt).toContain("ORION-PERSONA");
    expect(handed.prompt).not.toContain("ORION-PERSONA");
    expect(order(handed.prompt, ["[Conversation info]", "## Mode", "hello"])).toBe(true);
  });

  it("carries the first-turn-only soul-preset onboarding in the user message when on", async () => {
    personaLoad.mockResolvedValue(undefined);
    await runPreparedReply(params());
    const handed = handedToRunner();

    expect(handed.systemPrompt).not.toContain("Soul Preset Selection");
    expect(
      order(handed.prompt, ["## Mode", "ORION-PERSONA", "## Soul Preset Selection", "hello"]),
    ).toBe(true);
  });

  it("keeps the onboarding in the system prompt when off", async () => {
    personaLoad.mockResolvedValue(undefined);
    const cfg = { ...params().cfg, agents: { defaults: {} } };
    await runPreparedReply(params({ cfg }));
    const handed = handedToRunner();

    expect(handed.systemPrompt).toContain("## Soul Preset Selection");
    expect(handed.prompt).not.toContain("## Soul Preset Selection");
  });

  it("carries the group intro of a first turn in the user message when on", async () => {
    const group = {
      ChatType: "group",
    } as const;
    await runPreparedReply(
      params({
        ctx: { ...params().ctx, ...group, OriginatingTo: "oc_chat" },
        sessionCtx: { ...params().sessionCtx, ...group, OriginatingTo: "oc_chat" },
        cfg: { ...params().cfg, agents: { defaults: { loop: { stableSystemPrompt: true } } } },
      }),
    );
    const handed = handedToRunner();

    expect(handed.systemPrompt).toContain("## Group Chat");
    expect(handed.systemPrompt).not.toContain("## Group Intro");
    expect(order(handed.prompt, ["## Mode", "ORION-PERSONA", "## Group Intro", "hello"])).toBe(
      true,
    );
  });

  it("sends the recalled memory of a bare /new with the reset prompt when on", async () => {
    const reset = { Body: "/new", RawBody: "/new", CommandBody: "/new", BodyStripped: "/new" };
    await runPreparedReply(
      params({
        ctx: { ...params().ctx, Body: reset.Body, RawBody: reset.RawBody, CommandBody: "/new" },
        sessionCtx: { ...params().sessionCtx, ...reset },
      }),
    );
    const handed = handedToRunner();

    expect(handed.systemPrompt).not.toContain("ORION-RECALLED");
    expect(handed.prompt.startsWith("## Recalled Memory\nORION-RECALLED\n\n")).toBe(true);
  });

  it("keeps the recalled memory in front of the system prompt when off", async () => {
    const reset = { Body: "/new", RawBody: "/new", CommandBody: "/new", BodyStripped: "/new" };
    const cfg = { ...params().cfg, agents: { defaults: {} } };
    await runPreparedReply(
      params({
        ctx: { ...params().ctx, Body: reset.Body, RawBody: reset.RawBody, CommandBody: "/new" },
        sessionCtx: { ...params().sessionCtx, ...reset },
        cfg,
      }),
    );
    const handed = handedToRunner();

    expect(handed.systemPrompt.startsWith("## Recalled Memory")).toBe(true);
    expect(handed.prompt).not.toContain("ORION-RECALLED");
  });
});
