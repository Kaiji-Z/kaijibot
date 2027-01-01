import fs from "node:fs";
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
import { callGateway } from "../gateway/call.js";
import { resetAgentEventsForTest, resetAgentRunContextForTest } from "../infra/agent-events.js";
import { resetPluginRuntimeStateForTest } from "../plugins/runtime.js";
import type { RuntimeEnv } from "../runtime.js";
import {
  createDefaultAgentCommandResult,
  withAgentCommandTempHome,
} from "./agent-command.test-support.js";
import { agentCliCommand } from "./agent-via-gateway.js";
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

/** The cognitive layer's after-turn entry: a spy — no model and no store is run in this room. */
const cognitiveEntry = vi.hoisted(() => ({
  fireAfterTurn: vi.fn(),
  fireAfterTurnWriteBack: vi.fn(),
  fireAfterTurnSignal: vi.fn(),
}));
vi.mock("../cognitive/entry/after-turn.js", () => ({
  fireAfterTurn: (record: unknown, deps: unknown) => cognitiveEntry.fireAfterTurn(record, deps),
  fireAfterTurnWriteBack: (record: unknown, deps: unknown) =>
    cognitiveEntry.fireAfterTurnWriteBack(record, deps),
  fireAfterTurnSignal: (record: unknown, deps: unknown) =>
    cognitiveEntry.fireAfterTurnSignal(record, deps),
}));

const configSpy = vi.spyOn(configModule, "loadConfig");

/** The session manager as the agent command sees it: no backend is started in this room. */
const acpManager = {
  resolveSession: vi.fn(),
  initializeSession: vi.fn(),
  runTurn: vi.fn(),
  getSessionStatus: vi.fn(),
  releaseRuntimeHandles: vi.fn(async () => 0),
};

/** The backend's own statement after a turn, as the dispatch reads it too. */
const statusAfterTurn = {
  sessionKey: "agent:main:openai-user:a6-openai",
  backend: "antigravity",
  agent: "main",
  state: "idle",
  mode: "persistent",
  runtimeOptions: {},
  capabilities: {},
  lastActivityAt: 0,
  runtimeStatus: {
    summary: "Antigravity ACP Server 1.6.7 · gemini-4-neon-high",
    details: {
      model: "gemini-4-neon-high",
      quota: { remaining: 0.9 },
    },
  },
};

/** The assistant rows of the transcript files under a home, as the store wrote them. */
function readAssistantRows(home: string): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".jsonl")) {
        for (const line of fs.readFileSync(full, "utf-8").split("\n")) {
          if (!line.trim()) {
            continue;
          }
          const row = JSON.parse(line) as { type?: string; message?: Record<string, unknown> };
          if (row.type === "message" && row.message?.role === "assistant") {
            rows.push(row.message);
          }
        }
      }
    }
  };
  walk(home);
  return rows;
}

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

  it("writes the turn to the transcript as the backend that answered, with the model and the tokens it stated", async () => {
    await withAgentCommandTempHome("kaijibot-agent-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      mockAcpBotWithoutModel(home, store);
      const sessionKey = "agent:main:openai-user:a6-openai";
      acpManager.resolveSession.mockReturnValue({ kind: "none", sessionKey });
      letTheSessionStart(sessionKey);
      acpManager.getSessionStatus.mockResolvedValue(statusAfterTurn);
      acpManager.runTurn.mockImplementation(
        async (params: { onEvent: (event: unknown) => void }) => {
          params.onEvent({ type: "text_delta", text: "先想一想。", stream: "thought" });
          params.onEvent({ type: "text_delta", text: "你好，我是 KaijiBot。", stream: "output" });
          params.onEvent({
            type: "done",
            stopReason: "end_turn",
            usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150 },
          });
        },
      );

      await agentCommand(
        { agentId: "main", sessionKey, message: "用一句话告诉我你能帮我做什么" },
        runtime,
      );

      const rows = readAssistantRows(home);
      expect(rows).toHaveLength(1);
      // The first turn of a conversation: the session entry was read before the session existed,
      // so the backend is the resolution's, not a placeholder.
      expect(rows[0]).toMatchObject({
        api: "acp",
        provider: "antigravity",
        model: "gemini-4-neon-high",
        stopReason: "stop",
        quota: { remaining: 0.9 },
        usage: { input: 120, output: 30, totalTokens: 150 },
      });
      // The thought is kept in the transcript as thinking; the answer row says what the user saw.
      expect(rows[0]?.content).toEqual([
        { type: "thinking", thinking: "先想一想。" },
        { type: "text", text: "你好，我是 KaijiBot。" },
      ]);
    });
  });

  it("hands the finished turn to the cognitive layer: the user's words, the agent's answer, its tool calls", async () => {
    await withAgentCommandTempHome("kaijibot-agent-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      mockAcpBotWithoutModel(home, store);
      const sessionKey = "agent:main:openai-user:a6-openai";
      acpManager.resolveSession.mockReturnValue({ kind: "none", sessionKey });
      letTheSessionStart(sessionKey);
      acpManager.runTurn.mockImplementation(
        async (params: { onEvent: (event: unknown) => void }) => {
          params.onEvent({
            type: "tool_call",
            toolCallId: "tc-1",
            status: "completed",
            title: "read_file",
          });
          params.onEvent({ type: "text_delta", text: "你好，我是 KaijiBot。", stream: "output" });
          params.onEvent({ type: "done", stopReason: "end_turn" });
        },
      );

      await agentCommand(
        { agentId: "main", sessionKey, message: "用一句话告诉我你能帮我做什么" },
        runtime,
      );

      // The same record the embedded loop's turn becomes, by the entry it goes through.
      await vi.waitFor(() => {
        expect(cognitiveEntry.fireAfterTurn).toHaveBeenCalledTimes(1);
      });
      const [record, deps] = cognitiveEntry.fireAfterTurn.mock.calls[0] as [
        Record<string, unknown>,
        unknown,
      ];
      expect(record).toMatchObject({
        sessionKey,
        agentId: "main",
        trigger: "user",
        userText: "用一句话告诉我你能帮我做什么",
        assistantText: "你好，我是 KaijiBot。",
        toolCalls: [{ toolName: "read_file" }],
      });
      // A run from here has no sender behind it, as on the embedded path: no persona is written.
      expect(record).not.toHaveProperty("senderId");
      expect(typeof record.started).toBe("number");
      expect(deps).toBeUndefined();
    });
  });

  it("releases the agent process it holds once an in-process CLI run is over, so the command can exit", async () => {
    await withAgentCommandTempHome("kaijibot-agent-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      mockAcpBotWithoutModel(home, store);
      const sessionKey = "agent:main:openai-user:a6-cli";
      acpManager.resolveSession.mockReturnValue({ kind: "none", sessionKey });
      letTheSessionStart(sessionKey);

      await agentCliCommand(
        {
          local: true,
          agent: "main",
          sessionId: "a6-cli",
          message: "用一句话告诉我你能帮我做什么",
        },
        runtime,
      );

      expect(acpManager.runTurn).toHaveBeenCalledTimes(1);
      // After the answer and the transcript — the run is over, the process has nothing left to hold.
      expect(acpManager.releaseRuntimeHandles).toHaveBeenCalledTimes(1);
    });
  });

  it("releases them too when the gateway cannot be reached and the command falls back to an in-process run", async () => {
    await withAgentCommandTempHome("kaijibot-agent-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      mockAcpBotWithoutModel(home, store);
      const sessionKey = "agent:main:openai-user:a6-cli";
      acpManager.resolveSession.mockReturnValue({ kind: "none", sessionKey });
      letTheSessionStart(sessionKey);
      vi.mocked(callGateway).mockRejectedValue(new Error("connect ECONNREFUSED 127.0.0.1:18789"));

      await agentCliCommand(
        { agent: "main", sessionId: "a6-cli", message: "hello", runId: "a6-run" },
        runtime,
      );

      expect(callGateway).toHaveBeenCalledTimes(1);
      expect(acpManager.runTurn).toHaveBeenCalledTimes(1);
      expect(acpManager.releaseRuntimeHandles).toHaveBeenCalledTimes(1);
    });
  });

  it("holds nothing to release when the run went through the gateway", async () => {
    await withAgentCommandTempHome("kaijibot-agent-acp-", async (home) => {
      const store = path.join(home, "sessions.json");
      mockAcpBotWithoutModel(home, store);
      vi.mocked(callGateway).mockResolvedValue({
        runId: "run-1",
        status: "ok",
        result: { payloads: [{ text: "你好。" }], meta: { durationMs: 1 } },
      });

      await agentCliCommand(
        { agent: "main", sessionId: "a6-cli", message: "hello", runId: "a6-run" },
        runtime,
      );

      expect(callGateway).toHaveBeenCalledTimes(1);
      expect(acpManager.runTurn).not.toHaveBeenCalled();
      expect(acpManager.releaseRuntimeHandles).not.toHaveBeenCalled();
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
