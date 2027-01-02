import type { KaijiBotConfig } from "../../config/config.js";
import { getGlobalHookRunner } from "../../plugins/hook-runner-global.js";
import { normalizeOptionalString } from "../../shared/string-coerce.js";
import type { FinalizedMsgContext, MsgContext } from "../templating.js";
import type { GetReplyOptions, ReplyPayload } from "../types.js";
import { getReplyFromConfig } from "./get-reply.js";
import { createReplyDispatcher } from "./reply-dispatcher.js";

/**
 * The reply to a heartbeat's turn, whichever way the conversation answers.
 *
 * A conversation that runs on a vendor's agent answers on ACP by the dispatch a message takes — the
 * `reply_dispatch` hook the dispatcher reads (`tryDispatchAcpReply`): the session starts or
 * resumes, the turn runs, the transcript is written as the backend's. The heartbeat runner calls
 * the reply resolver directly, which the dispatcher's hook stage never sees, so the stage is run
 * here. A message's dispatch delivers through a channel; a heartbeat delivers by its own rules
 * (the silent token, the degeneration guard, the visibility), so the dispatcher only collects,
 * and the payloads come back to the runner. A conversation no dispatch claims, and a gateway
 * with no plugin on the hook, answer the embedded way, as before.
 */
export async function getHeartbeatReplyFromConfig(
  ctx: MsgContext,
  opts: GetReplyOptions | undefined,
  cfg: KaijiBotConfig,
  deps: { getReplyFromConfig: typeof getReplyFromConfig } = { getReplyFromConfig },
): Promise<ReplyPayload | ReplyPayload[] | undefined> {
  const sessionKey = normalizeOptionalString(ctx.SessionKey);
  const hookRunner = sessionKey ? getGlobalHookRunner() : null;
  if (!hookRunner?.hasHooks("reply_dispatch")) {
    return await deps.getReplyFromConfig(ctx, opts, cfg);
  }

  const collected: ReplyPayload[] = [];
  const dispatcher = createReplyDispatcher({
    deliver: async (payload) => {
      collected.push(payload);
    },
  });
  // The dispatcher hands the hook a finalized context; the one field that differs from the
  // heartbeat's is the command authorization, which finalizeInboundContext() also defaults to
  // false when unset.
  const finalized: FinalizedMsgContext = {
    ...ctx,
    CommandAuthorized: ctx.CommandAuthorized === true,
  };
  const claimed = await hookRunner.runReplyDispatch(
    {
      ctx: finalized,
      runId: opts?.runId,
      sessionKey,
      inboundAudio: false,
      // Nothing of a message's delivery: no routing to where a message came from, no tool
      // summaries in the reply.
      shouldRouteToOriginating: false,
      shouldSendToolSummaries: false,
      sendPolicy: "allow",
      trigger: "heartbeat",
    },
    {
      cfg,
      dispatcher,
      abortSignal: opts?.abortSignal,
      recordProcessed: () => {},
      markIdle: () => {},
    },
  );
  if (!claimed?.handled) {
    return await deps.getReplyFromConfig(ctx, opts, cfg);
  }
  await dispatcher.waitForIdle();

  // A session that could not answer says why, and the dispatch hands the reason to the channel
  // in place of a reply. The heartbeat records a failure, as it does when the embedded reply
  // throws — and the embedded loop never stands in for a conversation that runs elsewhere.
  const failure = collected.find((payload) => payload.isError === true);
  if (failure && collected.every((payload) => payload.text === failure.text)) {
    throw new Error(normalizeOptionalString(failure.text) || "ACP turn failed before completion.");
  }
  return collected;
}
