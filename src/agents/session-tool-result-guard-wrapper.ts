import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { SessionStore, AgentMessage } from "../agent-engine/types.js";
import { getGlobalHookRunner } from "../plugins/hook-runner-global.js";
import {
  applyInputProvenanceToUserMessage,
  type InputProvenance,
} from "../sessions/input-provenance.js";
import { installSessionToolResultGuard } from "./session-tool-result-guard.js";

/** Teardown helpers the tool-result guard adds to a session store. */
export type SessionStoreGuardExtras = {
  /** Flush any synthetic tool results for pending tool calls. Idempotent. */
  flushPendingToolResults?: () => void;
  /** Clear pending tool calls without persisting synthetic tool results. Idempotent. */
  clearPendingToolResults?: () => void;
};

/** A session store with the tool-result guard installed. */
export type GuardedSessionManager = SessionStore & SessionStoreGuardExtras;

/**
 * Apply the tool-result guard to a SessionManager exactly once and expose
 * a flush method on the instance for easy teardown handling. The store keeps
 * its own type, so a pi `SessionManager` stays usable where pi's class is required.
 */
export function guardSessionManager<T extends SessionStore>(
  sessionManager: T,
  opts?: {
    agentId?: string;
    sessionKey?: string;
    inputProvenance?: InputProvenance;
    allowSyntheticToolResults?: boolean;
    allowedToolNames?: Iterable<string>;
    /**
     * The thinking level the run's latest model call ran at (attempt.ts's stream
     * observer). pi-ai leaves the level off the assistant message it returns, so the
     * wrapper stamps it on at persistence time — the reply-metadata display reads it off
     * the transcript row. Absent or undefined → no field, old rows stay untouched.
     */
    assistantThinkingLevel?: () => ModelThinkingLevel | undefined;
  },
): T & SessionStoreGuardExtras {
  const guarded = sessionManager as T & SessionStoreGuardExtras;
  if (typeof guarded.flushPendingToolResults === "function") {
    return guarded;
  }

  const hookRunner = getGlobalHookRunner();
  const beforeMessageWrite = hookRunner?.hasHooks("before_message_write")
    ? (event: { message: AgentMessage }) => {
        return hookRunner.runBeforeMessageWrite(event, {
          agentId: opts?.agentId,
          sessionKey: opts?.sessionKey,
        });
      }
    : undefined;

  const transform = hookRunner?.hasHooks("tool_result_persist")
    ? (
        message: AgentMessage,
        meta: { toolCallId?: string; toolName?: string; isSynthetic?: boolean },
      ) => {
        const out = hookRunner.runToolResultPersist(
          {
            toolName: meta.toolName,
            toolCallId: meta.toolCallId,
            message,
            isSynthetic: meta.isSynthetic,
          },
          {
            agentId: opts?.agentId,
            sessionKey: opts?.sessionKey,
            toolName: meta.toolName,
            toolCallId: meta.toolCallId,
          },
        );
        return out?.message ?? message;
      }
    : undefined;

  const guard = installSessionToolResultGuard(sessionManager, {
    sessionKey: opts?.sessionKey,
    transformMessageForPersistence: (message) => {
      const withProvenance = applyInputProvenanceToUserMessage(message, opts?.inputProvenance);
      const level = opts?.assistantThinkingLevel?.();
      if (withProvenance.role !== "assistant" || !level) {
        return withProvenance;
      }
      return { ...withProvenance, thinkingLevel: level };
    },
    transformToolResultForPersistence: transform,
    allowSyntheticToolResults: opts?.allowSyntheticToolResults,
    allowedToolNames: opts?.allowedToolNames,
    beforeMessageWriteHook: beforeMessageWrite,
  });
  guarded.flushPendingToolResults = guard.flushPendingToolResults;
  guarded.clearPendingToolResults = guard.clearPendingToolResults;
  return guarded;
}
