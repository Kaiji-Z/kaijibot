import fs from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_HEARTBEAT_EVERY, HEARTBEAT_PROMPT } from "../auto-reply/heartbeat.js";
import type { KaijiBotConfig } from "../config/config.js";
import {
  runHeartbeatOnce,
  resolveHeartbeatPrompt,
  type HeartbeatDeps,
} from "./heartbeat-runner.js";
import { installHeartbeatRunnerTestRuntime } from "./heartbeat-runner.test-harness.js";
import { seedMainSessionStore, withTempHeartbeatSandbox } from "./heartbeat-runner.test-utils.js";
import { resolveHeartbeatIntervalMs } from "./heartbeat-summary.js";

installHeartbeatRunnerTestRuntime();

const TELEGRAM_GROUP = "-1001234567890";
const TELEGRAM_DIRECT = "612000111";

// The proof the heartbeat config-honor inventory names for the keys' default-unset behavior:
// with no `heartbeat` config anywhere, the runner still resolves a cadence, a prompt, and a
// delivery target, and stays conservative about reasoning payloads.

function cfgWithoutHeartbeat(storePath: string, workspace: string): KaijiBotConfig {
  return {
    agents: {
      defaults: {
        workspace,
      },
    },
    channels: {
      telegram: {
        token: "test-token",
        allowFrom: ["*"],
      },
    },
    session: { store: storePath },
  } as unknown as KaijiBotConfig;
}

describe("heartbeat runner returns defaults for unset config", () => {
  it("falls back to the 30m cadence when heartbeat.every is unset", () => {
    const intervalMs = resolveHeartbeatIntervalMs({ agents: {} } as KaijiBotConfig);
    expect(intervalMs).toBe(30 * 60_000);
    expect(DEFAULT_HEARTBEAT_EVERY).toBe("30m");
  });

  it("falls back to the default heartbeat prompt when prompt is unset", () => {
    expect(resolveHeartbeatPrompt({ agents: {} } as KaijiBotConfig)).toBe(HEARTBEAT_PROMPT);
  });

  it("delivers to the session's last target when heartbeat.target/to are unset", async () => {
    await withTempHeartbeatSandbox(async ({ tmpDir, storePath, replySpy }) => {
      const cfg = cfgWithoutHeartbeat(storePath, tmpDir);
      await seedMainSessionStore(storePath, cfg, {
        lastChannel: "telegram",
        lastProvider: "telegram",
        lastTo: TELEGRAM_GROUP,
      });
      replySpy.mockResolvedValue({ text: "ok" });
      const sendTelegram = vi.fn().mockResolvedValue({ messageId: "m1" });

      await runHeartbeatOnce({
        cfg,
        deps: {
          telegram: sendTelegram as unknown,
          getQueueSize: () => 0,
          nowMs: () => 0,
          getReplyFromConfig: replySpy,
        } as HeartbeatDeps,
      });

      // The "last" delivery default resolves the channel and destination from the session,
      // and the unset accountId does not block the send.
      expect(sendTelegram).toHaveBeenCalledTimes(1);
      expect(sendTelegram.mock.calls[0]?.[1]).toBe("ok");
    });
  });

  it("does not block direct delivery when heartbeat.directPolicy is unset", async () => {
    await withTempHeartbeatSandbox(async ({ tmpDir, storePath, replySpy }) => {
      const cfg = cfgWithoutHeartbeat(storePath, tmpDir);
      await seedMainSessionStore(storePath, cfg, {
        lastChannel: "telegram",
        lastProvider: "telegram",
        lastTo: TELEGRAM_DIRECT,
      });
      // The store entry's chatType decides "direct"; directPolicy only matters there.
      const store = JSON.parse(await fs.readFile(storePath, "utf8")) as Record<
        string,
        Record<string, unknown>
      >;
      for (const entry of Object.values(store)) {
        entry.chatType = "direct";
      }
      await fs.writeFile(storePath, JSON.stringify(store), "utf-8");
      replySpy.mockResolvedValue({ text: "ok" });
      const sendTelegram = vi.fn().mockResolvedValue({ messageId: "m1" });

      await runHeartbeatOnce({
        cfg,
        deps: {
          telegram: sendTelegram as unknown,
          getQueueSize: () => 0,
          nowMs: () => 0,
          getReplyFromConfig: replySpy,
        } as HeartbeatDeps,
      });

      // Unset directPolicy means allow: a direct-chat heartbeat is delivered.
      expect(sendTelegram).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps reasoning payloads out when heartbeat.includeReasoning is unset", async () => {
    await withTempHeartbeatSandbox(async ({ tmpDir, storePath, replySpy }) => {
      const cfg = cfgWithoutHeartbeat(storePath, tmpDir);
      await seedMainSessionStore(storePath, cfg, {
        lastChannel: "telegram",
        lastProvider: "telegram",
        lastTo: TELEGRAM_GROUP,
      });
      replySpy.mockResolvedValue([
        { text: "Reasoning: private deliberation that must not ship" },
        { text: "Visible update" },
      ]);
      const sendTelegram = vi.fn().mockResolvedValue({ messageId: "m1" });

      await runHeartbeatOnce({
        cfg,
        deps: {
          telegram: sendTelegram as unknown,
          getQueueSize: () => 0,
          nowMs: () => 0,
          getReplyFromConfig: replySpy,
        } as HeartbeatDeps,
      });

      const sentTexts = sendTelegram.mock.calls.map((call) => call[1]);
      expect(sentTexts).toContain("Visible update");
      for (const text of sentTexts) {
        expect(String(text)).not.toContain("Reasoning:");
      }
    });
  });
});
