/**
 * Playing attempts: one user turn sent, awaited and read back from its
 * session transcript; one attempt of a task as its turns, its check and the
 * row the report is built from. No model judgement happens here: the task's
 * own `check` reads what was recorded.
 */

import fs from "node:fs";
import path from "node:path";
import { isRateLimitText } from "../ab/analyze.js";
import type { GatewayConnection } from "../ab/gateway.js";
import { resolveSessionTranscript } from "../ab/transcript.js";
import type { EvalGateway } from "./gateway.js";
import { EMPTY_TURN_METRICS, readTurnMetrics, type TurnMetrics } from "./metrics.js";
import type { AttemptRow, AttemptTimeline } from "./report.js";
import type { EvalCopy } from "./setup.js";
import type {
  AttemptObservation,
  EvalCheck,
  EvalContext,
  EvalSeed,
  EvalTask,
  EvalTurnSpec,
} from "./types.js";

const TURN_TIMEOUT_MS = 600_000;
/** Turn retries after a model-API rate limit, and the waits before them. */
const RATE_LIMIT_RETRIES = 2;
const RATE_LIMIT_WAITS_MS = [60_000, 120_000];
/** After a final reply, before the transcript is read: the file is flushed by then. */
const TRANSCRIPT_SETTLE_MS = 1500;
/** Reply excerpts and reasons in a row never carry more characters than this. */
const RESULT_LIMIT_CHARS = 400;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function load1(): number {
  const first = fs.readFileSync("/proc/loadavg", "utf8").split(" ")[0];
  return Number(first);
}

/** Secrets and user ids never reach the results: query credentials and platform ids are masked, text is cut. */
export function scrub(text: string): string {
  return text
    .replace(/([?&](?:key|api_key|token|secret)=)[^&\s]+/gi, "$1<masked>")
    .replace(/\b(ou|on|oc)_[A-Za-z0-9]{6,}/g, "$1_<masked>")
    .slice(0, RESULT_LIMIT_CHARS);
}

function emptyTurn(): TurnMetrics {
  return {
    ...EMPTY_TURN_METRICS,
    calls: [],
    toolChars: {},
    toolsUsed: [],
    prepMs: [],
    requestMs: [],
  };
}

export type PlayedTurn = {
  metrics: TurnMetrics;
  wallMs: number;
  timeline: AttemptTimeline;
  rateLimited: boolean;
  error: string | null;
  /** The session the turn was played in. */
  sessionKey: string;
};

/** One user turn: sent, awaited, then read back as the last turn of its session's transcript. */
export async function playTurn(params: {
  gateway: EvalGateway;
  connection: GatewayConnection;
  copy: EvalCopy;
  sessionKey: string;
  spec: EvalTurnSpec;
}): Promise<PlayedTurn> {
  const sent = await params.connection.chatSend({
    sessionKey: params.sessionKey,
    message: params.spec.prompt,
    timeoutMs: TURN_TIMEOUT_MS,
  });
  const outcome = await sent.end;
  const runStartAt = params.gateway.runLineAt(sent.runId, "start");
  if (outcome.state !== "final") {
    return {
      metrics: emptyTurn(),
      wallMs: outcome.wallMs,
      timeline: {
        sentAt: sent.sentAt,
        runStartAt,
        runDoneAt: null,
        firstRequestAt: null,
        firstPrepMs: null,
      },
      rateLimited: outcome.state === "error" && isRateLimitText(outcome.errorMessage),
      error:
        outcome.state === "timeout"
          ? `timeout after ${String(TURN_TIMEOUT_MS / 1000)}s`
          : scrub(outcome.errorMessage),
      sessionKey: params.sessionKey,
    };
  }
  await sleep(TRANSCRIPT_SETTLE_MS);
  const transcript = resolveSessionTranscript({
    sessionsDir: path.join(params.copy.stateDir, "agents", "main", "sessions"),
    sessionKey: params.sessionKey,
  });
  const turns = transcript === null ? [] : readTurnMetrics(transcript);
  const metrics = turns.at(-1) ?? emptyTurn();
  return {
    metrics,
    wallMs: outcome.wallMs,
    timeline: {
      sentAt: sent.sentAt,
      runStartAt,
      runDoneAt: params.gateway.runLineAt(sent.runId, "done"),
      firstRequestAt: metrics.firstRequestAt,
      firstPrepMs: metrics.prepMs[0] ?? null,
    },
    rateLimited: false,
    error: null,
    sessionKey: params.sessionKey,
  };
}

export type AttemptParams = {
  gateway: EvalGateway;
  connection: GatewayConnection;
  copy: EvalCopy;
  runId: string;
  seed: EvalSeed;
  task: EvalTask;
  attempt: number;
  /** Called for every retry after a rate limit. */
  onRateLimit?: (message: string) => void;
};

function sessionKeyFor(params: AttemptParams, sessionIndex: number, retry: number): string {
  return [
    "agent:main",
    `${params.runId}-${params.task.id}-k${String(params.attempt)}`,
    sessionIndex > 0 ? `s${String(sessionIndex)}` : null,
    retry > 0 ? `r${String(retry)}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(":");
}

/** One attempt of a task: every turn in its session(s), the check, the row. */
export async function playAttempt(params: AttemptParams): Promise<AttemptRow> {
  const { task } = params;
  const fixtureDir = path.join(
    params.copy.workspaceDir,
    "eval",
    params.runId,
    `${task.id}-k${String(params.attempt)}`,
  );
  fs.rmSync(fixtureDir, { recursive: true, force: true });
  fs.mkdirSync(fixtureDir, { recursive: true });
  const ctx: EvalContext = {
    runId: params.runId,
    seed: params.seed,
    attempt: params.attempt,
    fixtureDir,
  };
  task.build?.(ctx);
  const specs = task.turns(ctx);
  const load = load1();
  const turns: TurnMetrics[] = [];
  const sessionKeys: string[] = [];
  const finalTexts: string[] = [];
  const timelines: AttemptTimeline[] = [];
  let wallMs = 0;
  let retries = 0;
  let error: string | null = null;
  for (const [index, spec] of specs.entries()) {
    // A turn marked newSession gets a session of its own; the others continue the first.
    const sessionIndex = specs
      .slice(1, index + 1)
      .filter((entry) => entry.newSession === true).length;
    if ((spec.waitMs ?? 0) > 0) {
      await sleep(spec.waitMs ?? 0);
    }
    let retry = 0;
    let played: PlayedTurn | null = null;
    while (played === null) {
      const result = await playTurn({
        gateway: params.gateway,
        connection: params.connection,
        copy: params.copy,
        sessionKey: sessionKeyFor(params, sessionIndex, retry),
        spec,
      });
      if (result.rateLimited && retry < RATE_LIMIT_RETRIES) {
        retry += 1;
        retries += 1;
        const wait = RATE_LIMIT_WAITS_MS[retry - 1] ?? 60_000;
        params.onRateLimit?.(
          `${task.id} k${String(params.attempt)} turn ${String(index + 1)}; retry ${String(retry)} in ${String(Math.round(wait / 1000))}s`,
        );
        await sleep(wait);
        continue;
      }
      played = result;
    }
    wallMs += played.wallMs;
    if (played.error !== null) {
      error = `turn ${String(index + 1)}: ${played.error}`;
      break;
    }
    turns.push(played.metrics);
    sessionKeys.push(played.sessionKey);
    finalTexts.push(scrub(played.metrics.finalText));
    timelines.push(played.timeline);
  }
  const observation: AttemptObservation = {
    turns: turns.map((turn) => ({
      finalText: scrub(turn.finalText),
      toolsUsed: [...turn.toolsUsed],
      toolCalls: turn.toolCalls,
      modelCalls: turn.modelCalls,
    })),
    fixtureDir,
  };
  let checkResult: EvalCheck = { ok: true };
  if (error === null) {
    try {
      checkResult = task.check(observation, ctx);
    } catch (caught) {
      checkResult = { ok: false, reasons: [`check threw: ${String(caught)}`] };
    }
  }
  const toolChars: Record<string, number> = {};
  const toolsUsed: string[] = [];
  for (const turn of turns) {
    for (const [name, chars] of Object.entries(turn.toolChars)) {
      toolChars[name] = (toolChars[name] ?? 0) + chars;
      if (!toolsUsed.includes(name)) {
        toolsUsed.push(name);
      }
    }
  }
  const sum = (value: (turn: TurnMetrics) => number): number =>
    turns.reduce((total, turn) => total + value(turn), 0);
  return {
    runId: params.runId,
    taskId: task.id,
    category: task.category,
    attempt: params.attempt,
    ok: error === null && checkResult.ok,
    reasons: checkResult.ok ? [] : checkResult.reasons.map(scrub),
    error,
    retries,
    wallMs,
    load1: load,
    turns,
    sessionKeys,
    finalTexts,
    modelCalls: sum((turn) => turn.modelCalls),
    toolCalls: sum((turn) => turn.toolCalls),
    toolErrors: sum((turn) => turn.toolErrors),
    uncachedInputTokens: sum((turn) => turn.uncachedInputTokens),
    cachedInputTokens: sum((turn) => turn.cachedInputTokens),
    outputTokens: sum((turn) => turn.outputTokens),
    reasoningTokens: sum((turn) => turn.reasoningTokens),
    costUsd: sum((turn) => turn.costUsd),
    toolChars,
    toolsUsed,
    firstCallUncachedTokens: turns[0]?.firstCallUncachedTokens ?? null,
    secondTurnFirstCallUncachedTokens: turns[1]?.firstCallUncachedTokens ?? null,
    requests: [],
    timeline: timelines[0] ?? {
      sentAt: null,
      runStartAt: null,
      runDoneAt: null,
      firstRequestAt: null,
      firstPrepMs: null,
    },
  };
}

export function rowLine(row: AttemptRow): string {
  const parts = [
    row.taskId.padEnd(20),
    `k${String(row.attempt)}`,
    row.error === null ? (row.ok ? "ok  " : "fail") : "error",
    `${String(row.modelCalls).padStart(2)} calls`,
    `${String(row.toolCalls).padStart(2)} tools`,
    row.wallMs === null ? "wall   -" : `wall ${(row.wallMs / 1000).toFixed(1)}s`,
    `uncached ${String(row.uncachedInputTokens)}`,
    `load ${row.load1.toFixed(2)}`,
  ];
  if (row.error !== null) {
    parts.push(`| ${row.error}`);
  } else if (!row.ok) {
    parts.push(`| ${row.reasons.join("; ")}`);
  }
  return parts.join(" · ");
}
