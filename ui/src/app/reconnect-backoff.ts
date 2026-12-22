// Reconnect backoff (spec 9.7): 1 s to start with, doubling per attempt, never more than 30 s,
// with ±20 % jitter so that clients of one gateway do not retry in lockstep.

export const RECONNECT_BASE_DELAY_MS = 1_000;
export const RECONNECT_MAX_DELAY_MS = 30_000;
const JITTER_RATIO = 0.2;

/**
 * @param attempt 1 for the first retry, counting up; reset to 0 after a successful hello.
 * @param random  uniform in [0, 1]; injected so that tests get a deterministic sequence.
 */
export function computeReconnectDelayMs(attempt: number, random: number = Math.random()): number {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1;
  const unit = Number.isFinite(random) ? Math.min(1, Math.max(0, random)) : 0.5;
  const exponential = RECONNECT_BASE_DELAY_MS * 2 ** (safeAttempt - 1);
  const jittered = exponential * (1 - JITTER_RATIO + 2 * JITTER_RATIO * unit);
  return Math.round(Math.min(jittered, RECONNECT_MAX_DELAY_MS));
}
