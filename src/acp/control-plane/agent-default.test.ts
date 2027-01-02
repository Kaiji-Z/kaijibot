import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAgentWorkspaceDir } from "../../agents/agent-scope.js";
import type { KaijiBotConfig } from "../../config/config.js";
import { loadSessionStore } from "../../config/sessions/store.js";
import type { SessionEntry } from "../../config/sessions/types.js";
import { AcpRuntimeError } from "../runtime/errors.js";
import { __testing as registryTesting, registerAcpRuntimeBackend } from "../runtime/registry.js";
import type { AcpRuntime } from "../runtime/types.js";
import {
  isDirectConversationSessionKey,
  resolveAcpConversation,
  startConversationAcpSession,
} from "./agent-default.js";
import { __testing as managerTesting } from "./manager.js";
import { AcpSessionManager } from "./manager.js";
import type { AcpSessionResolution } from "./manager.js";

// A bot whose config still names an ACP runtime. Until 2027-01-02 that put the bot's own
// conversations on a vendor's agent from the first message; by the operator's decision of that
// day a bot runs KaijiBot's own agent, and a conversation comes to a vendor's agent only by
// being switched to it (`/model <vendor>/<model>`). The setting stays in the config for what it
// always meant before that — the defaults of a `bindings` entry of type acp — and is not read
// for a conversation.
const legacyAcpBot = (acp: Record<string, string> = { backend: "antigravity", cwd: "/ws/bot" }) =>
  ({
    acp: { enabled: true, dispatch: { enabled: true } },
    agents: { list: [{ id: "main", runtime: { type: "acp", acp } }] },
  }) as unknown as KaijiBotConfig;

const meta = {
  backend: "antigravity",
  agent: "main",
  runtimeSessionName: "antigravity:s1",
  mode: "persistent" as const,
  state: "idle" as const,
  lastActivityAt: 1,
};
const ready = (sessionKey: string): AcpSessionResolution => ({
  kind: "ready",
  sessionKey,
  meta,
});

function fakeManager(sessionKey: string) {
  // As the real manager: nothing until a session is initialized, ready from then on.
  let started = false;
  const manager = {
    initializeSession: vi.fn(async (_input: { systemPromptAppend?: string }) => {
      started = true;
      return {
        runtime: {},
        handle: { sessionKey, backend: "antigravity", runtimeSessionName: "antigravity:s1" },
        meta,
      };
    }),
    resolveSession: vi.fn(
      (): AcpSessionResolution => (started ? ready(sessionKey) : { kind: "none", sessionKey }),
    ),
  };
  return manager;
}

describe("isDirectConversationSessionKey", () => {
  it("knows a conversation with one interlocutor from a group, a job or a spawned session", () => {
    for (const key of [
      "agent:main:main",
      "agent:main:direct:ou_1",
      "agent:main:feishu:direct:ou_1",
      "agent:main:ui:kai",
      // The OpenAI-compatible HTTP surfaces' own conversations (a named user, or one call),
      // the CLI's explicit session, and a heartbeat turn of any of these.
      "agent:main:openai-user:alice",
      "agent:main:openai:2f0c9d0e-4a1b-4c3d-9e8f-7a6b5c4d3e2f",
      "agent:main:openresponses-user:alice",
      "agent:main:explicit:a6-cli",
      "agent:main:main:heartbeat",
      "agent:main:ui:kai:heartbeat",
    ]) {
      expect(isDirectConversationSessionKey(key), key).toBe(true);
    }
    for (const key of [
      "agent:main:feishu:group:oc_1",
      "agent:main:feishu:group:oc_1:topic:12",
      "agent:main:cron:isolation-1",
      "agent:main:acp:s1",
      "agent:main:subagent:abc",
      "agent:main:heartbeat",
      "agent:main:cron:isolation-1:heartbeat",
    ]) {
      expect(isDirectConversationSessionKey(key), key).toBe(false);
    }
  });
});

describe("resolveAcpConversation", () => {
  const mainKey = "agent:main:main";
  const switched = (provider?: string, model?: string) =>
    ({ providerOverride: provider, modelOverride: model }) as SessionEntry;
  const modelBot = {
    acp: { enabled: true, dispatch: { enabled: true } },
    agents: { defaults: { model: { primary: "zai/glm-5.4" } } },
  } as unknown as KaijiBotConfig;

  afterEach(() => {
    registryTesting.resetAcpRuntimeBackendsForTests();
  });

  it("goes by what the conversation was switched to", () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: {} as AcpRuntime });

    // A conversation switched to a vendor's agent.
    expect(
      resolveAcpConversation({
        cfg: modelBot,
        sessionKey: mainKey,
        sessionEntry: switched("antigravity", "gemini-4-carbon-low"),
      }),
    ).toEqual({ kind: "switched", backend: "antigravity" });
    // The same conversation switched back to a model of KaijiBot's own: the embedded loop.
    expect(
      resolveAcpConversation({
        cfg: modelBot,
        sessionKey: mainKey,
        sessionEntry: switched("zai", "glm-5.4"),
      }),
    ).toBeNull();
    // Nothing switched: the embedded loop.
    expect(resolveAcpConversation({ cfg: modelBot, sessionKey: mainKey })).toBeNull();
  });

  it("a bot whose config names an ACP runtime is a bot of the embedded loop: its conversations are nobody's to switch by config", () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: {} as AcpRuntime });

    // The setting that until 2027-01-02 put these very conversations on the vendor's agent.
    for (const sessionKey of [
      mainKey,
      "agent:main:ui:kai",
      "agent:main:feishu:direct:ou_1",
      "agent:main:main:heartbeat",
    ]) {
      expect(resolveAcpConversation({ cfg: legacyAcpBot(), sessionKey }), sessionKey).toBeNull();
    }
    // And switched back, as any conversation.
    expect(
      resolveAcpConversation({
        cfg: legacyAcpBot(),
        sessionKey: mainKey,
        sessionEntry: switched("zai", "glm-5.4"),
      }),
    ).toBeNull();
    // Its conversation switched to a vendor's agent is a conversation switched there, as any.
    expect(
      resolveAcpConversation({
        cfg: legacyAcpBot(),
        sessionKey: mainKey,
        sessionEntry: switched("antigravity", "gemini-4-carbon-low"),
      }),
    ).toEqual({ kind: "switched", backend: "antigravity" });
  });

  it("is for a conversation with one interlocutor under a policy that lets it dispatch", () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: {} as AcpRuntime });
    const entry = switched("antigravity", "gemini-4-carbon-low");

    for (const [cfg, sessionKey] of [
      [modelBot, "agent:main:feishu:group:oc_1"],
      [modelBot, "agent:main:cron:isolation-1"],
      [
        {
          acp: { enabled: true, dispatch: { enabled: false } },
          agents: { defaults: {} },
        } as unknown as KaijiBotConfig,
        mainKey,
      ],
    ] as const) {
      expect(
        resolveAcpConversation({ cfg, sessionKey, sessionEntry: entry }),
        sessionKey,
      ).toBeNull();
    }
    for (const sessionKey of [
      mainKey,
      "agent:main:ui:kai",
      "agent:main:explicit:b4",
      "agent:main:main:heartbeat",
    ]) {
      expect(
        resolveAcpConversation({ cfg: modelBot, sessionKey, sessionEntry: entry }),
        sessionKey,
      ).toEqual({
        kind: "switched",
        backend: "antigravity",
      });
    }
  });
});

describe("startConversationAcpSession", () => {
  const mainKey = "agent:main:main";
  const modelBot = {
    acp: { enabled: true, dispatch: { enabled: true } },
    agents: { defaults: { model: { primary: "zai/glm-5.4" } } },
  } as unknown as KaijiBotConfig;

  afterEach(() => {
    registryTesting.resetAcpRuntimeBackendsForTests();
  });

  it("starts nothing for the conversation of a bot whose config names an ACP runtime", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: {} as AcpRuntime });
    const cfg = legacyAcpBot();
    const manager = fakeManager(mainKey);

    const resolution = await startConversationAcpSession({
      cfg,
      sessionKey: mainKey,
      manager: manager as unknown as AcpSessionManager,
    });

    expect(resolution).toEqual({ kind: "none", sessionKey: mainKey });
    expect(manager.initializeSession).not.toHaveBeenCalled();
  });

  it("starts the session on the backend a switch names, with the model, in the bot's workspace", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: {} as AcpRuntime });
    const manager = fakeManager(mainKey);

    const resolution = await startConversationAcpSession({
      cfg: modelBot,
      sessionKey: mainKey,
      manager: manager as unknown as AcpSessionManager,
      backendId: "antigravity",
      runtimeOptions: { model: "gemini-4-carbon-low" },
    });

    expect(manager.initializeSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionKey: mainKey,
        agent: "main",
        mode: "persistent",
        cwd: resolveAgentWorkspaceDir(modelBot, "main"),
        backendId: "antigravity",
        runtimeOptions: { model: "gemini-4-carbon-low" },
        systemPromptAppend: expect.stringContaining(
          "You are a personal assistant operating inside KaijiBot.",
        ),
      }),
    );
    expect(resolution).toEqual(ready(mainKey));
  });

  it("a switched conversation's session runs in the bot's workspace, not in a runtime cwd its config names", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: {} as AcpRuntime });
    const manager = fakeManager(mainKey);

    await startConversationAcpSession({
      cfg: legacyAcpBot({ backend: "antigravity", cwd: "/ws/bot" }),
      sessionKey: mainKey,
      sessionEntry: {
        sessionId: "session-9",
        providerOverride: "antigravity",
        modelOverride: "gemini-4-carbon-low",
      } as SessionEntry,
      manager: manager as unknown as AcpSessionManager,
    });

    expect(manager.initializeSession).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: resolveAgentWorkspaceDir(legacyAcpBot(), "main"),
        backendId: "antigravity",
      }),
    );
  });

  it("starts a switched conversation's session on the backend it was switched to, with its model — after a restart, before any switch command", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: {} as AcpRuntime });
    const manager = fakeManager(mainKey);

    const resolution = await startConversationAcpSession({
      cfg: modelBot,
      sessionKey: mainKey,
      sessionEntry: {
        sessionId: "session-9",
        providerOverride: "antigravity",
        modelOverride: "gemini-4-carbon-low",
      } as SessionEntry,
      manager: manager as unknown as AcpSessionManager,
    });

    expect(manager.initializeSession).toHaveBeenCalledWith(
      expect.objectContaining({
        backendId: "antigravity",
        runtimeOptions: { model: "gemini-4-carbon-low" },
      }),
    );
    expect(resolution).toEqual(ready(mainKey));
  });

  it("leaves a group and a job alone, whatever the switch names; a disabled dispatch is the error the switch answers with", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: {} as AcpRuntime });
    for (const sessionKey of ["agent:main:feishu:group:oc_1", "agent:main:cron:isolation-1"]) {
      const manager = fakeManager(sessionKey);
      const resolution = await startConversationAcpSession({
        cfg: modelBot,
        sessionKey,
        manager: manager as unknown as AcpSessionManager,
        backendId: "antigravity",
      });
      expect(resolution, sessionKey).toEqual({ kind: "none", sessionKey });
      expect(manager.initializeSession, sessionKey).not.toHaveBeenCalled();
    }

    const disabled = {
      acp: { enabled: true, dispatch: { enabled: false } },
      agents: { defaults: {} },
    } as unknown as KaijiBotConfig;
    const manager = fakeManager(mainKey);
    const error = await startConversationAcpSession({
      cfg: disabled,
      sessionKey: mainKey,
      manager: manager as unknown as AcpSessionManager,
      backendId: "antigravity",
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AcpRuntimeError);
    expect(manager.initializeSession).not.toHaveBeenCalled();
  });

  it("resolves a conversation that has its session already, as it is", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: {} as AcpRuntime });
    const manager = fakeManager(mainKey);
    await startConversationAcpSession({
      cfg: modelBot,
      sessionKey: mainKey,
      manager: manager as unknown as AcpSessionManager,
      backendId: "antigravity",
    });
    await startConversationAcpSession({
      cfg: modelBot,
      sessionKey: mainKey,
      manager: manager as unknown as AcpSessionManager,
      backendId: "antigravity",
    });
    expect(manager.initializeSession).toHaveBeenCalledTimes(1);
  });
});

describe("startConversationAcpSession over the real manager", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await managerTesting.resetAcpSessionManagerForTests();
    registryTesting.resetAcpRuntimeBackendsForTests();
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function registeredRuntime(): { ensureSession: ReturnType<typeof vi.fn> } {
    const ensureSession = vi.fn(async (input: { sessionKey: string }) => ({
      sessionKey: input.sessionKey,
      backend: "antigravity",
      runtimeSessionName: `antigravity:${input.sessionKey}`,
    }));
    const runtime: AcpRuntime = {
      ensureSession,
      runTurn: async function* () {},
      cancel: async () => {},
      close: async () => {},
    };
    registerAcpRuntimeBackend({ id: "antigravity", runtime });
    return { ensureSession };
  }

  it("gives a switched conversation its own ACP session, once", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-acp-agent-default-"));
    dirs.push(dir);
    const { ensureSession } = registeredRuntime();
    const cfg = {
      session: { store: path.join(dir, "sessions.json") },
      acp: { enabled: true, dispatch: { enabled: true } },
      agents: { defaults: { model: { primary: "zai/glm-5.4" } } },
    } as unknown as KaijiBotConfig;
    const manager = new AcpSessionManager();
    const sessionEntry = {
      sessionId: "session-9",
      providerOverride: "antigravity",
      modelOverride: "gemini-4-carbon-low",
    } as SessionEntry;

    expect(manager.resolveSession({ cfg, sessionKey: "agent:main:main" })).toEqual({
      kind: "none",
      sessionKey: "agent:main:main",
    });
    const started = await startConversationAcpSession({
      cfg,
      sessionKey: "agent:main:main",
      sessionEntry,
      manager,
    });
    expect(started.kind).toBe("ready");
    expect(ensureSession).toHaveBeenCalledTimes(1);
    expect(loadSessionStore(path.join(dir, "sessions.json"))["agent:main:main"]?.acp).toMatchObject(
      {
        backend: "antigravity",
        agent: "main",
        mode: "persistent",
      },
    );

    // From here on the conversation resolves on its own; nothing starts a second session.
    expect(manager.resolveSession({ cfg, sessionKey: "agent:main:main" }).kind).toBe("ready");
    await startConversationAcpSession({
      cfg,
      sessionKey: "agent:main:main",
      sessionEntry,
      manager,
    });
    expect(ensureSession).toHaveBeenCalledTimes(1);
  });

  it("starts nothing for a conversation of a bot whose config names an ACP runtime", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-acp-agent-default-"));
    dirs.push(dir);
    const { ensureSession } = registeredRuntime();
    const cfg = {
      session: { store: path.join(dir, "sessions.json") },
      ...legacyAcpBot(),
    } as unknown as KaijiBotConfig;
    const manager = new AcpSessionManager();

    const resolution = await startConversationAcpSession({
      cfg,
      sessionKey: "agent:main:main",
      manager,
    });

    expect(resolution).toEqual({ kind: "none", sessionKey: "agent:main:main" });
    expect(ensureSession).not.toHaveBeenCalled();
    expect(loadSessionStore(path.join(dir, "sessions.json"))["agent:main:main"]).toBeUndefined();
  });
});
