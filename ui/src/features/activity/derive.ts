import { leadLineOf, plainMarks } from "../../domain/lead-line.ts";
import { botIdOfSessionKey } from "../../domain/run-steps.ts";
import { textOfContent } from "../../domain/timeline.ts";
import type { GatewayFrame } from "../../gateway/frames.ts";
import type { ActivityEntry } from "../../state/activityBuffer.ts";

// The 动态 page's two views (spec 5.8) fold the same rolling buffer two ways: the event wall
// shows one row per edge (time, bot, verb, object, duration, outcome), the timeline folds the
// lifecycle edges into runs and lays one bar per run on the bot's swim lane, subagent runs
// nested inside their parent's bar. Pure functions — the page just renders what these return.

export type WallCategory = "tool" | "message" | "subtask" | "approval" | "error";

export type WallOutcome = "running" | "done" | "failed" | "stopped";

export type WallRow = {
  /** Stable while the buffer keeps the frame: the frame's time and its ordinal at that time. */
  id: string;
  at: number;
  botId: string | null;
  /** The run and the session the frame named (an approval frame names neither in its envelope). */
  runId: string | null;
  sessionKey: string;
  category: WallCategory;
  verbKey: string;
  object: string;
  durationMs?: number;
  outcome: WallOutcome;
  /** A tool call's arguments, for the details column. */
  args?: Record<string, unknown>;
  /** A message, an error or a stop, at more length than the object cell. */
  text?: string;
  toolName?: string;
};

export type LaneRunState = "running" | "done" | "failed" | "aborted";

export type LaneRun = {
  runId: string;
  botId: string | null;
  sessionKey: string;
  startMs: number;
  /** Undefined while the run is open; laneRunsOf fills it with the caller's `now`. */
  endMs: number | undefined;
  state: LaneRunState;
  /** A subagent session's run — drawn nested inside its parent's bar. */
  subtask: boolean;
  /** The tightest containing parent run on the same lane (set by nestLanes). */
  parentId?: string;
};

const SUBTASK_TOOLS: ReadonlySet<string> = new Set(["sessions_spawn", "sessions_send"]);

export const SUBTASK_SESSION = /:subagent:/;

/** How much of a message or an error a row keeps for the details column. */
const TEXT_CAP = 4000;

const TOOL_VERBS: ReadonlyArray<readonly [ReadonlySet<string>, string]> = [
  [new Set(["exec", "process"]), "activity.verbExec"],
  [new Set(["read"]), "activity.verbRead"],
  [new Set(["write", "edit", "apply_patch"]), "activity.verbWrite"],
  [new Set(["web_search"]), "activity.verbSearch"],
  [new Set(["browser", "web_fetch"]), "activity.verbWeb"],
  [new Set(["sessions_spawn"]), "activity.verbSpawn"],
  [new Set(["sessions_send"]), "activity.verbSend"],
  // A question is read as one (D2): on the wall's row and on the diary's step.
  [new Set(["ask_user"]), "activity.verbAsk"],
];

/** The arg keys that name what a tool call touched, most descriptive first. */
const ARG_OBJECT_KEYS: ReadonlyArray<string> = [
  "command",
  "path",
  "file",
  "query",
  "question",
  "url",
  "pattern",
  "target",
  "id",
];

export function verbOfTool(name: string): string {
  for (const [names, verbKey] of TOOL_VERBS) {
    if (names.has(name)) {
      return verbKey;
    }
  }
  return "activity.verbOther";
}

/** One short object line for the wall row: the arg that says what the call touched. */
export function objectOfArgs(args: unknown, fallback: string): string {
  if (args && typeof args === "object") {
    const record = args as Record<string, unknown>;
    for (const key of ARG_OBJECT_KEYS) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        return value.slice(0, 80);
      }
    }
    for (const value of Object.values(record)) {
      if (typeof value === "string" && value.trim()) {
        return value.slice(0, 80);
      }
    }
  }
  return fallback.slice(0, 80);
}

function payloadOf(frame: GatewayFrame): Record<string, unknown> {
  return frame.payload && typeof frame.payload === "object"
    ? (frame.payload as Record<string, unknown>)
    : {};
}

function frameTs(payload: Record<string, unknown>, receivedAt: number): number {
  return typeof payload.ts === "number" ? payload.ts : receivedAt;
}

/** First line, shortened — the wall row's object cell. */
function excerpt(text: string): string {
  const firstLine = text.split("\n", 1)[0] ?? "";
  return firstLine.slice(0, 80);
}

function errorTextOf(data: Record<string, unknown>): string {
  for (const key of ["errorMessage", "error", "message"]) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }
  return "";
}

/** The wall rows (oldest first): one per edge the buffer kept. Lifecycle starts/ends open and
 * close runs (the timeline's business); errors and aborts also become wall rows. */
export function wallRowsOf(entries: readonly ActivityEntry[]): WallRow[] {
  const rows: WallRow[] = [];
  const openTools = new Map<string, WallRow>();
  const toolEdgesSeen = new Set<string>();
  for (const { receivedAt, frame } of entries) {
    const payload = payloadOf(frame);
    const at = frameTs(payload, receivedAt);
    // The approval frames carry the session on the payload's `request` (the envelope has none)
    // — without the fallback every approval row showed bot "?" (review finding).
    const requestRecord = payload.request as Record<string, unknown> | undefined;
    const sessionKey =
      typeof payload.sessionKey === "string" && payload.sessionKey
        ? payload.sessionKey
        : typeof requestRecord?.sessionKey === "string"
          ? requestRecord.sessionKey
          : "";
    const botId = sessionKey ? botIdOfSessionKey(sessionKey) : null;
    const runId = typeof payload.runId === "string" && payload.runId ? payload.runId : null;
    // A tool edge reaches the connection that started the run twice — as its own `agent` frame
    // and as the `session.tool` mirror — and every other connection (another tab, a channel, a
    // cron job) only as the mirror. Both carry the run and the event's seq: the first one stays.
    const mirroredTool = frame.event === "session.tool" && payload.stream === "tool";
    if (mirroredTool || (frame.event === "agent" && payload.stream === "tool")) {
      const seq = typeof payload.seq === "number" ? payload.seq : null;
      if (runId && seq !== null) {
        const edge = `${runId}#${seq}`;
        if (toolEdgesSeen.has(edge)) {
          continue;
        }
        toolEdgesSeen.add(edge);
      }
    }
    // What every row of this frame carries; the id comes last, once the rows are in order.
    const base = { id: "", at, botId, runId, sessionKey };
    if (frame.event === "agent" || mirroredTool) {
      const data = (payload.data ?? {}) as Record<string, unknown>;
      const phase = typeof data.phase === "string" ? data.phase : "";
      if (payload.stream === "lifecycle") {
        if (phase === "error" || phase === "abort") {
          const aborted = phase === "abort";
          const text = errorTextOf(data);
          rows.push({
            ...base,
            category: "error",
            verbKey: aborted ? "activity.verbStopped" : "activity.verbError",
            object: excerpt(text) || sessionKey,
            outcome: aborted ? "stopped" : "failed",
            text: text || undefined,
          });
        }
        // start/end have no wall row of their own — the timeline shows the run as a whole.
      } else if (payload.stream === "tool") {
        const name = typeof data.name === "string" ? data.name : "";
        const callId = typeof data.toolCallId === "string" ? data.toolCallId : "";
        if (phase === "start") {
          const args =
            data.args && typeof data.args === "object"
              ? (data.args as Record<string, unknown>)
              : undefined;
          const row: WallRow = {
            ...base,
            category: SUBTASK_TOOLS.has(name) ? "subtask" : "tool",
            verbKey: verbOfTool(name),
            object: objectOfArgs(data.args, name),
            outcome: "running",
            args,
            toolName: name || undefined,
          };
          rows.push(row);
          if (callId) {
            openTools.set(callId, row);
          }
        } else if ((phase === "result" || phase === "end") && callId) {
          const open = openTools.get(callId);
          if (open) {
            open.durationMs = Math.max(0, at - open.at);
            const failed =
              data.isError === true || data.status === "error" || data.status === "failed";
            open.outcome = failed ? "failed" : "done";
            openTools.delete(callId);
          }
        }
      }
    } else if (frame.event === "chat") {
      const state = typeof payload.state === "string" ? payload.state : "";
      const message = payload.message as { content?: unknown } | undefined;
      const text = textOfContent(message?.content).slice(0, TEXT_CAP);
      if (state === "final") {
        // The words as said: a reply is markdown, and the row (and a board card under it) reads
        // 「结论」 rather than 「**结论**」. A line that is only marks (a bare fence) keeps
        // what it was rather than saying nothing.
        const lead = leadLineOf(text);
        rows.push({
          ...base,
          category: "message",
          verbKey: "activity.verbReply",
          object: excerpt(plainMarks(lead) || lead),
          outcome: "done",
          text: text || undefined,
        });
      } else if (state === "error") {
        rows.push({
          ...base,
          category: "error",
          verbKey: "activity.verbError",
          object: excerpt(text),
          outcome: "failed",
          text: text || undefined,
        });
      } else if (state === "aborted") {
        rows.push({
          ...base,
          category: "error",
          verbKey: "activity.verbStopped",
          object: excerpt(text),
          outcome: "stopped",
          text: text || undefined,
        });
      }
    } else if (
      frame.event === "exec.approval.requested" ||
      frame.event === "plugin.approval.requested"
    ) {
      const request = payload.request as Record<string, unknown> | undefined;
      const command = typeof request?.command === "string" ? request.command : "";
      rows.push({
        ...base,
        category: "approval",
        verbKey: "activity.verbApprovalWait",
        object: excerpt(command) || String(payload.id ?? ""),
        outcome: "running",
      });
    } else if (
      frame.event === "exec.approval.resolved" ||
      frame.event === "plugin.approval.resolved"
    ) {
      rows.push({
        ...base,
        category: "approval",
        verbKey: "activity.verbApprovalDone",
        object: String(payload.id ?? ""),
        outcome: "done",
      });
    }
  }
  const sorted = rows.toSorted((a, b) => a.at - b.at);
  // The id is the frame's own time plus its ordinal among the rows at that time, so it stays
  // the same when the buffer lets go of older frames (an index would slide).
  const seenAt = new Map<number, number>();
  return sorted.map((row) => {
    const ordinal = seenAt.get(row.at) ?? 0;
    seenAt.set(row.at, ordinal + 1);
    return { ...row, id: `w${row.at}-${ordinal}` };
  });
}

function closeRun(
  runs: Map<string, LaneRun>,
  runId: string,
  endMs: number,
  state: LaneRunState,
): void {
  const run = runs.get(runId);
  if (!run || run.state !== "running") {
    return;
  }
  runs.set(runId, { ...run, endMs, state });
}

/** The timeline's runs (oldest first): lifecycle edges fold into one run per runId; chat
 * endings and sessions.changed close runs as fallbacks for a client that connected mid-run.
 * An open run ends at the caller's `now` (the running bar's right edge). */
export function laneRunsOf(entries: readonly ActivityEntry[], now: number): LaneRun[] {
  const runs = new Map<string, LaneRun>();
  for (const { receivedAt, frame } of entries) {
    const payload = payloadOf(frame);
    const at = frameTs(payload, receivedAt);
    if (frame.event === "agent") {
      const runId = typeof payload.runId === "string" ? payload.runId : "";
      const sessionKey = typeof payload.sessionKey === "string" ? payload.sessionKey : "";
      const data = (payload.data ?? {}) as Record<string, unknown>;
      const phase = typeof data.phase === "string" ? data.phase : "";
      if (payload.stream === "lifecycle" && runId) {
        if (phase === "start") {
          runs.set(runId, {
            runId,
            botId: botIdOfSessionKey(sessionKey),
            sessionKey,
            startMs: typeof data.startedAt === "number" ? data.startedAt : at,
            endMs: undefined,
            state: "running",
            subtask: SUBTASK_SESSION.test(sessionKey),
          });
        } else if (phase === "end") {
          closeRun(runs, runId, typeof data.endedAt === "number" ? data.endedAt : at, "done");
        } else if (phase === "error" || phase === "abort") {
          closeRun(runs, runId, at, phase === "error" ? "failed" : "aborted");
        }
      }
    } else if (frame.event === "chat") {
      const runId = typeof payload.runId === "string" ? payload.runId : "";
      const state = typeof payload.state === "string" ? payload.state : "";
      if (runId && (state === "final" || state === "error" || state === "aborted")) {
        const mapped: LaneRunState =
          state === "final" ? "done" : state === "error" ? "failed" : "aborted";
        closeRun(runs, runId, at, mapped);
      }
    } else if (frame.event === "sessions.changed") {
      const runId = typeof payload.runId === "string" ? payload.runId : "";
      const phase = typeof payload.phase === "string" ? payload.phase : "";
      const sessionKey = typeof payload.sessionKey === "string" ? payload.sessionKey : "";
      if (runId && phase === "start" && !runs.has(runId)) {
        runs.set(runId, {
          runId,
          botId: botIdOfSessionKey(sessionKey),
          sessionKey,
          startMs: at,
          endMs: undefined,
          state: "running",
          subtask: SUBTASK_SESSION.test(sessionKey),
        });
      } else if (runId && phase === "end") {
        closeRun(runs, runId, at, "done");
      }
    }
  }
  const list = [...runs.values()].map((run) => ({ ...run, endMs: run.endMs ?? now }));
  list.sort((a, b) => a.startMs - b.startMs);
  return nestLanes(list);
}

/** Subagent runs nest inside the tightest containing parent run on the same lane (§5.8: the
 * subtask is a thin bar inside its parent's bar). A run with no end yet is open-ended. */
export function nestLanes(runs: LaneRun[]): LaneRun[] {
  const endOf = (run: LaneRun) => run.endMs ?? Number.MAX_SAFE_INTEGER;
  return runs.map((run) => {
    if (!run.subtask) {
      return run;
    }
    let parent: LaneRun | undefined;
    for (const candidate of runs) {
      if (candidate.subtask || candidate.runId === run.runId || candidate.botId !== run.botId) {
        continue;
      }
      if (candidate.startMs <= run.startMs && endOf(candidate) >= endOf(run)) {
        if (!parent || endOf(candidate) - candidate.startMs <= endOf(parent) - parent.startMs) {
          parent = candidate;
        }
      }
    }
    return parent ? { ...run, parentId: parent.runId } : run;
  });
}
