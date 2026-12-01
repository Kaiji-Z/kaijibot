/**
 * Preload of the eval gateway: `NODE_OPTIONS=--import=<this file>` makes the
 * Node process refuse every write under the real state directory before any
 * gateway code runs. The directory comes from `KAIJIBOT_EVAL_REAL_STATE_DIR`;
 * without it the preload does nothing, so the variable is set by the eval
 * runner only.
 */

import { installWriteTripwire } from "./tripwire.ts";

const realStateDir = process.env.KAIJIBOT_EVAL_REAL_STATE_DIR;
if (realStateDir !== undefined && realStateDir.trim() !== "") {
  installWriteTripwire(realStateDir.trim());
}
