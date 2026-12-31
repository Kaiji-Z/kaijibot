import { leadLineOf, plainMarks } from "../../domain/lead-line.ts";
import { isRunReason, type RunReason } from "../../domain/run-reason.ts";
import { botIdOfSessionKey } from "../../domain/run-steps.ts";
import { textOfContent } from "../../domain/timeline.ts";
import type { GatewayFrame } from "../../gateway/frames.ts";
import type { ActivityEntry } from "../../state/activityBuffer.ts";
import { objectOfArgs, SUBTASK_SESSION, verbOfTool, type WallOutcome } from "./derive.ts";

// The diary (D2, D3; .goal/SPEC-needs-you-activity.md §3): the rolling buffer folded one card per
// thing that happened. A card is a run — what the user asked, what the bot did with it and how
// it went — in three lines: the result (the reply's first line; the gateway will have the model
// write one in a later step), why (the user's words when the buffer has them, else the reason
// the gateway started it), and what it touched and when. The stamp over it is one of four:
// 替你做了, 在等你, 出错了, and 在做 for a run still working — that one is the now line's
// (D3), left out of the default stream. Pure, like the wall's and the timeline's folds; the
// page renders what this returns.

export type DiaryStamp = "done" | "waiting" | "failed" | "running";

/** The now line's pills (D3): every stamp but as a filter. */
export type DiaryPill = DiaryStamp;

export type NowPills = Record<DiaryPill, number>;

export type DiaryStepKind = "tool" | "reply" | "error";

export type DiaryStep = {
  at: number;
  kind: DiaryStepKind;
  /** The wall's verb key for a tool; the step's text for a reply or an error. */
  verbKey?: string;
  object?: string;
  args?: Record<string, unknown>;
  text?: string;
  durationMs?: number;
  outcome?: WallOutcome;
};

export type DiaryCard = {
  /** The run's id; a turn read back from a transcript has one of its own (backfill.ts). */
  id: string;
  botId: string | null;
  sessionKey: string;
  startMs: number;
  /** Null while the run stands open — waiting for the user. */
  endMs: number | null;
  stamp: DiaryStamp;
  /** The first line of the reply, or of the error; while waiting, what it waits over. */
  result: string;
  /** The user's words that opened the run, one line; null when the buffer never saw them. */
  why: string | null;
  /** What its tool calls touched, distinct, a few at most. */
  touched: string[];
  /** Tool calls that did something; a question (ask_user) and an approval wait are not counted. */
  toolCount: number;
  waitingFor: { kind: "approval" | "question"; itemId?: string } | null;
  steps: DiaryStep[];
  /** A turn the gateway started itself (a heartbeat, a cron…) rather than a person. */
  system: boolean;
  /** Why the gateway started it; null for a person's turn, or when the row did not say. */
  reason: RunReason | null;
  /** A running card's 「what it is on」: its last call still open. */
  doing: { verbKey: string; object: string } | null;
};

/** What a frame says of the turn it belongs to (a backfilled frame says all three). */
type Turn = { userText: string; system: boolean; reason: RunReason | null };

const NO_TURN: Turn = { userText: "", system: false, reason: null };

function turnOf(payload: Record<string, unknown>): Turn {
  const userText = typeof payload.userText === "string" ? payload.userText : "";
  const system = payload.system === true;
  const reason = isRunReason(payload.reason) ? payload.reason : null;
  return userText || system || reason ? { userText, system, reason } : NO_TURN;
}

/** A running card's line: the call it is on, if any has opened. */
function doingOf(steps: readonly DiaryStep[]): DiaryCard["doing"] {
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (step?.kind === "tool" && step.outcome === "running") {
      return { verbKey: step.verbKey ?? "activity.verbOther", object: step.object ?? "" };
    }
  }
  return null;
}

/** The now line's counts (D3): the cards by stamp. */
export function nowPillsOf(cards: readonly DiaryCard[]): NowPills {
  const pills: NowPills = { running: 0, waiting: 0, failed: 0, done: 0 };
  for (const card of cards) {
    pills[card.stamp] += 1;
  }
  return pills;
}

/** 「你不在的这段时间」 (D3): what was done for the user since the page was last seen — the
 *  runs that ended, done or failed — leaving out the gateway's own turns (不含定时与心跳) and
 *  what still waits. */
export function awaySummaryOf(
  cards: readonly DiaryCard[],
  since: number,
  until: number = Number.POSITIVE_INFINITY,
): { done: number; failed: number } {
  const summary = { done: 0, failed: 0 };
  for (const card of cards) {
    if (card.system || card.startMs < since || card.startMs >= until) {
      continue;
    }
    if (card.stamp === "done") {
      summary.done += 1;
    } else if (card.stamp === "failed") {
      summary.failed += 1;
    }
  }
  return summary;
}

/** How many tool calls a card's third line names; the drawer lists them all. */
const TOUCHED_CAP = 3;

/** How much of a reply or an error a step keeps for the drawer. */
const TEXT_CAP = 4000;

export const ASK_USER_TOOL = "ask_user";

function payloadOf(frame: GatewayFrame): Record<string, unknown> {
  return frame.payload && typeof frame.payload === "object"
    ? (frame.payload as Record<string, unknown>)
    : {};
}

function frameTs(payload: Record<string, unknown>, receivedAt: number): number {
  return typeof payload.ts === "number" ? payload.ts : receivedAt;
}

/** First line, as the wall reads a reply: marks dropped, never empty when the line had words. */
function firstLine(text: string): string {
  const lead = leadLineOf(text);
  return plainMarks(lead) || lead;
}

/** One line of the user's words, the marks dropped; never empty when the line had words. */
function oneLine(text: string): string {
  const line = text.split("\n", 1)[0]?.trim() ?? "";
  return plainMarks(line) || line;
}

function errorTextOf(data: Record<string, unknown>, fallback: string): string {
  for (const key of ["errorMessage", "error", "message"]) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }
  return fallback;
}

type OpenCard = {
  card: DiaryCard;
  open: boolean;
  /** Tool steps by call id, for their result. */
  calls: Map<string, DiaryStep>;
  waiting: DiaryCard["waitingFor"];
  approvals: Map<string, string>;
};

const closeCard = (state: OpenCard, endMs: number): void => {
  state.open = false;
  state.card.endMs = endMs;
  state.waiting = null;
};

/** The diary's cards, newest first. A run still working is a card under 在做 (the now line's,
 *  D3; the default stream leaves it out) and a subagent's run is not a card: it is its parent's
 *  work. */
export function diaryCardsOf(entries: readonly ActivityEntry[]): DiaryCard[] {
  const states = new Map<string, OpenCard>();
  /** The run open on a session, for the approval frames that carry no run of their own. */
  const openOnSession = new Map<string, OpenCard>();
  const toolEdgesSeen = new Set<string>();
  const ordered = entries
    .map((entry) => ({ entry, at: frameTs(payloadOf(entry.frame), entry.receivedAt) }))
    .toSorted((a, b) => a.at - b.at);

  const stateOf = (runId: string, sessionKey: string, at: number, turn: Turn = NO_TURN) => {
    let state = states.get(runId);
    if (!state) {
      state = {
        card: {
          id: runId,
          botId: botIdOfSessionKey(sessionKey),
          sessionKey,
          startMs: at,
          endMs: null,
          stamp: "waiting",
          result: "",
          why: null,
          touched: [],
          toolCount: 0,
          waitingFor: null,
          steps: [],
          system: false,
          reason: null,
          doing: null,
        },
        open: true,
        calls: new Map(),
        waiting: null,
        approvals: new Map(),
      };
      states.set(runId, state);
      if (sessionKey && !SUBTASK_SESSION.test(sessionKey)) {
        openOnSession.set(sessionKey, state);
      }
    }
    if (turn.userText && state.card.why === null) {
      state.card.why = oneLine(turn.userText);
    }
    if (turn.system && !state.card.system) {
      state.card.system = true;
      state.card.reason = turn.reason;
    }
    return state;
  };

  for (const { entry, at } of ordered) {
    const frame = entry.frame;
    const payload = payloadOf(frame);
    const runId = typeof payload.runId === "string" && payload.runId ? payload.runId : "";
    const sessionKey =
      typeof payload.sessionKey === "string" && payload.sessionKey
        ? payload.sessionKey
        : typeof (payload.request as Record<string, unknown> | undefined)?.sessionKey === "string"
          ? String((payload.request as Record<string, unknown>).sessionKey)
          : "";
    const turn = turnOf(payload);

    const mirroredTool = frame.event === "session.tool" && payload.stream === "tool";
    if (frame.event === "agent" || mirroredTool) {
      if (!runId) {
        continue;
      }
      const data = (payload.data ?? {}) as Record<string, unknown>;
      const phase = typeof data.phase === "string" ? data.phase : "";
      if (payload.stream === "lifecycle") {
        if (phase === "start") {
          const state = stateOf(
            runId,
            sessionKey,
            typeof data.startedAt === "number" ? data.startedAt : at,
          );
          if (!state.open) {
            // Seen again from the start (a replay): the run stands open once more.
            state.open = true;
            state.card.endMs = null;
          }
        } else if (phase === "end") {
          const state = states.get(runId);
          if (state?.open) {
            closeCard(state, typeof data.endedAt === "number" ? data.endedAt : at);
            if (state.card.stamp === "waiting") {
              state.card.stamp = "done";
            }
          }
        } else if (phase === "error" || phase === "abort") {
          const state = states.get(runId);
          if (state?.open) {
            const text = errorTextOf(data, "");
            closeCard(state, at);
            if (phase === "error") {
              state.card.stamp = "failed";
              state.card.result = firstLine(text) || state.card.result;
              state.card.steps.push({
                at,
                kind: "error",
                text: text.slice(0, TEXT_CAP) || undefined,
              });
            } else if (text) {
              state.card.result = firstLine(text);
            }
          }
        }
        continue;
      }
      if (payload.stream === "tool") {
        // The same edge as its own frame and as the mirror: the first one stays (wallRowsOf).
        const seq = typeof payload.seq === "number" ? payload.seq : null;
        if (seq !== null) {
          const edge = `${runId}#${seq}`;
          if (toolEdgesSeen.has(edge)) {
            continue;
          }
          toolEdgesSeen.add(edge);
        }
        const state = stateOf(runId, sessionKey, at, turn);
        const name = typeof data.name === "string" ? data.name : "";
        const callId = typeof data.toolCallId === "string" ? data.toolCallId : "";
        if (phase === "start") {
          const args =
            data.args && typeof data.args === "object"
              ? (data.args as Record<string, unknown>)
              : undefined;
          const step: DiaryStep = {
            at,
            kind: "tool",
            verbKey: verbOfTool(name),
            object: objectOfArgs(data.args, name),
            args,
            outcome: "running",
          };
          state.card.steps.push(step);
          // A question is not a thing touched: the count and the names are of calls that did
          // something (a lab card read 「动了 {things} 等 1 项」 over an empty list, 2026-12-31).
          if (name !== ASK_USER_TOOL) {
            state.card.toolCount += 1;
            if (step.object && state.card.touched.length < TOUCHED_CAP) {
              if (!state.card.touched.includes(step.object)) {
                state.card.touched.push(step.object);
              }
            }
          }
          if (callId) {
            state.calls.set(callId, step);
          }
          if (name === ASK_USER_TOOL) {
            const question = typeof args?.question === "string" ? args.question : name;
            state.waiting = { kind: "question" };
            state.card.waitingFor = state.waiting;
            state.card.result = firstLine(question);
          }
        } else if (phase === "result" || phase === "end") {
          const step = callId ? state.calls.get(callId) : undefined;
          if (step) {
            const failed =
              data.isError === true || data.status === "error" || data.status === "failed";
            step.durationMs = Math.max(0, at - step.at);
            step.outcome = failed ? "failed" : "done";
            if (callId) {
              state.calls.delete(callId);
            }
          }
          if (name === ASK_USER_TOOL && state.waiting?.kind === "question") {
            state.waiting = null;
            state.card.waitingFor = null;
          }
        }
      }
      continue;
    }

    if (frame.event === "chat") {
      if (!runId) {
        continue;
      }
      const stateOfRun = (message: unknown, endMs: number): OpenCard => {
        const state = stateOf(runId, sessionKey, endMs);
        state.card.endMs = endMs;
        return state;
      };
      const message = payload.message as { role?: string; content?: unknown } | undefined;
      if (message?.role === "user") {
        // The words as sent from this page (the gateway broadcasts no user message).
        stateOf(runId, sessionKey, at, turn);
        continue;
      }
      const stateName = typeof payload.state === "string" ? payload.state : "";
      const text = textOfContent(message?.content).slice(0, TEXT_CAP);
      if (stateName === "final") {
        const state = stateOfRun(message, at);
        if (state.open || state.card.stamp === "waiting") {
          closeCard(state, at);
          state.card.stamp = "done";
          state.card.result = firstLine(text) || state.card.result;
          if (text) {
            state.card.steps.push({ at, kind: "reply", text });
          }
        }
      } else if (stateName === "error" || stateName === "aborted") {
        const state = stateOfRun(message, at);
        if (state.open || state.card.stamp === "waiting") {
          closeCard(state, at);
          if (stateName === "error") {
            state.card.stamp = "failed";
            state.card.result =
              firstLine(text) ||
              firstLine(
                typeof (message as { errorMessage?: unknown })?.errorMessage === "string"
                  ? String((message as { errorMessage: string }).errorMessage)
                  : "",
              ) ||
              state.card.result;
            state.card.steps.push({ at, kind: "error", text: text || undefined });
          } else {
            state.card.stamp = "done";
            state.card.result = firstLine(text) || state.card.result;
          }
        }
      }
      continue;
    }

    if (frame.event === "sessions.changed") {
      const phase = typeof payload.phase === "string" ? payload.phase : "";
      if (!runId) {
        continue;
      }
      if (phase === "start") {
        stateOf(runId, sessionKey, at, turn);
      } else if (phase === "end") {
        const state = states.get(runId);
        if (state?.open) {
          closeCard(state, at);
          state.card.stamp = "done";
        }
      }
      continue;
    }

    if (frame.event === "exec.approval.requested" || frame.event === "plugin.approval.requested") {
      // The frame names a session, not a run: it waits on the run open there.
      const state = sessionKey ? openOnSession.get(sessionKey) : undefined;
      if (!state || !state.open) {
        continue;
      }
      const request = payload.request as Record<string, unknown> | undefined;
      const what =
        typeof request?.command === "string"
          ? request.command
          : typeof request?.packageName === "string"
            ? request.packageName
            : String(payload.id ?? "");
      const id = typeof payload.id === "string" ? payload.id : "";
      const kind = frame.event === "exec.approval.requested" ? "approval.exec" : "approval.plugin";
      state.approvals.set(id, what);
      state.waiting = { kind: "approval", itemId: id ? `${kind}:${id}` : undefined };
      state.card.waitingFor = state.waiting;
      state.card.result = firstLine(what) || state.card.result;
      state.card.steps.push({
        at,
        kind: "tool",
        verbKey: "activity.verbApprovalWait",
        object: what,
      });
      continue;
    }
    if (frame.event === "exec.approval.resolved" || frame.event === "plugin.approval.resolved") {
      const id = typeof payload.id === "string" ? payload.id : "";
      for (const state of states.values()) {
        if (state.approvals.delete(id) && state.waiting?.kind === "approval") {
          state.waiting = null;
          state.card.waitingFor = null;
        }
      }
    }
  }

  const cards: DiaryCard[] = [];
  for (const state of states.values()) {
    const card = state.card;
    if (SUBTASK_SESSION.test(card.sessionKey)) {
      continue;
    }
    if (state.open) {
      if (state.waiting) {
        card.stamp = "waiting";
      } else {
        card.stamp = "running";
        card.doing = doingOf(card.steps);
      }
    }
    const steps = card.steps.toSorted((a, b) => a.at - b.at);
    cards.push({ ...card, steps });
  }
  return cards.toSorted((a, b) => b.startMs - a.startMs);
}
