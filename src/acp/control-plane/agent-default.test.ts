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
  isAcpConfiguredAgentConversation,
  isDirectConversationSessionKey,
  resolveAcpConversation,
  resolveAgentAcpRuntimeDefault,
  startAcpSessionForConfiguredAgent,
  startConversationAcpSession,
} from "./agent-default.js";
import { __testing as managerTesting } from "./manager.js";
import { AcpSessionManager } from "./manager.js";
import type { AcpSessionResolution } from "./manager.js";

const acpBot = (acp: Record<string, string> = { backend: "antigravity", cwd: "/ws/bot" }) =>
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

describe("resolveAgentAcpRuntimeDefault", () => {
  it("reads the ACP runtime an agent is configured with, and nothing for the others", () => {
    expect(resolveAgentAcpRuntimeDefault(acpBot(), "main")).toEqual({
      backend: "antigravity",
      cwd: "/ws/bot",
    });
    const embedded = {
      agents: { list: [{ id: "main", runtime: { type: "embedded" } }] },
    } as unknown as KaijiBotConfig;
    expect(resolveAgentAcpRuntimeDefault(embedded, "main")).toBeNull();
    expect(resolveAgentAcpRuntimeDefault(acpBot(), "other")).toBeNull();
    expect(resolveAgentAcpRuntimeDefault(acpBot(), "Main")).toEqual({
      backend: "antigravity",
      cwd: "/ws/bot",
    });
  });
});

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

describe("isAcpConfiguredAgentConversation", () => {
  it("is a conversation with one interlocutor, of a bot configured for ACP, under a policy that lets it dispatch", () => {
    for (const sessionKey of [
      "agent:main:main",
      "agent:main:openai-user:b4",
      "agent:main:explicit:cli-1",
    ]) {
      expect(isAcpConfiguredAgentConversation({ cfg: acpBot(), sessionKey }), sessionKey).toBe(
        true,
      );
    }
    for (const [cfg, sessionKey] of [
      [acpBot(), "agent:main:feishu:group:oc_1"],
      [acpBot(), "agent:main:cron:isolation-1"],
      [{ agents: { list: [{ id: "main" }] } } as unknown as KaijiBotConfig, "agent:main:main"],
      [acpBot(), "agent:other:main"],
      [
        {
          acp: { enabled: true, dispatch: { enabled: false } },
          agents: { list: [{ id: "main", runtime: { type: "acp" } }] },
        } as unknown as KaijiBotConfig,
        "agent:main:main",
      ],
    ] as const) {
      expect(isAcpConfiguredAgentConversation({ cfg, sessionKey }), sessionKey).toBe(false);
    }
  });
});

describe("startAcpSessionForConfiguredAgent", () => {
  it("starts the ACP session of an ACP bot's conversation on the spot, as a spawn would", async () => {
    const manager = fakeManager("agent:main:main");
    const resolution = await startAcpSessionForConfiguredAgent({
      cfg: acpBot(),
      sessionKey: "agent:main:main",
      manager: manager as unknown as AcpSessionManager,
    });
    expect(manager.initializeSession).toHaveBeenCalledTimes(1);
    expect(manager.initializeSession).toHaveBeenCalledWith({
      cfg: acpBot(),
      sessionKey: "agent:main:main",
      agent: "main",
      mode: "persistent",
      cwd: "/ws/bot",
      backendId: "antigravity",
      systemPromptAppend: expect.stringContaining(
        "You are a personal assistant operating inside KaijiBot.",
      ),
    });
    expect(resolution).toEqual(ready("agent:main:main"));
  });

  it("starts the session with the runtime options a reset keeps: the model the conversation was switched to", async () => {
    const manager = fakeManager("agent:main:main");
    await startAcpSessionForConfiguredAgent({
      cfg: acpBot(),
      sessionKey: "agent:main:main",
      manager: manager as unknown as AcpSessionManager,
      runtimeOptions: { model: "gemini-4-carbon-low" },
    });
    expect(manager.initializeSession).toHaveBeenCalledWith(
      expect.objectContaining({ runtimeOptions: { model: "gemini-4-carbon-low" } }),
    );
  });

  it("tells the session who it is: the workspace's files go with the session as it starts", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-acp-identity-start-"));
    try {
      fs.writeFileSync(path.join(home, "SOUL.md"), "你是 Kaiji。", "utf-8");
      const cfg = acpBot({ backend: "antigravity", cwd: home });
      const manager = fakeManager("agent:main:main");
      await startAcpSessionForConfiguredAgent({
        cfg,
        sessionKey: "agent:main:main",
        manager: manager as unknown as AcpSessionManager,
      });

      const input = manager.initializeSession.mock.calls[0]?.[0];
      // Read from the workspace at the moment the session starts, not from a session's snapshot.
      expect(input?.systemPromptAppend).toMatch(/\n## [^\n]*SOUL\.md\n/);
      expect(input?.systemPromptAppend).toContain("你是 Kaiji。");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("falls back to the bot's workspace and to the configured backend", async () => {
    const cfg = {
      acp: { enabled: true, backend: "antigravity" },
      agents: { list: [{ id: "main", runtime: { type: "acp" } }] },
    } as unknown as KaijiBotConfig;
    const manager = fakeManager("agent:main:direct:ou_1");
    await startAcpSessionForConfiguredAgent({
      cfg,
      sessionKey: "agent:main:direct:ou_1",
      manager: manager as unknown as AcpSessionManager,
    });
    expect(manager.initializeSession).toHaveBeenCalledWith({
      cfg,
      sessionKey: "agent:main:direct:ou_1",
      agent: "main",
      mode: "persistent",
      cwd: resolveAgentWorkspaceDir(cfg, "main"),
      backendId: "antigravity",
      systemPromptAppend: expect.stringContaining("## Safety"),
    });
  });

  it("leaves a group, a job, another bot and a disabled dispatch to the embedded loop", async () => {
    for (const [cfg, sessionKey] of [
      [acpBot(), "agent:main:feishu:group:oc_1"],
      [acpBot(), "agent:main:cron:isolation-1"],
      [{ agents: { list: [{ id: "main" }] } } as unknown as KaijiBotConfig, "agent:main:main"],
      [acpBot(), "agent:other:main"],
      [
        {
          acp: { enabled: true, dispatch: { enabled: false } },
          agents: { list: [{ id: "main", runtime: { type: "acp" } }] },
        } as unknown as KaijiBotConfig,
        "agent:main:main",
      ],
    ] as const) {
      const manager = fakeManager(sessionKey);
      const resolution = await startAcpSessionForConfiguredAgent({
        cfg,
        sessionKey,
        manager: manager as unknown as AcpSessionManager,
      });
      expect(resolution, sessionKey).toEqual({ kind: "none", sessionKey });
      expect(manager.initializeSession, sessionKey).not.toHaveBeenCalled();
    }
  });

  it("refuses to start what the agent policy forbids", async () => {
    const cfg = {
      acp: { enabled: true, allowedAgents: ["other"] },
      agents: { list: [{ id: "main", runtime: { type: "acp" } }] },
    } as unknown as KaijiBotConfig;
    const manager = fakeManager("agent:main:main");
    const error = await startAcpSessionForConfiguredAgent({
      cfg,
      sessionKey: "agent:main:main",
      manager: manager as unknown as AcpSessionManager,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AcpRuntimeError);
    expect(error).toMatchObject({ code: "ACP_SESSION_INIT_FAILED" });
    expect(manager.initializeSession).not.toHaveBeenCalled();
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

  it("goes by what the conversation was switched to, over what its bot is configured for", () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: {} as AcpRuntime });

    // A bot with a model of its own; its conversation switched to a vendor's agent.
    expect(
      resolveAcpConversation({
        cfg: modelBot,
        sessionKey: mainKey,
        sessionEntry: switched("antigravity", "gemini-4-carbon-low"),
      }),
    ).toEqual({ kind: "switched", backend: "antigravity" });
    // The same bot's conversation switched to a model of KaijiBot's own: the embedded loop.
    expect(
      resolveAcpConversation({
        cfg: modelBot,
        sessionKey: mainKey,
        sessionEntry: switched("zai", "glm-5.4"),
      }),
    ).toBeNull();
    // An ACP bot's conversation switched back to an embedded model: the embedded loop — the
    // conversation's own choice over its bot's.
    expect(
      resolveAcpConversation({
        cfg: acpBot(),
        sessionKey: mainKey,
        sessionEntry: switched("zai", "glm-5.4"),
      }),
    ).toBeNull();
    // Nothing switched: the bot's configuration.
    expect(
      resolveAcpConversation({ cfg: acpBot(), sessionKey: mainKey, sessionEntry: switched() }),
    ).toEqual({ kind: "configured", backend: "antigravity" });
    expect(resolveAcpConversation({ cfg: modelBot, sessionKey: mainKey })).toBeNull();
  });

  it("is for a conversation with one interlocutor under a policy that lets it dispatch, switched or not", () => {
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

  it("starts the session on the backend a switch names, for a conversation whose bot is not configured for ACP, with the model", async () => {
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
        backendId: "antigravity",
        runtimeOptions: { model: "gemini-4-carbon-low" },
        systemPromptAppend: expect.stringContaining(
          "You are a personal assistant operating inside KaijiBot.",
        ),
      }),
    );
    expect(resolution).toEqual(ready(mainKey));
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

describe("startAcpSessionForConfiguredAgent over the real manager", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await managerTesting.resetAcpSessionManagerForTests();
    registryTesting.resetAcpRuntimeBackendsForTests();
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives a main conversation of an ACP bot its own ACP session, once", async () => {
    const dir = fs.mkdtempSync("/tmp/kaijibot-acp-agent-default-");
    dirs.push(dir);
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
    const cfg = {
      session: { store: `${dir}/sessions.json` },
      acp: { enabled: true, dispatch: { enabled: true } },
      agents: { list: [{ id: "main", runtime: { type: "acp", acp: { backend: "antigravity" } } }] },
    } as unknown as KaijiBotConfig;
    const manager = new AcpSessionManager();

    expect(manager.resolveSession({ cfg, sessionKey: "agent:main:main" })).toEqual({
      kind: "none",
      sessionKey: "agent:main:main",
    });
    const started = await startAcpSessionForConfiguredAgent({
      cfg,
      sessionKey: "agent:main:main",
      manager,
    });
    expect(started.kind).toBe("ready");
    expect(ensureSession).toHaveBeenCalledTimes(1);
    expect(loadSessionStore(`${dir}/sessions.json`)["agent:main:main"]?.acp).toMatchObject({
      backend: "antigravity",
      agent: "main",
      mode: "persistent",
    });

    // From here on the conversation resolves on its own; nothing starts a second session.
    expect(manager.resolveSession({ cfg, sessionKey: "agent:main:main" }).kind).toBe("ready");
    await startAcpSessionForConfiguredAgent({ cfg, sessionKey: "agent:main:main", manager });
    expect(ensureSession).toHaveBeenCalledTimes(1);
  });
});
