/**
 * Settles chat runs. Besides the run's final `chat` event it reads the agent
 * lifecycle stream: a run whose last lifecycle event is an error and that
 * neither retries nor reports a final event is ended here as an error, so a
 * failed model call cannot hang a round until the turn timeout.
 */

export type RunEnd =
  | { state: "final"; message: unknown }
  | { state: "error"; errorMessage: string }
  | { state: "timeout" };

export type ChatEnd = RunEnd & { wallMs: number };

type PendingRun<Timer> = {
  startedAt: number;
  settle: (end: ChatEnd) => void;
  turnTimer: Timer;
  retryTimer?: Timer;
  lastError: string;
};

export type TrackerClock<Timer> = {
  setTimer: (callback: () => void, ms: number) => Timer;
  clearTimer: (timer: Timer) => void;
  now: () => number;
};

export const REAL_CLOCK: TrackerClock<ReturnType<typeof setTimeout>> = {
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (timer) => clearTimeout(timer),
  now: () => Date.now(),
};

/** The runner may retry a failed attempt; this is how long the gateway gets to report one. */
export const LIFECYCLE_ERROR_GRACE_MS = 30_000;
/** The gateway sends the final chat event right after the lifecycle end event. */
export const LIFECYCLE_END_GRACE_MS = 5_000;

export type TrackerGrace = { error: number; end: number };

const DEFAULT_GRACE: TrackerGrace = {
  error: LIFECYCLE_ERROR_GRACE_MS,
  end: LIFECYCLE_END_GRACE_MS,
};

export function readStringField(payload: unknown, field: string): string | undefined {
  if (payload === null || typeof payload !== "object") {
    return undefined;
  }
  const value = (payload as Record<string, unknown>)[field];
  return typeof value === "string" ? value : undefined;
}

/** `phase` of an agent lifecycle event: `{ runId, stream: "lifecycle", data: { phase, error? } }`. */
export function readLifecycle(payload: unknown): { phase: string; error?: string } | null {
  if (readStringField(payload, "stream") !== "lifecycle") {
    return null;
  }
  const data = (payload as { data?: unknown }).data;
  const phase = readStringField(data, "phase");
  const error = readStringField(data, "error");
  return phase === undefined ? null : { phase, error };
}

export class RunTracker<Timer = ReturnType<typeof setTimeout>> {
  private readonly runs = new Map<string, PendingRun<Timer>>();

  constructor(
    private readonly clock: TrackerClock<Timer>,
    private readonly grace: TrackerGrace = DEFAULT_GRACE,
  ) {}

  static real(grace: TrackerGrace = DEFAULT_GRACE): RunTracker {
    return new RunTracker(REAL_CLOCK, grace);
  }

  /**
   * Registers a run; the promise settles on its end, whichever signal comes
   * first. `startedAt` is the reading `wallMs` is measured from when the caller
   * already took one.
   */
  open(runId: string, timeoutMs: number, startedAt: number = this.clock.now()): Promise<ChatEnd> {
    return new Promise<ChatEnd>((resolve) => {
      const turnTimer = this.clock.setTimer(() => {
        if (this.runs.has(runId)) {
          this.finish(runId, { state: "timeout" });
        }
      }, timeoutMs + 1000);
      this.runs.set(runId, { startedAt, settle: resolve, turnTimer, lastError: "" });
    });
  }

  has(runId: string): boolean {
    return this.runs.has(runId);
  }

  /** A `chat` event with a terminal state ends the run at once. */
  onChat(runId: string, payload: unknown): boolean {
    const run = this.runs.get(runId);
    if (!run) {
      return false;
    }
    const state = readStringField(payload, "state");
    if (state !== "final" && state !== "error") {
      return false;
    }
    this.finish(
      runId,
      state === "final"
        ? { state: "final", message: (payload as { message?: unknown }).message }
        : {
            state: "error",
            errorMessage: readStringField(payload, "errorMessage") ?? "unknown error",
          },
    );
    return true;
  }

  /**
   * `error` arms a grace timer because the runner may retry; a following
   * `start` disarms it. When nothing follows, the run ends as an error.
   */
  onLifecycle(runId: string, payload: unknown): boolean {
    const run = this.runs.get(runId);
    const lifecycle = readLifecycle(payload);
    if (!run || !lifecycle) {
      return false;
    }
    if (lifecycle.phase === "start") {
      if (run.retryTimer !== undefined) {
        this.clock.clearTimer(run.retryTimer);
        run.retryTimer = undefined;
      }
      return true;
    }
    if (lifecycle.phase === "error") {
      run.lastError = lifecycle.error ?? run.lastError;
      this.arm(runId, run, this.grace.error, () => ({
        state: "error",
        errorMessage: `${run.lastError === "" ? "agent run failed" : run.lastError} (no terminal chat event)`,
      }));
      return true;
    }
    if (lifecycle.phase === "end") {
      this.arm(runId, run, this.grace.end, () => ({ state: "final", message: undefined }));
      return true;
    }
    return false;
  }

  private arm(runId: string, run: PendingRun<Timer>, ms: number, end: () => RunEnd): void {
    if (run.retryTimer !== undefined) {
      this.clock.clearTimer(run.retryTimer);
    }
    run.retryTimer = this.clock.setTimer(() => {
      if (this.runs.has(runId)) {
        this.finish(runId, end());
      }
    }, ms);
  }

  private finish(runId: string, end: RunEnd): void {
    const run = this.runs.get(runId);
    if (!run) {
      return;
    }
    this.runs.delete(runId);
    this.clock.clearTimer(run.turnTimer);
    if (run.retryTimer !== undefined) {
      this.clock.clearTimer(run.retryTimer);
    }
    run.settle({ ...end, wallMs: this.clock.now() - run.startedAt });
  }
}
