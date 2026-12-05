import path from "node:path";
import { resolveGatewayStateDir } from "./paths.js";
import type { GatewayServiceEnv } from "./service-types.js";

// Kept free of the rest of the schtasks module so lightweight callers (the update restart
// helper) can resolve the task script without loading port inspection.
export function resolveTaskScriptPath(env: GatewayServiceEnv): string {
  const override = env.KAIJIBOT_TASK_SCRIPT?.trim();
  if (override) {
    return override;
  }
  const scriptName = env.KAIJIBOT_TASK_SCRIPT_NAME?.trim() || "gateway.cmd";
  const stateDir = resolveGatewayStateDir(env);
  return path.join(stateDir, scriptName);
}
