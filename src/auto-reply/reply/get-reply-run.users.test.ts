/**
 * U4 (.goal/SPEC-needs-you-activity.md §3, docs/ACCEPTANCE.md §10): a Control UI user's turn
 * reaches the model as that user. Two registered names, each with their own persona and
 * corrections: the model-facing turn (the system-prompt additions and the user message) carries
 * that user's `## User Cognitive Profile`, their sender name in the `Sender (untrusted metadata)`
 * block, and their own corrections, and nothing of the other user; and a turn's write (the
 * handshake consuming the pending insight) touches that user's file only.
 *
 * The cognitive layer runs for real here — PersonaStore, CorrectionStore, identity,
 * context-writer, inbound-meta — against a temp state directory; only the runner and the session
 * plumbing are mocked, as in get-reply-run.stable-system-prompt.test.ts.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({ dir: "" }));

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

// The temp state dir is the cognitive stores' config dir (resolveConfigDir is what
// get-reply-run hands PersonaStore / CorrectionStore).
vi.mock("../../utils.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils.js")>()),
  resolveConfigDir: vi.fn(() => mockState.dir),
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
  buildGroupIntro: vi.fn().mockReturnValue("## Group Intro"),
  buildGroupChatContext: vi.fn().mockReturnValue("## Group Chat"),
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

// Only the injection filter is replaced — the rest of llm-engine pulls the provider runtime,
// which this turn never reaches. A harmless pending insight is not imperative.
vi.mock("../../cognitive/insight/llm-engine.js", () => ({
  looksLikeImperativeInjection: vi.fn().mockReturnValue(false),
}));

let runPreparedReply: typeof import("./get-reply-run.js").runPreparedReply;
let runReplyAgent: typeof import("./agent-runner.runtime.js").runReplyAgent;
let replyRunTesting: typeof import("./reply-run-registry.js").__testing;
let PersonaStore: typeof import("../../cognitive/persona/store.js").PersonaStore;
let CorrectionStore: typeof import("../../cognitive/correction/store.js").CorrectionStore;

type Params = Parameters<typeof runPreparedReply>[0];

const KAiji = { id: "kaiji", name: "凯继" };
const OPERATOR = { id: "operator", name: "Operator" };

function params(
  user: { id: string; name: string },
  sessionKey: string,
  overrides: Partial<Params> = {},
): Params {
  // What chat.send hands the reply pipeline for a Control UI turn (U2): webchat surface, the
  // user's id as SenderId and the name they chose as SenderName/SenderUsername.
  const base = {
    Body: "hello",
    RawBody: "hello",
    CommandBody: "hello",
    BodyStripped: "hello",
    Provider: "webchat",
    Surface: "webchat",
    OriginatingChannel: "webchat",
    ChatType: "direct",
    SenderId: user.id,
    SenderName: user.name,
    SenderUsername: user.name,
  };
  return {
    ctx: { ...base },
    sessionCtx: { ...base },
    cfg: { session: {}, channels: {}, cognitive: { enabled: true } },
    agentId: "main",
    agentDir: "/tmp/agent",
    agentCfg: {},
    sessionCfg: {},
    commandAuthorized: true,
    command: {
      surface: "webchat",
      channel: "webchat",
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
    sessionKey,
    workspaceDir: "/tmp/workspace",
    abortedLastRun: false,
    ...overrides,
  };
}

function handedToRunner(): {
  systemPrompt: string;
  prompt: string;
  queued: string;
  senderId: string | undefined;
  senderName: string | undefined;
} {
  const call = vi.mocked(runReplyAgent).mock.calls[0]?.[0];
  if (!call) {
    throw new Error("the agent runner was not called");
  }
  return {
    systemPrompt: call.followupRun.run.extraSystemPrompt ?? "",
    prompt: call.commandBody,
    queued: call.followupRun.prompt,
    senderId: call.followupRun.run.senderId,
    senderName: call.followupRun.run.senderName,
  };
}

async function seedPersona(
  userId: string,
  seed: {
    displayName: string;
    expertDomains: string[];
    interestDomains: string[];
    recentFocus: string[];
    lastActiveAt?: number;
    pendingInsight?: { content: string };
  },
): Promise<void> {
  const store = new PersonaStore(mockState.dir);
  await store.update("main", userId, (persona) => {
    persona.identity.displayName = seed.displayName;
    persona.identity.expertDomains = seed.expertDomains;
    persona.identity.interestDomains = seed.interestDomains;
    persona.recentFocus = seed.recentFocus;
    persona.rapport.trustScore = 0.8;
    persona.lifecycle.stage = "active";
    // 10 hours since the last interaction by default, so the handshake section (which names
    // the user) is built for every seeded persona; no pending insight unless a test seeds one.
    persona.lifecycle.lastActiveAt = seed.lastActiveAt ?? Date.now() - 10 * 3_600_000;
    if (seed.pendingInsight) {
      persona.feedbackProfile.pendingInsightDelivery = {
        candidate: { content: seed.pendingInsight.content } as never,
        generatedAt: Date.now() - 1_000,
        opportunityType: "cross-domain",
      };
    }
    return persona;
  });
}

async function seedCorrection(
  userId: string,
  id: string,
  domain: string,
  mistake: string,
  correction: string,
): Promise<void> {
  const store = new CorrectionStore(mockState.dir);
  await store.add("main", userId, {
    id,
    domain,
    trigger: "when asked",
    mistake,
    correction,
    provenance: "user",
    reinforcedCount: 1,
    createdAt: Date.now(),
    lastReinforced: Date.now(),
  });
}

function personaFile(userId: string): string {
  return path.join(mockState.dir, "cognitive", "persona", "main", `${userId}.json`);
}

function correctionFile(userId: string): string {
  return path.join(mockState.dir, "cognitive", "corrections", "main", `${userId}.json`);
}

describe("a Control UI user's turn reaches the model as that user (U4)", () => {
  beforeAll(async () => {
    ({ runPreparedReply } = await import("./get-reply-run.js"));
    ({ runReplyAgent } = await import("./agent-runner.runtime.js"));
    ({ __testing: replyRunTesting } = await import("./reply-run-registry.js"));
    ({ PersonaStore } = await import("../../cognitive/persona/store.js"));
    ({ CorrectionStore } = await import("../../cognitive/correction/store.js"));
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    replyRunTesting.resetReplyRunRegistry();
    mockState.dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-ui-users-"));
    await seedPersona(KAiji.id, {
      displayName: "凯继",
      expertDomains: ["摄影"],
      interestDomains: ["咖啡"],
      recentFocus: ["修图"],
    });
    await seedPersona(OPERATOR.id, {
      displayName: "老操作员",
      expertDomains: ["运维"],
      interestDomains: ["钓鱼"],
      recentFocus: ["服务器"],
    });
    await seedCorrection(
      KAiji.id,
      "c-kaiji",
      "git",
      "used reset --hard",
      "改用 git revert 并保留历史",
    );
    await seedCorrection(OPERATOR.id, "c-operator", "deploy", "overwrote prod", "先备份再发布");
  });

  afterEach(() => {
    if (mockState.dir) {
      fs.rmSync(mockState.dir, { recursive: true, force: true });
      mockState.dir = "";
    }
  });

  it("gives 凯继 his own profile, sender name and corrections — nothing of the operator's", async () => {
    await runPreparedReply(params(KAiji, "agent:main:ui:kaiji"));
    const handed = handedToRunner();

    expect(handed.senderId).toBe("kaiji");
    expect(handed.senderName).toBe("凯继");

    // The model-facing system prompt carries the profile of this user, and only theirs.
    expect(handed.systemPrompt).toContain("## User Cognitive Profile");
    expect(handed.systemPrompt).toContain("Expert: 摄影");
    expect(handed.systemPrompt).toContain("Interested: 咖啡");
    expect(handed.systemPrompt).toContain("修图");
    expect(handed.systemPrompt).toContain("用户称呼：凯继");
    expect(handed.systemPrompt).not.toContain("用户称呼：老操作员");
    expect(handed.systemPrompt).not.toContain("运维");
    expect(handed.systemPrompt).not.toContain("钓鱼");
    expect(handed.systemPrompt).not.toContain("老操作员");

    // The user message carries the sender name and id, and this user's corrections.
    expect(handed.prompt).toContain('"label": "凯继 (kaiji)"');
    expect(handed.prompt).toContain('"name": "凯继"');
    expect(handed.prompt).toContain('"id": "kaiji"');
    expect(handed.prompt).toContain("## Known Corrections");
    expect(handed.prompt).toContain("改用 git revert 并保留历史");
    expect(handed.prompt).not.toContain("先备份再发布");
    expect(handed.prompt).not.toContain("Operator (operator)");
    // Both the prompt handed now and the queued body carry the same context.
    expect(handed.queued).toContain("改用 git revert 并保留历史");
  });

  it("gives the legacy operator their own profile, sender name and corrections", async () => {
    await runPreparedReply(params(OPERATOR, "agent:main:main"));
    const handed = handedToRunner();

    expect(handed.senderId).toBe("operator");
    expect(handed.senderName).toBe("Operator");

    expect(handed.systemPrompt).toContain("## User Cognitive Profile");
    expect(handed.systemPrompt).toContain("Expert: 运维");
    expect(handed.systemPrompt).toContain("用户称呼：老操作员");
    expect(handed.systemPrompt).not.toContain("凯继");
    expect(handed.systemPrompt).not.toContain("摄影");
    expect(handed.systemPrompt).not.toContain("咖啡");
    expect(handed.systemPrompt).not.toContain("修图");

    expect(handed.prompt).toContain('"label": "Operator (operator)"');
    expect(handed.prompt).toContain("## Known Corrections");
    expect(handed.prompt).toContain("先备份再发布");
    expect(handed.prompt).not.toContain("改用 git revert 并保留历史");
    expect(handed.prompt).not.toContain("凯继");
  });

  it("writes only the speaking user's file: 凯继's turn clears his pending insight and leaves the operator's file byte-identical", async () => {
    const tenHoursAgo = Date.now() - 10 * 3_600_000;
    await seedPersona(KAiji.id, {
      displayName: "凯继",
      expertDomains: ["摄影"],
      interestDomains: ["咖啡"],
      recentFocus: ["修图"],
      lastActiveAt: tenHoursAgo,
      pendingInsight: { content: "凯继的未送达洞察" },
    });
    await seedPersona(OPERATOR.id, {
      displayName: "老操作员",
      expertDomains: ["运维"],
      interestDomains: ["钓鱼"],
      recentFocus: ["服务器"],
      lastActiveAt: tenHoursAgo,
      pendingInsight: { content: "操作者的未送达洞察" },
    });
    const operatorBytesBefore = fs.readFileSync(personaFile(OPERATOR.id), "utf8");
    const operatorCorrectionsBefore = fs.readFileSync(correctionFile(OPERATOR.id), "utf8");

    await runPreparedReply(params(KAiji, "agent:main:ui:kaiji"));
    const handed = handedToRunner();

    // The handshake cue (system prompt, as the cognitive section is under the default
    // non-stable prompt layout) is this user's own pending insight.
    expect(handed.systemPrompt).toContain("凯继的未送达洞察");
    expect(handed.systemPrompt).not.toContain("操作者的未送达洞察");

    // Only 凯继's pending insight is consumed.
    const store = new PersonaStore(mockState.dir);
    const kaijiAfter = await store.load("main", KAiji.id);
    expect(kaijiAfter?.feedbackProfile.pendingInsightDelivery ?? null).toBeNull();
    const operatorAfter = await store.load("main", OPERATOR.id);
    expect(operatorAfter?.feedbackProfile.pendingInsightDelivery?.candidate.content).toBe(
      "操作者的未送达洞察",
    );

    // The other user's files were not touched at all.
    expect(fs.readFileSync(personaFile(OPERATOR.id), "utf8")).toBe(operatorBytesBefore);
    expect(fs.readFileSync(correctionFile(OPERATOR.id), "utf8")).toBe(operatorCorrectionsBefore);
  });
});
