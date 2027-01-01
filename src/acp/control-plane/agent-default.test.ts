import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAgentWorkspaceDir } from "../../agents/agent-scope.js";
import type { KaijiBotConfig } from "../../config/config.js";
import { loadSessionStore } from "../../config/sessions/store.js";
import { AcpRuntimeError } from "../runtime/errors.js";
import { __testing as registryTesting, registerAcpRuntimeBackend } from "../runtime/registry.js";
import type { AcpRuntime } from "../runtime/types.js";
import {
  isAcpConfiguredAgentConversation,
  isDirectConversationSessionKey,
  resolveAgentAcpRuntimeDefault,
  startAcpSessionForConfiguredAgent,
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
