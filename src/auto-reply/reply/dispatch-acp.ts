import {
  resolveAcpConversation,
  startConversationAcpSession,
} from "../../acp/control-plane/agent-default.js";
import { resolveAcpAgentPolicyError, resolveAcpDispatchPolicyError } from "../../acp/policy.js";
import { formatAcpRuntimeErrorText } from "../../acp/runtime/error-text.js";
import { AcpRuntimeError, toAcpRuntimeError } from "../../acp/runtime/errors.js";
import { resolveAcpThreadSessionDetailLines } from "../../acp/runtime/session-identifiers.js";
import {
  isSessionIdentityPending,
  resolveSessionIdentityFromMeta,
} from "../../acp/runtime/session-identity.js";
import {
  createAcpTurnRecorder,
  persistAcpTurnTranscript,
} from "../../acp/runtime/turn-transcript.js";
import type { KaijiBotConfig } from "../../config/config.js";
import { resolveStorePath } from "../../config/sessions/paths.js";
import type { TtsAutoMode } from "../../config/types.tts.js";
import { logVerbose } from "../../globals.js";
import { emitAgentEvent } from "../../infra/agent-events.js";
import { formatErrorMessage } from "../../infra/errors.js";
import { generateSecureUuid } from "../../infra/secure-random.js";
import { prefixSystemMessage } from "../../infra/system-message.js";
import { resolveAgentIdFromSessionKey } from "../../routing/session-key.js";
import {
  normalizeLowercaseStringOrEmpty,
  normalizeOptionalLowercaseString,
  normalizeOptionalString,
} from "../../shared/string-coerce.js";
import { resolveStatusTtsSnapshot } from "../../tts/status-config.js";
import { resolveConfiguredTtsMode } from "../../tts/tts-config.js";
import { resolveEnvelopeFormatOptions } from "../envelope.js";
import type { FinalizedMsgContext } from "../templating.js";
import { createAcpReplyProjector } from "./acp-projector.js";
import { buildMessageCognitiveContext } from "./cognitive-turn-context.js";
import { loadDispatchAcpMediaRuntime, resolveAcpAttachments } from "./dispatch-acp-attachments.js";
import { fireAfterTurn } from "./dispatch-acp-cognitive.runtime.js";
import { resolveAcpCommandCandidateText } from "./dispatch-acp-command-bypass.js";
import {
  createAcpDispatchDeliveryCoordinator,
  type AcpDispatchDeliveryCoordinator,
} from "./dispatch-acp-delivery.js";
import { type AcpResetOutcome, resetAcpConfiguredConversation } from "./dispatch-acp-reset.js";
import { type AcpSwitchOutcome, switchAcpConversation } from "./dispatch-acp-switch.js";
import { resolveHandoverExcerpt } from "./handover-excerpt.js";
import { buildInboundUserContextPrefix } from "./inbound-meta.js";
import type { ReplyDispatcher, ReplyDispatchKind } from "./reply-dispatcher.js";

let dispatchAcpManagerRuntimePromise: Promise<
  typeof import("./dispatch-acp-manager.runtime.js")
> | null = null;
let dispatchAcpSessionRuntimePromise: Promise<
  typeof import("./dispatch-acp-session.runtime.js")
> | null = null;
let dispatchAcpTtsRuntimePromise: Promise<typeof import("./dispatch-acp-tts.runtime.js")> | null =
  null;

function loadDispatchAcpManagerRuntime() {
  dispatchAcpManagerRuntimePromise ??= import("./dispatch-acp-manager.runtime.js");
  return dispatchAcpManagerRuntimePromise;
}

function loadDispatchAcpSessionRuntime() {
  dispatchAcpSessionRuntimePromise ??= import("./dispatch-acp-session.runtime.js");
  return dispatchAcpSessionRuntimePromise;
}

function loadDispatchAcpTtsRuntime() {
  dispatchAcpTtsRuntimePromise ??= import("./dispatch-acp-tts.runtime.js");
  return dispatchAcpTtsRuntimePromise;
}

type DispatchProcessedRecorder = (
  outcome: "completed" | "skipped" | "error",
  opts?: {
    reason?: string;
    error?: string;
  },
) => void;

function resolveFirstContextText(
  ctx: FinalizedMsgContext,
  keys: Array<"BodyForAgent" | "BodyForCommands" | "CommandBody" | "RawBody" | "Body">,
): string {
  for (const key of keys) {
    const value = ctx[key];
    if (typeof value === "string") {
      return value;
    }
  }
  return "";
}

function resolveAcpPromptText(ctx: FinalizedMsgContext): string {
  return resolveFirstContextText(ctx, [
    "BodyForAgent",
    "BodyForCommands",
    "CommandBody",
    "RawBody",
    "Body",
  ]).trim();
}

/**
 * The prompt of a turn on a vendor's agent: what the embedded loop's turn carries in front of
 * the user's words (`withContextPrefix` in get-reply-run.ts) — the inbound envelope (who is
 * speaking, in which chat), the per-turn cognitive context (the corrections relevant to this
 * message, the mode) and the session-level cognitive section (the user's profile, the
 * handshake after a long gap) — then the user's words. A vendor's agent has none of the
 * embedded loop's tools, so the section that names them is not built. A part that cannot be
 * built is left out; the user's words always go.
 *
 * One part is the vendor's agent's alone: the conversation before it, when the conversation
 * moved there and this is its first turn (`handover-excerpt.ts`) — after the envelope, before
 * the cognitive sections, as the recalled memory stands before them on the embedded path.
 */
async function resolveAcpTurnPromptText(params: {
  ctx: FinalizedMsgContext;
  cfg: KaijiBotConfig;
  agentId: string;
  body: string;
  handover?: string;
}): Promise<string> {
  const { ctx, cfg, agentId, body } = params;
  const parts: string[] = [];
  try {
    parts.push(
      buildInboundUserContextPrefix(
        { ...ctx, ThreadStarterBody: undefined },
        resolveEnvelopeFormatOptions(cfg),
      ),
    );
  } catch (error) {
    logVerbose(`dispatch-acp: inbound context for the turn failed: ${formatErrorMessage(error)}`);
  }
  if (params.handover) {
    parts.push(params.handover);
  }
  try {
    const cognitive = await buildMessageCognitiveContext({
      cfg,
      sessionCtx: ctx,
      agentId,
      message: body,
      evolutionEnabled: false,
    });
    parts.push(cognitive.turnContext, cognitive.cognitivePrompt);
  } catch (error) {
    logVerbose(`dispatch-acp: cognitive context for the turn failed: ${formatErrorMessage(error)}`);
  }
  parts.push(body);
  return parts.filter(Boolean).join("\n\n");
}

function hasInboundMediaForAcp(ctx: FinalizedMsgContext): boolean {
  return Boolean(
    ctx.StickerMediaIncluded ||
    ctx.Sticker ||
    normalizeOptionalString(ctx.MediaPath) ||
    normalizeOptionalString(ctx.MediaUrl) ||
    ctx.MediaPaths?.some((value) => normalizeOptionalString(value)) ||
    ctx.MediaUrls?.some((value) => normalizeOptionalString(value)) ||
    ctx.MediaTypes?.length,
  );
}

function resolveAcpRequestId(ctx: FinalizedMsgContext): string {
  const id = ctx.MessageSidFull ?? ctx.MessageSid ?? ctx.MessageSidFirst ?? ctx.MessageSidLast;
  if (typeof id === "string") {
    const normalizedId = normalizeOptionalString(id);
    if (normalizedId) {
      return normalizedId;
    }
  }
  if (typeof id === "number" || typeof id === "bigint") {
    return String(id);
  }
  return generateSecureUuid();
}

async function hasBoundConversationForSession(params: {
  cfg: KaijiBotConfig;
  sessionKey: string;
  channelRaw: string | undefined;
  accountIdRaw: string | undefined;
}): Promise<boolean> {
  const channel = normalizeOptionalLowercaseString(params.channelRaw) ?? "";
  if (!channel) {
    return false;
  }
  const accountId = normalizeOptionalLowercaseString(params.accountIdRaw) ?? "";
  const channels = params.cfg.channels as Record<string, { defaultAccount?: unknown } | undefined>;
  const configuredDefaultAccountId = channels?.[channel]?.defaultAccount;
  const normalizedAccountId =
    accountId || normalizeOptionalLowercaseString(configuredDefaultAccountId) || "default";
  const { getSessionBindingService } = await loadDispatchAcpManagerRuntime();
  const bindingService = getSessionBindingService();
  const bindings = bindingService.listBySession(params.sessionKey);
  return bindings.some((binding) => {
    const bindingChannel = normalizeOptionalLowercaseString(binding.conversation.channel) ?? "";
    const bindingAccountId = normalizeOptionalLowercaseString(binding.conversation.accountId) ?? "";
    const conversationId = normalizeOptionalString(binding.conversation.conversationId) ?? "";
    return (
      bindingChannel === channel &&
      (bindingAccountId || "default") === normalizedAccountId &&
      conversationId.length > 0
    );
  });
}

export type AcpDispatchAttemptResult = {
  queuedFinal: boolean;
  counts: Record<ReplyDispatchKind, number>;
};

const ACP_STALE_BINDING_UNBIND_REASON = "acp-session-init-failed";

function isStaleSessionInitError(params: { code: string; message: string }): boolean {
  if (params.code !== "ACP_SESSION_INIT_FAILED") {
    return false;
  }
  return /(ACP (session )?metadata is missing|missing ACP metadata|Session is not ACP-enabled|Resource not found)/i.test(
    params.message,
  );
}

async function maybeUnbindStaleBoundConversations(params: {
  targetSessionKey: string;
  error: { code: string; message: string };
}): Promise<void> {
  if (!isStaleSessionInitError(params.error)) {
    return;
  }
  try {
    const { getSessionBindingService } = await loadDispatchAcpManagerRuntime();
    const removed = await getSessionBindingService().unbind({
      targetSessionKey: params.targetSessionKey,
      reason: ACP_STALE_BINDING_UNBIND_REASON,
    });
    if (removed.length > 0) {
      logVerbose(
        `dispatch-acp: removed ${removed.length} stale bound conversation(s) for ${params.targetSessionKey} after ${params.error.code}: ${params.error.message}`,
      );
    }
  } catch (error) {
    logVerbose(
      `dispatch-acp: failed to unbind stale bound conversations for ${params.targetSessionKey}: ${formatErrorMessage(error)}`,
    );
  }
}

async function finalizeAcpTurnOutput(params: {
  cfg: KaijiBotConfig;
  sessionKey: string;
  delivery: AcpDispatchDeliveryCoordinator;
  inboundAudio: boolean;
  sessionTtsAuto?: TtsAutoMode;
  ttsChannel?: string;
  shouldEmitResolvedIdentityNotice: boolean;
  /** A line for the user after the turn's reply, when the turn was also a command (a model switch). */
  trailingNotice?: string;
}): Promise<boolean> {
  await params.delivery.settleVisibleText();
  let queuedFinal =
    params.delivery.hasDeliveredVisibleText() && !params.delivery.hasFailedVisibleTextDelivery();
  const ttsMode = resolveConfiguredTtsMode(params.cfg);
  const accumulatedBlockText = params.delivery.getAccumulatedBlockText();
  const hasAccumulatedBlockText = accumulatedBlockText.trim().length > 0;
  const ttsStatus = resolveStatusTtsSnapshot({
    cfg: params.cfg,
    sessionAuto: params.sessionTtsAuto,
  });
  const canAttemptFinalTts =
    ttsStatus != null && !(ttsStatus.autoMode === "inbound" && !params.inboundAudio);

  let finalMediaDelivered = false;
  if (ttsMode === "final" && hasAccumulatedBlockText && canAttemptFinalTts) {
    try {
      const { maybeApplyTtsToPayload } = await loadDispatchAcpTtsRuntime();
      const ttsSyntheticReply = await maybeApplyTtsToPayload({
        payload: { text: accumulatedBlockText },
        cfg: params.cfg,
        channel: params.ttsChannel,
        kind: "final",
        inboundAudio: params.inboundAudio,
        ttsAuto: params.sessionTtsAuto,
      });
      if (ttsSyntheticReply.mediaUrl) {
        const delivered = await params.delivery.deliver("final", {
          mediaUrl: ttsSyntheticReply.mediaUrl,
          audioAsVoice: ttsSyntheticReply.audioAsVoice,
        });
        queuedFinal = queuedFinal || delivered;
        finalMediaDelivered = delivered;
      }
    } catch (err) {
      logVerbose(`dispatch-acp: accumulated ACP block TTS failed: ${formatErrorMessage(err)}`);
    }
  }

  // Some ACP parent surfaces only expose terminal replies, so block routing alone is not enough
  // to prove the final result was visible to the user.
  const shouldDeliverTextFallback =
    ttsMode !== "all" &&
    hasAccumulatedBlockText &&
    !finalMediaDelivered &&
    !params.delivery.hasDeliveredFinalReply() &&
    (!params.delivery.hasDeliveredVisibleText() || params.delivery.hasFailedVisibleTextDelivery());
  if (shouldDeliverTextFallback) {
    const delivered = await params.delivery.deliver(
      "final",
      { text: accumulatedBlockText },
      { skipTts: true },
    );
    queuedFinal = queuedFinal || delivered;
  }

  if (params.trailingNotice) {
    // After the reply the turn gave, as the resolved-identity notice stands after it: the
    // answer is what the user asked for; the notice says where the conversation goes on.
    const delivered = await params.delivery.deliver("final", {
      text: prefixSystemMessage(params.trailingNotice),
    });
    queuedFinal = queuedFinal || delivered;
  }

  if (params.shouldEmitResolvedIdentityNotice) {
    const { readAcpSessionEntry } = await loadDispatchAcpSessionRuntime();
    const currentMeta = readAcpSessionEntry({
      cfg: params.cfg,
      sessionKey: params.sessionKey,
    })?.acp;
    const identityAfterTurn = resolveSessionIdentityFromMeta(currentMeta);
    if (!isSessionIdentityPending(identityAfterTurn)) {
      const resolvedDetails = resolveAcpThreadSessionDetailLines({
        sessionKey: params.sessionKey,
        meta: currentMeta,
      });
      if (resolvedDetails.length > 0) {
        const delivered = await params.delivery.deliver("final", {
          text: prefixSystemMessage(["Session ids resolved.", ...resolvedDetails].join("\n")),
        });
        queuedFinal = queuedFinal || delivered;
      }
    }
  }

  return queuedFinal;
}

export async function tryDispatchAcpReply(params: {
  ctx: FinalizedMsgContext;
  cfg: KaijiBotConfig;
  dispatcher: ReplyDispatcher;
  runId?: string;
  sessionKey?: string;
  abortSignal?: AbortSignal;
  inboundAudio: boolean;
  sessionTtsAuto?: TtsAutoMode;
  ttsChannel?: string;
  suppressUserDelivery?: boolean;
  shouldRouteToOriginating: boolean;
  originatingChannel?: string;
  originatingTo?: string;
  shouldSendToolSummaries: boolean;
  bypassForCommand: boolean;
  /** What started the turn, in the runner's words; a message's turn when left out. */
  trigger?: string;
  onReplyStart?: () => Promise<void> | void;
  recordProcessed: DispatchProcessedRecorder;
  markIdle: (reason: string) => void;
}): Promise<AcpDispatchAttemptResult | null> {
  const sessionKey = normalizeOptionalString(params.sessionKey);
  if (!sessionKey || params.bypassForCommand) {
    return null;
  }
  const trigger = params.trigger ?? "user";

  const { getAcpSessionManager } = await loadDispatchAcpManagerRuntime();
  const acpManager = getAcpSessionManager();
  const agentId = resolveAgentIdFromSessionKey(sessionKey);
  // What the session store keeps for the conversation: where it was switched to, where its
  // transcript is.
  const { readAcpSessionEntry } = await loadDispatchAcpSessionRuntime();
  const sessionEntry = readAcpSessionEntry({ cfg: params.cfg, sessionKey })?.entry;
  // A conversation that runs on a vendor's agent: its bot is configured for it, or it was
  // switched to it (`/model <vendor>/<model>`). Every turn of it is the vendor's, except its
  // KaijiBot commands.
  const acpConversation = resolveAcpConversation({ cfg: params.cfg, sessionKey, sessionEntry });
  const commandText = resolveAcpCommandCandidateText(params.ctx);

  // A reset in such a conversation is answered here, with a new session on both sides
  // (dispatch-acp-reset.ts); the turn goes on as any turn would.
  let reset: AcpResetOutcome = { kind: "none" };
  if (acpConversation) {
    reset = await resetAcpConfiguredConversation({
      ctx: params.ctx,
      cfg: params.cfg,
      sessionKey,
      agentId,
      text: commandText,
      manager: acpManager,
    });
    if (reset.kind === "ignored") {
      const counts = params.dispatcher.getQueuedCounts();
      params.recordProcessed("completed", { reason: "acp_reset_ignored" });
      params.markIdle("message_completed");
      return { queuedFinal: false, counts };
    }
  }

  // `/model <vendor>/<model>` moves any conversation to a vendor's agent (dispatch-acp-switch.ts).
  let switchOutcome: AcpSwitchOutcome = { kind: "none" };
  if (reset.kind === "none") {
    switchOutcome = await switchAcpConversation({
      ctx: params.ctx,
      cfg: params.cfg,
      sessionKey,
      text: commandText,
      manager: acpManager,
      ...(sessionEntry ? { sessionEntry } : {}),
    });
    if (switchOutcome.kind === "ignored") {
      const counts = params.dispatcher.getQueuedCounts();
      params.recordProcessed("completed", { reason: "acp_switch_ignored" });
      params.markIdle("message_completed");
      return { queuedFinal: false, counts };
    }
    if (switchOutcome.kind === "released") {
      // The conversation is the embedded loop's from here; its path answers the command.
      return null;
    }
    if (switchOutcome.kind === "reply") {
      const switchDelivery = createAcpDispatchDeliveryCoordinator({
        cfg: params.cfg,
        ctx: params.ctx,
        dispatcher: params.dispatcher,
        inboundAudio: params.inboundAudio,
        sessionTtsAuto: params.sessionTtsAuto,
        ttsChannel: params.ttsChannel,
        suppressUserDelivery: params.suppressUserDelivery,
        shouldRouteToOriginating: params.shouldRouteToOriginating,
        originatingChannel: params.originatingChannel,
        originatingTo: params.originatingTo,
        onReplyStart: params.onReplyStart,
      });
      const delivered = await switchDelivery.deliver("final", {
        text: switchOutcome.text,
        ...(switchOutcome.isError ? { isError: true } : {}),
      });
      const counts = params.dispatcher.getQueuedCounts();
      switchDelivery.applyRoutedCounts(counts);
      params.recordProcessed("completed", {
        reason: switchOutcome.isError ? "acp_error:acp_model_switch" : "acp_model_switch",
      });
      params.markIdle("message_completed");
      return { queuedFinal: delivered, counts };
    }
  }

  // Whether the vendor's session started with this turn — here, or by the switch that moved the
  // conversation here. Such a session has seen nothing of the conversation, and the excerpt hands
  // it all (handover-excerpt.ts); a session that was there has seen its own turns.
  let sessionStartedHere = switchOutcome.kind === "switched" && switchOutcome.sessionStarted;
  let acpResolution = acpManager.resolveSession({
    cfg: params.cfg,
    sessionKey,
  });
  let startError: AcpRuntimeError | null = null;
  if (acpResolution.kind === "none") {
    // The first message of a conversation that runs on a vendor's agent starts the session here,
    // with no spawn before it. Any other conversation stays none, and falls through.
    try {
      acpResolution = await startConversationAcpSession({
        cfg: params.cfg,
        sessionKey,
        manager: acpManager,
        ...(sessionEntry ? { sessionEntry } : {}),
        ...(reset.kind === "reset" ? { runtimeOptions: reset.runtimeOptions } : {}),
      });
      sessionStartedHere = acpResolution.kind === "ready";
    } catch (error) {
      startError = toAcpRuntimeError({
        error,
        fallbackCode: "ACP_SESSION_INIT_FAILED",
        fallbackMessage: "ACP session could not start.",
      });
    }
  }
  if (acpResolution.kind === "none" && !startError) {
    return null;
  }
  const canonicalSessionKey = acpResolution.sessionKey || sessionKey;

  let queuedFinal = false;
  const delivery = createAcpDispatchDeliveryCoordinator({
    cfg: params.cfg,
    ctx: params.ctx,
    dispatcher: params.dispatcher,
    inboundAudio: params.inboundAudio,
    sessionTtsAuto: params.sessionTtsAuto,
    ttsChannel: params.ttsChannel,
    suppressUserDelivery: params.suppressUserDelivery,
    shouldRouteToOriginating: params.shouldRouteToOriginating,
    originatingChannel: params.originatingChannel,
    originatingTo: params.originatingTo,
    onReplyStart: params.onReplyStart,
  });

  if (startError) {
    // The first message of an ACP bot's conversation that could not start says why it could not.
    const delivered = await delivery.deliver("final", {
      text: formatAcpRuntimeErrorText(startError),
      isError: true,
    });
    const counts = params.dispatcher.getQueuedCounts();
    delivery.applyRoutedCounts(counts);
    params.recordProcessed("completed", {
      reason: `acp_error:${normalizeLowercaseStringOrEmpty(startError.code)}`,
    });
    params.markIdle("message_completed");
    return { queuedFinal: delivered, counts };
  }

  const identityPendingBeforeTurn = isSessionIdentityPending(
    resolveSessionIdentityFromMeta(acpResolution.kind === "ready" ? acpResolution.meta : undefined),
  );
  const shouldEmitResolvedIdentityNotice =
    !params.suppressUserDelivery &&
    identityPendingBeforeTurn &&
    (Boolean(
      params.ctx.MessageThreadId != null &&
      (normalizeOptionalString(String(params.ctx.MessageThreadId)) ?? ""),
    ) ||
      (await hasBoundConversationForSession({
        cfg: params.cfg,
        sessionKey: canonicalSessionKey,
        channelRaw: params.ctx.OriginatingChannel ?? params.ctx.Surface ?? params.ctx.Provider,
        accountIdRaw: params.ctx.AccountId,
      })));

  const resolvedAcpAgent =
    acpResolution.kind === "ready"
      ? (normalizeOptionalString(acpResolution.meta.agent) ??
        normalizeOptionalString(params.cfg.acp?.defaultAgent) ??
        resolveAgentIdFromSessionKey(canonicalSessionKey))
      : resolveAgentIdFromSessionKey(canonicalSessionKey);
  const normalizedDispatchChannel = normalizeOptionalLowercaseString(
    params.ctx.OriginatingChannel ?? params.ctx.Surface ?? params.ctx.Provider,
  );
  const explicitDispatchAccountId = normalizeOptionalString(params.ctx.AccountId);
  const dispatchChannels = params.cfg.channels as
    | Record<string, { defaultAccount?: unknown } | undefined>
    | undefined;
  const defaultDispatchAccount =
    normalizedDispatchChannel == null
      ? undefined
      : dispatchChannels?.[normalizedDispatchChannel]?.defaultAccount;
  const effectiveDispatchAccountId =
    explicitDispatchAccountId ?? normalizeOptionalString(defaultDispatchAccount);
  const projector = createAcpReplyProjector({
    cfg: params.cfg,
    shouldSendToolSummaries: params.shouldSendToolSummaries,
    deliver: delivery.deliver,
    provider: params.ctx.Surface ?? params.ctx.Provider,
    accountId: effectiveDispatchAccountId,
  });

  // The session transcript is the one record of the conversation, whichever backend answers:
  // every event of the turn is kept here and written once the turn is over.
  const turnRecorder = createAcpTurnRecorder();
  let turnStarted = false;
  let promptText = "";
  const persistTurn = async (): Promise<void> => {
    try {
      // Which model answered is the backend's own statement (its status), asked after the turn.
      const status = turnStarted
        ? await acpManager.getSessionStatus?.({
            cfg: params.cfg,
            sessionKey: canonicalSessionKey,
          })
        : undefined;
      turnRecorder.setQuota(status?.runtimeStatus?.details?.quota);
      await persistAcpTurnTranscript({
        body: promptText,
        turn: turnRecorder.record(),
        provider:
          normalizeOptionalLowercaseString(status?.backend) ??
          (acpResolution.kind === "ready"
            ? normalizeOptionalLowercaseString(acpResolution.meta.backend)
            : undefined) ??
          "acp",
        model:
          typeof status?.runtimeStatus?.details?.model === "string"
            ? status.runtimeStatus.details.model
            : "",
        sessionKey: canonicalSessionKey,
        storePath: resolveStorePath(params.cfg.session?.store, { agentId: resolvedAcpAgent }),
        agentId: resolvedAcpAgent,
        cwd: process.cwd(),
      });
    } catch (error) {
      logVerbose(
        `dispatch-acp: transcript persistence failed for ${canonicalSessionKey}: ${formatErrorMessage(error)}`,
      );
    }
  };

  const acpDispatchStartedAt = Date.now();
  try {
    const dispatchPolicyError = resolveAcpDispatchPolicyError(params.cfg);
    if (dispatchPolicyError) {
      throw dispatchPolicyError;
    }
    if (acpResolution.kind === "stale") {
      await maybeUnbindStaleBoundConversations({
        targetSessionKey: canonicalSessionKey,
        error: acpResolution.error,
      });
      const delivered = await delivery.deliver("final", {
        text: formatAcpRuntimeErrorText(acpResolution.error),
        isError: true,
      });
      const counts = params.dispatcher.getQueuedCounts();
      delivery.applyRoutedCounts(counts);
      const acpStats = acpManager.getObservabilitySnapshot(params.cfg);
      logVerbose(
        `acp-dispatch: session=${sessionKey} outcome=error code=${acpResolution.error.code} latencyMs=${Date.now() - acpDispatchStartedAt} queueDepth=${acpStats.turns.queueDepth} activeRuntimes=${acpStats.runtimeCache.activeSessions}`,
      );
      params.recordProcessed("completed", {
        reason: `acp_error:${normalizeLowercaseStringOrEmpty(acpResolution.error.code)}`,
      });
      params.markIdle("message_completed");
      return { queuedFinal: delivered, counts };
    }
    const agentPolicyError = resolveAcpAgentPolicyError(params.cfg, resolvedAcpAgent);
    if (agentPolicyError) {
      throw agentPolicyError;
    }
    if (hasInboundMediaForAcp(params.ctx) && !params.ctx.MediaUnderstanding?.length) {
      try {
        const { applyMediaUnderstanding } = await loadDispatchAcpMediaRuntime();
        await applyMediaUnderstanding({
          ctx: params.ctx,
          cfg: params.cfg,
        });
      } catch (err) {
        logVerbose(
          `dispatch-acp: media understanding failed, proceeding with raw content: ${formatErrorMessage(err)}`,
        );
      }
    }

    // A reset and a switch answer the message they carry, not the command.
    const bodyText =
      reset.kind === "reset"
        ? reset.body
        : switchOutcome.kind === "switched"
          ? switchOutcome.body
          : resolveAcpPromptText(params.ctx);
    const attachments = hasInboundMediaForAcp(params.ctx)
      ? await resolveAcpAttachments({ ctx: params.ctx, cfg: params.cfg })
      : [];
    if (!bodyText && attachments.length === 0) {
      const counts = params.dispatcher.getQueuedCounts();
      delivery.applyRoutedCounts(counts);
      params.recordProcessed("completed", { reason: "acp_empty_prompt" });
      params.markIdle("message_completed");
      return { queuedFinal: false, counts };
    }

    try {
      await delivery.startReplyLifecycle();
    } catch (error) {
      logVerbose(`dispatch-acp: start reply lifecycle failed: ${formatErrorMessage(error)}`);
    }

    // The conversation before this one, when the conversation moved to the vendor's agent and
    // the agent has not seen it — the first turn there carries it, once (the accepted turn is in
    // the transcript under the vendor from then on). A session that started with this turn has
    // seen nothing: the whole conversation travels. A reset opens a new conversation: nothing of
    // the old one travels into it.
    const handover =
      reset.kind === "reset" || acpResolution.kind !== "ready"
        ? ""
        : await resolveHandoverExcerpt({
            agentId: resolveAgentIdFromSessionKey(canonicalSessionKey),
            sessionKey: canonicalSessionKey,
            backend: normalizeOptionalLowercaseString(acpResolution.meta.backend) ?? "",
            ...(sessionEntry ? { sessionEntry } : {}),
            ...(sessionStartedHere ? { sessionStartedWithThisTurn: true } : {}),
          });
    promptText = await resolveAcpTurnPromptText({
      ctx: params.ctx,
      cfg: params.cfg,
      agentId: resolveAgentIdFromSessionKey(canonicalSessionKey),
      body: bodyText,
      ...(handover ? { handover } : {}),
    });

    turnStarted = true;
    const runIdForEvents = normalizeOptionalString(params.runId) || undefined;
    let streamedText = "";
    await acpManager.runTurn({
      cfg: params.cfg,
      sessionKey: canonicalSessionKey,
      text: promptText,
      attachments: attachments.length > 0 ? attachments : undefined,
      mode: "prompt",
      requestId: resolveAcpRequestId(params.ctx),
      ...(params.abortSignal ? { signal: params.abortSignal } : {}),
      onEvent: async (event) => {
        turnRecorder.onEvent(event);
        // The gateway turns the agent's words, as they come, into its chat delta frames
        // (server-chat.ts) — the Control UI streams them. Thought words stay out of the reply.
        if (event.type === "text_delta" && event.stream !== "thought" && runIdForEvents) {
          streamedText += event.text;
          emitAgentEvent({
            runId: runIdForEvents,
            sessionKey,
            stream: "assistant",
            data: { text: streamedText, delta: event.text },
          });
        }
        await projector.onEvent(event);
      },
    });

    await projector.flush(true);
    await persistTurn();
    // What the turn taught goes to the cognitive layer by the entry the embedded loop's own
    // turn goes through: the persona, the fragments, and a turn with enough tool calls before
    // the agent. A turn that failed teaches nothing, and nothing here holds the reply.
    const turn = turnRecorder.record();
    void fireAfterTurn({
      sessionKey: canonicalSessionKey,
      agentId: resolvedAcpAgent,
      senderId: normalizeOptionalString(params.ctx.SenderId),
      trigger,
      userText: promptText,
      assistantText: turn.outputText,
      toolCalls: turn.toolCalls.map((call) => ({ toolName: call.name })),
      config: params.cfg,
      started: acpDispatchStartedAt,
    }).catch((error) => {
      logVerbose(
        `dispatch-acp: cognitive write-back failed for ${canonicalSessionKey}: ${formatErrorMessage(error)}`,
      );
    });
    queuedFinal =
      (await finalizeAcpTurnOutput({
        cfg: params.cfg,
        sessionKey: canonicalSessionKey,
        delivery,
        inboundAudio: params.inboundAudio,
        sessionTtsAuto: params.sessionTtsAuto,
        ttsChannel: params.ttsChannel,
        shouldEmitResolvedIdentityNotice,
        ...(switchOutcome.kind === "switched" ? { trailingNotice: switchOutcome.ack } : {}),
      })) || queuedFinal;

    const counts = params.dispatcher.getQueuedCounts();
    delivery.applyRoutedCounts(counts);
    const acpStats = acpManager.getObservabilitySnapshot(params.cfg);
    const runId = normalizeOptionalString(params.runId);
    if (runId) {
      emitAgentEvent({
        runId,
        sessionKey,
        stream: "lifecycle",
        data: {
          phase: "end",
          startedAt: acpDispatchStartedAt,
          endedAt: Date.now(),
        },
      });
    }
    logVerbose(
      `acp-dispatch: session=${sessionKey} outcome=ok latencyMs=${Date.now() - acpDispatchStartedAt} queueDepth=${acpStats.turns.queueDepth} activeRuntimes=${acpStats.runtimeCache.activeSessions}`,
    );
    params.recordProcessed("completed", { reason: "acp_dispatch" });
    params.markIdle("message_completed");
    return { queuedFinal, counts };
  } catch (err) {
    await projector.flush(true);
    const acpError = toAcpRuntimeError({
      error: err,
      fallbackCode: "ACP_TURN_FAILED",
      fallbackMessage: "ACP turn failed before completion.",
    });
    if (turnStarted) {
      // A turn that failed keeps what the agent did say, and why it stopped.
      turnRecorder.onEvent({ type: "error", code: acpError.code, message: acpError.message });
      await persistTurn();
    }
    await maybeUnbindStaleBoundConversations({
      targetSessionKey: canonicalSessionKey,
      error: acpError,
    });
    const delivered = await delivery.deliver("final", {
      text: formatAcpRuntimeErrorText(acpError),
      isError: true,
    });
    queuedFinal = queuedFinal || delivered;
    const counts = params.dispatcher.getQueuedCounts();
    delivery.applyRoutedCounts(counts);
    const acpStats = acpManager.getObservabilitySnapshot(params.cfg);
    const runId = normalizeOptionalString(params.runId);
    if (runId) {
      emitAgentEvent({
        runId,
        sessionKey,
        stream: "lifecycle",
        data: {
          phase: "error",
          startedAt: acpDispatchStartedAt,
          endedAt: Date.now(),
          error: acpError.message,
        },
      });
    }
    logVerbose(
      `acp-dispatch: session=${sessionKey} outcome=error code=${acpError.code} latencyMs=${Date.now() - acpDispatchStartedAt} queueDepth=${acpStats.turns.queueDepth} activeRuntimes=${acpStats.runtimeCache.activeSessions}`,
    );
    params.recordProcessed("completed", {
      reason: `acp_error:${normalizeLowercaseStringOrEmpty(acpError.code)}`,
    });
    params.markIdle("message_completed");
    return { queuedFinal, counts };
  }
}
