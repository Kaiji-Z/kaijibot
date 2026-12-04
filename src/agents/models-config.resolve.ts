import type { ModelsJsonReady } from "./models-config-state.js";

/**
 * Resolve a model on the plan `ready` left on disk. A plan that is one
 * discovery refresh behind has every configured model all the same; when the
 * model asked for is missing regardless and the refresh succeeded, the new plan
 * may have it, so the run resolves again. A refresh that failed, or none, leaves
 * the first answer.
 *
 * This lives apart from `models-config.ts`: tests mock that module to stand in
 * for its plan-making alone, and a run goes on with this part regardless.
 */
export async function resolveWithModelCatalog<T>(params: {
  ready: ModelsJsonReady;
  resolve: () => Promise<T>;
  hasResult: (resolved: T) => boolean;
}): Promise<T> {
  const resolved = await params.resolve();
  if (params.hasResult(resolved) || !params.ready.refreshed) {
    return resolved;
  }
  const replanned = await params.ready.refreshed.then(
    () => true,
    () => false,
  );
  return replanned ? await params.resolve() : resolved;
}
