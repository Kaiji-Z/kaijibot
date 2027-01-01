import { isAcpConversation } from "../../acp/control-plane/agent-default.js";
import { getAcpRuntimeBackend } from "../../acp/runtime/registry.js";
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

function isModelCommandCandidate(text: string): boolean {
  return /^\/model(?:\s|$)/i.test(text);
}

/**
 * `/model <vendor>/<model>` where the vendor is one of the registered backends: the command that
 * moves a conversation to a vendor's agent (dispatch-acp-switch.ts). Any other `/model …` — a
 * model of KaijiBot's own, the summary, the status — is the embedded path's own.
 */
export function parseAcpModelSwitch(
  text: string,
): { backendId: string; modelId: string; tail: string } | null {
  const match = /^\/model\s+([^\s/]+)\/(\S+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) {
    return null;
  }
  const backendId = (match[1] ?? "").trim().toLowerCase();
  if (!getAcpRuntimeBackend(backendId)) {
    return null;
  }
  return { backendId, modelId: (match[2] ?? "").trim(), tail: (match[3] ?? "").trim() };
}

/**
 * `/model …` in a conversation that runs on a vendor's agent and takes it off there: any model
 * of KaijiBot's own (`/model zai/glm`, an alias), named by the embedded path's own reading. The
 * dispatch lets the conversation go first (the vendor's session closed, the vendor taken out of
 * the conversation's choice — dispatch-acp-switch.ts) and hands the command to the embedded
 * path, which answers it and keeps the choice from there. What names no model moves nothing:
 * `/model` alone (the summary), the status words the embedded path reads (`status`, `list`), and
 * `/model default`, which is no keyword of that path — it answers that itself.
 */
export function isAcpModelRelease(text: string, cfg: KaijiBotConfig, sessionKey?: string): boolean {
  const normalized = text.trim();
  if (!isModelCommandCandidate(normalized) || parseAcpModelSwitch(normalized)) {
    return false;
  }
  const target = (/^\/model(?:\s+([^\s]+))?/i.exec(normalized)?.[1] ?? "").toLowerCase();
  if (!target || target === "default" || target === "status" || target === "list") {
    return false;
  }
  return sessionKey != null && isAcpConversation({ cfg, sessionKey });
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

  // `/model <vendor>/<model>` moves a conversation to a vendor's agent, and the dispatch does it
  // itself: never bypassed, whatever the conversation — the embedded path knows no vendor.
  if (parseAcpModelSwitch(normalized)) {
    return false;
  }

  // In a conversation that runs on a vendor's agent — its bot configured for it, or switched to
  // it — every turn is that agent's, except these, which are KaijiBot's own and never a prompt
  // for the vendor: a reset the dispatch answers itself (KaijiBot's session reset the usual way,
  // a new session on the vendor's side too — dispatch-acp-reset.ts); the `/acp …` commands and
  // every other `/model …` (a model of KaijiBot's own takes the conversation back to the embedded
  // loop, the way it came), which go to KaijiBot's command layer as they do on the embedded path.
  const sessionKey = normalizeOptionalString(options?.sessionKey);
  const ownAcpConversation = sessionKey != null && isAcpConversation({ cfg, sessionKey });
  if (isResetCommandCandidate(normalized)) {
    return !ownAcpConversation;
  }
  // A `/model …` that takes the conversation off the vendor's agent goes to the dispatch first.
  if (sessionKey != null && isAcpModelRelease(normalized, cfg, sessionKey)) {
    return false;
  }
  if (
    ownAcpConversation &&
    (isAcpCommandCandidate(normalized) || isModelCommandCandidate(normalized))
  ) {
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
