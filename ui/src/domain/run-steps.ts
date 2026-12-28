import type { AgentEventPayload } from "../gateway/frames.ts";
import { formatDuration } from "./bot-status.ts";
import type { RunState, RunView, StepView } from "./types.ts";

// The fold of one runId's `agent` events into a RunView (spec 4.4, 5.11), plus the summary
// counts of a folded run. Pure functions — the bots store only dispatches into them, so the
// fixture replays of the tests exercise exactly what the app runs.

/** `agent:<id>:<rest>` → `<id>`; anything else (rooms, channels) has no bot in the key. */
export function botIdOfSessionKey(sessionKey: string): string | null {
  const match = /^agent:([^:]+):/.exec(sessionKey);
  return match?.[1] ?? null;
}

function withRun(runs: Record<string, RunView>, run: RunView): Record<string, RunView> {
  return { ...runs, [run.runId]: run };
}

export function newRun(runId: string, sessionKey: string, startedAt?: number): RunView {
  return {
    runId,
    sessionKey,
    botId: botIdOfSessionKey(sessionKey) ?? undefined,
    startedAt,
    state: "running",
    steps: [],
    children: [],
  };
}

export function ensureRun(
  runs: Record<string, RunView>,
  runId: string,
  sessionKey: string,
  startedAt?: number,
): Record<string, RunView> {
  const existing = runs[runId];
  if (existing) {
    if (startedAt !== undefined && existing.startedAt === undefined) {
      return withRun(runs, { ...existing, startedAt });
    }
    return runs;
  }
  return withRun(runs, newRun(runId, sessionKey, startedAt));
}

/** The run a page that watched none puts back for a session whose row still says `running`
 *  after its turn was stopped (`applySessionSettled`, state/botsStore.ts). */
export function settledRunId(sessionKey: string): string {
  return `settled:${sessionKey}`;
}

export function finishRun(
  runs: Record<string, RunView>,
  runId: string,
  endedAt: number | undefined,
  endState: RunState,
  errorText?: string,
): Record<string, RunView> {
  const run = runs[runId];
  if (!run || run.state !== "running") {
    return runs;
  }
  const next: RunView = { ...run, endedAt: endedAt ?? run.endedAt, state: endState };
  // A run that ended mid-thinking closes its span here (the deltas themselves never wrote).
  if (run.thinkingFirstAt !== undefined && run.currentStream === "thinking") {
    next.thinkingMs = Math.max(next.thinkingMs ?? 0, (endedAt ?? 0) - run.thinkingFirstAt);
  }
  if (errorText && !next.errorText) {
    next.errorText = errorText;
  }
  const finished = withRun(runs, next);
  // The session's settled ending is this run's turn told without the run, for a page that saw
  // none of it. With the run ended on the page it stands as a second block of the same turn (a
  // stop, 2026-12-27: two 「已停止」), so it steps aside.
  const settled = settledRunId(run.sessionKey);
  if (runId === settled || !(settled in finished)) {
    return finished;
  }
  const rest = { ...finished };
  delete rest[settled];
  return rest;
}

/**
 * The run after a lifecycle `start`. A run that ended in FAILURE and starts again is the
 * gateway's retry of the same run (recorded 2026-12-22: a rate-limited turn made four attempts
 * under one runId, a `start` and an `error` each) — it is in flight again, counted, with what
 * the last attempt met kept to say so; without this the run stayed failed even when a later
 * attempt succeeded. A run that was STOPPED stays stopped: the user's stop must hold. The
 * clock does not restart — the turn began where it began.
 */
export function restartRun(
  runs: Record<string, RunView>,
  runId: string,
  sessionKey: string,
  startedAt?: number,
): Record<string, RunView> {
  const existing = runs[runId];
  if (!existing || existing.state !== "failed") {
    return ensureRun(runs, runId, sessionKey, startedAt);
  }
  return withRun(runs, {
    ...existing,
    state: "running",
    endedAt: undefined,
    currentStream: undefined,
    thinkingFirstAt: undefined,
    retries: (existing.retries ?? 0) + 1,
  });
}

const ITEM_END_DONE = new Set(["completed", "done", "ok"]);

function stepFromItem(data: Record<string, unknown>, previous?: StepView): StepView | null {
  const id = typeof data.itemId === "string" ? data.itemId : null;
  if (!id) {
    return null;
  }
  const phase = typeof data.phase === "string" ? data.phase : "start";
  const status = typeof data.status === "string" ? data.status : undefined;
  const base: StepView = previous ?? {
    id,
    kind: "tool",
    startedAt: typeof data.startedAt === "number" ? data.startedAt : 0,
    status: "running",
  };
  const next: StepView = {
    ...base,
    kind: typeof data.kind === "string" ? (data.kind as StepView["kind"]) : base.kind,
    toolName: typeof data.name === "string" ? data.name : base.toolName,
    title: typeof data.title === "string" ? data.title : base.title,
    target: typeof data.meta === "string" ? data.meta : base.target,
  };
  if (phase === "start" && typeof data.startedAt === "number") {
    next.startedAt = data.startedAt;
  }
  if (phase === "end") {
    next.endedAt = typeof data.endedAt === "number" ? data.endedAt : undefined;
    next.status = status && !ITEM_END_DONE.has(status) ? "error" : "done";
    next.isError = next.status === "error";
  } else if (status === "error" || status === "failed") {
    next.status = "error";
    next.isError = true;
  } else {
    next.status = "running";
  }
  return next;
}

function errorTextOf(data: Record<string, unknown>): string | undefined {
  for (const key of ["errorMessage", "error", "message"]) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) {
      return value.slice(0, 300);
    }
  }
  return undefined;
}

/** One `key=value` pair per arg, values shortened — the step-detail input line (§5.11 step 3). */
function summarizeToolArgs(data: Record<string, unknown>): string | undefined {
  const args = data.args;
  if (!args || typeof args !== "object") {
    return undefined;
  }
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    parts.push(`${key}=${text.split("\n", 1)[0]?.slice(0, 80) ?? ""}`);
  }
  const line = parts.join(" ");
  return line ? line.slice(0, 200) : undefined;
}

/** Folds one `agent` event frame's payload into the state's runs (spec 4.4: an ended run's
 * events change nothing — steps, stream marker and thinking all stop at the lifecycle end). */
export function applyAgentEvent(
  runs: Record<string, RunView>,
  payload: AgentEventPayload,
): Record<string, RunView> {
  const runId = payload.runId;
  const sessionKey = payload.sessionKey ?? "";
  const data = payload.data ?? {};
  const phase = typeof data.phase === "string" ? data.phase : undefined;
  if (!runId) {
    return runs;
  }
  if (payload.stream === "lifecycle") {
    if (phase === "start") {
      return restartRun(runs, runId, sessionKey, payload.ts);
    }
    if (phase === "end") {
      return finishRun(runs, runId, payload.ts, "done");
    }
    if (phase === "error" || phase === "abort") {
      return finishRun(
        runs,
        runId,
        payload.ts,
        phase === "error" ? "failed" : "aborted",
        errorTextOf(data),
      );
    }
    return runs;
  }
  const run = runs[runId];
  if (!run || run.state !== "running") {
    return runs;
  }
  // §5.11 performance rule: the high-frequency delta streams never write the store — the run
  // components buffer them locally (RunActivity / Timeline subscribe to the bus). The thinking
  // span lands twice: once when the first delta arrives, closed when the run moves on.
  if (payload.stream === "thinking") {
    if (run.thinkingFirstAt === undefined) {
      return withRun(runs, {
        ...run,
        currentStream: "thinking",
        thinkingFirstAt: payload.ts,
        thinkingMs: run.thinkingMs ?? 0,
      });
    }
    return runs;
  }
  if (payload.stream === "assistant" || payload.stream === "command_output") {
    return runs;
  }
  // A compaction that ended leaves no stream marker: the words of the answer that follows never
  // write the store (above), so the marker would have said 整理上下文 all through them. The
  // runner reports this edge for a context recovery too, before the loop has started.
  if (payload.stream === "compaction" && phase === "end") {
    return run.currentStream === undefined
      ? runs
      : withRun(runs, { ...run, currentStream: undefined });
  }
  const next: RunView = { ...run, currentStream: payload.stream };
  if (run.thinkingFirstAt !== undefined && run.currentStream === "thinking") {
    next.thinkingMs = Math.max(
      next.thinkingMs ?? 0,
      (payload.ts ?? 0) - (run.thinkingFirstAt ?? 0),
    );
  }
  if (payload.stream === "tool" && phase === "start") {
    const argsSummary = summarizeToolArgs(data);
    if (argsSummary) {
      const callId = typeof data.toolCallId === "string" ? data.toolCallId : "";
      let attached = false;
      next.steps = run.steps.map((step) => {
        if (callId && step.id.endsWith(callId) && !step.argsSummary) {
          attached = true;
          return { ...step, argsSummary };
        }
        return step;
      });
      // The targeted `tool` frame usually arrives before the `item` frame that creates the
      // step view; hold the args on the run until that step exists.
      if (!attached && callId) {
        next.pendingArgs = { ...run.pendingArgs, [callId]: argsSummary };
      }
    }
    return withRun(runs, next);
  }
  if (payload.stream === "item") {
    const step = stepFromItem(
      data,
      run.steps.find((step) => step.id === (data.itemId as string)),
    );
    if (step) {
      const callId = step.id.includes(":") ? step.id.slice(step.id.indexOf(":") + 1) : step.id;
      const pending = run.pendingArgs?.[callId];
      const withArgs = pending && !step.argsSummary ? { ...step, argsSummary: pending } : step;
      const pendingArgs = { ...run.pendingArgs };
      if (pending) {
        delete pendingArgs[callId];
      }
      next.pendingArgs = pendingArgs;
      next.steps = run.steps.some((existing) => existing.id === withArgs.id)
        ? run.steps.map((existing) => (existing.id === withArgs.id ? withArgs : existing))
        : [...run.steps, withArgs];
    }
  }
  return withRun(runs, next);
}

// ── The activity summary (§5.11: the folded block's one-line counts, thinking counted in time) ──

export type StepCategory = "files" | "commands" | "searches" | "web" | "other";

export type StepSummary = Record<StepCategory, number> & { thinkingMs: number };

const CATEGORY_TOOLS: Record<Exclude<StepCategory, "other">, ReadonlySet<string>> = {
  files: new Set(["read", "write", "edit"]),
  commands: new Set(["exec", "process"]),
  searches: new Set(["web_search"]),
  web: new Set(["browser", "web_fetch"]),
};

export function stepCategory(step: StepView): StepCategory {
  if (step.kind === "patch") {
    return "files";
  }
  const name = step.toolName ?? "";
  for (const [category, names] of Object.entries(CATEGORY_TOOLS) as [
    Exclude<StepCategory, "other">,
    ReadonlySet<string>,
  ][]) {
    if (names.has(name)) {
      return category;
    }
  }
  return "other";
}

export function summarizeRun(run: RunView): StepSummary {
  const summary: StepSummary = {
    files: 0,
    commands: 0,
    searches: 0,
    web: 0,
    other: 0,
    thinkingMs: run.thinkingMs ?? 0,
  };
  // The gateway mirrors one exec call as a `tool:…` and a `command:…` step view; count calls,
  // not step views.
  const seenCalls = new Set<string>();
  for (const step of run.steps) {
    const callId = step.id.includes(":") ? step.id.slice(step.id.indexOf(":") + 1) : step.id;
    if (seenCalls.has(callId)) {
      continue;
    }
    seenCalls.add(callId);
    summary[stepCategory(step)] += 1;
  }
  return summary;
}

/** Renders the folded block's summary line: one phrase per non-zero category, " · " joined. */
export function formatStepSummary(summary: StepSummary, t: StepTranslator): string {
  const parts: string[] = [];
  for (const category of ["files", "commands", "searches", "web", "other"] as const) {
    const count = summary[category];
    if (count > 0) {
      parts.push(t(`step.summary.${category}`, { count: String(count) }));
    }
  }
  if (summary.thinkingMs > 0) {
    parts.push(t("step.summary.thinking", { duration: formatDuration(summary.thinkingMs, t) }));
  }
  return parts.join(" · ");
}

/** The narrow translate shape the pure formatting helpers need. */
export type StepTranslator = (key: string, vars?: Record<string, string>) => string;
