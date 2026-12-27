import { create, type StoreApi, type UseBoundStore } from "zustand";
import type { AgentId } from "../domain/ids.ts";
import {
  applyAgentEvent,
  botIdOfSessionKey,
  ensureRun,
  finishRun,
  settledRunId,
} from "../domain/run-steps.ts";
import type { Bot, FinalMessage, RunView, SessionRow } from "../domain/types.ts";
import {
  asObject,
  type ChatEventPayload,
  type GatewayFrame,
  type SessionMessagePayload,
} from "../gateway/frames.ts";

// What the UI knows about bots and their conversations (spec 9.5): the bot list, the session rows
// by key, the runs merged by runId, and the last final message per session. Every change goes
// through the pure functions of this file — `applyBotsFrame(state, frame) => state` and the
// `…Loaded` snapshots — so the fixture replays of the tests exercise exactly what the app runs.
// The run fold itself lives in `domain/run-steps.ts`; this file only routes frames at it.

export { botIdOfSessionKey };

export type BotsState = {
  /** From `agents.list`, in the order the gateway returned them. */
  bots: Bot[];
  defaultBotId: AgentId | null;
  agentsLoaded: boolean;
  /** Session rows by key, from `sessions.list` and `sessions.changed`. */
  rows: Record<string, SessionRow>;
  sessionsLoaded: boolean;
  /** Runs by id, in first-seen order per session (oldest first; the live one is last). */
  runs: Record<string, RunView>;
  runIdsBySession: Record<string, string[]>;
  /** The last final assistant message per session (chat `state:"final"`). */
  finals: Record<string, FinalMessage>;
  /** The tool events already taken as run events, as `runId#seq`, newest last. The gateway
   *  sends a run's tool events to the connection that started it AND mirrors each of them to
   *  every session subscriber: whichever copy arrives first is the one that counts. */
  toolEdges: string[];
};

export const EMPTY_BOTS_STATE: BotsState = {
  bots: [],
  defaultBotId: null,
  agentsLoaded: false,
  rows: {},
  sessionsLoaded: false,
  runs: {},
  runIdsBySession: {},
  finals: {},
  toolEdges: [],
};

/** Tool events remembered at once — far more than one turn has, few enough to scan. */
const MAX_TOOL_EDGES = 96;

/**
 * Marks the tool event `payload` as taken; null when it already was. An event without both a run
 * id and a seq has no identity to remember and is always taken.
 */
function takeToolEdge(state: BotsState, payload: Record<string, unknown>): BotsState | null {
  const runId = payload.runId;
  const seq = payload.seq;
  if (typeof runId !== "string" || typeof seq !== "number") {
    return state;
  }
  const edge = `${runId}#${seq}`;
  if (state.toolEdges.includes(edge)) {
    return null;
  }
  return { ...state, toolEdges: [...state.toolEdges.slice(1 - MAX_TOOL_EDGES), edge] };
}

const INJECTED_FAILURE_PREFIX = "⚠️ Agent failed before reply:";

/** The gateway-injected failure shape (spec erratum R2): provider `kaijibot`, no real run. */
export function isInjectedFailure(message: { provider?: string; content?: unknown }): boolean {
  if (message.provider !== "kaijibot") {
    return false;
  }
  if (Array.isArray(message.content)) {
    const first = asObject(message.content[0]);
    const text = typeof first?.text === "string" ? first.text : "";
    return text.startsWith(INJECTED_FAILURE_PREFIX);
  }
  return true;
}

function textOfContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const block of content) {
    const item = asObject(block);
    if (typeof item?.text === "string") {
      parts.push(item.text);
    }
  }
  return parts.join("");
}

function errorTextOfMessage(message: ChatEventPayload["message"]): string | undefined {
  const text = textOfContent(message?.content).trim();
  return text ? text.slice(0, 300) : undefined;
}

function applyChatEvent(state: BotsState, payload: ChatEventPayload): BotsState {
  const sessionKey = payload.sessionKey;
  if (!sessionKey) {
    return state;
  }
  const message = payload.message;
  if (payload.state === "delta") {
    // A stream the page did not see start — it opened or was reloaded mid-run — names its run
    // all the same: from its first words the run stands, so the reply's final has a block to
    // land on and the stop reaches that run (found 2026-12-26: neither happened, and the final
    // showed only through the streamed frame's copy in the rows). The clock is the first
    // words', not the turn's. A run the page knows is left alone: this is not a per-delta write.
    const runId = payload.runId;
    if (!runId || state.runs[runId]) {
      return state;
    }
    return {
      ...state,
      runs: ensureRun(state.runs, runId, sessionKey, message?.timestamp),
    };
  }
  if (payload.state === "final" && message) {
    const failed = isInjectedFailure(message);
    const text = textOfContent(message.content);
    let next: BotsState = {
      ...state,
      finals: {
        ...state.finals,
        [sessionKey]: {
          sessionKey,
          runId: payload.runId ?? null,
          text,
          at: typeof message.timestamp === "number" ? message.timestamp : Date.now(),
          failed,
        },
      },
    };
    if (failed && payload.runId) {
      // A failed run that never got a lifecycle still has to exist and be marked failed.
      next = { ...next, runs: ensureRun(next.runs, payload.runId, sessionKey, message.timestamp) };
      next = {
        ...next,
        runs: finishRun(next.runs, payload.runId, message.timestamp, "failed", text.slice(0, 300)),
      };
    } else if (payload.runId && !next.runs[payload.runId]) {
      // The page opened — or was reloaded — while the reply was ending: it saw no start and no
      // delta, and the lifecycle `end` (which comes first) named a run it did not know. A final
      // is a run's last word: the run stands as over, and the reply has its place on the list
      // until the gateway's row of it lands (found 2026-12-26: with streamed frames no longer
      // landing as rows, nothing showed it until then). A run the page knows is left to its own
      // lifecycle.
      next = {
        ...next,
        runs: finishRun(
          ensureRun(next.runs, payload.runId, sessionKey, message.timestamp),
          payload.runId,
          message.timestamp,
          "done",
        ),
      };
    }
    return next;
  }
  if (payload.state === "error" && payload.runId) {
    // A row's timestamp is where its call began; the call's own time says where it ended.
    const endedAt = endedAtOf(message);
    // A failure that names a run the page never saw start still has to be on the page. A slash
    // command runs no agent turn — no lifecycle comes for it — and when it fails the gateway
    // sends the reason in `errorMessage` with no message at all: only a run the page knew was
    // marked failed, and the command said nothing after the user's own words (found 2026-12-27).
    // The reason is not promised: a frame without it fails the run and names nothing.
    const reason = payload.errorMessage?.trim();
    const errorText = errorTextOfMessage(message) ?? (reason ? reason.slice(0, 300) : undefined);
    const known = ensureRun(state.runs, payload.runId, sessionKey);
    return {
      ...state,
      runs: finishRun(known, payload.runId, endedAt, "failed", errorText),
    };
  }
  if (payload.state === "aborted" && payload.runId) {
    const endedAt = endedAtOf(message);
    return { ...state, runs: finishRun(state.runs, payload.runId, endedAt, "aborted") };
  }
  return state;
}

function endedAtOf(message: ChatEventPayload["message"]): number | undefined {
  return typeof message?.timestamp === "number"
    ? message.timestamp +
        (typeof message.durationMs === "number" ? Math.max(0, message.durationMs) : 0)
    : undefined;
}

/**
 * A session whose run the page saw end although its row still says `running` — the gateway
 * never closes a stopped run (recorded 2026-12-22; `domain/bot-status.ts` says why that
 * matters). After a reload the runs the page watched are gone, and the transcript's last row
 * is what tells; this puts the ending back as a run, so every reader of the row sees it. The
 * same ending written twice changes nothing.
 */
export function applySessionSettled(
  state: BotsState,
  sessionKey: string,
  endedAt: number,
): BotsState {
  const runId = settledRunId(sessionKey);
  const startedAt = state.rows[sessionKey]?.startedAt ?? endedAt;
  // A run the page watched already ended this turn: its own block says how the turn went, and
  // the settled one would stand beside it (a stop on the live page, 2026-12-27: two 「已停止」
  // blocks for one turn). The settled ending is for a page that saw no run.
  const watched = Object.values(state.runs).some(
    (run) =>
      run.sessionKey === sessionKey &&
      run.runId !== runId &&
      run.state !== "running" &&
      (run.endedAt ?? run.startedAt ?? 0) >= startedAt,
  );
  if (watched) {
    return state;
  }
  const existing = state.runs[runId];
  if (existing && existing.startedAt === startedAt && existing.endedAt === endedAt) {
    return state;
  }
  const run: RunView = {
    runId,
    sessionKey,
    botId: botIdOfSessionKey(sessionKey) ?? undefined,
    startedAt,
    endedAt,
    state: "aborted",
    steps: [],
    children: [],
  };
  return { ...state, runs: { ...state.runs, [runId]: run } };
}

/**
 * The runs of a session that are over are forgotten. `/new` starts a new topic (2026-12-27): the
 * rows go and a divider stands at the top, but a run kept here put its block — and the reply its
 * final stood in for — back under the divider, and again above the first reply of the new topic.
 * A run still going is kept: it is the session's, and its own end settles it.
 */
export function forgetRunsBefore(state: BotsState, sessionKey: string): BotsState {
  let changed = false;
  const runs: Record<string, RunView> = {};
  for (const [runId, run] of Object.entries(state.runs)) {
    if (run.sessionKey === sessionKey && run.state !== "running") {
      changed = true;
      continue;
    }
    runs[runId] = run;
  }
  if (!changed) {
    return state;
  }
  const order = (state.runIdsBySession[sessionKey] ?? []).filter((runId) => runs[runId]);
  return {
    ...state,
    runs,
    runIdsBySession: { ...state.runIdsBySession, [sessionKey]: order },
  };
}

/** What the gateway's `emitSessionsChanged` puts around the row (the `sessions.changed` of the
 *  sessions methods); every other key of that payload is the row itself. */
const CHANGE_ENVELOPE_KEYS = new Set(["sessionKey", "reason", "ts", "compacted"]);

/**
 * Row fields a flat change frame states in full: when the frame leaves one out, the session no
 * longer has it (a cleared label or thinking level, a session reset back to idle). A plain merge
 * would keep the old value until the next full list.
 */
const FLAT_REPLACED_FIELDS: readonly (keyof SessionRow)[] = [
  "label",
  "thinkingLevel",
  "status",
  "startedAt",
  "endedAt",
  "runtimeMs",
];

function mergeRow(state: BotsState, raw: Record<string, unknown> | undefined): BotsState {
  // Two shapes reach this (both recorded live 2026-12-22): the chat pipeline nests the row under
  // `session` with its `key` (phase / runId / ts beside it); the sessions methods — create,
  // patch, reset, delete, send, compact — send the row's fields FLAT beside `sessionKey`, with
  // no `key` at all. The flat frames used to be dropped here, so a /think or /model pick never
  // reached the row until the next full list (which is why the composer kept its own copy).
  // The `session.message` and `session.tool` branches of applyBotsFrame pass the nested row.
  const nested = asObject(raw?.session);
  const changedKey = typeof raw?.sessionKey === "string" ? raw.sessionKey : "";
  if (!nested && raw?.reason === "delete" && changedKey && state.rows[changedKey]) {
    const rows = { ...state.rows };
    delete rows[changedKey];
    return { ...state, rows };
  }
  let rowRaw: Record<string, unknown> | undefined;
  let flat = false;
  if (nested) {
    rowRaw = nested;
  } else if (typeof raw?.key === "string" && raw.key) {
    rowRaw = raw;
  } else if (
    changedKey &&
    (typeof raw?.sessionId === "string" || typeof raw?.updatedAt === "number")
  ) {
    // A flat frame carries the row when the session still has one (a deleted one has none).
    rowRaw = {};
    for (const [key, value] of Object.entries(raw ?? {})) {
      if (!CHANGE_ENVELOPE_KEYS.has(key)) {
        rowRaw[key] = value;
      }
    }
    rowRaw.key = changedKey;
    flat = true;
  }
  if (!rowRaw || typeof rowRaw.key !== "string" || !rowRaw.key) {
    return state;
  }
  const row = rowRaw as unknown as SessionRow;
  const previous = state.rows[row.key];
  let merged: SessionRow = previous ? { ...previous, ...row, key: row.key } : row;
  if (flat && previous) {
    const stale = FLAT_REPLACED_FIELDS.filter((field) => !(field in row) && field in merged);
    if (stale.length > 0) {
      const next = { ...merged };
      for (const field of stale) {
        delete next[field];
      }
      merged = next;
    }
  }
  let next = { ...state, rows: { ...state.rows, [row.key]: merged } };
  // `sessions.changed` carries the run boundary too; treat it as a lifecycle for the run view.
  const phase = typeof raw?.phase === "string" ? raw.phase : undefined;
  const runId = typeof raw?.runId === "string" ? raw.runId : undefined;
  const ts = typeof raw?.ts === "number" ? raw.ts : undefined;
  if (runId) {
    if (phase === "start") {
      next = { ...next, runs: ensureRun(next.runs, runId, row.key, ts ?? merged.startedAt) };
    } else if (phase === "end") {
      next = { ...next, runs: ensureRun(next.runs, runId, row.key, merged.startedAt) };
      next = { ...next, runs: finishRun(next.runs, runId, ts ?? merged.endedAt, "done") };
    }
  }
  return next;
}

export function applyBotsFrame(state: BotsState, frame: GatewayFrame): BotsState {
  switch (frame.event) {
    case "agent": {
      const payload = asObject(frame.payload);
      if (payload?.stream === "tool") {
        const taken = takeToolEdge(state, payload);
        // The mirror of this event (below) may have been first.
        if (taken === null) {
          return state;
        }
        return { ...taken, runs: applyAgentEvent(taken.runs, payload as never) };
      }
      const runs = applyAgentEvent(state.runs, payload as never);
      return runs === state.runs ? state : { ...state, runs };
    }
    case "chat":
      return applyChatEvent(state, asObject(frame.payload) as ChatEventPayload);
    case "sessions.changed":
      return mergeRow(state, asObject(frame.payload) as Record<string, unknown>);
    case "session.message": {
      const payload = asObject(frame.payload) as SessionMessagePayload | null;
      if (
        payload?.session &&
        typeof (payload.session as Record<string, unknown>).key === "string"
      ) {
        return mergeRow(state, payload.session as Record<string, unknown>);
      }
      return state;
    }
    case "session.tool": {
      const payload = asObject(frame.payload);
      // A run's tool events reach only the connection that started it; every session subscriber
      // gets this mirror of them. A page opened — or reloaded — mid-run has the mirror alone, so
      // its run's steps take their arguments from it too.
      let next = state;
      if (payload?.stream === "tool") {
        const taken = takeToolEdge(state, payload);
        if (taken !== null) {
          next = { ...taken, runs: applyAgentEvent(taken.runs, payload as never) };
        }
      }
      if (
        payload?.session &&
        typeof (payload.session as Record<string, unknown>).key === "string"
      ) {
        return mergeRow(next, payload.session as Record<string, unknown>);
      }
      return next;
    }
    default:
      return state;
  }
}

export function applyAgentList(
  state: BotsState,
  loaded: { bots: Bot[]; defaultId: string | null },
): BotsState {
  return {
    ...state,
    bots: loaded.bots,
    defaultBotId: loaded.defaultId,
    agentsLoaded: true,
  };
}

/** The `sessions.list` snapshot replaces every row (the pull and the seq-gap re-pull, spec 9.7). */
export function applySessionSnapshot(state: BotsState, rows: SessionRow[]): BotsState {
  const rowsMap: Record<string, SessionRow> = {};
  for (const row of rows) {
    rowsMap[row.key] = row;
  }
  // A run that looked running but whose session is no longer running after the re-pull is dead
  // (the events of a dropped seq stretch are gone); an already finished run stays as it is.
  const runs: Record<string, RunView> = {};
  for (const run of Object.values(state.runs)) {
    const row = rowsMap[run.sessionKey];
    if (run.state === "running") {
      if (row?.status === "running") {
        runs[run.runId] = run;
      }
    } else {
      runs[run.runId] = run;
    }
  }
  const runIdsBySession: Record<string, string[]> = {};
  for (const [runId, run] of Object.entries(runs)) {
    const order = runIdsBySession[run.sessionKey] ?? [];
    runIdsBySession[run.sessionKey] = [...order, runId];
  }
  return { ...state, rows: rowsMap, runs, runIdsBySession, sessionsLoaded: true };
}

// ── The store (spec 9.5: pure functions above, the store is only a shell) ──────────────────

export type BotsActions = {
  agentList: (loaded: { bots: Bot[]; defaultId: string | null }) => void;
  sessionSnapshot: (rows: SessionRow[]) => void;
  ingest: (frame: GatewayFrame) => void;
  /** The page saw this session's run end; its row may still say `running` (applySessionSettled). */
  settleSession: (sessionKey: string, endedAt: number) => void;
  /** A new topic started in this session: its runs that are over are forgotten. */
  forgetRuns: (sessionKey: string) => void;
  reset: () => void;
};

export type BotsStore = BotsState & BotsActions;

export function createBotsStore(): UseBoundStore<StoreApi<BotsStore>> {
  return create<BotsStore>()((set) => ({
    ...EMPTY_BOTS_STATE,
    agentList: (loaded) => set((state) => applyAgentList(state, loaded)),
    sessionSnapshot: (rows) => set((state) => applySessionSnapshot(state, rows)),
    ingest: (frame) => set((state) => applyBotsFrame(state, frame)),
    settleSession: (sessionKey, endedAt) =>
      set((state) => applySessionSettled(state, sessionKey, endedAt)),
    forgetRuns: (sessionKey) => set((state) => forgetRunsBefore(state, sessionKey)),
    reset: () => set({ ...EMPTY_BOTS_STATE }),
  }));
}

export const useBotsStore = createBotsStore();
