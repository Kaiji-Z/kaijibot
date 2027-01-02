import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { heartbeatRunnerTelegramPlugin } from "../../test/helpers/infra/heartbeat-runner-channel-plugins.js";
import type { KaijiBotConfig } from "../config/config.js";
import { setActivePluginRegistry } from "../plugins/runtime.js";
import { createTestRegistry } from "../test-utils/channel-plugins.js";
import { buildEvolutionEventPrompt } from "./heartbeat-events-filter.js";
import { runHeartbeatOnce } from "./heartbeat-runner.js";
import { seedMainSessionStore, withTempHeartbeatSandbox } from "./heartbeat-runner.test-utils.js";
import {
  enqueueSystemEvent,
  peekSystemEventEntries,
  resetSystemEventsForTest,
} from "./system-events.js";

beforeEach(() => {
  setActivePluginRegistry(
    createTestRegistry([
      { pluginId: "telegram", plugin: heartbeatRunnerTelegramPlugin, source: "test" },
    ]),
  );
  resetSystemEventsForTest();
});

afterEach(() => {
  resetSystemEventsForTest();
  vi.restoreAllMocks();
});

describe("cognitive-evolution system event delivery through base session (no isolation)", () => {
  const EVOLUTION_SIGNAL_TEXT =
    "[Evolution Signal] 刚完成的任务涉及 3 次工具调用（3 种），持续 4.2 秒。";

  const createConfig = async (
    tmpDir: string,
    storePath: string,
  ): Promise<{ cfg: KaijiBotConfig; sessionKey: string }> => {
    const cfg: KaijiBotConfig = {
      agents: {
        defaults: {
          workspace: tmpDir,
          heartbeat: {
            every: "5m",
            target: "last",
          },
        },
      },
      channels: { telegram: { allowFrom: ["*"] } },
      session: { store: storePath },
    };
    const sessionKey = await seedMainSessionStore(storePath, cfg, {
      lastChannel: "telegram",
      lastProvider: "telegram",
      lastTo: "-100155462274",
    });
    return { cfg, sessionKey };
  };

  it("runs agent turn directly in base session (no :heartbeat suffix) for cognitive-evolution reason", async () => {
    await withTempHeartbeatSandbox(
      async ({ tmpDir, storePath, replySpy }) => {
        const { cfg, sessionKey } = await createConfig(tmpDir, storePath);
        const sendTelegram = vi.fn().mockResolvedValue({
          messageId: "m1",
          chatId: "-100155462274",
        });
        replySpy.mockResolvedValue({
          text: "我看到这个任务涉及多次工具调用，我来自主判断是否值得进化为技能。",
        });
        enqueueSystemEvent(EVOLUTION_SIGNAL_TEXT, { sessionKey });

        const result = await runHeartbeatOnce({
          cfg,
          agentId: "main",
          reason: "cognitive-evolution",
          deps: {
            getReplyFromConfig: replySpy,
            telegram: sendTelegram,
            getQueueSize: () => 0,
            nowMs: () => Date.now(),
          },
        });

        expect(result.status).toBe("ran");
        expect(replySpy).toHaveBeenCalledTimes(1);
        const calledSessionKey = replySpy.mock.calls[0]?.[0]?.SessionKey as string | undefined;
        expect(calledSessionKey).toBeTruthy();
        expect(calledSessionKey).not.toContain(":heartbeat");
        expect(sendTelegram).toHaveBeenCalled();
      },
      { prefix: "kaijibot-evo-1-", unsetEnvVars: ["TELEGRAM_BOT_TOKEN"] },
    );
  });

  it("consumes events from base session after agent turn", async () => {
    await withTempHeartbeatSandbox(
      async ({ tmpDir, storePath, replySpy }) => {
        const { cfg, sessionKey } = await createConfig(tmpDir, storePath);
        const sendTelegram = vi.fn().mockResolvedValue({
          messageId: "m1",
          chatId: "-100155462274",
        });
        replySpy.mockResolvedValue({
          text: "我看到这个任务涉及多次工具调用，我来自主判断是否值得进化为技能。",
        });
        enqueueSystemEvent(EVOLUTION_SIGNAL_TEXT, { sessionKey });

        const result = await runHeartbeatOnce({
          cfg,
          agentId: "main",
          reason: "cognitive-evolution",
          deps: {
            getReplyFromConfig: replySpy,
            telegram: sendTelegram,
            getQueueSize: () => 0,
            nowMs: () => Date.now(),
          },
        });

        expect(result.status).toBe("ran");
        expect(peekSystemEventEntries(sessionKey)).toHaveLength(0);
      },
      { prefix: "kaijibot-evo-2-", unsetEnvVars: ["TELEGRAM_BOT_TOKEN"] },
    );
  });

  it("consumes multiple events from base session", async () => {
    await withTempHeartbeatSandbox(
      async ({ tmpDir, storePath, replySpy }) => {
        const { cfg, sessionKey } = await createConfig(tmpDir, storePath);
        const sendTelegram = vi.fn().mockResolvedValue({
          messageId: "m1",
          chatId: "-100155462274",
        });
        replySpy.mockResolvedValue({
          text: "我看到这个任务涉及多次工具调用，我来自主判断是否值得进化为技能。",
        });
        const signal1 = "[Evolution Signal] 刚完成的任务涉及 3 次工具调用（3 种），持续 2.1 秒。";
        const signal2 = "[Evolution Signal] 刚完成的任务涉及 4 次工具调用（2 种），持续 6.1 秒。";
        enqueueSystemEvent(signal1, { sessionKey });
        enqueueSystemEvent(signal2, { sessionKey });

        const result = await runHeartbeatOnce({
          cfg,
          agentId: "main",
          reason: "cognitive-evolution",
          deps: {
            getReplyFromConfig: replySpy,
            telegram: sendTelegram,
            getQueueSize: () => 0,
            nowMs: () => Date.now(),
          },
        });

        expect(result.status).toBe("ran");
        expect(peekSystemEventEntries(sessionKey)).toHaveLength(0);
        expect(replySpy).toHaveBeenCalledTimes(1);
      },
      { prefix: "kaijibot-evo-3-", unsetEnvVars: ["TELEGRAM_BOT_TOKEN"] },
    );
  });

  it("uses evolution-specific prompt instead of heartbeat prompt", async () => {
    await withTempHeartbeatSandbox(
      async ({ tmpDir, storePath, replySpy }) => {
        const { cfg, sessionKey } = await createConfig(tmpDir, storePath);
        const sendTelegram = vi.fn().mockResolvedValue({
          messageId: "m1",
          chatId: "-100155462274",
        });
        replySpy.mockResolvedValue({
          text: "这个模式值得做成技能，我来生成草稿。",
        });
        enqueueSystemEvent(EVOLUTION_SIGNAL_TEXT, { sessionKey });

        const result = await runHeartbeatOnce({
          cfg,
          agentId: "main",
          reason: "cognitive-evolution",
          deps: {
            getReplyFromConfig: replySpy,
            telegram: sendTelegram,
            getQueueSize: () => 0,
            nowMs: () => Date.now(),
          },
        });

        expect(result.status).toBe("ran");
        const calledBody = replySpy.mock.calls[0]?.[0]?.Body as string | undefined;
        expect(calledBody).toBeTruthy();
        const expectedPrompt = buildEvolutionEventPrompt({ deliverToUser: true });
        expect(calledBody).toContain(expectedPrompt.split("\n")[0]);
        // Not the periodic-tasks prompt (its own silent token is part of the evolution prompt now).
        expect(calledBody).not.toContain("After completing all due tasks");
        expect(calledBody).not.toContain("Read HEARTBEAT.md");
      },
      { prefix: "kaijibot-evo-4-", unsetEnvVars: ["TELEGRAM_BOT_TOKEN"] },
    );
  });

  it("stays silent when the agent answers the signal with HEARTBEAT_OK — not worth a skill is not news", async () => {
    await withTempHeartbeatSandbox(
      async ({ tmpDir, storePath, replySpy }) => {
        const { cfg, sessionKey } = await createConfig(tmpDir, storePath);
        const sendTelegram = vi.fn().mockResolvedValue({
          messageId: "m1",
          chatId: "-100155462274",
        });
        // The prompt's own way to say "not worth it" (2027-01-02): until then the runner did not
        // skip an evolution reply that looked like the token, and delivered it as the message.
        replySpy.mockResolvedValue({
          text: "HEARTBEAT_OK",
        });
        enqueueSystemEvent(EVOLUTION_SIGNAL_TEXT, { sessionKey });

        const result = await runHeartbeatOnce({
          cfg,
          agentId: "main",
          reason: "cognitive-evolution",
          deps: {
            getReplyFromConfig: replySpy,
            telegram: sendTelegram,
            getQueueSize: () => 0,
            nowMs: () => Date.now(),
          },
        });

        expect(result.status).toBe("ran");
        // The signal is consumed: it was put before the agent, and the agent judged it.
        expect(peekSystemEventEntries(sessionKey)).toHaveLength(0);
        // Nothing reaches the channel: neither the token nor a stand-in for it.
        expect(sendTelegram).not.toHaveBeenCalled();
      },
      { prefix: "kaijibot-evo-5-", unsetEnvVars: ["TELEGRAM_BOT_TOKEN"] },
    );
  });

  it("leaves a record when the signal is dismissed — the machine keeps what the user is not told", async () => {
    // The operator's rule of 2027-01-02: evolve → tell the user; do not evolve → tell no one,
    // but leave a record. The record is the runner's to write — the agent's silence is the
    // outcome, and nothing depends on the model remembering to call a tool.
    await withTempHeartbeatSandbox(
      async ({ tmpDir, storePath, replySpy }) => {
        const { cfg, sessionKey } = await createConfig(tmpDir, storePath);
        const sendTelegram = vi.fn().mockResolvedValue({
          messageId: "m1",
          chatId: "-100155462274",
        });
        replySpy.mockResolvedValue({ text: "HEARTBEAT_OK" });
        enqueueSystemEvent(EVOLUTION_SIGNAL_TEXT, { sessionKey });
        const { resolveConfigDir } = await import("../utils.js");
        const auditPath = join(resolveConfigDir(), "cognitive", "evolution", "audit.jsonl");
        await rm(auditPath, { force: true });

        await runHeartbeatOnce({
          cfg,
          agentId: "main",
          reason: "cognitive-evolution",
          deps: {
            getReplyFromConfig: replySpy,
            telegram: sendTelegram,
            getQueueSize: () => 0,
            nowMs: () => Date.now(),
          },
        });

        const entries = (await readFile(auditPath, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        const record = entries.find((entry) => entry.operation === "evolution_signal_dismissed");
        expect(record).toMatchObject({
          operation: "evolution_signal_dismissed",
          actor: "heartbeat",
          target: sessionKey,
          outcome: "skipped",
          agentId: "main",
        });
        expect(record?.metadata).toMatchObject({
          signal: EVOLUTION_SIGNAL_TEXT,
          toolCalls: 3,
          uniqueTools: 3,
          durationSec: 4.2,
        });
        expect(sendTelegram).not.toHaveBeenCalled();
      },
      { prefix: "kaijibot-evo-7-", unsetEnvVars: ["TELEGRAM_BOT_TOKEN"] },
    );
  });

  it("leaves no dismissal record when the agent answers the signal with words", async () => {
    await withTempHeartbeatSandbox(
      async ({ tmpDir, storePath, replySpy }) => {
        const { cfg, sessionKey } = await createConfig(tmpDir, storePath);
        const sendTelegram = vi.fn().mockResolvedValue({
          messageId: "m1",
          chatId: "-100155462274",
        });
        replySpy.mockResolvedValue({ text: "这个模式值得做成技能，我来生成草稿。" });
        enqueueSystemEvent(EVOLUTION_SIGNAL_TEXT, { sessionKey });
        const { resolveConfigDir } = await import("../utils.js");
        const auditPath = join(resolveConfigDir(), "cognitive", "evolution", "audit.jsonl");
        await rm(auditPath, { force: true });

        await runHeartbeatOnce({
          cfg,
          agentId: "main",
          reason: "cognitive-evolution",
          deps: {
            getReplyFromConfig: replySpy,
            telegram: sendTelegram,
            getQueueSize: () => 0,
            nowMs: () => Date.now(),
          },
        });

        // A skill the agent made is the tool's own audit entry; a dismissal is the runner's.
        await expect(readFile(auditPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
        expect(sendTelegram).toHaveBeenCalledTimes(1);
      },
      { prefix: "kaijibot-evo-8-", unsetEnvVars: ["TELEGRAM_BOT_TOKEN"] },
    );
  });

  it("delivers a real reply as before: worth a skill is news", async () => {
    await withTempHeartbeatSandbox(
      async ({ tmpDir, storePath, replySpy }) => {
        const { cfg, sessionKey } = await createConfig(tmpDir, storePath);
        const sendTelegram = vi.fn().mockResolvedValue({
          messageId: "m1",
          chatId: "-100155462274",
        });
        replySpy.mockResolvedValue({
          text: "这个模式值得做成技能，我来生成草稿。",
        });
        enqueueSystemEvent(EVOLUTION_SIGNAL_TEXT, { sessionKey });

        await runHeartbeatOnce({
          cfg,
          agentId: "main",
          reason: "cognitive-evolution",
          deps: {
            getReplyFromConfig: replySpy,
            telegram: sendTelegram,
            getQueueSize: () => 0,
            nowMs: () => Date.now(),
          },
        });

        expect(sendTelegram).toHaveBeenCalledTimes(1);
        const sent = JSON.stringify(sendTelegram.mock.calls[0]);
        expect(sent).toContain("这个模式值得做成技能，我来生成草稿。");
      },
      { prefix: "kaijibot-evo-6-", unsetEnvVars: ["TELEGRAM_BOT_TOKEN"] },
    );
  });
});
