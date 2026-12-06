// The restart that follows an update runs in the process that started the update, and by then
// the package manager has replaced the package under it. A module loaded for the first time
// after that is looked up under the new build's chunk names and is not found. Measured
// 2026-12-06 on Windows: the request that asks the gateway to stop threw that way, the restart
// script was never started, the gateway was killed a minute later and left down.
//
// Node answers the import of a module it has already loaded from memory, so the restart takes
// everything it needs from here, before the package changes. `restart-modules.test.ts` fails
// when the restart path loads a module this does not.
const RESTART_PHASE_MODULE_LOADERS = [
  (): Promise<unknown> => import("../../infra/gateway-graceful-stop-client.js"),
];

export function loadRestartPhaseModules(): Promise<unknown[]> {
  return Promise.all(RESTART_PHASE_MODULE_LOADERS.map((load) => load()));
}
