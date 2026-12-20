import type { AttentionRegistry } from "./attention-registry.js";
import type { CoordinationStore } from "./coordination-store.js";

// Coordination ↔ registry glue (spec §8.4): run starts attach queued handoffs, run ends
// settle them and surface the handoff.done attention item. The registry stays generic; this
// module is the only place the two talk.

export function attachCoordinationEvents(params: {
  registry: AttentionRegistry;
  store: CoordinationStore;
}): () => void {
  const offStarted = params.registry.onRunStarted((run) => {
    if (!run.sessionKey) {
      return;
    }
    void params.store.noteRunStarted(run.runId, run.sessionKey).catch(() => {
      /* a failed attach never breaks the run */
    });
  });
  const offEnded = params.registry.onRunEnded((run) => {
    void params.store
      .noteRunEnded(run.runId, run.outcome, run.endedAt)
      .then((record) => {
        if (!record) {
          return;
        }
        params.registry.upsertHandoffDone({
          id: record.id,
          ...(record.fromAgentId ? { fromAgentId: record.fromAgentId } : {}),
          toAgentId: record.toAgentId,
          outcome: run.outcome,
          ...(record.runId ? { runId: record.runId } : {}),
        });
      })
      .catch(() => {
        /* a failed settle never breaks the run */
      });
  });
  return () => {
    offStarted();
    offEnded();
  };
}
