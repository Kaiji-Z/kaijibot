/**
 * When a context is too large: how its size is measured from what the provider
 * reported (or estimated when nothing was), and which finished replies ask for
 * a compaction.
 *
 * Ported from pi-coding-agent 0.79.4 (`dist/core/compaction/compaction.js`,
 * the token calculation and `AgentSession._checkCompaction`; MIT License,
 * Copyright Mario Zechner, https://github.com/earendil-works/pi).
 */

import { isContextOverflow } from "@earendil-works/pi-ai";
import type {
  Api,
  AssistantMessage,
  ImageContent,
  Model,
  TextContent,
} from "@earendil-works/pi-ai";
import { getLatestCompactionEntry } from "./session-entries.js";
import type { AgentMessage, SessionEntry } from "./types.js";

export interface CompactionSettings {
  enabled: boolean;
  /** Contexts larger than `contextWindow - reserveTokens` trigger a compaction. */
  reserveTokens: number;
  /** About this many tokens of the most recent messages are kept verbatim. */
  keepRecentTokens: number;
  /**
   * KaijiBot's own (`agents.defaults.loop.contextBudgetTokens`): when set, a
   * context larger than this many tokens is compacted at the end of its turn,
   * whatever the model's window. A model with a very large window would otherwise
   * never compact, and a history of tool results grows with every turn. Unset, the
   * model's window decides (pi's behavior).
   */
  contextBudgetTokens?: number;
}

export const DEFAULT_COMPACTION_SETTINGS: CompactionSettings = {
  enabled: true,
  reserveTokens: 16384,
  keepRecentTokens: 20000,
};

/**
 * The window a threshold check runs on: the model's, or the budget when it is
 * smaller. An overflow the provider reported is judged on the model's window.
 */
export function effectiveContextWindow(
  contextWindow: number,
  settings: CompactionSettings,
): number {
  const budget = settings.contextBudgetTokens;
  return budget !== undefined && budget > 0 ? Math.min(contextWindow, budget) : contextWindow;
}

// ── Token estimation ────────────────────────────────────────────────────────

const ESTIMATED_IMAGE_CHARS = 4800;

function estimateTextAndImageContentChars(
  content: string | (TextContent | ImageContent)[],
): number {
  if (typeof content === "string") {
    return content.length;
  }
  let chars = 0;
  for (const block of content) {
    if (block.type === "text" && block.text) {
      chars += block.text.length;
    } else if (block.type === "image") {
      chars += ESTIMATED_IMAGE_CHARS;
    }
  }
  return chars;
}

/** A message's size at four characters per token, which overestimates. */
export function estimateTokens(message: AgentMessage): number {
  let chars = 0;
  switch (message.role) {
    case "user":
      return Math.ceil(estimateTextAndImageContentChars(message.content) / 4);
    case "assistant":
      for (const block of message.content) {
        if (block.type === "text") {
          chars += block.text.length;
        } else if (block.type === "thinking") {
          chars += block.thinking.length;
        } else if (block.type === "toolCall") {
          chars += block.name.length + JSON.stringify(block.arguments).length;
        }
      }
      return Math.ceil(chars / 4);
    case "custom":
    case "toolResult":
      return Math.ceil(estimateTextAndImageContentChars(message.content) / 4);
    case "bashExecution":
      return Math.ceil((message.command.length + message.output.length) / 4);
    case "branchSummary":
    case "compactionSummary":
      return Math.ceil(message.summary.length / 4);
    default:
      return 0;
  }
}

/** The context a request used, as the provider reported it. */
export function calculateContextTokens(usage: AssistantMessage["usage"]): number {
  return usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

function getAssistantUsage(message: AgentMessage): AssistantMessage["usage"] | undefined {
  if (message.role !== "assistant") {
    return undefined;
  }
  if (message.stopReason === "aborted" || message.stopReason === "error" || !message.usage) {
    return undefined;
  }
  return message.usage;
}

export interface ContextTokenEstimate {
  tokens: number;
  usageTokens: number;
  trailingTokens: number;
  /** The assistant message whose reported usage the estimate starts from. */
  lastUsageIndex: number | null;
}

/**
 * The context's size from the last usable assistant usage, plus an estimate
 * for whatever was added since. Without any usage, every message is estimated.
 */
export function estimateContextTokens(messages: AgentMessage[]): ContextTokenEstimate {
  let lastUsageIndex: number | null = null;
  let lastUsage: AssistantMessage["usage"] | undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) {
      continue;
    }
    const usage = getAssistantUsage(message);
    if (usage) {
      lastUsage = usage;
      lastUsageIndex = index;
      break;
    }
  }
  if (!lastUsage) {
    let estimated = 0;
    for (const message of messages) {
      estimated += estimateTokens(message);
    }
    return { tokens: estimated, usageTokens: 0, trailingTokens: estimated, lastUsageIndex: null };
  }
  const usageTokens = calculateContextTokens(lastUsage);
  let trailingTokens = 0;
  for (let index = (lastUsageIndex ?? 0) + 1; index < messages.length; index += 1) {
    const message = messages[index];
    if (message) {
      trailingTokens += estimateTokens(message);
    }
  }
  return { tokens: usageTokens + trailingTokens, usageTokens, trailingTokens, lastUsageIndex };
}

/** Whether a context of `contextTokens` leaves less than the reserve. */
export function shouldCompact(
  contextTokens: number,
  contextWindow: number,
  settings: CompactionSettings,
): boolean {
  if (!settings.enabled) {
    return false;
  }
  return contextTokens > contextWindow - settings.reserveTokens;
}

// ── Trigger ─────────────────────────────────────────────────────────────────

/**
 * What a finished reply asks for.
 *
 * - `overflow`: the model rejected the context. The session compacts and runs
 *   the turn again, once.
 * - `threshold`: the context crossed the reserve. The session compacts, and
 *   the next prompt continues from the summary.
 */
export type CompactionTrigger =
  | { kind: "none" }
  | { kind: "overflow"; alreadyAttempted: boolean }
  | { kind: "threshold" };

const NO_COMPACTION: CompactionTrigger = { kind: "none" };

/**
 * Decide whether a reply's context calls for a compaction. Pure: the session
 * owns the attempt counters and acts on the result.
 */
export function resolveCompactionTrigger(params: {
  message: AssistantMessage;
  /** The context the reply is part of. */
  messages: AgentMessage[];
  /** The session's current branch. */
  branch: SessionEntry[];
  model: Model<Api>;
  settings: CompactionSettings;
  /** When true, an aborted reply is left alone (at the end of a run); before
   * a prompt it is measured too. */
  skipAbortedCheck: boolean;
  overflowRecoveryAttempted: boolean;
}): CompactionTrigger {
  const { message, messages, branch, model, settings } = params;
  if (!settings.enabled) {
    return NO_COMPACTION;
  }
  if (params.skipAbortedCheck && message.stopReason === "aborted") {
    return NO_COMPACTION;
  }
  const contextWindow = model.contextWindow;
  // An overflow reported by another model (the user switched since) is not
  // this model's.
  const sameModel = message.provider === model.provider && message.model === model.id;
  // A reply from before the latest compaction carries the old context size;
  // it must not compact again right after one finished.
  const compactionEntry = getLatestCompactionEntry(branch);
  const compactionTime = compactionEntry
    ? new Date(compactionEntry.timestamp).getTime()
    : undefined;
  if (compactionTime !== undefined && message.timestamp <= compactionTime) {
    return NO_COMPACTION;
  }
  // Case 1: the model returned a context overflow error
  if (sameModel && isContextOverflow(message, contextWindow)) {
    return { kind: "overflow", alreadyAttempted: params.overflowRecoveryAttempted };
  }
  // Case 2: the context is getting large. An error reply carries no usage,
  // so its size is estimated from the last reply that did report one: a
  // session that keeps hitting API errors can still compact.
  let contextTokens: number;
  if (message.stopReason === "error") {
    const estimate = estimateContextTokens(messages);
    if (estimate.lastUsageIndex === null) {
      return NO_COMPACTION; // No usage data at all
    }
    // Kept pre-compaction replies report the old, larger context and would
    // falsely trigger a compaction right after one finished.
    const usageMessage = messages[estimate.lastUsageIndex];
    if (
      usageMessage?.role === "assistant" &&
      compactionTime !== undefined &&
      usageMessage.timestamp <= compactionTime
    ) {
      return NO_COMPACTION;
    }
    contextTokens = estimate.tokens;
  } else {
    contextTokens = calculateContextTokens(message.usage);
  }
  return shouldCompact(contextTokens, effectiveContextWindow(contextWindow, settings), settings)
    ? { kind: "threshold" }
    : NO_COMPACTION;
}
