import { describe, expect, it, vi } from "vitest";
import { HEARTBEAT_PROMPT } from "../auto-reply/heartbeat.js";
import type { KaijiBotConfig } from "../config/config.js";
import { runHeartbeatOnce, type HeartbeatDeps } from "./heartbeat-runner.js";
import { installHeartbeatRunnerTestRuntime } from "./heartbeat-runner.test-harness.js";
import { seedMainSessionStore, withTempHeartbeatSandbox } from "./heartbeat-runner.test-utils.js";

/**
 * The turn of a heartbeat goes through the heartbeat's own resolver — the one that answers on
 * ACP when the bot runs on a vendor's agent, and falls through to the embedded reply otherwise.
 * A test that injects `getReplyFromConfig` keeps answering the embedded way.
 */

const runtime = vi.hoisted(() => ({
  getHeartbeatReplyFromConfig: vi.fn(),
}));

vi.mock("./heartbeat-runner.runtime.js", () => runtime);

vi.mock("./outbound/deliver.js", () => ({
  deliverOutboundPayloads: vi.fn().mockResolvedValue(undefined),
}));

installHeartbeatRunnerTestRuntime();

function cfgWithHeartbeat(storePath: string, workspace: string): KaijiBotConfig {
  return {
    agents: {
      defaults: {
        workspace,
        heartbeat: { every: "30m", target: "none" },
      },
      list: [{ id: "main", runtime: { type: "acp", acp: { backend: "antigravity" } } }],
    },
    session: { store: storePath },
  } as unknown as KaijiBotConfig;
}

describe("runHeartbeatOnce — the turn's resolver", () => {
  it("asks the heartbeat's resolver for the turn, on the heartbeat's isolation of the conversation", async () => {
    await withTempHeartbeatSandbox(
      async ({ tmpDir, storePath }) => {
        const cfg = cfgWithHeartbeat(storePath, tmpDir);
        await seedMainSessionStore(storePath, cfg, {
          sessionId: "main-sid",
          lastChannel: "feishu",
          lastProvider: "feishu",
          lastTo: "ou_lab",
        });
        runtime.getHeartbeatReplyFromConfig.mockReset();
        runtime.getHeartbeatReplyFromConfig.mockResolvedValue({ text: "HEARTBEAT_OK" });

        const result = await runHeartbeatOnce({
          cfg,
          deps: { getQueueSize: () => 0, nowMs: () => 0 } as HeartbeatDeps,
        });

        expect(result.status).not.toBe("skipped");
        expect(runtime.getHeartbeatReplyFromConfig).toHaveBeenCalledTimes(1);
        const [ctx, opts, cfgArg] = runtime.getHeartbeatReplyFromConfig.mock.calls[0] as [
          { SessionKey: string; Body: string },
          { isHeartbeat?: boolean },
          KaijiBotConfig,
        ];
        expect(ctx.SessionKey).toBe("agent:main:main:heartbeat");
        expect(ctx.Body).toContain(HEARTBEAT_PROMPT);
        expect(opts.isHeartbeat).toBe(true);
        expect(cfgArg).toBe(cfg);
      },
      { prefix: "kaijibot-hb-acp-" },
    );
  });

  it("still lets a test answer the embedded way when it injects the embedded resolver", async () => {
    await withTempHeartbeatSandbox(
      async ({ tmpDir, storePath }) => {
        const cfg = cfgWithHeartbeat(storePath, tmpDir);
        await seedMainSessionStore(storePath, cfg, {
          sessionId: "main-sid",
          lastChannel: "feishu",
          lastProvider: "feishu",
          lastTo: "ou_lab",
        });
        runtime.getHeartbeatReplyFromConfig.mockReset();
        const injected = vi.fn(async () => ({ text: "HEARTBEAT_OK" }));

        await runHeartbeatOnce({
          cfg,
          deps: {
            getQueueSize: () => 0,
            nowMs: () => 0,
            getReplyFromConfig: injected,
          } as HeartbeatDeps,
        });

        expect(injected).toHaveBeenCalledTimes(1);
        expect(runtime.getHeartbeatReplyFromConfig).not.toHaveBeenCalled();
      },
      { prefix: "kaijibot-hb-acp-" },
    );
  });
});
