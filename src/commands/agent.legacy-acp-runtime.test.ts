import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "./agent-command.test-mocks.js";
import "../cron/isolated-agent.mocks.js";
import { __testing as acpManagerTesting } from "../acp/control-plane/manager.js";
import { __testing as agentCommandTesting } from "../agents/agent-command.js";
import { runEmbeddedPiAgent } from "../agents/pi-embedded.js";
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
 * A bot whose config names an ACP runtime (`agents.list[].runtime.type = "acp"`). Until
 * 2027-01-02 that put the bot's own conversations on a vendor's agent, and the agent command —
 * the CLI's `agent` and the OpenAI-compatible HTTP surfaces behind it — started the session on
 * the conversation's first message. Since the operator's decision of that day a bot runs
 * KaijiBot's own agent whatever its config says: the command takes the session a conversation
 * already has, and starts none.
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
  getSessionStatus: vi.fn(),
  releaseRuntimeHandles: vi.fn(async () => 0),
};

const acpMeta = () => ({
  backend: "antigravity",
  agent: "main",
  runtimeSessionName: "runtime:1",
  mode: "persistent",
  state: "idle",
  lastActivityAt: Date.now(),
});

/** The config that until 2027-01-02 put the bot's own conversations on the vendor's agent. */
function legacyAcpRuntimeConfig(home: string, store: string): KaijiBotConfig {
  const cfg = {
    acp: { enabled: true, dispatch: { enabled: true } },
    agents: {
      defaults: { workspace: path.join(home, "kaijibot"), model: { primary: "zai/glm-5.4" } },
      list: [{ id: "main", runtime: { type: "acp", acp: { backend: "antigravity" } } }],
    },
    session: { store, mainKey: "main" },
  } as unknown as KaijiBotConfig;
  configSpy.mockReturnValue(cfg);
  return cfg;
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
});

describe("agent command — a bot whose config names an ACP runtime", () => {
  it("prepares the run for the embedded loop and starts no session on the first message", async () => {
    await withAgentCommandTempHome("kaijibot-agent-legacy-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      legacyAcpRuntimeConfig(home, store);
      const sessionKey = "agent:main:openai-user:a6-openai";
      acpManager.resolveSession.mockReturnValue({ kind: "none", sessionKey });

      const prepared = await agentCommandTesting.prepareAgentCommandExecution(
        { agentId: "main", sessionKey, message: "hello", senderIsOwner: false },
        runtime,
      );

      expect(prepared.acpResolution?.kind).toBe("none");
      expect(acpManager.initializeSession).not.toHaveBeenCalled();
    });
  });

  it("takes the session a conversation already has, as it resolves", async () => {
    await withAgentCommandTempHome("kaijibot-agent-legacy-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      legacyAcpRuntimeConfig(home, store);
      const sessionKey = "agent:main:explicit:a6-cli";
      acpManager.resolveSession.mockReturnValue({
        kind: "ready",
        sessionKey,
        meta: acpMeta(),
      });

      const prepared = await agentCommandTesting.prepareAgentCommandExecution(
        { agentId: "main", sessionKey, message: "hello", senderIsOwner: true },
        runtime,
      );

      expect(prepared.acpResolution?.kind).toBe("ready");
      expect(acpManager.initializeSession).not.toHaveBeenCalled();
    });
  });
});
