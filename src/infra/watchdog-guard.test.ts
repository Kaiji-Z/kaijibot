import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GATEWAY_SUPERVISOR_RESTART_HANDOFF_FILENAME,
  writeGatewayRestartHandoffSync,
} from "./restart-handoff.js";
import {
  clearGatewayStoppedMarker,
  holdWatchdogForRestart,
  markGatewayStoppedByUser,
  readWatchdogHoldSync,
  releaseWatchdogRestartHold,
  resolveWatchdogHandoffPath,
  resolveWatchdogRestartMarkerPath,
  resolveWatchdogStoppedMarkerPath,
  WATCHDOG_HANDOFF_FILENAME,
  WATCHDOG_HANDOFF_HOLD_TTL_MS,
  WATCHDOG_RESTART_HOLD_TTL_MS,
} from "./watchdog-guard.js";

const realPlatform = process.platform;
let stateDir: string;
let env: Record<string, string>;

function backdate(markerPath: string, ageMs: number): void {
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(markerPath, when, when);
}

beforeEach(async () => {
  stateDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "kaijibot-watchdog-guard-"));
  env = { KAIJIBOT_STATE_DIR: stateDir };
  Object.defineProperty(process, "platform", { value: "win32", configurable: true });
});

afterEach(async () => {
  Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
  await fs.promises.rm(stateDir, { recursive: true, force: true });
});

describe("watchdog guard", () => {
  it("holds nothing in a state dir without markers", () => {
    expect(readWatchdogHoldSync(env)).toBeNull();
  });

  it("holds the watchdog for a restart until it is released", async () => {
    await holdWatchdogForRestart(env);

    const hold = readWatchdogHoldSync(env);
    expect(hold).toMatchObject({ reason: "restart", by: "marker" });
    const ageMs = hold?.reason === "restart" ? hold.ageMs : Number.NaN;
    expect(ageMs).toBeGreaterThanOrEqual(0);
    expect(ageMs).toBeLessThan(WATCHDOG_RESTART_HOLD_TTL_MS);

    await releaseWatchdogRestartHold(env);
    expect(readWatchdogHoldSync(env)).toBeNull();
  });

  it("writes the marker into the state dir the watchdog script reads", async () => {
    await holdWatchdogForRestart(env);
    await markGatewayStoppedByUser(env);

    expect(path.dirname(resolveWatchdogRestartMarkerPath(env))).toBe(stateDir);
    expect(fs.readdirSync(stateDir).toSorted()).toEqual(
      [
        path.basename(resolveWatchdogRestartMarkerPath(env)),
        path.basename(resolveWatchdogStoppedMarkerPath(env)),
      ].toSorted(),
    );
  });

  it("stops holding once the restart marker is older than the restart could take", async () => {
    await holdWatchdogForRestart(env);
    const markerPath = resolveWatchdogRestartMarkerPath(env);

    backdate(markerPath, WATCHDOG_RESTART_HOLD_TTL_MS - 5_000);
    expect(readWatchdogHoldSync(env)?.reason).toBe("restart");

    // A restart whose command died before its script ran must not keep the watchdog off.
    backdate(markerPath, WATCHDOG_RESTART_HOLD_TTL_MS + 1_000);
    expect(readWatchdogHoldSync(env)).toBeNull();
  });

  it("holds the watchdog after a stop until a gateway starts again", async () => {
    await markGatewayStoppedByUser(env);
    expect(readWatchdogHoldSync(env)).toEqual({ reason: "stopped" });

    await clearGatewayStoppedMarker(env);
    expect(readWatchdogHoldSync(env)).toBeNull();
  });

  it("a stop outranks a restart marker that is still fresh", async () => {
    await holdWatchdogForRestart(env);
    await markGatewayStoppedByUser(env);
    expect(readWatchdogHoldSync(env)).toEqual({ reason: "stopped" });
  });

  it("says why in the marker, for whoever looks at the state dir", async () => {
    await holdWatchdogForRestart(env);
    await markGatewayStoppedByUser(env);

    expect(fs.readFileSync(resolveWatchdogRestartMarkerPath(env), "utf8")).toMatch(
      /^restart pid=\d+ at=\d{4}-\d{2}-\d{2}T/,
    );
    expect(fs.readFileSync(resolveWatchdogStoppedMarkerPath(env), "utf8")).toMatch(
      /^stopped pid=\d+ at=\d{4}-\d{2}-\d{2}T/,
    );
  });

  // An update command from before the markers writes the handoff and nothing else.
  it("goes by the restart handoff, which every restart writes where the watchdog looks", () => {
    expect(writeGatewayRestartHandoffSync({ env, restartKind: "full-process" })).not.toBeNull();
    expect(path.basename(resolveWatchdogHandoffPath(env))).toBe(
      GATEWAY_SUPERVISOR_RESTART_HANDOFF_FILENAME,
    );

    expect(readWatchdogHoldSync(env)).toMatchObject({ reason: "restart", by: "handoff" });
  });

  it("goes by the handoff for longer than by the marker, nothing refreshing it", async () => {
    await holdWatchdogForRestart(env);
    writeGatewayRestartHandoffSync({ env, restartKind: "full-process" });
    const handoffPath = resolveWatchdogHandoffPath(env);
    backdate(resolveWatchdogRestartMarkerPath(env), WATCHDOG_RESTART_HOLD_TTL_MS + 1_000);

    backdate(handoffPath, WATCHDOG_RESTART_HOLD_TTL_MS + 30_000);
    expect(readWatchdogHoldSync(env)).toMatchObject({ reason: "restart", by: "handoff" });

    // A restart that is not coming must not keep the watchdog off either.
    backdate(handoffPath, WATCHDOG_HANDOFF_HOLD_TTL_MS + 1_000);
    expect(readWatchdogHoldSync(env)).toBeNull();
  });

  it("names the marker first when both are fresh", async () => {
    await holdWatchdogForRestart(env);
    writeGatewayRestartHandoffSync({ env, restartKind: "full-process" });

    expect(readWatchdogHoldSync(env)).toMatchObject({ reason: "restart", by: "marker" });
  });

  it("writes no marker off Windows", async () => {
    Object.defineProperty(process, "platform", { value: "linux", configurable: true });

    await holdWatchdogForRestart(env);
    await markGatewayStoppedByUser(env);

    expect(fs.readdirSync(stateDir)).toEqual([]);
  });

  it("throws nothing when no state dir can be resolved", async () => {
    const noHome: Record<string, string> = {};

    await expect(holdWatchdogForRestart(noHome)).resolves.toBeUndefined();
    await expect(markGatewayStoppedByUser(noHome)).resolves.toBeUndefined();
    await expect(releaseWatchdogRestartHold(noHome)).resolves.toBeUndefined();
    await expect(clearGatewayStoppedMarker(noHome)).resolves.toBeUndefined();
    expect(readWatchdogHoldSync(noHome)).toBeNull();
  });
});

// watchdog-guard.ts spells the name out to keep restart-handoff.ts, and the logging it loads,
// out of the daemon.
it("the watchdog names the handoff file as restart-handoff.ts does", () => {
  expect(WATCHDOG_HANDOFF_FILENAME).toBe(GATEWAY_SUPERVISOR_RESTART_HANDOFF_FILENAME);
});
