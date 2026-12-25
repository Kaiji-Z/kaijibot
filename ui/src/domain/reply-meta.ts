import type { ChatMessageRow } from "../rpc/chat.ts";

// The per-reply metadata line (Control UI ⓘ): what a reply's own model calls say about it —
// the model, the thinking level its last call ran at, the calls' token spend (a tool loop
// included: those calls are the same reply still working), and the context the session sat
// at after the last of them. Which calls are the reply's is `callsOfReply`'s to say
// (domain/work-block.ts); this file only reads the rows it is handed. Fields the rows do not
// carry are left out, and a reply whose rows say nothing has no line at all.

export type ReplyMeta = {
  provider?: string;
  model?: string;
  /** The level the reply's last model call actually ran at (user-facing spelling). */
  thinkingLevel?: string;
  /** The reply's spend, summed across its model calls. */
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  costUsd?: number;
  /** The reply's last call's prompt snapshot (input + cacheRead + cacheWrite). */
  contextTokens?: number;
  /** The session's context window (SessionRow.contextTokens), attached by the caller. */
  contextWindow?: number;
};

/** pi's ladder says `max`; users read `xhigh` (same mapping as the gateway's thinkLevelForPiLevel). */
const USER_SPELLING: Record<string, string> = { max: "xhigh" };

export function displayThinkingLevel(level: string | undefined): string | undefined {
  if (!level) {
    return undefined;
  }
  return USER_SPELLING[level] ?? level;
}

/**
 * The gateway's own mirror of a delivered reply (provider "kaijibot") carries zeroed
 * usage by construction — not spend, and not the model that answered.
 */
function isMirrorRow(row: ChatMessageRow): boolean {
  return row.provider === "kaijibot";
}

/**
 * One reply's metadata off the rows of its model calls: the last of them wins for model,
 * level and context snapshot; token counters sum across them. A provider is named only with
 * the model it served (a bare provider is nothing to show). Undefined when the calls carry
 * nothing the line could say.
 */
export function replyMetaOf(rows: ChatMessageRow[]): ReplyMeta | undefined {
  let meta: ReplyMeta | undefined;
  for (const row of rows) {
    if (row.role !== "assistant" || isMirrorRow(row)) {
      continue;
    }
    const usage = row.usage;
    if (usage) {
      meta ??= {};
      meta.inputTokens = (meta.inputTokens ?? 0) + (usage.input ?? 0);
      meta.outputTokens = (meta.outputTokens ?? 0) + (usage.output ?? 0);
      meta.cacheReadTokens = (meta.cacheReadTokens ?? 0) + (usage.cacheRead ?? 0);
      const cost = usage.cost?.total;
      if (typeof cost === "number") {
        meta.costUsd = (meta.costUsd ?? 0) + cost;
      }
      // The context a call used is its prompt (never the output); the reply's own call
      // is the state the session is left in.
      const prompt = (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
      if (prompt > 0) {
        meta.contextTokens = prompt;
      }
    }
    const level = displayThinkingLevel(row.thinkingLevel);
    if (level) {
      meta ??= {};
      meta.thinkingLevel = level;
    }
    // `responseModel` names the model that really answered when a router was asked for another.
    const model = row.responseModel ?? row.model;
    if (model) {
      meta ??= {};
      meta.model = model;
      meta.provider = row.provider;
    }
  }
  return meta;
}
