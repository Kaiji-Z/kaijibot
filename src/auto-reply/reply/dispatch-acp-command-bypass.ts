import { isAcpConfiguredAgentConversation } from "../../acp/control-plane/agent-default.js";
import type { KaijiBotConfig } from "../../config/config.js";
import { normalizeOptionalString } from "../../shared/string-coerce.js";
import {
  isCommandEnabled,
  maybeResolveTextAlias,
  shouldHandleTextCommands,
} from "../commands-registry.js";
import type { FinalizedMsgContext } from "../templating.js";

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

/**
 * The message as a command is read in it: the clean command text the channel parsed, before any
 * body that carries the envelope a turn is sent with (the time prefix, the sender block).
 */
export function resolveAcpCommandCandidateText(ctx: FinalizedMsgContext): string {
  return resolveFirstContextText(ctx, ["CommandBody", "BodyForCommands", "RawBody", "Body"]).trim();
}

function isResetCommandCandidate(text: string): boolean {
  return /^\/(?:new|reset)(?:\s|$)/i.test(text);
}

function isAcpCommandCandidate(text: string): boolean {
  return /^\/acp(?:\s|$)/i.test(text);
}

export function shouldBypassAcpDispatchForCommand(
  ctx: FinalizedMsgContext,
  cfg: KaijiBotConfig,
  options?: {
    /** The conversation the dispatch would run; its own reading when left out. */
    sessionKey?: string;
  },
): boolean {
  const candidate = resolveAcpCommandCandidateText(ctx);
  if (!candidate) {
    return false;
  }
  const normalized = candidate.trim();
  const allowTextCommands = shouldHandleTextCommands({
    cfg,
    surface: ctx.Surface ?? ctx.Provider ?? "",
    commandSource: ctx.CommandSource,
  });
  if (!normalized.startsWith("/") && maybeResolveTextAlias(candidate, cfg) != null) {
    return allowTextCommands;
  }

  // In the conversation of a bot that runs on a vendor's agent, every turn is that agent's —
  // except these two, which are KaijiBot's own and never a prompt for the vendor:
  // a reset the dispatch answers itself (KaijiBot's session reset the usual way, a new session
  // on the vendor's side too — dispatch-acp-reset.ts), and the `/acp …` commands, which go to
  // KaijiBot's command layer like a reset goes on the embedded path.
  const sessionKey = normalizeOptionalString(options?.sessionKey);
  const ownAcpConversation =
    sessionKey != null && isAcpConfiguredAgentConversation({ cfg, sessionKey });
  if (isResetCommandCandidate(normalized)) {
    return !ownAcpConversation;
  }
  if (ownAcpConversation && isAcpCommandCandidate(normalized)) {
    return allowTextCommands;
  }

  if (!normalized.startsWith("!")) {
    return false;
  }

  if (!ctx.CommandAuthorized) {
    return false;
  }

  if (!isCommandEnabled(cfg, "bash")) {
    return false;
  }

  return allowTextCommands;
}
