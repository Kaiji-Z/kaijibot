import { create, type StoreApi, type UseBoundStore } from "zustand";
import type { AgentId } from "../domain/ids.ts";
import type {
  Bot,
  FinalMessage,
  RunView,
  RunState,
  SessionRow,
  StepView,
} from "../domain/types.ts";
import {
  asObject,
  type AgentEventPayload,
  type ChatEventPayload,
  type GatewayFrame,
  type SessionMessagePayload,
} from "../gateway/frames.ts";

// What the UI knows about bots and their conversations (spec 9.5): the bot list, the session rows
// by key, the runs merged by runId, and the last final message per session. Every change goes
// through the pure functions of this file — `applyBotsFrame(state, frame) => state` and the
// `…Loaded` snapshots — so the fixture replays of the tests exercise exactly what the app runs.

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
};

/** `agent:<id>:<rest>` → `<id>`; anything else (rooms, channels) has no bot in the key. */
export function botIdOfSessionKey(sessionKey: string): AgentId | null {
  const match = /^agent:([^:]+):/.exec(sessionKey);
  return match?.[1] ?? null;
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

function withRun(state: BotsState, run: RunView): BotsState {
  const runs = { ...state.runs, [run.runId]: run };
  const order = state.runIdsBySession[run.sessionKey] ?? [];
  const runIdsBySession = order.includes(run.runId)
    ? state.runIdsBySession
    : { ...state.runIdsBySession, [run.sessionKey]: [...order, run.runId] };
  return { ...state, runs, runIdsBySession };
}

function ensureRun(
  state: BotsState,
  runId: string,
  sessionKey: string,
  startedAt?: number,
): BotsState {
  const existing = state.runs[runId];
  if (existing) {
    if (startedAt !== undefined && existing.startedAt === undefined) {
      return withRun(state, { ...existing, startedAt });
    }
    return state;
  }
  return withRun(state, {
    runId,
    sessionKey,
    botId: botIdOfSessionKey(sessionKey) ?? undefined,
    startedAt,
    state: "running",
    steps: [],
    children: [],
  });
}

function finishRun(
  state: BotsState,
  runId: string,
  endedAt: number | undefined,
  endState: RunState,
): BotsState {
  const run = state.runs[runId];
  if (!run || run.state !== "running") {
    return state;
  }
  return withRun(state, { ...run, endedAt: endedAt ?? run.endedAt, state: endState });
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

function applyAgentEvent(state: BotsState, payload: AgentEventPayload): BotsState {
  const runId = payload.runId;
  const sessionKey = payload.sessionKey ?? "";
  const data = payload.data ?? {};
  const phase = typeof data.phase === "string" ? data.phase : undefined;
  if (!runId) {
    return state;
  }
  if (payload.stream === "lifecycle") {
    if (phase === "start") {
      return ensureRun(state, runId, sessionKey, payload.ts);
    }
    if (phase === "end") {
      return finishRun(state, runId, payload.ts, "done");
    }
    if (phase === "error" || phase === "abort") {
      return finishRun(state, runId, payload.ts, phase === "error" ? "failed" : "aborted");
    }
    return state;
  }
  const run = state.runs[runId];
  if (payload.stream === "item") {
    if (!run || run.state !== "running") {
      return state;
    }
    const step = stepFromItem(
      data,
      run.steps.find((step) => step.id === (data.itemId as string)),
    );
    if (!step) {
      return state;
    }
    const steps = run.steps.some((existing) => existing.id === step.id)
      ? run.steps.map((existing) => (existing.id === step.id ? step : existing))
      : [...run.steps, step];
    return withRun(state, { ...run, steps });
  }
  return state;
}

function applyChatEvent(state: BotsState, payload: ChatEventPayload): BotsState {
  const sessionKey = payload.sessionKey;
  if (!sessionKey) {
    return state;
  }
  const message = payload.message;
  if (payload.state === "final" && message) {
    const failed = isInjectedFailure(message);
    const text = textOfContent(message.content);
    let next = {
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
      next = ensureRun(next, payload.runId, sessionKey, message.timestamp);
      next = finishRun(next, payload.runId, message.timestamp, "failed");
    }
    return next;
  }
  if (payload.state === "error" && payload.runId) {
    return finishRun(state, payload.runId, message?.timestamp, "failed");
  }
  if (payload.state === "aborted" && payload.runId) {
    return finishRun(state, payload.runId, message?.timestamp, "aborted");
  }
  return state;
}

function mergeRow(state: BotsState, raw: Record<string, unknown> | undefined): BotsState {
  // `sessions.changed` carries the row nested under `session` (with phase / runId / ts beside
  // it); the `session.message` and `session.tool` branches of applyBotsFrame pass that same
  // nested row directly, so both shapes land here.
  const rowRaw = asObject(raw?.session) ?? raw;
  if (!rowRaw || typeof rowRaw.key !== "string" || !rowRaw.key) {
    return state;
  }
  const row = rowRaw as unknown as SessionRow;
  const previous = state.rows[row.key];
  const merged: SessionRow = previous ? { ...previous, ...row, key: row.key } : row;
  let next = { ...state, rows: { ...state.rows, [row.key]: merged } };
  // `sessions.changed` carries the run boundary too; treat it as a lifecycle for the run view.
  const phase = typeof raw?.phase === "string" ? raw.phase : undefined;
  const runId = typeof raw?.runId === "string" ? raw.runId : undefined;
  const ts = typeof raw?.ts === "number" ? raw.ts : undefined;
  if (runId) {
    if (phase === "start") {
      next = ensureRun(next, runId, row.key, ts ?? merged.startedAt);
    } else if (phase === "end") {
      next = ensureRun(next, runId, row.key, merged.startedAt);
      next = finishRun(next, runId, ts ?? merged.endedAt, "done");
    }
  }
  return next;
}

export function applyBotsFrame(state: BotsState, frame: GatewayFrame): BotsState {
  switch (frame.event) {
    case "agent":
      return applyAgentEvent(state, asObject(frame.payload) as AgentEventPayload);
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
      const payload = asObject(frame.payload) as SessionMessagePayload | null;
      if (
        payload?.session &&
        typeof (payload.session as Record<string, unknown>).key === "string"
      ) {
        return mergeRow(state, payload.session as Record<string, unknown>);
      }
      return state;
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
  reset: () => void;
};

export type BotsStore = BotsState & BotsActions;

export function createBotsStore(): UseBoundStore<StoreApi<BotsStore>> {
  return create<BotsStore>()((set) => ({
    ...EMPTY_BOTS_STATE,
    agentList: (loaded) => set((state) => applyAgentList(state, loaded)),
    sessionSnapshot: (rows) => set((state) => applySessionSnapshot(state, rows)),
    ingest: (frame) => set((state) => applyBotsFrame(state, frame)),
    reset: () => set({ ...EMPTY_BOTS_STATE }),
  }));
}

export const useBotsStore = createBotsStore();
