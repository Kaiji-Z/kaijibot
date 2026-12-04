import type { AgentEvent, LoopSessionEvent } from "../agent-engine/types.js";
import { triggerInternalHook } from "../hooks/internal-hooks.js";
import { emitAgentEvent } from "../infra/agent-events.js";
import { getGlobalHookRunner } from "../plugins/hook-runner-global.js";
import { resolveAgentWorkspaceDir } from "./agent-scope.js";
import { resolveLoopSwitches } from "./loop-switches.js";
import type { EmbeddedPiSubscribeContext } from "./pi-embedded-subscribe.handlers.types.js";
import { makeZeroUsageSnapshot } from "./usage.js";

/** `before_compaction` for the plugins that registered it (fire-and-forget). */
function fireBeforeCompactionHook(ctx: EmbeddedPiSubscribeContext): void {
  const hookRunner = getGlobalHookRunner();
  if (!hookRunner?.hasHooks("before_compaction")) {
    return;
  }
  void hookRunner
    .runBeforeCompaction(
      {
        messageCount: ctx.params.session.messages?.length ?? 0,
        messages: ctx.params.session.messages,
        sessionFile: ctx.params.session.sessionFile,
      },
      {
        sessionKey: ctx.params.sessionKey,
      },
    )
    .catch((err) => {
      ctx.log.warn(`before_compaction hook failed: ${String(err)}`);
    });
}

/** `after_compaction` for the plugins, then the internal `compaction:after`. */
function fireAfterCompactionHooks(ctx: EmbeddedPiSubscribeContext, compactedCount: number): void {
  const hookRunnerEnd = getGlobalHookRunner();
  if (hookRunnerEnd?.hasHooks("after_compaction")) {
    void hookRunnerEnd
      .runAfterCompaction(
        {
          messageCount: ctx.params.session.messages?.length ?? 0,
          compactedCount,
          sessionFile: ctx.params.session.sessionFile,
        },
        { sessionKey: ctx.params.sessionKey },
      )
      .catch((err) => {
        ctx.log.warn(`after_compaction hook failed: ${String(err)}`);
      });
  }

  void triggerInternalHook({
    type: "compaction",
    action: "after",
    sessionKey: ctx.params.sessionKey ?? "",
    context: {
      sessionFile: ctx.params.session.sessionFile,
      workspaceDir:
        ctx.params.config && ctx.params.agentId
          ? resolveAgentWorkspaceDir(ctx.params.config, ctx.params.agentId)
          : undefined,
      messageCount: ctx.params.session.messages?.length ?? 0,
      compactedCount,
      cfg: ctx.params.config,
      agentId: ctx.params.agentId,
    },
    timestamp: new Date(),
    messages: [],
  }).catch((err) => {
    ctx.log.warn(`compaction:after internal hook failed: ${String(err)}`);
  });
}

export function handleAutoCompactionStart(ctx: EmbeddedPiSubscribeContext) {
  ctx.state.compactionInFlight = true;
  ctx.ensureCompactionPromise();
  ctx.log.debug(`embedded run compaction start: runId=${ctx.params.runId}`);
  emitAgentEvent({
    runId: ctx.params.runId,
    stream: "compaction",
    data: { phase: "start" },
  });
  void ctx.params.onAgentEvent?.({
    stream: "compaction",
    data: { phase: "start" },
  });

  fireBeforeCompactionHook(ctx);
}

export function handleAutoCompactionEnd(
  ctx: EmbeddedPiSubscribeContext,
  evt: AgentEvent & { willRetry?: unknown; result?: unknown; aborted?: unknown },
) {
  ctx.state.compactionInFlight = false;
  const willRetry = Boolean(evt.willRetry);
  // Increment counter whenever compaction actually produced a result,
  // regardless of willRetry.  Overflow-triggered compaction sets willRetry=true
  // (the framework retries the LLM request), but the compaction itself succeeded
  // and context was trimmed — the counter must reflect that.  (#38905)
  const hasResult = evt.result != null;
  const wasAborted = Boolean(evt.aborted);
  if (hasResult && !wasAborted) {
    ctx.incrementCompactionCount();
    const observedCompactionCount = ctx.getCompactionCount();
    void reconcileSessionStoreCompactionCountAfterSuccess({
      sessionKey: ctx.params.sessionKey,
      agentId: ctx.params.agentId,
      configStore: ctx.params.config?.session?.store,
      observedCompactionCount,
    }).catch((err) => {
      ctx.log.warn(`late compaction count reconcile failed: ${String(err)}`);
    });
  }
  if (willRetry) {
    ctx.noteCompactionRetry();
    ctx.resetForCompactionRetry();
    ctx.log.debug(`embedded run compaction retry: runId=${ctx.params.runId}`);
  } else {
    ctx.maybeResolveCompactionWait();
    clearStaleAssistantUsageOnSessionMessages(ctx);
  }
  emitAgentEvent({
    runId: ctx.params.runId,
    stream: "compaction",
    data: { phase: "end", willRetry, completed: hasResult && !wasAborted },
  });
  void ctx.params.onAgentEvent?.({
    stream: "compaction",
    data: { phase: "end", willRetry, completed: hasResult && !wasAborted },
  });

  // Run after_compaction plugin hook (fire-and-forget)
  if (!willRetry) {
    fireAfterCompactionHooks(ctx, ctx.getCompactionCount());
  }
}

/**
 * Whether the engine's own compactions tell the hooks (loop switches; off by
 * default): under `agents.defaults.loop.contextBudgetTokens` or `.checkpointTool`.
 */
function engineCompactionTellsHooks(ctx: EmbeddedPiSubscribeContext): boolean {
  const switches = resolveLoopSwitches(ctx.params.config);
  return switches.contextBudgetTokens !== undefined || switches.checkpointTool;
}

/**
 * The engine's own compaction started (`compaction_start`). The gateway's event
 * stream and the run's compaction counter are left alone (parity finding F13:
 * pi's loop was silent the same way); only the hooks are told, and only under
 * the switches above.
 */
export function handleEngineCompactionStart(ctx: EmbeddedPiSubscribeContext): void {
  if (!engineCompactionTellsHooks(ctx)) {
    return;
  }
  fireBeforeCompactionHook(ctx);
}

/** The engine's own compaction ended (`compaction_end`); see the function above. */
export function handleEngineCompactionEnd(
  ctx: EmbeddedPiSubscribeContext,
  event: Extract<LoopSessionEvent, { type: "compaction_end" }>,
): void {
  const completed = event.result != null && !event.aborted;
  // An automatic compaction that failed leaves the context as large as it was;
  // say why, whatever the switches below.
  if (!completed && event.errorMessage && event.reason !== "manual") {
    ctx.log.warn(`[compaction] ${event.errorMessage}`);
  }
  if (!engineCompactionTellsHooks(ctx)) {
    return;
  }
  // A compaction the turn retries after reports itself again when the retry ends.
  if (!completed || event.willRetry) {
    return;
  }
  fireAfterCompactionHooks(ctx, ctx.getCompactionCount());
}

export async function reconcileSessionStoreCompactionCountAfterSuccess(params: {
  sessionKey?: string;
  agentId?: string;
  configStore?: string;
  observedCompactionCount: number;
  now?: number;
}): Promise<number | undefined> {
  const { reconcileSessionStoreCompactionCountAfterSuccess: reconcile } =
    await import("./pi-embedded-subscribe.handlers.compaction.runtime.js");
  return reconcile(params);
}

function clearStaleAssistantUsageOnSessionMessages(ctx: EmbeddedPiSubscribeContext): void {
  const messages = ctx.params.session.messages;
  if (!Array.isArray(messages)) {
    return;
  }
  for (const message of messages) {
    if (!message || typeof message !== "object") {
      continue;
    }
    const candidate = message as { role?: unknown; usage?: unknown };
    if (candidate.role !== "assistant") {
      continue;
    }
    // pi-coding-agent expects assistant usage to exist when computing context usage.
    // Reset stale snapshots to zeros instead of deleting the field.
    candidate.usage = makeZeroUsageSnapshot();
  }
}
