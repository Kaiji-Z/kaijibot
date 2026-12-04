/**
 * Compaction of a session: what pi's `AgentSession` does once its checks
 * decided to compact, and what it does on request (`compact()`). Ported from
 * pi-coding-agent 0.79.4 `dist/core/agent-session.js`, MIT License, Copyright
 * Mario Zechner, https://github.com/earendil-works/pi.
 *
 * When to compact is `compaction-trigger.ts`, and what a summary request looks
 * like is `compaction.ts`. Both ways share one attempt (`attemptCompaction`),
 * which is also the engine's one seam where pi runs extensions before
 * summarizing: a hook may cancel the compaction or provide the compaction
 * itself. They differ in how the outcome is reported: an automatic compaction
 * emits it and never throws, a requested one rejects.
 */

import type { Api, Model } from "@earendil-works/pi-ai/compat";
import type { EngineAgent } from "./agent.js";
import {
  compact,
  prepareCompaction,
  type CompactionDetails,
  type CompactionPreparation,
  type CompactionSettings,
} from "./compaction.js";
import type {
  CompactionReason,
  CompactionResult,
  LoopSessionEvent,
  SessionEntry,
  SessionStore,
} from "./types.js";

/** Credentials for a summary request, as far as the caller could resolve them. */
export interface CompactionAuth {
  apiKey?: string;
  headers?: Record<string, string>;
}

/**
 * What an automatic compaction is about to summarize: pi's
 * `session_before_compact` event.
 */
export interface BeforeCompactEvent {
  type: "session_before_compact";
  preparation: CompactionPreparation;
  branchEntries: SessionEntry[];
  customInstructions?: string;
  signal: AbortSignal;
}

/** A hook's decision: stop the compaction, or supply its result. */
export interface BeforeCompactResult {
  cancel?: boolean;
  compaction?: CompactionResult<CompactionDetails>;
}

/**
 * Runs before an automatic compaction summarizes. Without a result the engine
 * summarizes; a rejection fails the compaction. A hook that runs several
 * handlers catches their errors itself, the way pi's extension runner does.
 */
export type BeforeCompactHook = (
  event: BeforeCompactEvent,
) => BeforeCompactResult | undefined | Promise<BeforeCompactResult | undefined>;

/**
 * Why a requested compaction rejected. The texts are pi's: callers and their
 * tests read them.
 */
export const MANUAL_COMPACTION_ERRORS = {
  alreadyCompacted: "Already compacted",
  nothingToCompact: "Nothing to compact (session too small)",
  cancelled: "Compaction cancelled",
} as const;

/** What a compaction reads from its session. */
export interface CompactionHost {
  agent: EngineAgent;
  sessionManager: SessionStore;
  /** Read when the compaction starts. */
  compactionSettings: () => CompactionSettings;
  compactionAuth: ((model: Model<Api>) => Promise<CompactionAuth>) | undefined;
  beforeCompact: BeforeCompactHook | undefined;
  emit: (event: LoopSessionEvent) => void;
}

/** What one compaction attempt came to, before its caller reports it. */
export type CompactionAttempt =
  /** The branch ends with a compaction, or carries nothing to cut. */
  | { kind: "nothing-to-compact"; alreadyCompacted: boolean }
  /** The hook or the abort signal stopped it; nothing was appended. */
  | { kind: "cancelled" }
  /** A summary was appended and the agent's context rebuilt from the store. */
  | { kind: "compacted"; result: CompactionResult<CompactionDetails>; fromHook: boolean };

/**
 * Summarize the session as far as its outcome: nothing to summarize, stopped
 * before appending, or appended with the agent's context rebuilt from the
 * store. Reporting it (events, an error, a retry) is the caller's.
 *
 * A compaction with nothing to cut is skipped under a context budget (a summary
 * of nothing costs a model call, saves no context, and the next turn asks
 * again) and whenever the caller says so.
 */
async function attemptCompaction(
  host: CompactionHost,
  signal: AbortSignal,
  customInstructions: string | undefined,
  options: { skipWhenNothingToCut?: boolean } = {},
): Promise<CompactionAttempt> {
  const { agent } = host;
  const model = agent.state.model;
  const { apiKey, headers } = (await host.compactionAuth?.(model)) ?? {};
  const pathEntries = host.sessionManager.getBranch();
  const settings = host.compactionSettings();
  const preparation = prepareCompaction(pathEntries, settings);
  if (!preparation) {
    const lastEntry = pathEntries.at(-1);
    return { kind: "nothing-to-compact", alreadyCompacted: lastEntry?.type === "compaction" };
  }
  if (
    (options.skipWhenNothingToCut || settings.contextBudgetTokens !== undefined) &&
    preparation.messagesToSummarize.length === 0 &&
    preparation.turnPrefixMessages.length === 0
  ) {
    return { kind: "nothing-to-compact", alreadyCompacted: false };
  }
  const hookResult = host.beforeCompact
    ? await host.beforeCompact({
        type: "session_before_compact",
        preparation,
        branchEntries: pathEntries,
        customInstructions,
        signal,
      })
    : undefined;
  if (hookResult?.cancel) {
    return { kind: "cancelled" };
  }
  let result: CompactionResult<CompactionDetails>;
  let fromHook = false;
  if (hookResult?.compaction) {
    result = hookResult.compaction;
    fromHook = true;
  } else {
    result = await compact(
      preparation,
      {
        model,
        reserveTokens: preparation.settings.reserveTokens,
        apiKey,
        headers,
        signal,
        thinkingLevel: agent.state.thinkingLevel,
        streamFn: agent.streamFn,
        summaryTruncationGuard: settings.summaryTruncationGuard,
      },
      customInstructions,
    );
  }
  if (signal.aborted) {
    return { kind: "cancelled" };
  }
  host.sessionManager.appendCompaction(
    result.summary,
    result.firstKeptEntryId,
    result.tokensBefore,
    result.details,
    fromHook,
  );
  agent.state.messages = host.sessionManager.buildSessionContext().messages;
  return { kind: "compacted", result, fromHook };
}

/**
 * Summarize the session and continue from the summary. Returns whether the
 * turn should run again: after an overflow recovery, or when messages were
 * queued while the compaction ran. Never rejects: a failed compaction is
 * reported in its `compaction_end` event.
 */
export async function runAutoCompaction(
  host: CompactionHost,
  signal: AbortSignal,
  reason: Exclude<CompactionReason, "manual">,
  willRetry: boolean,
): Promise<boolean> {
  const { agent } = host;
  try {
    const attempt = await attemptCompaction(host, signal, undefined);
    if (attempt.kind !== "compacted") {
      host.emit({
        type: "compaction_end",
        reason,
        result: undefined,
        aborted: attempt.kind === "cancelled",
        willRetry: false,
      });
      return false;
    }
    host.emit({
      type: "compaction_end",
      reason,
      result: attempt.result,
      aborted: false,
      willRetry,
    });
    if (willRetry) {
      // The context is rebuilt without the error reply
      const messages = agent.state.messages;
      const lastMessage = messages.at(-1);
      if (lastMessage?.role === "assistant" && lastMessage.stopReason === "error") {
        agent.state.messages = messages.slice(0, -1);
      }
      return true;
    }
    // Compaction can finish while follow-up or steering messages are waiting
    return agent.hasQueuedMessages();
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "compaction failed";
    host.emit({
      type: "compaction_end",
      reason,
      result: undefined,
      aborted: false,
      willRetry: false,
      errorMessage:
        reason === "overflow"
          ? `Context overflow recovery failed: ${errorMessage}`
          : `Auto-compaction failed: ${errorMessage}`,
    });
    return false;
  }
}

/**
 * The `checkpoint` tool's compaction, between two steps of a run: the session
 * is summarized with the tool's instructions and the run continues from the
 * summary. Returns whether it happened. With nothing to cut it is skipped —
 * no model call, nothing appended — and the run continues as it was. Never
 * rejects: the outcome is in the `compaction_end` event.
 */
export async function runCheckpointCompaction(
  host: CompactionHost,
  signal: AbortSignal,
  customInstructions: string,
): Promise<boolean> {
  try {
    const attempt = await attemptCompaction(host, signal, customInstructions, {
      skipWhenNothingToCut: true,
    });
    if (attempt.kind !== "compacted") {
      host.emit({
        type: "compaction_end",
        reason: "checkpoint",
        result: undefined,
        aborted: attempt.kind === "cancelled",
        willRetry: false,
      });
      return false;
    }
    host.emit({
      type: "compaction_end",
      reason: "checkpoint",
      result: attempt.result,
      aborted: false,
      willRetry: false,
    });
    return true;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "compaction failed";
    host.emit({
      type: "compaction_end",
      reason: "checkpoint",
      result: undefined,
      aborted: false,
      willRetry: false,
      errorMessage: `Checkpoint compaction failed: ${errorMessage}`,
    });
    return false;
  }
}

/**
 * Summarize the session on request. Rejects with a message from
 * {@link MANUAL_COMPACTION_ERRORS} when there is nothing to summarize or the
 * compaction was cancelled; nothing is appended then.
 */
export async function runManualCompaction(
  host: CompactionHost,
  signal: AbortSignal,
  customInstructions?: string,
): Promise<CompactionResult> {
  const attempt = await attemptCompaction(host, signal, customInstructions);
  switch (attempt.kind) {
    case "nothing-to-compact":
      throw new Error(
        attempt.alreadyCompacted
          ? MANUAL_COMPACTION_ERRORS.alreadyCompacted
          : MANUAL_COMPACTION_ERRORS.nothingToCompact,
      );
    case "cancelled":
      throw new Error(MANUAL_COMPACTION_ERRORS.cancelled);
    case "compacted":
      return attempt.result;
  }
}
