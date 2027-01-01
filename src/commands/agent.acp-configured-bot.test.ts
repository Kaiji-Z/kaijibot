import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "./agent-command.test-mocks.js";
import "../cron/isolated-agent.mocks.js";
import { __testing as acpManagerTesting } from "../acp/control-plane/manager.js";
import { AcpRuntimeError } from "../acp/runtime/errors.js";
import { __testing as agentCommandTesting } from "../agents/agent-command.js";
import { runEmbeddedPiAgent } from "../agents/pi-embedded.js";
import { formatThinkingLevels } from "../auto-reply/thinking.js";
import type { KaijiBotConfig } from "../config/config.js";
import * as configModule from "../config/config.js";
import { clearSessionStoreCacheForTest } from "../config/sessions.js";
import { resetAgentEventsForTest, resetAgentRunContextForTest } from "../infra/agent-events.js";
import { resetPluginRuntimeStateForTest } from "../plugins/runtime.js";
import type { RuntimeEnv } from "../runtime.js";
import {
  createDefaultAgentCommandResult,
  withAgentCommandTempHome,
} from "./agent-command.test-support.js";
import { agentCommand } from "./agent.js";

vi.mock("../agents/auth-profiles.js", async () => {
  const actual = await vi.importActual<typeof import("../agents/auth-profiles.js")>(
    "../agents/auth-profiles.js",
  );
  return {
    ...actual,
    ensureAuthProfileStore: vi.fn(() => ({ version: 1, profiles: {} })),
  };
});

vi.mock("../agents/command/session-store.js", async () => {
  const actual = await vi.importActual<typeof import("../agents/command/session-store.js")>(
    "../agents/command/session-store.js",
  );
  return {
    ...actual,
    updateSessionStoreAfterAgentRun: vi.fn(async () => undefined),
  };
});

/**
 * A bot configured to run on a vendor's agent (`agents.list[].runtime.type = "acp"`) names no
 * model of its own: the vendor's agent answers. The agent command — the CLI's `agent` and the
 * OpenAI-compatible HTTP surfaces behind it — must reach that branch the way the gateway's
 * dispatch does: the first message of the bot's own conversation starts the session.
 */

const runtime: RuntimeEnv = {
  log: vi.fn(),
  error: vi.fn(),
  exit: vi.fn(() => {
    throw new Error("exit");
  }),
};

const configSpy = vi.spyOn(configModule, "loadConfig");

/** The session manager as the agent command sees it: no backend is started in this room. */
const acpManager = {
  resolveSession: vi.fn(),
  initializeSession: vi.fn(),
  runTurn: vi.fn(),
};

const acpMeta = () => ({
  backend: "antigravity",
  agent: "main",
  runtimeSessionName: "runtime:1",
  mode: "persistent",
  state: "idle",
  lastActivityAt: Date.now(),
  identity: {
    state: "resolved",
    acpxSessionId: "agy-session-1",
    source: "status",
    lastUpdatedAt: Date.now(),
  },
});

/** A config that names no model: the one case the embedded loop refuses and an ACP bot lives in. */
function mockAcpBotWithoutModel(home: string, store: string): KaijiBotConfig {
  const cfg = {
    acp: { enabled: true },
    agents: {
      defaults: { workspace: path.join(home, "kaijibot") },
      list: [{ id: "main", runtime: { type: "acp" } }],
    },
    session: { store, mainKey: "main" },
  } as unknown as KaijiBotConfig;
  configSpy.mockReturnValue(cfg);
  return cfg;
}

/** The manager once the session started: every later look-up finds it ready. */
function letTheSessionStart(sessionKey: string): void {
  acpManager.initializeSession.mockImplementation(async () => {
    acpManager.resolveSession.mockReturnValue({ kind: "ready", sessionKey, meta: acpMeta() });
    return {
      runtime: {},
      handle: { sessionKey, backend: "antigravity", runtimeSessionName: "runtime:1" },
      meta: acpMeta(),
    };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  clearSessionStoreCacheForTest();
  resetAgentEventsForTest();
  resetAgentRunContextForTest();
  resetPluginRuntimeStateForTest();
  acpManagerTesting.resetAcpSessionManagerForTests();
  acpManagerTesting.setAcpSessionManagerForTests(acpManager);
  configModule.clearRuntimeConfigSnapshot();
  vi.mocked(runEmbeddedPiAgent).mockResolvedValue(createDefaultAgentCommandResult());
  acpManager.runTurn.mockImplementation(async (params: { onEvent: (event: unknown) => void }) => {
    params.onEvent({ type: "text_delta", text: "你好，我是 KaijiBot。", stream: "output" });
    params.onEvent({ type: "done", stopReason: "end_turn" });
  });
});

describe("agent command — a bot configured for ACP that names no model", () => {
  it("prepares the run and finds the ACP branch, where the embedded loop would refuse the config", async () => {
    await withAgentCommandTempHome("kaijibot-agent-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      mockAcpBotWithoutModel(home, store);
      const sessionKey = "agent:main:openai-user:a6-openai";
      acpManager.resolveSession.mockReturnValue({ kind: "none", sessionKey });
      letTheSessionStart(sessionKey);

      const prepared = await agentCommandTesting.prepareAgentCommandExecution(
        {
          agentId: "main",
          sessionKey,
          message: "用一句话告诉我你能帮我做什么",
          senderIsOwner: false,
        },
        runtime,
      );

      expect(prepared.acpResolution?.kind).toBe("ready");
      expect(acpManager.initializeSession).toHaveBeenCalledWith(
        expect.objectContaining({ sessionKey, agent: "main", mode: "persistent" }),
      );
    });
  });

  it("answers the first message on the session it starts, with no embedded run", async () => {
    await withAgentCommandTempHome("kaijibot-agent-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      mockAcpBotWithoutModel(home, store);
      const sessionKey = "agent:main:openai-user:a6-openai";
      acpManager.resolveSession.mockReturnValue({ kind: "none", sessionKey });
      letTheSessionStart(sessionKey);

      const result = await agentCommand(
        { agentId: "main", sessionKey, message: "用一句话告诉我你能帮我做什么" },
        runtime,
      );

      expect(acpManager.runTurn).toHaveBeenCalledTimes(1);
      expect(acpManager.runTurn).toHaveBeenCalledWith(
        expect.objectContaining({ sessionKey, mode: "prompt" }),
      );
      expect(runEmbeddedPiAgent).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).toContain("你好，我是 KaijiBot。");
    });
  });

  it("takes a session the conversation already has without starting another", async () => {
    await withAgentCommandTempHome("kaijibot-agent-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      mockAcpBotWithoutModel(home, store);
      const sessionKey = "agent:main:explicit:a6-cli";
      acpManager.resolveSession.mockReturnValue({ kind: "ready", sessionKey, meta: acpMeta() });

      const prepared = await agentCommandTesting.prepareAgentCommandExecution(
        { agentId: "main", sessionKey, message: "hello", senderIsOwner: true },
        runtime,
      );

      expect(prepared.acpResolution?.kind).toBe("ready");
      expect(acpManager.initializeSession).not.toHaveBeenCalled();
    });
  });

  it("reports the reason when the session cannot start, and answers nothing else in its place", async () => {
    await withAgentCommandTempHome("kaijibot-agent-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      mockAcpBotWithoutModel(home, store);
      const sessionKey = "agent:main:openai-user:a6-openai";
      acpManager.resolveSession.mockReturnValue({ kind: "none", sessionKey });
      acpManager.initializeSession.mockRejectedValue(
        new AcpRuntimeError("ACP_BACKEND_UNAVAILABLE", "Antigravity needs a sign-in."),
      );

      await expect(
        agentCommand({ agentId: "main", sessionKey, message: "hello" }, runtime),
      ).rejects.toThrow("sign-in");

      expect(acpManager.runTurn).not.toHaveBeenCalled();
      expect(runEmbeddedPiAgent).not.toHaveBeenCalled();
    });
  });

  it("answers a bad --thinking value with the generic levels, not with a missing-model error", async () => {
    await withAgentCommandTempHome("kaijibot-agent-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      mockAcpBotWithoutModel(home, store);
      const sessionKey = "agent:main:explicit:a6-cli";
      acpManager.resolveSession.mockReturnValue({ kind: "ready", sessionKey, meta: acpMeta() });

      await expect(
        agentCommand({ agentId: "main", sessionKey, message: "hello", thinking: "bogus" }, runtime),
      ).rejects.toThrow(`Invalid thinking level. Use one of: ${formatThinkingLevels()}.`);

      expect(acpManager.runTurn).not.toHaveBeenCalled();
    });
  });

  it("starts nothing for a bot that is not configured for ACP", async () => {
    await withAgentCommandTempHome("kaijibot-agent-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      const cfg = {
        acp: { enabled: true },
        agents: {
          defaults: { workspace: path.join(home, "kaijibot") },
          list: [{ id: "main" }],
        },
        session: { store, mainKey: "main" },
      } as unknown as KaijiBotConfig;
      configSpy.mockReturnValue(cfg);
      const sessionKey = "agent:main:explicit:a6-cli";
      acpManager.resolveSession.mockReturnValue({ kind: "none", sessionKey });

      const prepared = await agentCommandTesting.prepareAgentCommandExecution(
        { agentId: "main", sessionKey, message: "hello", senderIsOwner: true },
        runtime,
      );

      expect(prepared.acpResolution?.kind).toBe("none");
      expect(acpManager.initializeSession).not.toHaveBeenCalled();
    });
  });
});
