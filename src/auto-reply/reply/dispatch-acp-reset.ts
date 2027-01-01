import { normalizeText } from "../../acp/normalize-text.js";
import { resolveAgentWorkspaceDir } from "../../agents/agent-scope.js";
import type { KaijiBotConfig } from "../../config/config.js";
import type { AcpSessionRuntimeOptions } from "../../config/sessions/types.js";
import { logVerbose } from "../../globals.js";
import { formatErrorMessage } from "../../infra/errors.js";
import type { FinalizedMsgContext } from "../templating.js";
import { buildCommandContext } from "./commands-context.js";
import { emitResetCommandHooks, type ResetCommandAction } from "./commands-reset-hooks.js";
import { buildBareSessionResetPrompt } from "./session-reset-prompt.js";
import { initSessionState } from "./session.js";

/**
 * `/new` and `/reset` in the conversation of a bot that runs on a vendor's agent.
 *
 * On the embedded path get-reply.ts answers them before the model runs: the session is reset
 * (`initSessionState`) and the reset hooks run (the finished session's summary, the corrections
 * it taught). The dispatch owns every turn of such a bot's own conversation, so it answers them
 * itself — the same way, with the same functions. Then the vendor's side follows: the session
 * on the vendor's agent is closed, so that this turn, and the conversation after it, start a
 * new one with nothing of the old one — as the embedded reset rotates the conversation under
 * the model. What goes to the vendor's agent is the message after the command or, for a bare
 * reset, the Session Startup prompt the embedded loop runs (the agent reads the workspace and
 * greets). The model the conversation was switched to stays, as a reset keeps it embedded.
 */
export type AcpResetOutcome =
  | { kind: "none" }
  | { kind: "ignored" }
  | {
      kind: "reset";
      /** What goes to the vendor's agent in place of the message. */
      body: string;
      /** The model to start the new session with. */
      runtimeOptions: Partial<AcpSessionRuntimeOptions>;
    };

type ResetManager = Pick<
  import("../../acp/control-plane/manager.js").AcpSessionManager,
  "resolveSession" | "closeSession"
>;

export async function resetAcpConfiguredConversation(params: {
  ctx: FinalizedMsgContext;
  cfg: KaijiBotConfig;
  sessionKey: string;
  agentId: string;
  /** The message as the dispatch reads it. */
  text: string;
  manager: ResetManager;
}): Promise<AcpResetOutcome> {
  const { ctx, cfg, sessionKey, agentId, text, manager } = params;
  const match = /^\/(new|reset)(?:\s|$)/i.exec(text);
  if (!match) {
    return { kind: "none" };
  }
  const action: ResetCommandAction = match[1].toLowerCase() === "reset" ? "reset" : "new";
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
    // As the embedded path does (commands-reset.ts): a reset from someone who may not is ignored.
    logVerbose(`acp-dispatch: ignoring /${action} from an unauthorized sender`);
    return { kind: "ignored" };
  }

  // KaijiBot's side: the reset itself, as get-reply.ts runs it.
  const state = await initSessionState({ ctx, cfg, commandAuthorized });
  if (!state.resetTriggered) {
    return { kind: "none" };
  }
  await emitResetCommandHooks({
    action,
    ctx,
    cfg,
    command,
    sessionKey: state.sessionKey,
    sessionEntry: state.sessionEntry,
    previousSessionEntry: state.previousSessionEntry,
    workspaceDir: resolveAgentWorkspaceDir(cfg, agentId) ?? "",
  });

  // The vendor's side: what the conversation was switched to is kept, the session is closed.
  const current = manager.resolveSession({ cfg, sessionKey });
  const runtimeOptions: Partial<AcpSessionRuntimeOptions> = {};
  const model = current.kind === "ready" ? normalizeText(current.meta.runtimeOptions?.model) : "";
  if (model) {
    runtimeOptions.model = model;
  }
  try {
    await manager.closeSession({
      cfg,
      sessionKey,
      reason: action,
      discardPersistentState: true,
      clearMeta: true,
      requireAcpSession: false,
      allowBackendUnavailable: true,
    });
  } catch (error) {
    // The turn that follows starts a session as it can; the reset of KaijiBot's side stands.
    logVerbose(
      `acp-dispatch: the vendor session of ${sessionKey} was not closed on /${action}: ${formatErrorMessage(error)}`,
    );
  }

  const tail = (state.bodyStripped ?? "").trim();
  return {
    kind: "reset",
    body: tail || buildBareSessionResetPrompt(cfg),
    runtimeOptions,
  };
}
