/**
 * The turn `runPreparedReply` hands the agent runner carries more than the user's words: the
 * inbound envelope, and — since the prompt-cache split — the per-turn context in front of them
 * (the mode section, the corrections picked for the message, and under `stableSystemPrompt`
 * the sections that change from turn to turn). A person reads the stored turn only through
 * `stripInboundMetadata` (chat history, the CLI, the TUI), so what that leaves must be the
 * user's words and nothing else — with the switch on or off, and with the cognitive layer on
 * or off. Reported 2026-12-24: a phone showed the mode section as the user's own message.
 *
 * The cognitive layer runs for real here; what is mocked are its stores and the runner.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CorrectionRecord } from "../../cognitive/correction/types.js";
import type { PersonaTree } from "../../cognitive/types.js";
import { stripInboundMetadata } from "./strip-inbound-meta.js";

const personaLoad = vi.hoisted(() => vi.fn());
const correctionsLoad = vi.hoisted(() => vi.fn());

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

// The recalled memory of a bare reset, in the shape `buildAutoRecallContext` writes it.
vi.mock("./auto-recall.js", () => ({
  buildAutoRecallContext: vi
    .fn()
    .mockResolvedValue(
      [
        "## Recalled Context",
        "### prompt cache",
        "系统提示逐字节稳定时命中率更高",
        "Source: /memory/2026-12-20.md:3-9",
        "",
        "### Control UI",
        "时间轴按会话合并",
        "Source: /memory/2026-12-22.md:1-4",
        "---",
      ].join("\n"),
    ),
}));

// `applySessionHints` as it behaves: the note of an aborted run goes in front of everything.
vi.mock("./body.js", () => ({
  applySessionHints: vi
    .fn()
    .mockImplementation(async ({ baseBody, abortedLastRun }) =>
      abortedLastRun
        ? `Note: The previous agent run was aborted by the user. Resume carefully or ask for clarification.\n\n${baseBody}`
        : baseBody,
    ),
}));

vi.mock("./groups.js", () => ({
  buildGroupIntro: vi
    .fn()
    .mockReturnValue(
      'Activation: always-on (you receive every group message). If no response is needed, reply with exactly "NO_REPLY" (and nothing else) so KaijiBot stays silent. Address the specific sender noted in the message context.',
    ),
  buildGroupChatContext: vi.fn().mockReturnValue("## Group Chat\nname, participants"),
}));

// The sender envelope of a Control UI turn, as the transcript stores it (session file,
// 2026-11-28).
vi.mock("./inbound-meta.js", () => ({
  buildInboundMetaSystemPrompt: vi.fn().mockReturnValue("## Inbound Context (trusted metadata)"),
  buildInboundUserContextPrefix: vi
    .fn()
    .mockReturnValue(
      [
        "Sender (untrusted metadata):",
        "```json",
        '{"label":"operator","id":"operator"}',
        "```",
      ].join("\n"),
    ),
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
    listActive = correctionsLoad;
  },
}));

vi.mock("../../cognitive/context-manifest.js", () => ({
  buildContextManifest: vi.fn().mockReturnValue({ mode: "task" }),
}));

let runPreparedReply: typeof import("./get-reply-run.js").runPreparedReply;
let runReplyAgent: typeof import("./agent-runner.runtime.js").runReplyAgent;
let replyRunTesting: typeof import("./reply-run-registry.js").__testing;

type Params = Parameters<typeof runPreparedReply>[0];

const TEN_HOURS_MS = 10 * 3_600_000;

const PERSONA: PersonaTree = {
  identity: {
    displayName: "ORION",
    coreTraits: {},
    expertDomains: [],
    interestDomains: ["prompt cache"],
    curiosityDomains: [],
  },
  domains: {},
  recentFocus: ["Control UI"],
  feedbackProfile: {
    topicBandits: {},
    optimalFrequencyHours: 24,
    lastProactiveAt: 0,
    recentInsightIds: [],
    recentInsightContents: [],
  },
  rapport: { trustScore: 0.5, totalExchanges: 4, avgResponseLength: 120, selfDisclosureLevel: 0.3 },
  moodHistory: [],
  domainBlacklist: [],
  lifecycle: {
    stage: "active",
    lastActiveAt: Date.now() - TEN_HOURS_MS,
    lastStageTransitionAt: 1,
    totalActiveDays: 1,
  },
  calibrationHistory: [],
};

const CORRECTIONS: CorrectionRecord[] = [
  {
    id: "c1",
    domain: "KaijiBot",
    trigger: "用户问配置文件在哪",
    mistake: "答成了 ~/.openclaw/openclaw.json",
    correction: "配置在 ~/.kaijibot/kaijibot.json",
    provenance: "user",
    reinforcedCount: 3,
    createdAt: 1,
    lastReinforced: 2,
  },
];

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
    cfg: { session: {}, channels: {}, cognitive: { enabled: true } },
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

function stable(cfg: Params["cfg"], enabled: boolean): Params["cfg"] {
  return { ...cfg, agents: { defaults: { loop: { stableSystemPrompt: enabled } } } };
}

function handedToRunner(): { prompt: string; queued: string } {
  const call = vi.mocked(runReplyAgent).mock.calls[0]?.[0];
  if (!call) {
    throw new Error("the agent runner was not called");
  }
  return { prompt: call.commandBody, queued: call.followupRun.prompt };
}

/** What the display surfaces leave of the turn: the user's words, when all is well. */
function shown(): string[] {
  const handed = handedToRunner();
  return [handed.prompt, handed.queued].map((body) => stripInboundMetadata(body));
}

describe("what the stored turn reads as once it is stripped for display", () => {
  beforeAll(async () => {
    ({ runPreparedReply } = await import("./get-reply-run.js"));
    ({ runReplyAgent } = await import("./agent-runner.runtime.js"));
    ({ __testing: replyRunTesting } = await import("./reply-run-registry.js"));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    replyRunTesting.resetReplyRunRegistry();
    personaLoad.mockResolvedValue(undefined);
    correctionsLoad.mockResolvedValue([]);
  });

  it.each([false, true])(
    "reads as the user's words with stableSystemPrompt %s",
    async (enabled) => {
      await runPreparedReply(params({ cfg: stable(params().cfg, enabled) }));

      // The context reached the model: it is the display that takes it back off.
      expect(handedToRunner().prompt).toContain("## Current Mode: ");
      expect(shown()).toEqual(["hello", "hello"]);
    },
  );

  it("reads as the user's words when corrections were picked for the message", async () => {
    correctionsLoad.mockResolvedValue(CORRECTIONS);
    await runPreparedReply(params());

    expect(handedToRunner().prompt).toContain("## Known Corrections");
    expect(shown()).toEqual(["hello", "hello"]);
  });

  it("reads as the user's words when the profile and the handshake ride in front", async () => {
    personaLoad.mockResolvedValue(PERSONA);
    await runPreparedReply(params({ cfg: stable(params().cfg, true) }));

    const prompt = handedToRunner().prompt;
    for (const heading of [
      "## User Cognitive Profile",
      "## Interaction Guidance",
      "## Continuity Handshake",
      "## Skill Evolution",
    ]) {
      expect(prompt).toContain(heading);
    }
    expect(shown()).toEqual(["hello", "hello"]);
  });

  it("reads as the user's words when the first-turn onboarding rides in front", async () => {
    await runPreparedReply(params({ cfg: stable(params().cfg, true) }));

    expect(handedToRunner().prompt).toContain("## Soul Preset Selection");
    expect(shown()).toEqual(["hello", "hello"]);
  });

  it("reads as the user's words after an aborted run", async () => {
    await runPreparedReply(params({ abortedLastRun: true }));

    // The note of the aborted run is the gateway's own line in front of the turn and stays
    // where it was; the context between it and the words is what comes off.
    const [prompt, queued] = shown() as [string, string];
    expect(prompt).toBe(
      "Note: The previous agent run was aborted by the user. Resume carefully or ask for clarification.\n\nhello",
    );
    expect(queued).toBe("hello");
  });

  it("reads a bare /new as the reset prompt alone", async () => {
    const reset = { Body: "/new", RawBody: "/new", CommandBody: "/new", BodyStripped: "/new" };
    await runPreparedReply(
      params({
        ctx: { ...params().ctx, ...reset },
        sessionCtx: { ...params().sessionCtx, ...reset },
        cfg: stable(params().cfg, true),
      }),
    );

    expect(handedToRunner().prompt.startsWith("## Recalled Context\n")).toBe(true);
    for (const body of shown()) {
      expect(body.startsWith("A new session was started via /new or /reset.")).toBe(true);
      expect(body).not.toContain("Recalled Context");
    }
  });

  it("reads as the user's words with the cognitive layer off", async () => {
    const cfg = { ...params().cfg, cognitive: { enabled: false } };
    await runPreparedReply(params({ cfg }));

    expect(handedToRunner().prompt).not.toContain("## Current Mode: ");
    expect(shown()).toEqual(["hello", "hello"]);
  });
});
