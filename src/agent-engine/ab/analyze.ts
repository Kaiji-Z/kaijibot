/**
 * Statistics for the A/B: completion (P2) and latency (P5) per engine, the
 * ratios against pi, and the tables that go into the parity baseline.
 *
 * Latency population: every turn that reached a final reply, whether or not the
 * deliverables passed, for both the wall-clock and the gateway's run duration.
 * Turns that errored or timed out are counted as failures for P2 and reported
 * separately; they have no meaningful latency and are left out of P5.
 */

import { ENGINES, type Engine } from "./engines.js";
import { MIN_TOOL_CALLS } from "./tasks/index.js";

export type RoundRow = {
  runId: string;
  round: number;
  taskId: string;
  engine: Engine;
  /** 1 when the engine ran first in the round, 2 otherwise. */
  position: number;
  attempt: number;
  sessionKey: string;
  /** Driver wall-clock from the chat.send request to the final chat event. */
  wallMs: number | null;
  /** `durationMs` of the gateway's `embedded run done` log line. */
  runMs: number | null;
  toolCalls: number;
  toolErrors: number;
  checksOk: boolean;
  reasons: string[];
  success: boolean;
  /** Error text of a failed run (rate limit, timeout, gateway error), else null. */
  error: string | null;
  load1: number;
  quiet: boolean;
  finalText: string;
  /** Compact trace of the turn's chat and lifecycle events; only turns without a final reply carry one. */
  trace?: readonly string[];
  /** Model requests of the turn: the assistant messages of its transcript. */
  requests?: number;
  /** The model's answer time over the requests, read from the transcript's timestamps. */
  responseMs?: number;
  /** Running the tools' time over the requests. */
  toolMs?: number;
  /** Requests of the turn that followed a tool result. */
  steps?: number;
  /** The loop's time between those tool results and their next requests. */
  stepGapMs?: number;
  /** From the user's message to the last entry of the transcript. */
  spanMs?: number | null;
  /**
   * Readings of one clock (epoch ms) that place the turn on a timeline: the
   * driver's request, the gateway's `embedded run` log lines, and the
   * transcript's first user message, first request and last entry.
   */
  timeline?: TurnTimeline;
};

export type TurnTimeline = {
  sentAt: number;
  runStartAt: number | null;
  runDoneAt: number | null;
  userAt: number | null;
  firstRequestAt: number | null;
  lastEntryAt: number | null;
};

/** The parts of a turn's wall-clock that are not a model response. */
export type TurnSegments = {
  /** The driver's `chat.send` to the gateway's first `embedded run start` line. */
  beforeRun: LatencyStats | null;
  /** That line to the first model request: context, tools and settings. */
  startToFirstRequest: LatencyStats | null;
  /** The transcript's last entry to the final chat event. */
  afterLastEntry: LatencyStats | null;
};

/** The model API's rate-limit code plus the usual spellings; such a turn is retried after a wait. */
export function isRateLimitText(text: string): boolean {
  return /\b1302\b|\b429\b|rate.?limit|too many requests|限流/i.test(text);
}

export type LatencyStats = {
  n: number;
  median: number;
  p90: number;
  min: number;
  max: number;
};

/** Nearest-rank quantile on a sorted copy: the ceil(q × n)-th smallest value. */
export function quantile(values: readonly number[], q: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].toSorted((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(q * sorted.length)));
  return sorted[rank - 1] ?? null;
}

export function latencyStats(values: readonly number[]): LatencyStats | null {
  const sorted = values.toSorted((a, b) => a - b);
  const median = quantile(sorted, 0.5);
  const p90 = quantile(sorted, 0.9);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  if (median === null || p90 === null || min === undefined || max === undefined) {
    return null;
  }
  return { n: values.length, median, p90, min, max };
}

export const P5_RATIO_LIMIT = 1.1;

export type EngineSummary = {
  engine: Engine;
  rounds: number;
  successes: number;
  completionRate: number;
  errored: number;
  roundsUnderMinCalls: number;
  toolCallsTotal: number;
  wall: LatencyStats | null;
  /** Wall-clock of the rounds that succeeded only. */
  wallSuccess: LatencyStats | null;
  run: LatencyStats | null;
  /** Per turn the mean response time of its requests; median / p90 over the turns. */
  responsePerRequest: LatencyStats | null;
  /** Tool execution time per turn; median / p90 over the turns. */
  toolTime: LatencyStats | null;
  /** Per turn the mean time from a tool result to the next request — the loop's own time; median / p90 over the turns. */
  stepGap: LatencyStats | null;
  /** Wall-clock that is not a model response (wall-clock minus response time): tools, the loop, the gateway. */
  outsideResponse: LatencyStats | null;
  /** The parts of that time the timeline readings can place. */
  timeline: TurnSegments;
  loadMax: number;
};

export type Summary = {
  engines: Record<Engine, EngineSummary>;
  p2: { piRate: number; nativeRate: number; pass: boolean };
  p5: {
    limit: number;
    wallMedianRatio: number | null;
    wallP90Ratio: number | null;
    runMedianRatio: number | null;
    runP90Ratio: number | null;
    pass: boolean;
  };
  /** Rounds both engines finished: how often native's wall-clock was the lower one, and the median of the per-round ratios. */
  paired: { rounds: number; nativeFaster: number; wallRatioMedian: number | null };
};

function ratio(native: number | null, pi: number | null): number | null {
  if (native === null || pi === null || pi === 0) {
    return null;
  }
  return native / pi;
}

function within(value: number | null): boolean {
  return value !== null && value <= P5_RATIO_LIMIT;
}

type TimedRow = RoundRow & { wallMs: number };
type ResponseRow = TimedRow & { requests: number; responseMs: number };

function hasResponseTimes(row: TimedRow): row is ResponseRow {
  return (
    typeof row.requests === "number" &&
    row.requests > 0 &&
    typeof row.responseMs === "number" &&
    Number.isFinite(row.responseMs)
  );
}

export function summarize(rows: readonly RoundRow[]): Summary {
  const engines = {} as Record<Engine, EngineSummary>;
  for (const engine of ENGINES) {
    const own = rows.filter((row) => row.engine === engine);
    // A final reply is a turn without an error; only those have a latency.
    const finalRows = own.filter(
      (row): row is TimedRow => row.error === null && row.wallMs !== null,
    );
    const successRows = finalRows.filter((row) => row.success);
    const runValues = finalRows.flatMap((row) => (row.runMs === null ? [] : [row.runMs]));
    const responseRows = finalRows.filter(hasResponseTimes);
    engines[engine] = {
      engine,
      rounds: own.length,
      successes: own.filter((row) => row.success).length,
      completionRate: own.length === 0 ? 0 : own.filter((row) => row.success).length / own.length,
      errored: own.filter((row) => row.error !== null).length,
      roundsUnderMinCalls: own.filter((row) => row.toolCalls < MIN_TOOL_CALLS).length,
      toolCallsTotal: own.reduce((total, row) => total + row.toolCalls, 0),
      wall: latencyStats(finalRows.map((row) => row.wallMs)),
      wallSuccess: latencyStats(successRows.map((row) => row.wallMs)),
      run: latencyStats(runValues),
      responsePerRequest: latencyStats(responseRows.map((row) => row.responseMs / row.requests)),
      outsideResponse: latencyStats(
        responseRows.map((row) => Math.max(0, row.wallMs - row.responseMs)),
      ),
      toolTime: latencyStats(
        responseRows.flatMap((row) => (typeof row.toolMs === "number" ? [row.toolMs] : [])),
      ),
      stepGap: latencyStats(
        responseRows.flatMap((row) =>
          typeof row.stepGapMs === "number" && typeof row.steps === "number" && row.steps > 0
            ? [row.stepGapMs / row.steps]
            : [],
        ),
      ),
      timeline: turnSegments(finalRows),
      loadMax: own.reduce((max, row) => Math.max(max, row.load1), 0),
    };
  }
  const pi = engines.pi;
  const native = engines.native;
  const wallMedianRatio = ratio(native.wall?.median ?? null, pi.wall?.median ?? null);
  const wallP90Ratio = ratio(native.wall?.p90 ?? null, pi.wall?.p90 ?? null);
  const runMedianRatio = ratio(native.run?.median ?? null, pi.run?.median ?? null);
  const runP90Ratio = ratio(native.run?.p90 ?? null, pi.run?.p90 ?? null);
  return {
    engines,
    p2: {
      piRate: pi.completionRate,
      nativeRate: native.completionRate,
      pass: native.completionRate >= pi.completionRate,
    },
    p5: {
      limit: P5_RATIO_LIMIT,
      wallMedianRatio,
      wallP90Ratio,
      runMedianRatio,
      runP90Ratio,
      pass:
        within(wallMedianRatio) &&
        within(wallP90Ratio) &&
        within(runMedianRatio) &&
        within(runP90Ratio),
    },
    paired: pairedRounds(rows),
  };
}

/** The same round on both engines: one ratio per round both finished, so task difficulty cancels out. */
function turnSegments(rows: readonly TimedRow[]): TurnSegments {
  const beforeRun: number[] = [];
  const startToFirstRequest: number[] = [];
  const afterLastEntry: number[] = [];
  for (const row of rows) {
    const line = row.timeline;
    if (line === undefined) {
      continue;
    }
    const finalAt = line.sentAt + row.wallMs;
    if (line.runStartAt !== null) {
      beforeRun.push(Math.max(0, line.runStartAt - line.sentAt));
      if (line.firstRequestAt !== null) {
        startToFirstRequest.push(Math.max(0, line.firstRequestAt - line.runStartAt));
      }
    }
    if (line.lastEntryAt !== null) {
      afterLastEntry.push(Math.max(0, finalAt - line.lastEntryAt));
    }
  }
  return {
    beforeRun: latencyStats(beforeRun),
    startToFirstRequest: latencyStats(startToFirstRequest),
    afterLastEntry: latencyStats(afterLastEntry),
  };
}

function pairedRounds(rows: readonly RoundRow[]): Summary["paired"] {
  const ratios: number[] = [];
  let nativeFaster = 0;
  for (const round of [...new Set(rows.map((row) => row.round))].toSorted((a, b) => a - b)) {
    const piRow = rows.find((row) => row.engine === "pi" && row.round === round);
    const nativeRow = rows.find((row) => row.engine === "native" && row.round === round);
    if (
      !piRow ||
      !nativeRow ||
      piRow.error !== null ||
      nativeRow.error !== null ||
      piRow.wallMs === null ||
      nativeRow.wallMs === null ||
      piRow.wallMs <= 0
    ) {
      continue;
    }
    if (nativeRow.wallMs < piRow.wallMs) {
      nativeFaster += 1;
    }
    ratios.push(nativeRow.wallMs / piRow.wallMs);
  }
  return { rounds: ratios.length, nativeFaster, wallRatioMedian: quantile(ratios, 0.5) };
}

function seconds(ms: number): string {
  return (ms / 1000).toFixed(1);
}

function secondsText(ms: number): string {
  return `${seconds(ms)}s`;
}

/** Milliseconds under one second, seconds above; for the short parts of a turn. */
function millis(ms: number): string {
  return ms < 1000 ? `${String(Math.round(ms))}ms` : `${(ms / 1000).toFixed(2)}s`;
}

function percent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function ratioText(value: number | null): string {
  return value === null ? "n/a" : value.toFixed(3);
}

function mark(ok: boolean): string {
  return ok ? "PASS" : "FAIL";
}

export type TaskRow = { taskId: string; title: string; pi: string; native: string };

function cell(rows: readonly RoundRow[], engine: Engine, taskId: string): string {
  const row = rows.find((entry) => entry.engine === engine && entry.taskId === taskId);
  if (!row) {
    return "—";
  }
  const verdict =
    row.error !== null ? `error (${row.error.slice(0, 40)})` : row.success ? "ok" : "fail";
  const wall = row.wallMs === null ? "-" : `${seconds(row.wallMs)}s`;
  const requests = row.requests === undefined ? "" : ` · ${String(row.requests)} requests`;
  return `${verdict} · ${String(row.toolCalls)} calls${requests} · ${wall}${row.attempt > 1 ? ` · retry ${String(row.attempt)}` : ""}`;
}

export function renderMarkdown(params: {
  rows: readonly RoundRow[];
  summary: Summary;
  titles: ReadonlyMap<string, string>;
}): string {
  const { rows, summary } = params;
  const lines: string[] = [];
  const engines = summary.engines;
  lines.push("| Metric | pi | native | native / pi | Limit | Verdict |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  const metric = (
    name: string,
    piText: string,
    nativeText: string,
    ratioValue: number | null,
    limit: string,
    ok: boolean,
  ): void => {
    lines.push(
      `| ${name} | ${piText} | ${nativeText} | ${ratioText(ratioValue)} | ${limit} | ${mark(ok)} |`,
    );
  };
  metric(
    "P2 completion (rounds passed / run)",
    `${String(engines.pi.successes)} / ${String(engines.pi.rounds)} (${percent(engines.pi.completionRate)})`,
    `${String(engines.native.successes)} / ${String(engines.native.rounds)} (${percent(engines.native.completionRate)})`,
    null,
    "native ≥ pi",
    summary.p2.pass,
  );
  const latency = (
    name: string,
    piStats: LatencyStats | null,
    nativeStats: LatencyStats | null,
    ratioValue: number | null,
    ok: boolean,
  ): void => {
    const text = (stats: LatencyStats | null): string =>
      stats === null
        ? "n/a"
        : `${seconds(stats.median)}s / ${seconds(stats.p90)}s (n=${String(stats.n)})`;
    metric(`${name} median / p90`, text(piStats), text(nativeStats), ratioValue, "≤ 1.10", ok);
  };
  latency(
    "P5 wall-clock",
    engines.pi.wall,
    engines.native.wall,
    summary.p5.wallMedianRatio,
    within(summary.p5.wallMedianRatio) && within(summary.p5.wallP90Ratio),
  );
  lines.push(
    `| P5 wall-clock median ratio → p90 ratio | — | — | ${ratioText(summary.p5.wallMedianRatio)} → ${ratioText(summary.p5.wallP90Ratio)} | ≤ 1.10 | ${mark(within(summary.p5.wallMedianRatio))} / ${mark(within(summary.p5.wallP90Ratio))} |`,
  );
  latency(
    "P5 gateway run duration",
    engines.pi.run,
    engines.native.run,
    summary.p5.runMedianRatio,
    within(summary.p5.runMedianRatio) && within(summary.p5.runP90Ratio),
  );
  lines.push(
    `| P5 run-duration median ratio → p90 ratio | — | — | ${ratioText(summary.p5.runMedianRatio)} → ${ratioText(summary.p5.runP90Ratio)} | ≤ 1.10 | ${mark(within(summary.p5.runMedianRatio))} / ${mark(within(summary.p5.runP90Ratio))} |`,
  );
  metric(
    "Wall-clock of passed rounds only (median / p90)",
    engines.pi.wallSuccess === null
      ? "n/a"
      : `${seconds(engines.pi.wallSuccess.median)}s / ${seconds(engines.pi.wallSuccess.p90)}s`,
    engines.native.wallSuccess === null
      ? "n/a"
      : `${seconds(engines.native.wallSuccess.median)}s / ${seconds(engines.native.wallSuccess.p90)}s`,
    null,
    "informational",
    true,
  );
  // Where a turn's time goes. The response time is the model's; the rest is tools, the loop and the gateway.
  const infoLatency = (
    name: string,
    pick: (engine: EngineSummary) => LatencyStats | null,
    format: (ms: number) => string = secondsText,
  ): void => {
    const piStats = pick(engines.pi);
    const nativeStats = pick(engines.native);
    const text = (stats: LatencyStats | null): string =>
      stats === null
        ? "n/a"
        : `${format(stats.median)} / ${format(stats.p90)} (n=${String(stats.n)})`;
    metric(
      name,
      text(piStats),
      text(nativeStats),
      ratio(nativeStats?.median ?? null, piStats?.median ?? null),
      "informational",
      true,
    );
  };
  infoLatency(
    "Model response time per request (per-turn mean; median / p90)",
    (engine) => engine.responsePerRequest,
  );
  infoLatency(
    "Wall-clock outside model responses (median / p90)",
    (engine) => engine.outsideResponse,
  );
  infoLatency(
    "chat.send to the gateway's run start (median / p90)",
    (engine) => engine.timeline.beforeRun,
  );
  infoLatency(
    "Run start to the first model request (median / p90)",
    (engine) => engine.timeline.startToFirstRequest,
  );
  infoLatency(
    "Last transcript entry to the final chat event (median / p90)",
    (engine) => engine.timeline.afterLastEntry,
  );
  infoLatency("Tool execution time per turn (median / p90)", (engine) => engine.toolTime, millis);
  infoLatency(
    "Loop time per step, tool result written to next request started (per-turn mean; median / p90)",
    (engine) => engine.stepGap,
    millis,
  );
  metric(
    "Paired rounds: native's wall-clock the lower one",
    "—",
    `${String(summary.paired.nativeFaster)} of ${String(summary.paired.rounds)}`,
    summary.paired.wallRatioMedian,
    "informational",
    true,
  );
  metric(
    "Tool calls (total)",
    String(engines.pi.toolCallsTotal),
    String(engines.native.toolCallsTotal),
    null,
    "informational",
    true,
  );
  metric(
    "Rounds with fewer than three tool calls",
    String(engines.pi.roundsUnderMinCalls),
    String(engines.native.roundsUnderMinCalls),
    null,
    "informational",
    true,
  );
  metric(
    "Errored rounds (after retries)",
    String(engines.pi.errored),
    String(engines.native.errored),
    null,
    "informational",
    true,
  );
  metric(
    "Highest 1-min load before a turn",
    engines.pi.loadMax.toFixed(2),
    engines.native.loadMax.toFixed(2),
    null,
    "≤ 5 target",
    engines.pi.loadMax <= 5 && engines.native.loadMax <= 5,
  );
  lines.push("");
  lines.push("| Round | Task | pi | native |");
  lines.push("| --- | --- | --- | --- |");
  const rounds = [...new Set(rows.map((row) => row.round))].toSorted((a, b) => a - b);
  for (const round of rounds) {
    const row = rows.find((entry) => entry.round === round);
    if (!row) {
      continue;
    }
    const title = params.titles.get(row.taskId) ?? "";
    lines.push(
      `| ${String(round)} | ${row.taskId} ${title} | ${cell(rows, "pi", row.taskId)} | ${cell(rows, "native", row.taskId)} |`,
    );
  }
  lines.push("");
  lines.push(`Verdict: P2 ${mark(summary.p2.pass)}, P5 ${mark(summary.p5.pass)}.`);
  return lines.join("\n");
}
