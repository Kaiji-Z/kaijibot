/**
 * Automatic compaction of a session: what pi's `AgentSession` does once its
 * checks decided to compact (ported from pi-coding-agent 0.79.4
 * `dist/core/agent-session.js`, MIT License, Copyright Mario Zechner,
 * https://github.com/earendil-works/pi).
 *
 * When to compact is `compaction-trigger.ts`, and what a summary request looks
 * like is `compaction.ts`. This module is also the engine's one seam where pi
 * runs extensions before summarizing: a hook may cancel the compaction or
 * provide the compaction itself.
 */

import type { Api, Model } from "@earendil-works/pi-ai";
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
  customInstructions: string | undefined;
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

/** What the automatic compaction reads from its session. */
export interface AutoCompactionHost {
  agent: EngineAgent;
  sessionManager: SessionStore;
  /** Read when the compaction starts. */
  compactionSettings: () => CompactionSettings;
  compactionAuth: ((model: Model<Api>) => Promise<CompactionAuth>) | undefined;
  beforeCompact: BeforeCompactHook | undefined;
  emit: (event: LoopSessionEvent) => void;
}

/**
 * Summarize the session and continue from the summary. Returns whether the
 * turn should run again: after an overflow recovery, or when messages were
 * queued while the compaction ran.
 */
export async function runAutoCompaction(
  host: AutoCompactionHost,
  signal: AbortSignal,
  reason: Exclude<CompactionReason, "manual">,
  willRetry: boolean,
): Promise<boolean> {
  const { agent } = host;
  try {
    const model = agent.state.model;
    const { apiKey, headers } = (await host.compactionAuth?.(model)) ?? {};
    const pathEntries = host.sessionManager.getBranch();
    const preparation = prepareCompaction(pathEntries, host.compactionSettings());
    if (!preparation) {
      host.emit({
        type: "compaction_end",
        reason,
        result: undefined,
        aborted: false,
        willRetry: false,
      });
      return false;
    }
    const hookResult = host.beforeCompact
      ? await host.beforeCompact({
          type: "session_before_compact",
          preparation,
          branchEntries: pathEntries,
          customInstructions: undefined,
          signal,
        })
      : undefined;
    if (hookResult?.cancel) {
      host.emit({
        type: "compaction_end",
        reason,
        result: undefined,
        aborted: true,
        willRetry: false,
      });
      return false;
    }
    let result: CompactionResult<CompactionDetails>;
    let fromHook = false;
    if (hookResult?.compaction) {
      result = hookResult.compaction;
      fromHook = true;
    } else {
      result = await compact(preparation, {
        model,
        reserveTokens: preparation.settings.reserveTokens,
        apiKey,
        headers,
        signal,
        thinkingLevel: agent.state.thinkingLevel,
        streamFn: agent.streamFn,
      });
    }
    if (signal.aborted) {
      host.emit({
        type: "compaction_end",
        reason,
        result: undefined,
        aborted: true,
        willRetry: false,
      });
      return false;
    }
    host.sessionManager.appendCompaction(
      result.summary,
      result.firstKeptEntryId,
      result.tokensBefore,
      result.details,
      fromHook,
    );
    agent.state.messages = host.sessionManager.buildSessionContext().messages;
    host.emit({ type: "compaction_end", reason, result, aborted: false, willRetry });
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
