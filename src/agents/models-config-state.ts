const MODELS_JSON_STATE_KEY = Symbol.for("kaijibot.modelsJsonState");

/** The plan on disk, ready for a run to resolve its model from. */
export type ModelsJsonReady = {
  agentDir: string;
  wrote: boolean;
  /** The plan on disk is one discovery refresh behind; it serves meanwhile. */
  stale?: true;
  /**
   * Settles with the replanned state, or rejects when the replan failed — the
   * plan on disk keeps serving then, and a later call tries again.
   */
  refreshed?: Promise<ModelsJsonReady>;
};

/**
 * What a plan was made from. `serving` is what a run is served by: the
 * configuration, the credentials and the plan's own output; when any of it
 * moved, a call waits for a new plan. `discovery` is the caches the plan reads
 * model metadata and model lists from; when only they moved, the plan on disk
 * serves while a new one is made behind it.
 */
export type ModelsJsonFingerprint = {
  serving: {
    /** The configuration the plan was given. */
    config: string;
    /** The environment variables the configuration asks for. */
    envShape: string;
    authProfilesMtimeMs: number | null;
    modelsFileMtimeMs: number | null;
  };
  discovery: {
    modelsDevCacheMtimeMs: number | null;
    providerModelsCacheMtimeMs: number | null;
  };
};

export type ModelsJsonPlanEntry = {
  fingerprint: ModelsJsonFingerprint;
  result: ModelsJsonReady;
};

type ModelsJsonState = {
  writeLocks: Map<string, Promise<void>>;
  /** Per target: the plan that is current, as the promise it was asked with. */
  readyCache: Map<string, Promise<ModelsJsonPlanEntry>>;
  /** Per target: the current plan once it finished, for a call to go on with without waiting. */
  settled: Map<string, ModelsJsonPlanEntry>;
  /**
   * Per target: a plan being made now. A call that needs a plan waits for it,
   * and a call served a stale plan joins it, instead of asking for another.
   */
  pendingPlans: Map<string, Promise<ModelsJsonPlanEntry>>;
  /** Per target: when a replan behind a served plan last failed. */
  replanFailedAt: Map<string, number>;
};

export const MODELS_JSON_STATE = (() => {
  const globalState = globalThis as typeof globalThis & {
    [MODELS_JSON_STATE_KEY]?: ModelsJsonState;
  };
  const state = (globalState[MODELS_JSON_STATE_KEY] ??= {
    writeLocks: new Map<string, Promise<void>>(),
    readyCache: new Map<string, Promise<ModelsJsonPlanEntry>>(),
    settled: new Map<string, ModelsJsonPlanEntry>(),
    pendingPlans: new Map<string, Promise<ModelsJsonPlanEntry>>(),
    replanFailedAt: new Map<string, number>(),
  });
  // A process that loaded an older copy of this module keeps the older state object
  state.settled ??= new Map<string, ModelsJsonPlanEntry>();
  state.pendingPlans ??= new Map<string, Promise<ModelsJsonPlanEntry>>();
  state.replanFailedAt ??= new Map<string, number>();
  return state;
})();

export function resetModelsJsonReadyCacheForTest(): void {
  MODELS_JSON_STATE.writeLocks.clear();
  MODELS_JSON_STATE.readyCache.clear();
  MODELS_JSON_STATE.settled.clear();
  MODELS_JSON_STATE.pendingPlans.clear();
  MODELS_JSON_STATE.replanFailedAt.clear();
}
