import type { GatewayServiceEnv } from "../daemon/service-types.js";
import { resolveCliArgvInvocation } from "./argv-invocation.js";
import { resolveCliContainerTarget } from "./container-target.js";

const INSTALL_COMMAND_PATH = "gateway install";
// These select the install the command is about; the environment they stand for is applied
// when the CLI starts, which is what the script would have to be rendered from.
const INSTALL_SELECTING_FLAGS = ["--profile", "--dev", "--container"];

export function isGatewayInstallInvocation(argv: string[]): boolean {
  for (const arg of argv.slice(2)) {
    if (arg === "--") {
      break;
    }
    if (INSTALL_SELECTING_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`))) {
      return false;
    }
  }
  try {
    // It runs inside the container, whose watchdog is not this one.
    if (resolveCliContainerTarget(argv)) {
      return false;
    }
  } catch {
    // The CLI reports the malformed invocation.
    return false;
  }
  const invocation = resolveCliArgvInvocation(argv);
  return invocation.commandPath.join(" ") === INSTALL_COMMAND_PATH && !invocation.hasHelpOrVersion;
}

/**
 * `gateway install` rewrites the watchdog script last, after the task is registered. The
 * service refresh `kaijibot update` runs is killed after three minutes, and on a slow machine a
 * freshly installed CLI takes longer than that to start (measured 2026-12-07: its first line
 * came after 115 s once, and nothing came in 180 s another time). The watchdog script of the
 * previous version then stays through the restart that follows, and it is what starts a second
 * gateway in the gap of that restart. So the script goes first, before the CLI loads anything
 * else. Nothing is printed: the install reports the script as it always does.
 */
export async function syncWatchdogScriptBeforeCliBoot(
  argv: string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (platform !== "win32" || !isGatewayInstallInvocation(argv)) {
    return false;
  }
  try {
    const { syncWatchdogScripts } = await import("../daemon/schtasks.js");
    await syncWatchdogScripts(env as GatewayServiceEnv);
  } catch {
    // The install writes the script again; all that is lost is the head start.
  }
  return true;
}
