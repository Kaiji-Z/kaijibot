import { asObject } from "../gateway/frames.ts";
import type { ChatMessageRow } from "../rpc/chat.ts";
import { replyMetaOf, type ReplyMeta } from "./reply-meta.ts";
import { botIdOfSessionKey } from "./run-steps.ts";
import {
  afterRemarks,
  buildTimeline,
  conversationUserRow,
  ENVELOPE_MARK_RE,
  isSyntheticTurn,
  normalizeForCompare,
  stripRowText,
  stripUserTurn,
  textOfContent,
  type BuildTimelineInput,
  type TimelineEntry,
} from "./timeline.ts";
import type {
  PendingTurn,
  RunState,
  RunView,
  StepView,
  ToolPart,
  WorkBlock,
  WorkPart,
} from "./types.ts";

// One turn's work, read off its transcript rows (spec §14.5). A turn is the user's row and
// everything up to their next one; its assistant rows become ordered parts — a `thinking` block
// is a thought, `text` is something the bot said on the way, `toolCall` a tool — and each
// `toolResult` row completes the tool call with its id. The same rows arrive while the turn
// runs, so what a reload rebuilds is what was watched. The run's own events (`RunView`) are
// laid over them for what is still in progress, and the result goes onto `buildTimeline`'s
// list: one block per turn that did something, the reply under it, and nothing twice.
//
// What the gateway does not send (live capture 2026-12-21, evidence R36): no `thinking` stream
// to a Control UI session, and with a low thinking level no thinking block in the rows either —
// so a thought is a time first and words only when the transcript kept them.

export type RowBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "toolCall"; id: string; name: string; args: Record<string, unknown> | null };

/** The content blocks of one assistant row, in order (history rows and live mirrors share the shape). */
export function contentBlocksOf(row: ChatMessageRow): RowBlock[] {
  const content = row.content;
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : [];
  }
  if (!Array.isArray(content)) {
    return [];
  }
  const blocks: RowBlock[] = [];
  for (const item of content) {
    const block = asObject(item);
    if (!block) {
      continue;
    }
    if (block.type === "text" && typeof block.text === "string") {
      blocks.push({ type: "text", text: block.text });
    } else if (block.type === "thinking") {
      const text =
        typeof block.thinking === "string"
          ? block.thinking
          : typeof block.text === "string"
            ? block.text
            : "";
      blocks.push({ type: "thinking", text });
    } else if (block.type === "toolCall" && typeof block.id === "string") {
      blocks.push({
        type: "toolCall",
        id: block.id,
        name: typeof block.name === "string" ? block.name : "",
        args: asObject(block.arguments),
      });
    }
  }
  return blocks;
}

// A tool whose call did not run because the command waits for the user (recorded 2026-12-21:
// `Approval required (id 530148ee, full 530148e…`).
const APPROVAL_REQUIRED_RE = /^\s*Approval required \(id ([A-Za-z0-9_-]+)/;

/** The approval a tool result waits for, when it waits for one. */
export function approvalIdOfResult(text: string): string | undefined {
  return APPROVAL_REQUIRED_RE.exec(text)?.[1];
}

/** `key=value` per argument, values shortened — the step detail's input line. */
export function argsTextOf(args: Record<string, unknown> | null): string {
  if (!args) {
    return "";
  }
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    parts.push(`${key}=${String(text).split("\n", 1)[0]?.slice(0, 80) ?? ""}`);
  }
  const line = parts.join(" ");
  return line ? line.slice(0, 200) : "";
}

export type Turn = { user: ChatMessageRow | null; rows: ChatMessageRow[] };

/**
 * Two assistant rows next to each other in time are saves of one model output when one of them
 * is words alone and unfinished (the gateway saves a streaming reply several times, each save
 * its own row without an id or a stop reason) and one's words begin with the other's; the
 * earlier row called no tool. What is kept is the transcript's own row — the one with the
 * thought, the stop reason and the call's time — with the longer text. (Live capture
 * 2026-12-22: the saved row of the final call stood before its own snapshots by timestamp, so
 * a fold that dropped any row a later row starts with threw the thought away.)
 */
function mergeSaves(earlier: ChatMessageRow, later: ChatMessageRow): ChatMessageRow | null {
  const earlierBlocks = contentBlocksOf(earlier);
  const laterBlocks = contentBlocksOf(later);
  if (earlierBlocks.some((block) => block.type === "toolCall")) {
    return null;
  }
  // A save is words alone AND unfinished. What the bot said between two tools is words alone
  // too, but that call ended on the tool (`stopReason: "toolUse"`) and stays in the block as
  // its own words — merging it with the call after it would hide it from the list.
  const isSave = (row: ChatMessageRow, blocks: RowBlock[]): boolean =>
    blocks.every((block) => block.type === "text") && row.stopReason === undefined;
  if (!isSave(earlier, earlierBlocks) && !isSave(later, laterBlocks)) {
    return null;
  }
  // Whitespace is laid out differently in a save and in the transcript's row (live capture
  // 2026-12-22: 「逐个结论：\n\n1.」 against 「逐个结论： 1.」); the words are what match.
  const wordsOf = (row: ChatMessageRow): string => normalizeForCompare(textOfContent(row.content));
  const earlierText = wordsOf(earlier);
  const laterText = wordsOf(later);
  if (
    earlierText &&
    laterText &&
    !earlierText.startsWith(laterText) &&
    !laterText.startsWith(earlierText)
  ) {
    return null;
  }
  const [base, other] = isSave(earlier, earlierBlocks) ? [later, earlier] : [earlier, later];
  // The longer words win; on a tie the transcript's own row keeps its layout. The base's other
  // blocks stay exactly as the row carried them (a thought is `thinking`, never `text`).
  const textRow = wordsOf(other).length > wordsOf(base).length ? other : base;
  const kept = (Array.isArray(base.content) ? base.content : []).filter(
    (block) => asObject(block)?.type !== "text",
  );
  return {
    ...base,
    content: [...kept, { type: "text", text: textOfContent(textRow.content) }],
  };
}

/** A row of the turns' work, or the place where a turn the gateway wrote for the model stood. */
type WorkItem = { kind: "row"; at: number; row: ChatMessageRow } | { kind: "boundary"; at: number };

const itemAt = (item: WorkItem): number => item.at;

/**
 * The rows a turn's work reads, in time order, with the gateway's own turns marked: the
 * conversation plus what tools returned (which the message list leaves out — a tool's result
 * is not something the bot said). Of the assistant rows, an empty placeholder is out, the
 * saves of one streaming reply are one row, and a row without words that carries a tool call
 * or a thought is not empty. A row with only its stop reason stays too: it is how the turn
 * ended — `aborted` when the user stopped it, `error` when the call was refused (recorded
 * 2026-12-22) — and after a reload it is the only trace of that.
 *
 * A user row that shows nothing (`conversationUserRow` → null: an evolution signal, the
 * follow-up after an async command) is a BOUNDARY. It renders no bubble, but it is where the
 * run before it ended and the next one began — the heartbeat runner answers it as a turn of
 * its own — so the reply before it stays that turn's reply (browser 2026-12-25: joined into
 * one turn, it was folded into the block after a reload and wore the hour in between as ⏱).
 */
function workItems(rows: ChatMessageRow[]): WorkItem[] {
  const items: WorkItem[] = [];
  for (const source of rows) {
    const row = conversationUserRow(source);
    if (row === null) {
      if (source.role === "user") {
        items.push({ kind: "boundary", at: source.timestamp ?? 0 });
      }
      continue;
    }
    const role = row.role ?? "";
    const kept =
      role === "toolResult"
        ? true
        : isSyntheticTurn(role, stripRowText(row))
          ? false
          : role !== "assistant" ||
            textOfContent(row.content).trim() !== "" ||
            contentBlocksOf(row).some((block) => block.type !== "text") ||
            row.stopReason === "aborted" ||
            row.stopReason === "error";
    if (kept) {
      items.push({ kind: "row", at: row.timestamp ?? 0, row });
    }
  }
  const byTime = items.toSorted((a, b) => itemAt(a) - itemAt(b));
  const out: WorkItem[] = [];
  for (const item of byTime) {
    const previous = out.at(-1);
    const merged =
      item.kind === "row" &&
      item.row.role === "assistant" &&
      previous?.kind === "row" &&
      previous.row.role === "assistant"
        ? mergeSaves(previous.row, item.row)
        : null;
    if (merged && previous && previous.kind === "row") {
      out[out.length - 1] = { kind: "row", at: previous.at, row: merged };
    } else {
      out.push(item);
    }
  }
  return out;
}

function workRows(rows: ChatMessageRow[]): ChatMessageRow[] {
  return workItems(rows).flatMap((item) => (item.kind === "row" ? [item.row] : []));
}

/**
 * A session's rows split into turns: the user's own row opens one; the copy the gateway
 * re-persists of it seconds later (the same words in the transcript envelope) does not — but
 * only behind the gateway's own echo of the words, a row without the envelope. A stored turn is
 * never the original: after a reload every row is stored, and two turns with the same words are
 * two (the second used to be swallowed, 2026-12-27). Rows above the first user row (history is
 * the last 50) are a turn of their own. A turn the gateway wrote for the model opens one too,
 * with no user row (see `workItems`).
 */
export function turnsOf(rows: ChatMessageRow[]): Turn[] {
  const turns: Turn[] = [];
  let orphan: Turn | null = null;
  let lastUserText: string | null = null;
  let lastUserRowEchoed = false;
  for (const item of workItems(rows)) {
    if (item.kind === "boundary") {
      const last = turns.at(-1);
      // Only where there is a turn to end: above the first user row the rows are the
      // orphan's, and two boundaries in a row open one turn, not two.
      if (last && (last.user !== null || last.rows.length > 0)) {
        turns.push({ user: null, rows: [] });
      }
      continue;
    }
    const row = item.row;
    if (row.role === "user") {
      const raw = textOfContent(row.content);
      const text = stripUserTurn(raw);
      const enveloped = ENVELOPE_MARK_RE.test(raw);
      if (enveloped && lastUserRowEchoed && lastUserText === text) {
        continue;
      }
      turns.push({ user: row, rows: [] });
      lastUserText = text;
      lastUserRowEchoed = !enveloped;
      continue;
    }
    const turn = turns.at(-1);
    if (turn) {
      turn.rows.push(row);
    } else {
      if (!orphan) {
        orphan = { user: null, rows: [] };
      }
      orphan.rows.push(row);
    }
  }
  return orphan ? [orphan, ...turns] : turns;
}

/**
 * The words a retry re-sends (§5.11 step 6): the last thing the user said — unless the bot
 * said something after it. What a failed turn leaves behind is not the bot saying something:
 * the empty assistant row of a refused call, a call with no words, a tool's result (recorded
 * 2026-12-22: such a row stood under the error card and hid its retry button).
 */
export function retryTextOf(rows: ChatMessageRow[]): string | null {
  const kept = workRows(rows);
  for (let index = kept.length - 1; index >= 0; index -= 1) {
    const row = kept[index];
    if (row.role === "user") {
      return stripUserTurn(textOfContent(row.content)).trim() || null;
    }
    if (row.role === "toolResult") {
      continue;
    }
    if (row.role === "assistant" && textOfContent(row.content).trim() === "") {
      continue;
    }
    return null;
  }
  return null;
}

/**
 * The words 重新生成 re-sends (chat-parity C1): those of the turn the LAST reply answered. The
 * reply has to be the last thing on the timeline — the user's words after it wait for an answer
 * of their own — and it has to have words: a turn that left none is a failed turn's, and its
 * 重试 is `retryTextOf`. A retry's rule (nothing said after the user's words) could never offer
 * this: the reply is what was said. Asking again takes nothing away; the reply stays.
 */
export function regenerateTextOf(rows: ChatMessageRow[]): string | null {
  const turn = turnsOf(rows).at(-1);
  if (!turn?.user) {
    return null;
  }
  const last = turn.rows.at(-1);
  if (!last || last.role !== "assistant" || textOfContent(last.content).trim() === "") {
    return null;
  }
  return stripUserTurn(textOfContent(turn.user.content)).trim() || null;
}

/**
 * The words 编辑 fills the box with (chat-parity C2): those of the last turn the user sent,
 * answered or not — the unanswered one is the turn most worth changing, and what leaves the box
 * afterwards is a new turn (the old words stay; a rewind would rewrite what is stored). The
 * last turn has to be the user's own: rows the gateway wrote for the model are nobody's words
 * to hand back.
 */
export function editTextOf(rows: ChatMessageRow[]): string | null {
  const turn = turnsOf(rows).at(-1);
  if (!turn?.user) {
    return null;
  }
  return stripUserTurn(textOfContent(turn.user.content)).trim() || null;
}

/**
 * The model calls behind one reply: the reply's own row and, back from it, every call of the
 * same reply. A call that made tools is the reply still working; a call that made none is a
 * reply itself and ends the one before it — whatever answers after it was triggered by
 * something else (the evaluation of an evolution signal, under the same user message).
 * `turnRows` are the reply's turn as `turnsOf` kept it; a reply that is not among them has
 * no calls here. (Read off the turn as a whole, a second reply showed both replies' spend —
 * browser, 2026-12-25.)
 */
export function callsOfReply(turnRows: ChatMessageRow[], reply: ChatMessageRow): ChatMessageRow[] {
  const calls: ChatMessageRow[] = [];
  for (let index = turnRows.indexOf(reply); index >= 0; index -= 1) {
    const row = turnRows[index];
    if (row?.role !== "assistant") {
      continue;
    }
    if (row !== reply && !contentBlocksOf(row).some((block) => block.type === "toolCall")) {
      break;
    }
    calls.unshift(row);
  }
  return calls;
}

export type TurnWork = {
  parts: WorkPart[];
  /** The reply: the last row's text when the row ends the turn. */
  final: string | null;
  finalRow: ChatMessageRow | null;
  /** A tool call, or a thought the transcript kept: worth a block. */
  hasWork: boolean;
  /** The turn ended by a stop (its last call carries `stopReason: "aborted"`). */
  aborted: boolean;
  /** The turn ended in a refused call (`stopReason: "error"`), with the provider's words. */
  failed: boolean;
  errorText?: string;
  /** The time the model spent before its output (ms), where the rows say. */
  thinkingMs: number;
  startedAt?: number;
  endedAt?: number;
};

/**
 * The parts of one turn from its rows. The rows of a turn with tool calls carry no real times
 * (16 ms apart in a capture), so the clock walks the calls: a row's `durationMs` is its model
 * call, the call's end is where its tools begin, and a thought's time is the call that precedes
 * a tool — an upper bound, since the transcript does not say where thinking ended.
 */
export function workOfTurn(rows: ChatMessageRow[]): TurnWork {
  const parts: WorkPart[] = [];
  const results = new Map<string, { text: string; isError: boolean; at: number; name: string }>();
  for (const row of rows) {
    if (row.role === "toolResult" && row.toolCallId) {
      results.set(row.toolCallId, {
        text: textOfContent(row.content),
        isError: row.isError === true,
        at: row.timestamp ?? 0,
        name: row.toolName ?? "",
      });
    }
  }
  const calls = rows.filter((row) => row.role === "assistant");
  let cursor: number | undefined = rows[0]?.timestamp;
  let lastEnd: number | undefined;
  const mark = (value: number | undefined) => {
    if (value !== undefined && Number.isFinite(value) && value > 0) {
      cursor = Math.max(cursor ?? 0, value);
      lastEnd = Math.max(lastEnd ?? 0, value);
    }
  };
  let final: string | null = null;
  let finalRow: ChatMessageRow | null = null;
  const called = new Set<string>();
  calls.forEach((row, index) => {
    const blocks = contentBlocksOf(row);
    const endsInTools = row.stopReason === "toolUse";
    const duration =
      typeof row.durationMs === "number" && row.durationMs > 0 ? row.durationMs : undefined;
    const callStart = cursor ?? row.timestamp;
    const callEnd =
      duration !== undefined && callStart !== undefined ? callStart + duration : undefined;
    mark(row.timestamp);
    mark(callEnd);
    const thinking = blocks
      .filter((block) => block.type === "thinking")
      .map((block) => block.text)
      .join("\n\n")
      .trim();
    const toolCalls = blocks.filter((block) => block.type === "toolCall");
    // Every model call thinks first; the transcript keeps the words only sometimes.
    if (thinking || toolCalls.length > 0) {
      parts.push({
        kind: "thinking",
        text: thinking,
        live: false,
        startedAt: callStart,
        endedAt: callEnd,
      });
    }
    const text = blocks
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("");
    if (text) {
      if (index === calls.length - 1 && !endsInTools) {
        final = text;
        finalRow = row;
      } else {
        parts.push({ kind: "text", text, live: false });
      }
    }
    for (const call of toolCalls) {
      called.add(call.id);
      const result = results.get(call.id);
      const approvalId = result ? approvalIdOfResult(result.text) : undefined;
      const startedAt = callEnd ?? row.timestamp;
      const endedAt =
        result && !approvalId && result.at >= (startedAt ?? 0) ? result.at : undefined;
      mark(endedAt);
      parts.push({
        kind: "tool",
        callId: call.id,
        name: call.name || result?.name || "",
        args: call.args,
        argsText: argsTextOf(call.args),
        startedAt,
        endedAt,
        status: result ? (approvalId ? "waiting" : result.isError ? "error" : "done") : "done",
        result: result?.text,
        isError: result?.isError,
        approvalId,
      });
    }
  });
  // A result whose call fell outside the window still counts as work.
  for (const [callId, result] of results) {
    if (!called.has(callId)) {
      parts.push({
        kind: "tool",
        callId,
        name: result.name,
        args: null,
        argsText: "",
        endedAt: result.at || undefined,
        status: result.isError ? "error" : "done",
        result: result.text,
        isError: result.isError,
      });
    }
  }
  const thinkingMs = parts.reduce((sum, part) => {
    if (part.kind !== "thinking" || part.startedAt === undefined || part.endedAt === undefined) {
      return sum;
    }
    return sum + Math.max(0, part.endedAt - part.startedAt);
  }, 0);
  // How the turn ended, where its last call says: an aborted call leaves a row with only its
  // stop reason; a refused one also the provider's words.
  const last = calls.at(-1);
  const errorText =
    last?.stopReason === "error" ? last.errorMessage?.trim() || undefined : undefined;
  return {
    parts,
    final,
    finalRow,
    hasWork: parts.some((part) => part.kind !== "text"),
    aborted: last?.stopReason === "aborted",
    failed: last?.stopReason === "error",
    errorText,
    thinkingMs,
    startedAt: rows[0]?.timestamp,
    endedAt: lastEnd,
  };
}

/** A turn that is still running: what has no result yet is in progress. */
export function liveParts(parts: WorkPart[]): WorkPart[] {
  return parts.map((part) =>
    part.kind === "tool" && part.status === "done" && part.result === undefined
      ? { ...part, status: "running" }
      : part,
  );
}

function callIdOfStep(step: StepView): string {
  return step.id.includes(":") ? step.id.slice(step.id.indexOf(":") + 1) : step.id;
}

function stepOfCall(run: RunView, callId: string): StepView | undefined {
  return (
    run.steps.find((step) => step.id === `tool:${callId}`) ??
    run.steps.find((step) => step.id === `command:${callId}`)
  );
}

/** The tool calls of a turn as step views, so the run's summary counts them. */
export function stepsOfParts(parts: WorkPart[]): StepView[] {
  const steps: StepView[] = [];
  for (const part of parts) {
    if (part.kind !== "tool") {
      continue;
    }
    steps.push({
      id: `tool:${part.callId}`,
      kind: part.stepKind ?? "tool",
      toolName: part.name || undefined,
      title: part.title,
      target: part.target,
      startedAt: part.startedAt ?? 0,
      endedAt: part.endedAt,
      status: part.status === "running" ? "running" : "done",
      isError: part.status === "error" || part.isError === true,
      argsSummary: part.argsText || undefined,
    });
  }
  return steps;
}

/** A run whose rows are not here (a session the page does not read): its steps are its parts. */
export function partsFromRun(run: RunView): ToolPart[] {
  const parts: ToolPart[] = [];
  const seen = new Set<string>();
  for (const step of run.steps) {
    const callId = callIdOfStep(step);
    if (seen.has(callId)) {
      continue;
    }
    seen.add(callId);
    parts.push({
      kind: "tool",
      callId,
      name: step.toolName ?? "",
      args: null,
      argsText: step.argsSummary ?? "",
      title: step.title,
      stepKind: step.kind,
      target: step.target,
      startedAt: step.startedAt || undefined,
      endedAt: step.endedAt,
      status:
        run.state === "running" && step.status === "running"
          ? "running"
          : step.isError
            ? "error"
            : "done",
      isError: step.isError,
    });
  }
  return parts;
}

/**
 * The run's events laid over its turn's rows: a tool's exact times and state, a title the
 * gateway wrote, and a tool the rows do not carry yet (its call started before the row landed).
 */
export function partsWithRun(parts: WorkPart[], run: RunView): WorkPart[] {
  const next = parts.map((part): WorkPart => {
    if (part.kind !== "tool") {
      return part;
    }
    const step = stepOfCall(run, part.callId);
    if (!step) {
      return part;
    }
    // A tool parked for an approval stays parked — the run's own end of that item says
    // 「blocked」, which the step fold reads as an error.
    const status =
      part.status === "waiting"
        ? part.status
        : run.state === "running" && step.status === "running"
          ? "running"
          : step.isError || part.status === "error"
            ? "error"
            : "done";
    return {
      ...part,
      status,
      title: part.title ?? step.title,
      stepKind:
        part.stepKind ?? (step.kind === "tool" || step.kind === "command" ? undefined : step.kind),
      target: part.target ?? step.target,
      startedAt: (step.startedAt || undefined) ?? part.startedAt,
      endedAt: status === "running" ? undefined : (step.endedAt ?? part.endedAt),
      argsText: part.argsText || step.argsSummary || "",
      isError: status === "error" ? true : part.isError,
    };
  });
  const known = new Set(next.flatMap((part) => (part.kind === "tool" ? [part.callId] : [])));
  for (const part of partsFromRun(run)) {
    if (!known.has(part.callId)) {
      next.push(part);
    }
  }
  return next;
}

function thinkingMsOf(parts: WorkPart[]): number {
  return parts.reduce((sum, part) => {
    if (part.kind !== "thinking" || part.startedAt === undefined || part.endedAt === undefined) {
      return sum;
    }
    return sum + Math.max(0, part.endedAt - part.startedAt);
  }, 0);
}

export type WorkTimelineInput = BuildTimelineInput & {
  sessionKey?: string | null;
  /** The session row says a run is in flight and the page never saw its events. */
  sessionRunning?: boolean;
  /** The message the user just sent, shown before the gateway echoes it (spec §14.5). */
  pendingTurn?: PendingTurn | null;
  /** The reply-metadata display (ⓘ) is on: each reply entry carries the meta of its own calls. */
  replyMeta?: boolean;
  /** The session's context window (SessionRow.contextTokens), shown beside the reply's context. */
  contextTokens?: number;
};

type ActivityEntry = Extract<TimelineEntry, { kind: "activity" }>;
type MessageEntry = Extract<TimelineEntry, { kind: "message" }>;

/** Whether a message entry is the screen's copy of this row (by id when both have one). */
function isRowOf(entry: MessageEntry, row: ChatMessageRow): boolean {
  if (entry.messageId && row.messageId) {
    return entry.messageId === row.messageId;
  }
  return entry.role === row.role && entry.at === (row.timestamp ?? 0);
}

/**
 * Whether a message entry is a turn's reply. By row when it can be; the entry may also be one
 * of the reply's streaming saves (words alone, no id, its own time — see `mergeSaves`), so the
 * words decide then.
 */
function isReplyOf(entry: MessageEntry, work: TurnWork | undefined): boolean {
  const row = work?.finalRow;
  if (!row) {
    return false;
  }
  return (
    isRowOf(entry, row) ||
    normalizeForCompare(entry.text) === normalizeForCompare(textOfContent(row.content))
  );
}

/**
 * `buildTimeline`'s list with each turn's work in place (spec §14.5): a turn that called a
 * tool, or thought in words, gets one block right after the user's message — the run's own when
 * the page watched it, one read off the rows when it did not — carrying every part in order,
 * and only its reply stays a message below. A message just sent is on the list at once.
 */
export function buildWorkTimeline(input: WorkTimelineInput): TimelineEntry[] {
  const base = buildTimeline(input);
  const turns = turnsOf(input.rows);
  const works = turns.map((turn) => workOfTurn(turn.rows));
  const orphanFirst = turns.length > 0 && turns[0]?.user === null;

  const turnOfUser = (entry: MessageEntry): number =>
    turns.findIndex((turn) => turn.user !== null && isRowOf(entry, turn.user));
  const noTurn = -1;

  /**
   * The turn a run ran in: the first turn with a row at or after the run's start. A turn the
   * gateway wrote for the model ends the turn before it, and the run it started belongs to
   * the next one — wherever the list had the reader's cursor when the block came up. A run
   * with no start yet (or none its rows follow) is placed by the cursor, as before.
   */
  const turnOfRun = (run: RunView): number | undefined => {
    const startedAt = run.startedAt;
    if (startedAt === undefined || !(startedAt > 0)) {
      return undefined;
    }
    const index = turns.findIndex((turn) =>
      turn.rows.some((row) => (row.timestamp ?? 0) >= startedAt),
    );
    return index >= 0 ? index : undefined;
  };

  // Pass 1: which turn each run's block runs in, and how many each turn has.
  const runsInTurn = new Map<number, number>();
  const turnOfRunEntry = new Map<ActivityEntry, number>();
  let cursorTurn = orphanFirst ? 0 : noTurn;
  for (const entry of base) {
    if (entry.kind === "message") {
      if (entry.role === "user") {
        cursorTurn = turnOfUser(entry);
      }
      continue;
    }
    const index = turnOfRun(entry.run) ?? cursorTurn;
    turnOfRunEntry.set(entry, index);
    runsInTurn.set(index, (runsInTurn.get(index) ?? 0) + 1);
  }
  const runsSorted = base
    .filter((entry): entry is ActivityEntry => entry.kind === "activity")
    .toSorted((a, b) => (a.run.startedAt ?? 0) - (b.run.startedAt ?? 0));

  const workOfRun = (index: number, entry: ActivityEntry): TurnWork | null => {
    const work = works[index];
    if (!work || (runsInTurn.get(index) ?? 0) < 2) {
      return work ?? null;
    }
    // Two runs in one turn: each reads the rows from its own start to the next run's.
    const mine = runsSorted.filter((candidate) => turnOfRunEntry.get(candidate) === index);
    const position = mine.indexOf(entry);
    const from = entry.run.startedAt ?? 0;
    const until = position + 1 < mine.length ? (mine[position + 1]?.run.startedAt ?? 0) : Infinity;
    const rows = turns[index]?.rows ?? [];
    return workOfTurn(
      rows.filter((row) => {
        const at = row.timestamp ?? 0;
        return position === 0 ? at < until : at >= from && at < until;
      }),
    );
  };

  // Pass 2: the list itself.
  const out: TimelineEntry[] = [];
  const turnOfOut: number[] = [];
  /** The transcript row behind each message entry on the list (the replies' metadata read it). */
  const rowOfOut: Array<ChatMessageRow | undefined> = [];
  const anchors = new Map<number, number>();
  /** The time a turn took, for the reply of a turn whose block left nothing to show. */
  const durations = new Map<number, number>();
  /** The messages standing in for a reply whose row has not landed yet: the time is theirs too. */
  const standingIn = new Set<MessageEntry>();
  /** The turns whose reply is on the list already. */
  const replied = new Set<number>();
  cursorTurn = orphanFirst ? 0 : noTurn;
  for (const entry of base) {
    if (entry.kind === "message" && entry.role === "user") {
      cursorTurn = turnOfUser(entry);
      out.push(entry);
      turnOfOut.push(cursorTurn);
      rowOfOut.push(cursorTurn >= 0 ? (turns[cursorTurn]?.user ?? undefined) : undefined);
      anchors.set(cursorTurn, out.length);
      continue;
    }
    if (entry.kind === "message") {
      const order =
        cursorTurn >= 0
          ? [cursorTurn, ...turns.map((_, index) => index)]
          : turns.map((_, index) => index);
      let found = noTurn;
      let row: ChatMessageRow | undefined;
      for (const index of order) {
        const work = works[index];
        // The reply first: its entry on the page may be one of its streaming saves.
        row = work && isReplyOf(entry, work) ? (work.finalRow ?? undefined) : undefined;
        if (!row) {
          row = turns[index]?.rows.find(
            (candidate) => candidate.role === "assistant" && isRowOf(entry, candidate),
          );
        }
        if (row) {
          found = index;
          break;
        }
      }
      const work = found >= 0 ? works[found] : undefined;
      // What the block carries is not said twice: of a turn with work, only the reply stays.
      if (work?.hasWork && row !== work.finalRow) {
        continue;
      }
      // The reply is said once: a later save of it that the message list kept beside the row
      // steps aside for the first copy on the list.
      if (row && row === work?.finalRow) {
        if (replied.has(found)) {
          continue;
        }
        replied.add(found);
      }
      if (found >= 0) {
        cursorTurn = found;
      }
      out.push(entry);
      turnOfOut.push(found);
      rowOfOut.push(row);
      continue;
    }
    // The turn pass 1 counted this block in (`turnOfRun`, the cursor only as its fallback).
    const index = turnOfRun(entry.run) ?? cursorTurn;
    const work = index >= 0 ? workOfRun(index, entry) : null;
    const parts = work ? partsWithRun(work.parts, entry.run) : partsFromRun(entry.run);
    // A turn that only answered leaves no block once it is over — its time goes on the reply
    // (spec §14.5). A failure keeps the block for its card; an aborted one keeps what was said.
    if (entry.run.state === "done" && parts.length === 0) {
      const startedAt = entry.run.startedAt ?? work?.startedAt;
      const endedAt = entry.run.endedAt ?? work?.endedAt;
      if (index >= 0 && startedAt !== undefined && endedAt !== undefined && endedAt > startedAt) {
        durations.set(index, endedAt - startedAt);
      }
      // Until the gateway's row of the reply lands, the final IS the reply: a message where
      // the streamed bubble stood. Under a block it read 「处理 · N 秒」 for a moment and
      // moved when the row came (found 2026-12-26, once streamed frames stopped landing as
      // rows of their own).
      if (entry.final) {
        out.push({
          kind: "message",
          role: "assistant",
          text: entry.final,
          at: endedAt ?? startedAt ?? 0,
          messageId: null,
          failed: false,
        });
        standingIn.add(out[out.length - 1] as MessageEntry);
        turnOfOut.push(index);
        rowOfOut.push(undefined);
      }
      continue;
    }
    const block: WorkBlock = {
      state: entry.run.state,
      queued: false,
      startedAt: entry.run.startedAt ?? work?.startedAt,
      endedAt: entry.run.endedAt ?? work?.endedAt,
      parts,
      thinkingMs: Math.max(entry.run.thinkingMs ?? 0, thinkingMsOf(parts)),
    };
    // The stream's final opens with the words the block says as its step lines (the gateway
    // glues a run's words together): the reply under the block is what comes after them.
    const remarks = parts.flatMap((part) => (part.kind === "text" ? [part.text] : []));
    const final = entry.final === null ? null : afterRemarks(entry.final, remarks);
    out.push({ ...entry, final: final === "" ? null : final, block });
    turnOfOut.push(index);
    // A block has no row behind it; the slot keeps `rowOfOut` aligned with `out` (a reply
    // after a block once read the next reply's row through the gap).
    rowOfOut.push(undefined);
  }

  const result = [...out];
  const lastTurn = turns.length - 1;
  // A turn that did its work before this page watched gets a block read off its rows. So does
  // one that failed or was stopped: its card and its mark are the same after a reload as they
  // were while it ran (spec §14.5).
  for (let index = turns.length - 1; index >= 0; index--) {
    const work = works[index];
    const turn = turns[index];
    if (!work || !turn || (!work.hasWork && !work.failed && !work.aborted)) {
      continue;
    }
    if ((runsInTurn.get(index) ?? 0) > 0) {
      continue;
    }
    // With the session still busy and no reply yet, the turn is the one in progress.
    const running =
      input.sessionRunning === true &&
      index === lastTurn &&
      work.final === null &&
      !work.failed &&
      !work.aborted;
    const state: RunState = running
      ? "running"
      : work.failed
        ? "failed"
        : work.aborted
          ? "aborted"
          : "done";
    const parts = running ? liveParts(work.parts) : work.parts;
    const runId = `history:${turn.user?.messageId ?? turn.user?.timestamp ?? turn.rows[0]?.timestamp ?? index}`;
    const sessionKey = input.sessionKey ?? "";
    const run: RunView = {
      runId,
      sessionKey,
      botId: botIdOfSessionKey(sessionKey) ?? undefined,
      startedAt: work.startedAt,
      endedAt: running ? undefined : work.endedAt,
      state,
      errorText: work.errorText,
      steps: stepsOfParts(parts),
      children: [],
      thinkingMs: work.thinkingMs,
    };
    const entry: ActivityEntry = {
      kind: "activity",
      runId,
      run,
      final: null,
      block: {
        state: run.state,
        queued: false,
        startedAt: run.startedAt,
        endedAt: run.endedAt,
        parts,
        thinkingMs: work.thinkingMs,
      },
    };
    let at = anchors.get(index);
    if (at === undefined) {
      const first = turnOfOut.indexOf(index);
      if (first >= 0) {
        at = first;
      } else {
        let lastBefore = -1;
        for (let position = 0; position < turnOfOut.length; position += 1) {
          const owner = turnOfOut[position];
          if (owner !== undefined && owner >= 0 && owner < index) {
            lastBefore = position;
          }
        }
        at = lastBefore + 1;
      }
    }
    result.splice(at, 0, entry);
    turnOfOut.splice(at, 0, index);
    rowOfOut.splice(at, 0, undefined);
  }

  // The time of a turn that left no block goes on its reply. A run this page watched says it;
  // a turn read off the rows (after a reload — runs live in memory only) says it with its
  // reply's own `durationMs` (recorded 2026-12-22 03:33: the footnote vanished on reload).
  //
  // The reply-metadata display (ⓘ) goes on every reply, each off its own model calls
  // (`callsOfReply`) — a turn can hold two replies, and neither spent what the other did.
  result.forEach((entry, position) => {
    const index = turnOfOut[position];
    if (index === undefined || entry.kind !== "message") {
      return;
    }
    const work = works[index];
    // A reply standing in for its row is the turn's reply already — its time goes on it now, not
    // a moment later when the row lands (the footnote used to pop in).
    const isReply = isReplyOf(entry, work) || standingIn.has(entry);
    let duration: number | undefined;
    if (isReply) {
      const fromRows =
        work &&
        !work.hasWork &&
        work.startedAt !== undefined &&
        work.endedAt !== undefined &&
        work.endedAt > work.startedAt
          ? work.endedAt - work.startedAt
          : undefined;
      duration = durations.get(index) ?? fromRows;
    }
    let meta: ReplyMeta | undefined;
    if (input.replyMeta && entry.role === "assistant") {
      // The reply's entry may be one of its streaming saves (words alone, no id): then the row
      // behind it is the reply's own, the one that ended the turn.
      const row = rowOfOut[position] ?? (isReply ? work?.finalRow : undefined);
      meta = row ? replyMetaOf(callsOfReply(turns[index]?.rows ?? [], row)) : undefined;
      if (meta) {
        meta.contextWindow = input.contextTokens;
      }
    }
    if (duration !== undefined || meta !== undefined) {
      result[position] = {
        ...entry,
        ...(duration !== undefined ? { durationMs: duration } : {}),
        ...(meta ? { meta } : {}),
      };
    }
  });

  // A message just sent is on the list at once: the user's words, and a block that says the
  // gateway has them — until the run it started is on the list itself.
  const pending = input.pendingTurn ?? null;
  if (pending) {
    const queuedId = `pending:${pending.localId}`;
    const onList = result.some(
      (entry) =>
        entry.kind === "activity" && (entry.runId === pending.runId || entry.runId === queuedId),
    );
    // The gateway's own row of the message has landed (the store marks that by arrival, never
    // by the clock): it is the newest turn that reads the same.
    let wordsTurn = noTurn;
    for (let index = 0; index < turns.length; index += 1) {
      const user = turns[index]?.user;
      if (
        user &&
        normalizeForCompare(stripUserTurn(textOfContent(user.content))) ===
          normalizeForCompare(pending.text)
      ) {
        wordsTurn = index;
      }
    }
    const echoedTurn = pending.echoed ? wordsTurn : noTurn;
    // The gateway's row landed and the turn is over, and the page never saw the run: over.
    const settled = echoedTurn >= 0 && works[echoedTurn]?.final !== null;
    // A queued message starts a run the page cannot name: the run belongs to the message's own
    // turn.
    const started = echoedTurn >= 0 && (runsInTurn.get(echoedTurn) ?? 0) > 0;
    // The run the send started is the page's own and says what is happening.
    const ownRunRunning =
      pending.runId !== null &&
      input.runs.some((run) => run.runId === pending.runId && run.state === "running");
    // That run is on the list and the gateway's row of the words has not landed: a context
    // recovery announces the turn before the engine writes the message to the session (the lab,
    // 2026-12-28, the first turn of a new session), and the words left the page for the length
    // of the recovery, the block standing alone. They stay in front of the block; the row takes
    // over when it lands. A row that reads the same is the words already — never twice.
    if (onList && ownRunRunning && !pending.echoed && !pending.steer && wordsTurn < 0) {
      const at = result.findIndex(
        (entry) =>
          entry.kind === "activity" && (entry.runId === pending.runId || entry.runId === queuedId),
      );
      result.splice(Math.max(at, 0), 0, {
        kind: "message",
        role: "user",
        text: pending.text,
        at: pending.at,
        messageId: null,
        failed: false,
        pending: true,
      });
    }
    if (!onList && !started && !settled) {
      if (!pending.echoed) {
        result.push({
          kind: "message",
          role: "user",
          text: pending.text,
          at: pending.at,
          messageId: null,
          failed: false,
          pending: true,
        });
      }
      const runId = pending.runId ?? queuedId;
      // A steer joins the turn in progress: its words stand alone, with no turn queued for them.
      if (pending.steer) {
        return result;
      }
      // A turn that only answered leaves no block once it ended, and in the moment between its
      // end and its final that is no reason for a stand-in to say 「等待开始」 over it (found
      // 2026-12-26).
      if (pending.runId !== null && input.runs.some((run) => run.runId === pending.runId)) {
        return result;
      }
      const sessionKey = input.sessionKey ?? "";
      result.push({
        kind: "activity",
        runId,
        run: {
          runId,
          sessionKey,
          botId: botIdOfSessionKey(sessionKey) ?? undefined,
          state: "running",
          steps: [],
          children: [],
        },
        final: null,
        block: {
          state: "running",
          queued: true,
          startedAt: pending.at,
          parts: [],
          thinkingMs: 0,
        },
      });
    }
  }
  return result;
}

/** The blocks on a work timeline, oldest first (the page's 「what is running」 reads these). */
export function blocksOf(entries: TimelineEntry[]): ActivityEntry[] {
  return entries.filter((entry): entry is ActivityEntry => entry.kind === "activity");
}
