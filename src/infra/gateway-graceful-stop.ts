// Seam between the gateway request handlers and the run loop. A handler runs in the gateway
// process, but only the run loop owns drain → close → exit. `process.emit("SIGTERM")` is
// deliberately not used for this: that path closes without draining, which loses the in-flight
// turns a Windows hard kill (the thing this replaces) would have lost anyway.

type GracefulStopHandler = (reason: string) => void;

type PendingGracefulStop = {
  timer: ReturnType<typeof setTimeout>;
  reason: string;
};

// Enough for the response frame to be written before the listener starts closing.
const DEFAULT_DELAY_MS = 250;
const MAX_DELAY_MS = 60_000;
const MAX_REASON_LENGTH = 200;

let gracefulStopHandler: GracefulStopHandler | null = null;
let pendingStop: PendingGracefulStop | null = null;

/**
 * The run loop registers its drain-and-exit path when it starts and clears it before every
 * exit. A stop asked for in one lifecycle never fires into the next one.
 */
export function registerGatewayGracefulStopHandler(handler: GracefulStopHandler | null): void {
  if (pendingStop) {
    clearTimeout(pendingStop.timer);
    pendingStop = null;
  }
  gracefulStopHandler = handler;
}

export type ScheduledGracefulStop =
  | { ok: true; pid: number; delayMs: number; reason: string; coalesced: boolean }
  | { ok: false; reason: "unsupported" };

/** Ask the run loop to drain active work, close the listener and exit 0. */
export function scheduleGatewayGracefulStop(opts?: {
  delayMs?: number;
  reason?: string;
}): ScheduledGracefulStop {
  if (!gracefulStopHandler) {
    return { ok: false, reason: "unsupported" };
  }
  const delayMsRaw =
    typeof opts?.delayMs === "number" && Number.isFinite(opts.delayMs)
      ? Math.floor(opts.delayMs)
      : DEFAULT_DELAY_MS;
  const delayMs = Math.min(Math.max(delayMsRaw, 0), MAX_DELAY_MS);
  const trimmedReason = typeof opts?.reason === "string" ? opts.reason.trim() : "";
  const reason = trimmedReason ? trimmedReason.slice(0, MAX_REASON_LENGTH) : "gateway.stop";
  const pid = process.pid;
  if (pendingStop) {
    return { ok: true, pid, delayMs: 0, reason: pendingStop.reason, coalesced: true };
  }
  const timer = setTimeout(() => {
    const current = pendingStop;
    pendingStop = null;
    if (current) {
      gracefulStopHandler?.(current.reason);
    }
  }, delayMs);
  pendingStop = { timer, reason };
  return { ok: true, pid, delayMs, reason, coalesced: false };
}

export function hasPendingGatewayGracefulStop(): boolean {
  return pendingStop !== null;
}
