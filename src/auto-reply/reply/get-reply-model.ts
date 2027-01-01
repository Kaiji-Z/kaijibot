import { readAcpSessionEntry } from "../../acp/runtime/session-meta.js";
import {
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  MissingAgentModelConfigError,
} from "../../agents/defaults.js";
import { buildModelAliasIndex, type ModelAliasIndex } from "../../agents/model-selection.js";
import type { KaijiBotConfig } from "../../config/config.js";
import { normalizeOptionalString } from "../../shared/string-coerce.js";
import { hasControlCommand } from "../command-detection.js";
import type { MsgContext } from "../templating.js";
import { resolveDefaultModel } from "./directive-handling.defaults.js";

/**
 * The model a reply runs on, resolved where the reply pipeline used to resolve it — before
 * anything else.
 *
 * A bot that runs on a vendor's agent (`agents.list[].runtime.type = "acp"`) names no model of
 * its own: its conversations are answered there, by the dispatch, which never comes here. Its
 * KaijiBot commands do (`/acp model`), and the command layer that answers them needs no model.
 * So on a turn that is one of KaijiBot's own commands the missing model is not an error here:
 * the pipeline goes on with the empty default, as the command menus do on a fresh install, and
 * the error comes back in the result — raised where the turn would reach the model, exactly
 * where it would have failed.
 *
 * The same holds for a conversation that names a model of its own — switched back from the
 * vendor's agent with `/model <provider>/<model>`, which keeps the choice with the conversation
 * in the session store: there the turn runs on that model, not on the bot's missing default.
 * Any other turn of a model-less bot fails here as it always did.
 */
export type ResolvedReplyModel = {
  defaultProvider: string;
  defaultModel: string;
  aliasIndex: ModelAliasIndex;
  /** The model the config does not name, on a command turn; the reason a turn that reaches the model fails. */
  missingModelError?: MissingAgentModelConfigError;
};

/** Whether the message is one of KaijiBot's own commands: a reset, or a chat command of the config. */
export function isKaijiBotCommandTurn(ctx: MsgContext, cfg: KaijiBotConfig): boolean {
  const body = (ctx.CommandBody ?? ctx.BodyForCommands ?? ctx.RawBody ?? ctx.Body ?? "").trim();
  if (!body) {
    return false;
  }
  return /^\/(?:new|reset)(?:\s|$)/i.test(body) || hasControlCommand(body, cfg);
}

/** Whether the conversation the turn belongs to names a model of its own, as the session store keeps it. */
function conversationNamesModel(ctx: MsgContext, cfg: KaijiBotConfig): boolean {
  // The key the embedded path stores the conversation under: the routed one, or the target a
  // native command names.
  const keys = [ctx.SessionKey, ctx.CommandTargetSessionKey]
    .map((key) => normalizeOptionalString(key))
    .filter((key): key is string => key != null);
  for (const key of new Set(keys)) {
    const entry = readAcpSessionEntry({ cfg, sessionKey: key })?.entry;
    if (
      normalizeOptionalString(entry?.providerOverride) ||
      normalizeOptionalString(entry?.modelOverride)
    ) {
      return true;
    }
  }
  return false;
}

export function resolveReplyModel(params: {
  ctx: MsgContext;
  cfg: KaijiBotConfig;
  agentId: string;
}): ResolvedReplyModel {
  try {
    return resolveDefaultModel({ cfg: params.cfg, agentId: params.agentId });
  } catch (error) {
    if (
      !(error instanceof MissingAgentModelConfigError) ||
      (!isKaijiBotCommandTurn(params.ctx, params.cfg) &&
        !conversationNamesModel(params.ctx, params.cfg))
    ) {
      throw error;
    }
    return {
      defaultProvider: DEFAULT_PROVIDER,
      defaultModel: DEFAULT_MODEL,
      aliasIndex: buildModelAliasIndex({
        cfg: params.cfg,
        defaultProvider: DEFAULT_PROVIDER,
      }),
      missingModelError: error,
    };
  }
}
