import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { resolveStateDir } from "../config/paths.js";
import { resolveGatewayStateDir } from "../daemon/paths.js";

/**
 * The Windows watchdog is a Scheduled Task that runs every minute and starts the gateway task
 * whenever no gateway process exists. It cannot tell a crashed gateway from one that is being
 * restarted, or one that was stopped on purpose, so both leave a marker in the state dir, and
 * the watchdog script checks for one before it looks at the processes.
 *
 * Measured 2026-12-06 (zh-CN Windows 11): a restart left 16 s between the gateway's exit and
 * the restart script's /Run. A watchdog tick in that window started a second instance; the
 * restart script's /End did not reach its node process, and that process took the port from the
 * instance the scheduler had started.
 */

// A restart marker older than this was left behind by a restart that never got as far as /Run
// (the update command died, the script never ran): the watchdog goes back to work. It is far
// above the 16 s a restart takes, and it costs at most a minute if the marker is not removed.
export const WATCHDOG_RESTART_HOLD_TTL_MS = 60_000;

export const WATCHDOG_RESTART_MARKER_FILENAME = "gateway-watchdog-hold-restart";
export const WATCHDOG_STOPPED_MARKER_FILENAME = "gateway-watchdog-hold-stopped";

// Every restart, on every version, writes the restart handoff before the gateway is asked to
// exit, and the next gateway reads it at boot. A `kaijibot update` that predates the markers
// leaves nothing else behind, and it is the one that puts the new watchdog script in place
// before it stops the gateway: so the script goes by the handoff's age as well.
// The name is that of GATEWAY_SUPERVISOR_RESTART_HANDOFF_FILENAME, spelled out here because
// restart-handoff.ts loads the logging with it, which the daemon has no use for.
export const WATCHDOG_HANDOFF_FILENAME = "gateway-supervisor-restart-handoff.json";

// Nothing refreshes the handoff, so its window is a whole restart: the gateway may take 45 s to
// drain, and the restart script of an older version needs its time after that.
export const WATCHDOG_HANDOFF_HOLD_TTL_MS = 120_000;

type WatchdogEnv = Record<string, string | undefined>;

export type WatchdogHold =
  | { reason: "stopped" }
  | { reason: "restart"; ageMs: number; by: "marker" | "handoff" };

export function resolveWatchdogRestartMarkerPath(env: WatchdogEnv): string {
  return path.join(resolveGatewayStateDir(env), WATCHDOG_RESTART_MARKER_FILENAME);
}

export function resolveWatchdogStoppedMarkerPath(env: WatchdogEnv): string {
  return path.join(resolveGatewayStateDir(env), WATCHDOG_STOPPED_MARKER_FILENAME);
}

/**
 * Where restart-handoff.ts writes the handoff: the state dir of the config, which is only
 * usually the one the markers are in.
 */
export function resolveWatchdogHandoffPath(env: WatchdogEnv): string {
  return path.join(resolveStateDir(env), WATCHDOG_HANDOFF_FILENAME);
}

/** What the watchdog script goes by (buildWatchdogCmdScript), for status output and tests. */
export function readWatchdogHoldSync(
  env: WatchdogEnv,
  now: number = Date.now(),
): WatchdogHold | null {
  try {
    if (fileExistsSync(resolveWatchdogStoppedMarkerPath(env))) {
      return { reason: "stopped" };
    }
    const markerAgeMs = fileAgeMsSync(resolveWatchdogRestartMarkerPath(env), now);
    if (markerAgeMs != null && markerAgeMs < WATCHDOG_RESTART_HOLD_TTL_MS) {
      return { reason: "restart", ageMs: markerAgeMs, by: "marker" };
    }
    const handoffAgeMs = fileAgeMsSync(resolveWatchdogHandoffPath(env), now);
    if (handoffAgeMs != null && handoffAgeMs < WATCHDOG_HANDOFF_HOLD_TTL_MS) {
      return { reason: "restart", ageMs: handoffAgeMs, by: "handoff" };
    }
    return null;
  } catch {
    // No state dir can be resolved: nothing holds the watchdog.
    return null;
  }
}

function fileExistsSync(filePath: string): boolean {
  try {
    fs.statSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function fileAgeMsSync(filePath: string, now: number): number | null {
  try {
    return Math.max(0, now - fs.statSync(filePath).mtimeMs);
  } catch {
    return null;
  }
}

async function writeMarker(markerPath: string, note: string): Promise<void> {
  await fsp.mkdir(path.dirname(markerPath), { recursive: true });
  await fsp.writeFile(markerPath, `${note}\n`, { mode: 0o600 });
}

// Only a Windows process ever writes one: the markers mean nothing to any other supervisor.
function watchdogMarkersApply(): boolean {
  return process.platform === "win32";
}

/**
 * Asks the watchdog to stand back while the gateway is stopped for a restart. Write it before
 * the stop: from the gateway's exit to the start of its successor the watchdog would otherwise
 * read the gap as a crash. Best-effort, like the restart handoff: a restart must not fail
 * because the marker could not be written.
 */
export async function holdWatchdogForRestart(env: WatchdogEnv): Promise<void> {
  if (!watchdogMarkersApply()) {
    return;
  }
  try {
    await writeMarker(
      resolveWatchdogRestartMarkerPath(env),
      `restart pid=${process.pid} at=${new Date().toISOString()}`,
    );
  } catch {
    // Without the marker the watchdog still goes by the restart handoff.
  }
}

/** Ends the hold of holdWatchdogForRestart, once the gateway task runs again or gave up. */
export async function releaseWatchdogRestartHold(env: WatchdogEnv): Promise<void> {
  try {
    await fsp.rm(resolveWatchdogRestartMarkerPath(env), { force: true });
  } catch {
    // Nothing to release.
  }
}

/**
 * `gateway stop`: the gateway is to stay down, so the watchdog must not bring it back. The
 * marker stays until a gateway starts again (any gateway: its boot clears the marker).
 */
export async function markGatewayStoppedByUser(env: WatchdogEnv): Promise<void> {
  if (!watchdogMarkersApply()) {
    return;
  }
  try {
    await writeMarker(
      resolveWatchdogStoppedMarkerPath(env),
      `stopped pid=${process.pid} at=${new Date().toISOString()}`,
    );
  } catch {
    // Without the marker the watchdog brings the gateway back within a minute.
  }
}

export async function clearGatewayStoppedMarker(env: WatchdogEnv): Promise<void> {
  try {
    await fsp.rm(resolveWatchdogStoppedMarkerPath(env), { force: true });
  } catch {
    // Nothing to clear.
  }
}
