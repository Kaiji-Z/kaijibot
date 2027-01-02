import { describe, expect, it, vi } from "vitest";
import type { KaijiBotConfig } from "../../config/config.js";
import type { MsgContext } from "../templating.js";
import type { GetReplyOptions, ReplyPayload } from "../types.js";
import { getHeartbeatReplyFromConfig } from "./heartbeat-reply.js";

/**
 * A heartbeat's turn on a conversation that runs on a vendor's agent (switched to it) answers on
 * ACP — by the dispatch a message takes (the `reply_dispatch` hook the dispatcher reads), not by
 * a second way of running a turn. A message's dispatch delivers through a channel; a heartbeat
 * delivers by its own rules, so the dispatcher here only collects. Which conversations those are
 * is the hook's own reading (`resolveAcpConversation`); the config here only lets ACP dispatch.
 */

const hookRunner = vi.hoisted(() => ({
  hasHooks: vi.fn<(name: string) => boolean>(() => false),
  runReplyDispatch: vi.fn(),
}));

vi.mock("../../plugins/hook-runner-global.js", () => ({
  getGlobalHookRunner: () => hookRunner,
}));

const HEARTBEAT_SESSION_KEY = "agent:main:main:heartbeat";
const ctx = {
  SessionKey: HEARTBEAT_SESSION_KEY,
  Body: "[Fri 2027-01-01 22:26 GMT+8] Read HEARTBEAT.md if it exists.",
  From: "heartbeat",
  To: "heartbeat",
  Provider: "heartbeat",
  OriginatingChannel: "feishu",
  OriginatingTo: "ou_lab",
} as unknown as MsgContext;
const cfg = { acp: { enabled: true } } as unknown as KaijiBotConfig;
const opts = { isHeartbeat: true } as GetReplyOptions;

/** What a claim looks like: the hook's result, and the words it handed the dispatcher. */
function claimWith(payloads: ReplyPayload[]): void {
  hookRunner.hasHooks.mockReturnValue(true);
  hookRunner.runReplyDispatch.mockImplementation(
    async (
      _event: unknown,
      context: { dispatcher: { sendFinalReply: (p: ReplyPayload) => boolean } },
    ) => {
      for (const payload of payloads) {
        context.dispatcher.sendFinalReply(payload);
      }
      return {
        handled: true,
        queuedFinal: true,
        counts: { tool: 0, block: 0, final: payloads.length },
      };
    },
  );
}

describe("getHeartbeatReplyFromConfig", () => {
  it("answers on ACP by the dispatch a message takes, and hands the words back unsent", async () => {
    claimWith([{ text: "今日无事，一切如常。" }]);
    const embedded = vi.fn();

    const reply = await getHeartbeatReplyFromConfig(ctx, opts, cfg, {
      getReplyFromConfig: embedded,
    });

    expect(embedded).not.toHaveBeenCalled();
    expect(reply).toEqual([{ text: "今日无事，一切如常。" }]);
    // The same event the dispatcher fires for a message, on the heartbeat's own isolation of the
    // conversation — and nothing of a message's delivery: no routing to an origin, no tool summaries.
    const [event, context] = hookRunner.runReplyDispatch.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(event).toMatchObject({
      ctx: { ...ctx, CommandAuthorized: false },
      sessionKey: HEARTBEAT_SESSION_KEY,
      // The runner's word for what started the turn: the dispatch tells a person's turn from a
      // heartbeat's by it (the cognitive write-back reads a person's turn only).
      trigger: "heartbeat",
      inboundAudio: false,
      shouldRouteToOriginating: false,
      shouldSendToolSummaries: false,
      sendPolicy: "allow",
    });
    expect(context.cfg).toBe(cfg);
  });

  it("falls through to the embedded reply when no dispatch claims the conversation", async () => {
    hookRunner.hasHooks.mockReturnValue(true);
    hookRunner.runReplyDispatch.mockResolvedValue(undefined);
    const embedded = vi.fn(async () => ({ text: "HEARTBEAT_OK" }));

    const reply = await getHeartbeatReplyFromConfig(ctx, opts, cfg, {
      getReplyFromConfig: embedded,
    });

    expect(embedded).toHaveBeenCalledWith(ctx, opts, cfg);
    expect(reply).toEqual({ text: "HEARTBEAT_OK" });
  });

  it("does not even ask when no plugin answers the dispatch hook", async () => {
    hookRunner.hasHooks.mockReturnValue(false);
    hookRunner.runReplyDispatch.mockClear();
    const embedded = vi.fn(async () => ({ text: "ok" }));

    await getHeartbeatReplyFromConfig(ctx, opts, cfg, { getReplyFromConfig: embedded });

    expect(hookRunner.runReplyDispatch).not.toHaveBeenCalled();
    expect(embedded).toHaveBeenCalledTimes(1);
  });

  it("fails with the reason when the session could not answer, as the embedded reply throws", async () => {
    claimWith([{ text: "Antigravity needs a sign-in. Run `kaijibot /acp login`.", isError: true }]);
    const embedded = vi.fn();

    await expect(
      getHeartbeatReplyFromConfig(ctx, opts, cfg, { getReplyFromConfig: embedded }),
    ).rejects.toThrow("sign-in");

    // The embedded loop does not stand in for a bot that runs elsewhere.
    expect(embedded).not.toHaveBeenCalled();
  });
});
