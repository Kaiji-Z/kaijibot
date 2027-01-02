import type { StepTranslator } from "./run-steps.ts";
import { stepTextForStep } from "./step-text.ts";
import type { AttentionItem, Bot, BotStatus, RunView, SessionRow } from "./types.ts";

// §4.4: the bot state machine, derived on the client from the bot's session rows, its folded
// runs and the open "needs you" items. Priority: waiting > working > error > idle; within one
// state the default bot leads, then the most recently updated.

/** The attention items that wait for the user's own decision (the 需要你 of the inbox). */
export const WAITING_KINDS: ReadonlySet<AttentionItem["kind"]> = new Set([
  "approval.exec",
  "approval.plugin",
  "question",
]);

export type BotActivity = {
  bot: Bot;
  /** Every session row of this bot (main session, subagents, room sessions). */
  rows: SessionRow[];
  runs: RunView[];
  /** The OPEN attention items that belong to this bot. */
  attention: AttentionItem[];
};

const STREAM_STEP_KEYS: Record<string, string> = {
  thinking: "step.thinking",
  assistant: "step.reply",
  compaction: "step.compaction",
  command_output: "step.commandOutput",
  plan: "step.plan",
};

function runUpdatedAt(run: RunView): number {
  let latest = run.startedAt ?? 0;
  for (const step of run.steps) {
    latest = Math.max(latest, step.endedAt ?? step.startedAt);
  }
  return latest || (run.endedAt ?? 0);
}

function stepLineOf(run: RunView): BotStatus["stepText"] {
  const streamKey = run.currentStream ? STREAM_STEP_KEYS[run.currentStream] : undefined;
  if (streamKey) {
    return { type: "i18n", key: streamKey };
  }
  const last = run.steps[run.steps.length - 1];
  if (last) {
    return stepTextForStep(last);
  }
  return { type: "i18n", key: "step.generic" };
}

/**
 * A session row that says `running` although its run is over. The gateway leaves a row that way
 * after a stop: `chat.abort` answers `aborted: true`, the transcript gets an `aborted` row, but
 * no lifecycle end follows and the session store stays `running` (recorded 2026-12-22 —
 * `sessions.list` still said running four minutes later; the gateway log read `failover
 * decision … surface_error reason=timeout`). A row is not believed when the newest run the page
 * saw on it has ended, and nothing newer is in flight.
 */
/**
 * How long a `running` row is believed without a run in flight: twice what a cron turn may
 * take (the gateway cuts one off at an hour — `AGENT_TURN_SAFETY_TIMEOUT_MS` in
 * `src/cron/service/timeout-policy.ts`). Past it no run of this gateway can still be live, so
 * the row is a leftover. Recorded 2027-01-02 (production, three days): a cron job's row said
 * `running` from one morning's run through two gateway restarts — the job's end never reached
 * the gateway's writer and the page never saw a run on that session to contradict it — and the
 * bot card read 「在干活 · 已 3 天」. The gateway now closes leftovers at boot and the cron job
 * settles its own row; this is the last line for a row neither reaches.
 */
export const STALE_RUNNING_ROW_MS = 2 * 60 * 60_000;

/**
 * Whether a session row's `running` is to be believed at `now`, by the row alone: it says so,
 * and its run started within the bound. Judged by the start, not the update — a job that runs
 * daily touches its row every day while the start it left behind grows old.
 */
export function runningRowBelieved(row: SessionRow | undefined, now: number): boolean {
  if (row?.status !== "running") {
    return false;
  }
  const since = row.startedAt ?? row.updatedAt;
  return typeof since !== "number" || now - since <= STALE_RUNNING_ROW_MS;
}

function staleRunning(row: SessionRow, runs: readonly RunView[], now: number): boolean {
  if (!runningRowBelieved(row, now)) {
    return true;
  }
  const mine = runs.filter((run) => run.sessionKey === row.key);
  if (mine.some((run) => run.state === "running")) {
    return false;
  }
  const newest = mine
    .toSorted((a, b) => (a.endedAt ?? a.startedAt ?? 0) - (b.endedAt ?? b.startedAt ?? 0))
    .at(-1);
  return newest?.endedAt !== undefined && newest.endedAt >= (row.startedAt ?? 0);
}

/** Whether a session is in fact busy: a run in flight, or a row that says so and is believed.
 * `runs` are the runs of that session; `now` the clock the row's age is read against. */
export function sessionBusy(
  row: SessionRow | undefined,
  runs: readonly RunView[],
  now: number,
): boolean {
  if (runs.some((run) => run.state === "running")) {
    return true;
  }
  if (!row || row.status !== "running") {
    return false;
  }
  return !staleRunning(row, runs, now);
}

/**
 * The state of ONE conversation of a bot: the bot state machine run over that session's own row,
 * runs and open items. A page shows one conversation; reading the bot-wide state for it meant
 * that, with the bot's own conversation busy, a side conversation's composer went into steer
 * mode and sent `sessions.steer` into an idle session (review 2026-12-23).
 */
export function deriveSessionStatus(
  activity: BotActivity,
  sessionKey: string,
  now: number,
): BotStatus {
  return deriveBotStatus(
    {
      ...activity,
      rows: activity.rows.filter((row) => row.key === sessionKey),
      runs: activity.runs.filter((run) => run.sessionKey === sessionKey),
      // An item that names no conversation is the bot's as a whole and any conversation of it
      // may show it; one that names a conversation belongs to that one alone.
      attention: activity.attention.filter(
        (item) => !item.sessionKey || item.sessionKey === sessionKey,
      ),
    },
    now,
  );
}

export function deriveBotStatus(activity: BotActivity, now: number): BotStatus {
  const { rows, runs, attention } = activity;

  // 1. waiting — an open item that needs this user's decision on one of this bot's threads.
  const waiting = attention.find(
    (entry) => entry.status === "open" && WAITING_KINDS.has(entry.kind),
  );
  if (waiting) {
    return {
      state: "waiting",
      stepText: null,
      since: waiting.createdAt,
      updatedAt: waiting.updatedAt,
      runId: waiting.runId,
      sessionKey: waiting.sessionKey,
    };
  }

  // 2. working — a run in flight (events) or a row the gateway marks running (mid-join).
  const runningRun = runs
    .filter((run) => run.state === "running")
    .toSorted((a, b) => runUpdatedAt(a) - runUpdatedAt(b))
    .at(-1);
  const runningRow = rows.find(
    (entry) => entry.status === "running" && !staleRunning(entry, runs, now),
  );
  if (runningRun || runningRow) {
    const run = runningRun;
    const since = run?.startedAt ?? runningRow?.startedAt ?? runningRow?.updatedAt ?? now;
    return {
      state: "working",
      stepText: run ? stepLineOf(run) : { type: "i18n", key: "step.generic" },
      since,
      updatedAt: run ? runUpdatedAt(run) || since : (runningRow?.updatedAt ?? now),
      runId: run?.runId,
      sessionKey: run?.sessionKey ?? runningRow?.key,
    };
  }

  // 3. error — the newest run failed and nothing newer has started since.
  const failed = runs
    .filter((run) => run.state === "failed")
    .toSorted((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
    .at(-1);
  if (failed) {
    const endedAt = failed.endedAt ?? 0;
    const restarted = runs.some((run) => run !== failed && (run.startedAt ?? 0) > endedAt);
    if (!restarted) {
      return {
        state: "error",
        stepText: null,
        since: endedAt || failed.startedAt || now,
        updatedAt: endedAt || failed.startedAt || now,
        runId: failed.runId,
        sessionKey: failed.sessionKey,
        errorText: failed.errorText,
      };
    }
  }

  // 4. idle — the last known activity is the row's last message.
  const latestRow = rows.toSorted((a, b) => a.updatedAt - b.updatedAt).at(-1);
  return {
    state: "idle",
    stepText: null,
    since: latestRow?.updatedAt ?? now,
    updatedAt: latestRow?.updatedAt ?? now,
    lastPreview: latestRow?.lastMessagePreview,
    lastAt: latestRow?.updatedAt,
  };
}

const STATE_ORDER: BotStatus["state"][] = ["waiting", "working", "error", "idle"];

export function sortBots<T extends { bot: Bot; status: BotStatus }>(entries: T[]): T[] {
  return entries.toSorted((a, b) => {
    const byState = STATE_ORDER.indexOf(a.status.state) - STATE_ORDER.indexOf(b.status.state);
    if (byState !== 0) {
      return byState;
    }
    const byDefault = Number(b.bot.isDefault ?? false) - Number(a.bot.isDefault ?? false);
    if (byDefault !== 0) {
      return byDefault;
    }
    return b.status.updatedAt - a.status.updatedAt;
  });
}

/** 「已 2 分 10 秒」-style duration, in the translator's locale templates; from a day on,
 *  「1 天 2 小时」 (N2: a wait of thirty hours used to read as thirty hours). */
export function formatDuration(ms: number, t: StepTranslator): string {
  const totalSeconds = Math.max(1, Math.round(ms / 1000));
  if (totalSeconds < 60) {
    return t("duration.s", { n: String(totalSeconds) });
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    const seconds = totalSeconds % 60;
    const minutes = t("duration.m", { n: String(totalMinutes) });
    return seconds > 0 ? `${minutes} ${t("duration.s", { n: String(seconds) })}` : minutes;
  }
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 24) {
    const hours = t("duration.h", { n: String(totalHours) });
    const minutes = totalMinutes % 60;
    return minutes > 0 ? `${hours} ${t("duration.m", { n: String(minutes) })}` : hours;
  }
  const days = t("duration.d", { n: String(Math.floor(totalHours / 24)) });
  const hours = totalHours % 24;
  return hours > 0 ? `${days} ${t("duration.h", { n: String(hours) })}` : days;
}

/** 「已等 2 分」 for a card that has waited `ms`: whole minutes, hours, days — no seconds. The
 *  card re-reads the clock once a minute (N2), so a leftover second count would stand still
 *  between ticks; a number that moves by one every minute is the honest one. Under a minute
 *  still reads in seconds, as a run's length does. */
export function formatWaited(ms: number, t: StepTranslator): string {
  const elapsed = Math.max(0, ms);
  if (elapsed < 60_000) {
    return formatDuration(elapsed, t);
  }
  return formatDuration(elapsed - (elapsed % 60_000), t);
}

/** 「3 小时前」-style relative time for the idle card's footer. */
export function formatRelative(past: number, now: number, t: StepTranslator): string {
  const elapsed = Math.max(0, now - past);
  return t("bot.lastActive", { duration: formatDuration(elapsed, t) });
}
