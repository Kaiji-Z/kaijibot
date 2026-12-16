import { resolveAgentIdentity, resolveEffectiveMessagesConfig } from "../agents/identity.js";
import {
  extractShortModelName,
  type ResponsePrefixContext,
} from "../auto-reply/reply/response-prefix-template.js";
import type { GetReplyOptions } from "../auto-reply/types.js";
import type { KaijiBotConfig } from "../config/config.js";
import { normalizeOptionalString } from "../shared/string-coerce.js";

type ModelSelectionContext = Parameters<NonNullable<GetReplyOptions["onModelSelected"]>>[0];
type RunMetaContext = Parameters<NonNullable<GetReplyOptions["onRunMeta"]>>[0];

export type ReplyPrefixContextBundle = {
  prefixContext: ResponsePrefixContext;
  responsePrefix?: string;
  responsePrefixContextProvider: () => ResponsePrefixContext;
  onModelSelected: (ctx: ModelSelectionContext) => void;
  /** Records run-end facts on the same context the response prefix reads. */
  onRunMeta: (ctx: RunMetaContext) => void;
};

export type ReplyPrefixOptions = Pick<
  ReplyPrefixContextBundle,
  "responsePrefix" | "responsePrefixContextProvider" | "onModelSelected" | "onRunMeta"
>;

export function createReplyPrefixContext(params: {
  cfg: KaijiBotConfig;
  agentId: string;
  channel?: string;
  accountId?: string;
}): ReplyPrefixContextBundle {
  const { cfg, agentId } = params;
  const prefixContext: ResponsePrefixContext = {
    identityName: normalizeOptionalString(resolveAgentIdentity(cfg, agentId)?.name),
  };

  const onModelSelected = (ctx: ModelSelectionContext) => {
    // Mutate the object directly instead of reassigning to ensure closures see updates.
    prefixContext.provider = ctx.provider;
    prefixContext.model = extractShortModelName(ctx.model);
    prefixContext.modelFull = `${ctx.provider}/${ctx.model}`;
    prefixContext.thinkingLevel = ctx.thinkLevel ?? "off";
    // A new model selection starts a new run: the previous run's final level is no longer this one's.
    delete prefixContext.thinkLevelFinal;
  };

  const onRunMeta = (ctx: RunMetaContext) => {
    if (ctx.thinkLevelFinal !== undefined) {
      prefixContext.thinkLevelFinal = ctx.thinkLevelFinal;
    }
  };

  return {
    prefixContext,
    responsePrefix: resolveEffectiveMessagesConfig(cfg, agentId, {
      channel: params.channel,
      accountId: params.accountId,
    }).responsePrefix,
    responsePrefixContextProvider: () => prefixContext,
    onModelSelected,
    onRunMeta,
  };
}

export function createReplyPrefixOptions(params: {
  cfg: KaijiBotConfig;
  agentId: string;
  channel?: string;
  accountId?: string;
}): ReplyPrefixOptions {
  const { responsePrefix, responsePrefixContextProvider, onModelSelected, onRunMeta } =
    createReplyPrefixContext(params);
  return {
    responsePrefix,
    responsePrefixContextProvider,
    onModelSelected,
    onRunMeta,
  };
}
