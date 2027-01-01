import {
  isDirectConversationSessionKey,
  startConversationAcpSession,
} from "../../acp/control-plane/agent-default.js";
import type { AcpSessionManager } from "../../acp/control-plane/manager.js";
import { resolveAcpDispatchPolicyError } from "../../acp/policy.js";
import { formatAcpRuntimeErrorText } from "../../acp/runtime/error-text.js";
import { toAcpRuntimeError } from "../../acp/runtime/errors.js";
import type { KaijiBotConfig } from "../../config/config.js";
import { updateSessionStore } from "../../config/sessions/store.js";
import type { AcpSessionRuntimeOptions, SessionEntry } from "../../config/sessions/types.js";
import { logVerbose } from "../../globals.js";
import { resolveAgentIdFromSessionKey } from "../../routing/session-key.js";
import { applyModelOverrideToSessionEntry } from "../../sessions/model-overrides.js";
import {
  normalizeOptionalLowercaseString,
  normalizeOptionalString,
} from "../../shared/string-coerce.js";
import type { FinalizedMsgContext } from "../templating.js";
import { buildCommandContext } from "./commands-context.js";
import { isAcpModelRelease, parseAcpModelSwitch } from "./dispatch-acp-command-bypass.js";
import { HANDOVER_ACK_SENTENCE } from "./handover-excerpt.js";
import { initSessionState } from "./session.js";

/**
 * `/model <vendor>/<model>` — the command that moves a conversation to a vendor's agent, the way
 * Orca moves a bot from one vendor to another without losing the conversation.
 *
 * The embedded path's own `/model <provider>/<model>` keeps the choice with the conversation (the
 * session store's `providerOverride`/`modelOverride`) and the next turn runs on it; a vendor's
 * agent is reached the same way — the choice names the backend — but the turn then runs there, by
 * the dispatch, so the dispatch answers the command itself. Two sides move. The vendor's: a
 * session starts for the conversation on the model named, as `/acp model` switches one (B1).
 * KaijiBot's: the choice is kept with the conversation exactly as the embedded `/model` keeps it,
 * so every later turn finds it (`resolveAcpConversation`), and `/model <provider>/<model>` of a
 * model of KaijiBot's own takes the conversation back the embedded way. What was said before the
 * move travels with the first turn there (`handover-excerpt.ts`); the message after the command
 * is that turn.
 *
 * The command reaches the dispatch for any conversation (it is never bypassed — a vendor's name
 * in it is not a model the embedded path knows); a group is told why it stays as it is.
 */

export type AcpSwitchOutcome =
  | { kind: "none" }
  | { kind: "ignored" }
  /** The conversation left the vendor's agent for a model of KaijiBot's own; the embedded path answers the command. */
  | { kind: "released" }
  /** Answered here; nothing runs. */
  | { kind: "reply"; text: string; isError?: boolean }
  /**
   * The conversation moved; the message after the command runs there, and the user is told after
   * it. `sessionStarted`: the vendor's session is a new one (the conversation had none, or its
   * session on another vendor was closed) and has seen nothing of the conversation.
   */
  | { kind: "switched"; ack: string; body: string; sessionStarted: boolean };

type SwitchManager = Pick<
  AcpSessionManager,
  | "resolveSession"
  | "initializeSession"
  | "listSessionModels"
  | "setSessionConfigOption"
  | "closeSession"
>;

/** The backend a session's meta names, as the registry ids it; empty when it names none. */
function sessionBackend(meta: { backend?: string } | undefined): string {
  return normalizeOptionalLowercaseString(meta?.backend) ?? "";
}

/** Keeps a choice in the conversation's entry, or takes it off (`isDefault`), the way the embedded `/model` does. */
async function storeModelChoice(params: {
  ctx: FinalizedMsgContext;
  cfg: KaijiBotConfig;
  commandAuthorized: boolean;
  selection: { provider: string; model: string; isDefault?: boolean };
}): Promise<void> {
  const state = await initSessionState({
    ctx: params.ctx,
    cfg: params.cfg,
    commandAuthorized: params.commandAuthorized,
  });
  const { updated } = applyModelOverrideToSessionEntry({
    entry: state.sessionEntry,
    selection: params.selection,
  });
  if (updated) {
    state.sessionEntry.updatedAt = Date.now();
    state.sessionStore[state.sessionKey] = state.sessionEntry;
    if (state.storePath) {
      await updateSessionStore(state.storePath, (store) => {
        store[state.sessionKey] = state.sessionEntry;
      });
    }
  }
}

/**
 * `/model …` that takes the conversation off the vendor's agent (`isAcpModelRelease`): the
 * vendor's session is closed and the vendor taken out of the conversation's choice, so nothing
 * of it claims the turns that follow; the embedded path then answers the command and keeps the
 * choice from there. Found in the lab on 2027-01-02: a conversation switched back to a model of
 * KaijiBot's own kept its ACP session, and the dispatch sent its next turn to the vendor still.
 */
async function releaseAcpConversation(params: {
  ctx: FinalizedMsgContext;
  cfg: KaijiBotConfig;
  sessionKey: string;
  text: string;
  manager: SwitchManager;
}): Promise<AcpSwitchOutcome> {
  const { ctx, cfg, sessionKey, text, manager } = params;
  const commandAuthorized = Boolean(ctx.CommandAuthorized);
  const command = buildCommandContext({
    ctx,
    cfg,
    agentId: resolveAgentIdFromSessionKey(sessionKey),
    sessionKey,
    isGroup: false,
    triggerBodyNormalized: text,
    commandAuthorized,
  });
  if (!command.isAuthorizedSender) {
    return { kind: "ignored" };
  }
  try {
    await manager.closeSession({
      cfg,
      sessionKey,
      reason: "model-switch",
      discardPersistentState: true,
      clearMeta: true,
      requireAcpSession: false,
      allowBackendUnavailable: true,
    });
  } catch (error) {
    logVerbose(
      `acp-dispatch: the vendor session of ${sessionKey} was not closed on its way off: ${String(error)}`,
    );
  }
  await storeModelChoice({
    ctx,
    cfg,
    commandAuthorized,
    selection: { provider: "", model: "", isDefault: true },
  });
  return { kind: "released" };
}

export async function switchAcpConversation(params: {
  ctx: FinalizedMsgContext;
  cfg: KaijiBotConfig;
  sessionKey: string;
  /** The message as a command is read in it (the channel's clean text). */
  text: string;
  manager: SwitchManager;
  /** The conversation's entry in the session store, as the dispatch read it. */
  sessionEntry?: SessionEntry;
}): Promise<AcpSwitchOutcome> {
  const { ctx, cfg, sessionKey, text, manager } = params;
  const parsed = parseAcpModelSwitch(text);
  if (!parsed) {
    if (isAcpModelRelease(text, cfg, sessionKey)) {
      return releaseAcpConversation({ ctx, cfg, sessionKey, text, manager });
    }
    return { kind: "none" };
  }
  const { backendId, modelId, tail } = parsed;
  const agentId = resolveAgentIdFromSessionKey(sessionKey);
  const commandAuthorized = Boolean(ctx.CommandAuthorized);
  const command = buildCommandContext({
    ctx,
    cfg,
    agentId,
    sessionKey,
    isGroup: false,
    triggerBodyNormalized: text,
    commandAuthorized,
  });
  if (!command.isAuthorizedSender) {
    // As a reset is (commands-reset.ts): a command from someone who may not is ignored.
    logVerbose(`acp-dispatch: ignoring /model ${backendId}/${modelId} from an unauthorized sender`);
    return { kind: "ignored" };
  }
  if (!isDirectConversationSessionKey(sessionKey)) {
    return {
      kind: "reply",
      text: "`/model <vendor>/<model>` moves a conversation with one interlocutor to a vendor's agent; a group's conversation keeps the model it has.",
    };
  }
  const policyError = resolveAcpDispatchPolicyError(cfg);
  if (policyError) {
    return { kind: "reply", text: formatAcpRuntimeErrorText(policyError), isError: true };
  }

  // The vendor's side.
  let modelName = "";
  let sessionStarted = false;
  try {
    // A session the conversation had on another vendor's agent is closed: the conversation moves.
    const current = manager.resolveSession({ cfg, sessionKey });
    const currentBackend = current.kind === "ready" ? sessionBackend(current.meta) : "";
    sessionStarted = current.kind !== "ready";
    if (current.kind === "ready" && currentBackend && currentBackend !== backendId) {
      await manager.closeSession({
        cfg,
        sessionKey,
        reason: "model-switch",
        discardPersistentState: true,
        clearMeta: true,
        requireAcpSession: false,
        allowBackendUnavailable: true,
      });
      sessionStarted = true;
    }
    const runtimeOptions: Partial<AcpSessionRuntimeOptions> = { model: modelId };
    await startConversationAcpSession({
      cfg,
      sessionKey,
      manager,
      ...(params.sessionEntry ? { sessionEntry: params.sessionEntry } : {}),
      backendId,
      runtimeOptions,
    });
    // The account's models: an id that is none of them moves nothing. A backend that lists none
    // (ACP_BACKEND_UNSUPPORTED_CONTROL) takes the id as it is named.
    let listed: Array<{ id: string; name?: string }> | null = null;
    try {
      listed = (await manager.listSessionModels({ cfg, sessionKey }))?.models ?? null;
    } catch (error) {
      const runtimeError = toAcpRuntimeError({
        error,
        fallbackCode: "ACP_BACKEND_UNSUPPORTED_CONTROL",
        fallbackMessage: "The backend lists no models.",
      });
      if (runtimeError.code !== "ACP_BACKEND_UNSUPPORTED_CONTROL") {
        throw runtimeError;
      }
    }
    const named = listed?.find((model) => model.id === modelId);
    if (listed && !named) {
      return {
        kind: "reply",
        text: [
          `\`${modelId}\` is not one of the models ${backendId} offers. Its models:`,
          ...listed.map((model) => `- ${model.id}${model.name ? ` — ${model.name}` : ""}`),
          `Switch with \`/model ${backendId}/<model>\`.`,
        ].join("\n"),
      };
    }
    modelName = normalizeOptionalString(named?.name) ?? "";
    await manager.setSessionConfigOption({ cfg, sessionKey, key: "model", value: modelId });
  } catch (error) {
    return {
      kind: "reply",
      text: formatAcpRuntimeErrorText(
        toAcpRuntimeError({
          error,
          fallbackCode: "ACP_SESSION_INIT_FAILED",
          fallbackMessage: "ACP session could not start.",
        }),
      ),
      isError: true,
    };
  }

  // KaijiBot's side: the choice is the conversation's, as the embedded `/model` keeps it.
  await storeModelChoice({
    ctx,
    cfg,
    commandAuthorized,
    selection: { provider: backendId, model: modelId },
  });

  // A session that was kept (the same vendor, another model) has the conversation already; only
  // one that opened here is told that what was said before goes with the next message — and that
  // sentence in the stored reply is what a later turn reads the new session by (handover-excerpt.ts).
  const ack = `Model set to ${backendId}/${modelId}${modelName ? ` (${modelName})` : ""}.${
    sessionStarted ? ` ${HANDOVER_ACK_SENTENCE}` : ""
  }`;
  return tail
    ? { kind: "switched", ack, body: tail, sessionStarted }
    : { kind: "reply", text: ack };
}
