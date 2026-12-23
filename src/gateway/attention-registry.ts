import { parseAgentSessionKey } from "../sessions/session-key-utils.js";
import type {
  AttentionChangeReason,
  AttentionDetail,
  AttentionItem,
  AttentionKind,
} from "./protocol/schema/attention.js";

// "Needs you" registry (spec §8.2). In-memory only: it folds gateway events into attention
// items and is rebuilt from the pending lists of its sources at startup. Time is in
// milliseconds; every clock read goes through the injected `now`.

/** A run counts as "long" (worth a `run.done` notice) at 3 minutes. */
export const LONG_RUN_MS = 180_000;
/** `resolved` items are kept for an hour. */
const RESOLVED_TTL_MS = 3_600_000;
/** `acknowledged` items are kept for 24 hours. */
const ACKNOWLEDGED_TTL_MS = 86_400_000;
/** Total item cap; overflow drops the oldest non-open items first. */
const MAX_ITEMS = 200;
const PRUNE_INTERVAL_MS = 600_000;

/** The reminder kinds an operator can dismiss via `attention.ack`. */
const NOTICE_KINDS: ReadonlySet<AttentionKind> = new Set(["run.error", "run.done", "handoff.done"]);

const ACK_BLOCKED_MESSAGE =
  "this item can only be resolved through its own action (approval / pairing / question.answer)";

export type RunEndedInfo = {
  runId: string;
  sessionKey?: string;
  outcome: "done" | "failed" | "aborted";
  startedAt?: number;
  endedAt: number;
};

type RunTrack = {
  sessionKey?: string;
  startedAt?: number;
};

type SessionTrack = {
  runId?: string;
  running: boolean;
  startedAt?: number;
  updatedAt: number;
};

type PruneCheck = (kind: AttentionKind, id: string) => boolean | Promise<boolean>;

export type AttentionRegistry = ReturnType<typeof createAttentionRegistry>;

export function createAttentionRegistry(deps?: {
  now?: () => number;
  /** Liveness source for approval/pairing items; missing sources skip the check. */
  isStillPending?: PruneCheck;
}): {
  observe: (event: string, payload: unknown) => void;
  rebuild: (pending: {
    execApprovals: unknown[];
    pluginApprovals: unknown[];
    pairing: unknown[];
  }) => void;
  list: (status?: "open" | "all", limit?: number) => AttentionItem[];
  get: (id: string) => AttentionItem | undefined;
  ack: (id: string) => { ok: true; item: AttentionItem } | { ok: false; error: string };
  ackAllNotices: () => number;
  onRunEnded: (cb: (run: RunEndedInfo) => void) => () => void;
  onRunStarted: (cb: (run: { runId: string; sessionKey?: string }) => void) => () => void;
  upsertHandoffDone: (record: {
    id: string;
    fromAgentId?: string;
    toAgentId: string;
    outcome: "done" | "failed" | "aborted";
    runId?: string;
  }) => void;
  /** The ask_user question (spec §8.8): one registry item per open question, keyed by the
   * record id (already question-prefixed), so attention.list sees it like every kind. */
  upsertQuestion: (record: {
    id: string;
    question: string;
    options?: string[];
    agentId?: string;
    createdAtMs?: number;
  }) => AttentionItem;
  resolveQuestion: (id: string) => AttentionItem | undefined;
  /** Late-binding liveness source (the approval managers exist after the broadcaster). */
  setLivenessChecker: (check: PruneCheck | null) => void;
  /** Re-checks approval/pairing items against the injected source; async allowed. */
  refreshLiveness: () => Promise<void>;
  onChange: (cb: (item: AttentionItem, reason: AttentionChangeReason) => void) => () => void;
  dispose: () => void;
} {
  const now = deps?.now ?? Date.now;
  let liveness: PruneCheck | null = deps?.isStillPending ?? null;

  const items = new Map<string, AttentionItem>();
  const runs = new Map<string, RunTrack>();
  const sessions = new Map<string, SessionTrack>();
  /** Run ids already finalized, with the time — lifecycle `end` and chat `final` both arrive
   * for one run. The retention sweep forgets them. */
  const endedRuns = new Map<string, number>();
  /** Failed run → session key, so a session going back to running resolves its error. */
  const errorRunSessions = new Map<string, string>();
  const runEndedCbs = new Set<(run: RunEndedInfo) => void>();
  const runStartedCbs = new Set<(run: { runId: string; sessionKey?: string }) => void>();
  const changeCbs = new Set<(item: AttentionItem, reason: AttentionChangeReason) => void>();

  const pruneTimer =
    typeof setInterval === "function" ? setInterval(() => prune(now()), PRUNE_INTERVAL_MS) : null;
  pruneTimer?.unref?.();

  function emit(item: AttentionItem, reason: AttentionChangeReason): void {
    for (const cb of changeCbs) {
      try {
        cb(item, reason);
      } catch {
        /* listener errors never break the registry */
      }
    }
  }

  function upsert(
    id: string,
    kind: AttentionKind,
    detail: AttentionDetail,
    opts?: { agentId?: string; createdAtMs?: number },
  ): AttentionItem {
    const ts = now();
    const existing = items.get(id);
    if (existing) {
      existing.detail = detail;
      existing.agentId = opts?.agentId ?? existing.agentId;
      existing.updatedAtMs = ts;
      if (existing.status !== "open") {
        existing.status = "open";
      }
      prune(ts);
      emit(existing, "updated");
      return existing;
    }
    const item: AttentionItem = {
      id,
      kind,
      status: "open",
      ...(opts?.agentId ? { agentId: opts.agentId } : {}),
      createdAtMs: opts?.createdAtMs ?? ts,
      updatedAtMs: ts,
      detail,
    };
    items.set(id, item);
    prune(ts);
    emit(item, "added");
    return item;
  }

  function markResolved(id: string): AttentionItem | undefined {
    const item = items.get(id);
    if (!item || item.status === "resolved") {
      return item;
    }
    item.status = "resolved";
    item.updatedAtMs = now();
    prune(item.updatedAtMs);
    emit(item, "resolved");
    return item;
  }

  function agentIdFromSessionKey(sessionKey?: string): string | undefined {
    return sessionKey ? (parseAgentSessionKey(sessionKey)?.agentId ?? undefined) : undefined;
  }

  function finiteTimestamp(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  }

  /**
   * Back to running on a session ⇒ that session's unhandled run.error is stale: resolve it.
   * Only errors raised BEFORE the run in question started count. The status alone proved
   * nothing: the session entry keeps 「running」 until the error's retry grace is over, so the
   * row a new subscriber is replayed — and the mirrors of the failed run itself — still said
   * running, and each one resolved the error that had just been raised (7 of 9 failed runs on
   * a scratch gateway, 2026-12-23, lost their notice within a second).
   */
  function resolveStaleErrors(sessionKey: string, runningSince: number): void {
    for (const [errorRunId, errorSessionKey] of errorRunSessions) {
      if (errorSessionKey !== sessionKey) {
        continue;
      }
      const error = items.get(`run.error:${errorRunId}`);
      if (!error || error.createdAtMs >= runningSince) {
        continue;
      }
      markResolved(`run.error:${errorRunId}`);
      errorRunSessions.delete(errorRunId);
    }
  }

  function finishRun(
    runId: string,
    outcome: "done" | "failed" | "aborted",
    endedAt: number,
    extra?: { errorMessage?: string; preview?: string },
  ): void {
    if (endedRuns.has(runId)) {
      return;
    }
    endedRuns.set(runId, endedAt);
    const track = runs.get(runId);
    const sessionKey = track?.sessionKey;
    const startedAt = track?.startedAt;
    runs.delete(runId);

    const agentId = agentIdFromSessionKey(sessionKey);
    if (outcome === "failed") {
      if (sessionKey) {
        errorRunSessions.set(runId, sessionKey);
      }
      upsert(
        `run.error:${runId}`,
        "run.error",
        {
          kind: "run.error",
          errorMessage: extra?.errorMessage ?? "run failed",
        },
        { agentId, createdAtMs: endedAt },
      );
    } else if (
      outcome === "done" &&
      startedAt !== undefined &&
      endedAt - startedAt >= LONG_RUN_MS
    ) {
      upsert(
        `run.done:${runId}`,
        "run.done",
        {
          kind: "run.done",
          durationMs: endedAt - startedAt,
          ...(extra?.preview ? { preview: extra.preview } : {}),
          runId,
        },
        { agentId, createdAtMs: endedAt },
      );
    }

    const info: RunEndedInfo = {
      runId,
      ...(sessionKey !== undefined ? { sessionKey } : {}),
      outcome,
      ...(startedAt !== undefined ? { startedAt } : {}),
      endedAt,
    };
    for (const cb of runEndedCbs) {
      try {
        cb(info);
      } catch {
        /* listener errors never break the registry */
      }
    }
  }

  function textOf(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() ? value : undefined;
  }

  function handleAgentEvent(payload: unknown): void {
    if (typeof payload !== "object" || payload === null) {
      return;
    }
    const p = payload as {
      runId?: unknown;
      stream?: unknown;
      sessionKey?: unknown;
      ts?: unknown;
      data?: unknown;
    };
    if (typeof p.runId !== "string" || p.stream !== "lifecycle") {
      return;
    }
    const data = (typeof p.data === "object" && p.data !== null ? p.data : {}) as {
      phase?: unknown;
      event?: unknown;
      error?: unknown;
      startedAt?: unknown;
    };
    const phase = textOf(data.phase) ?? textOf(data.event);
    const sessionKey = textOf(p.sessionKey);
    const ts = typeof p.ts === "number" ? p.ts : now();
    const track = runs.get(p.runId) ?? {};
    if (sessionKey && !track.sessionKey) {
      track.sessionKey = sessionKey;
    }
    if (phase === "start") {
      const startedAt =
        typeof data.startedAt === "number" ? data.startedAt : (track.startedAt ?? ts);
      track.startedAt = startedAt;
      runs.set(p.runId, track);
      // A run that starts again under its own id is a retry. Its next ending is folded again:
      // the retry's start makes the first failure stale, and the final failure has to reach
      // 「needs you」 — it used to be dropped as 「already ended」 (a 429 retried four times,
      // 2026-12-22, left no notice at all).
      endedRuns.delete(p.runId);
      // Here rather than on sessions.changed, which only travels while a client subscribes to
      // the session: with nobody watching, an error the retry healed stayed open for good.
      const runSessionKey = track.sessionKey;
      if (runSessionKey) {
        resolveStaleErrors(runSessionKey, startedAt);
      }
      for (const cb of runStartedCbs) {
        try {
          cb({ runId: p.runId, ...(sessionKey !== undefined ? { sessionKey } : {}) });
        } catch {
          /* listener errors never break the registry */
        }
      }
      return;
    }
    if (phase === "error") {
      runs.set(p.runId, track);
      const errorMessage =
        textOf(
          typeof data.error === "object" && data.error !== null
            ? (data.error as { message?: unknown }).message
            : undefined,
        ) ?? textOf(data.error);
      finishRun(p.runId, "failed", ts, { errorMessage });
      return;
    }
    if (phase === "end") {
      runs.set(p.runId, track);
      finishRun(p.runId, "done", ts);
    }
  }

  function handleChatEvent(payload: unknown): void {
    if (typeof payload !== "object" || payload === null) {
      return;
    }
    const p = payload as {
      runId?: unknown;
      state?: unknown;
      sessionKey?: unknown;
      errorMessage?: unknown;
      message?: unknown;
    };
    if (typeof p.runId !== "string") {
      return;
    }
    const track = runs.get(p.runId) ?? {};
    const sessionKey = textOf(p.sessionKey);
    if (sessionKey && !track.sessionKey) {
      track.sessionKey = sessionKey;
    }
    if (p.state === "error") {
      runs.set(p.runId, track);
      finishRun(p.runId, "failed", now(), { errorMessage: textOf(p.errorMessage) });
      return;
    }
    if (p.state === "aborted") {
      runs.set(p.runId, track);
      finishRun(p.runId, "aborted", now());
      return;
    }
    if (p.state === "final") {
      runs.set(p.runId, track);
      // The no-model-key failure mode has no error frame: the gateway injects an assistant
      // message (provider "kaijibot", model "gateway-injected", text starting with "⚠️")
      // and broadcasts it as chat state:"final" under runId "inject-<messageId>" (erratum
      // R2). Fold that family as a failed run so the no-key path still surfaces a run.error.
      const injectedFailure = injectedFailureText(p.runId, p.message);
      if (injectedFailure !== undefined) {
        finishRun(p.runId, "failed", now(), { errorMessage: injectedFailure });
        return;
      }
      const preview = firstMessagePreview(p.message);
      finishRun(p.runId, "done", now(), { preview });
    } else if (sessionKey) {
      runs.set(p.runId, track);
    }
  }

  /**
   * The failure family is the gateway's own injection: its chat frame arrives under the
   * `inject-<messageId>` run id AND its text starts with "⚠️". Both marks are needed — a real
   * reply may well start with a warning sign, and folding that raised a false run.error and
   * told the handoff bookkeeping a successful run had failed.
   */
  function injectedFailureText(runId: string, message: unknown): string | undefined {
    if (!runId.startsWith("inject-")) {
      return undefined;
    }
    const preview = firstMessagePreview(message);
    if (preview !== undefined && preview.startsWith("⚠️")) {
      return preview.replace(/^⚠️\s*/, "");
    }
    return undefined;
  }

  function firstMessagePreview(message: unknown): string | undefined {
    if (typeof message !== "object" || message === null) {
      return undefined;
    }
    const content = (message as { content?: unknown }).content;
    if (typeof content === "string") {
      return content.slice(0, 120);
    }
    if (!Array.isArray(content)) {
      return undefined;
    }
    for (const block of content) {
      if (
        typeof block === "object" &&
        block !== null &&
        (block as { type?: unknown }).type === "text" &&
        typeof (block as { text?: unknown }).text === "string"
      ) {
        return (block as { text: string }).text.slice(0, 120);
      }
    }
    return undefined;
  }

  function handleSessionsChanged(payload: unknown): void {
    if (typeof payload !== "object" || payload === null) {
      return;
    }
    const p = payload as {
      sessionKey?: unknown;
      runId?: unknown;
      phase?: unknown;
      status?: unknown;
      ts?: unknown;
      startedAt?: unknown;
      session?: unknown;
    };
    const sessionKey = textOf(p.sessionKey);
    if (!sessionKey) {
      return;
    }
    const runId = textOf(p.runId);
    const phase = textOf(p.phase);
    const running = phase === "start" || textOf(p.status) === "running";
    const prev = sessions.get(sessionKey);
    const track: SessionTrack = {
      ...(runId ? { runId } : prev?.runId ? { runId: prev.runId } : {}),
      running,
      updatedAt: typeof p.ts === "number" ? p.ts : now(),
    };
    sessions.set(sessionKey, track);
    // Fill a run's sessionKey from the session row when the lifecycle frame lacked it.
    if (runId) {
      const orphan = runs.get(runId);
      if (orphan && !orphan.sessionKey) {
        orphan.sessionKey = sessionKey;
      }
    }
    if (running) {
      const row = (typeof p.session === "object" && p.session !== null ? p.session : {}) as {
        startedAt?: unknown;
      };
      const runningSince =
        finiteTimestamp(p.startedAt) ??
        finiteTimestamp(row.startedAt) ??
        // A start row with no start time is dated by the frame itself; a mirror that says
        // 「running」 but not since when proves nothing (see resolveStaleErrors).
        (phase === "start" ? finiteTimestamp(p.ts) : undefined);
      if (runningSince !== undefined) {
        resolveStaleErrors(sessionKey, runningSince);
      }
    }
  }

  function observe(event: string, payload: unknown): void {
    switch (event) {
      case "exec.approval.requested": {
        const p = payload as {
          id?: unknown;
          request?: { command?: unknown; cwd?: unknown; agentId?: unknown; sessionKey?: unknown };
          createdAtMs?: unknown;
        };
        if (typeof p.id !== "string") {
          return;
        }
        const request = (typeof p.request === "object" && p.request !== null ? p.request : {}) as {
          command?: unknown;
          cwd?: unknown;
          agentId?: unknown;
          sessionKey?: unknown;
        };
        upsert(
          `approval.exec:${p.id}`,
          "approval.exec",
          {
            kind: "approval.exec",
            approvalId: p.id,
            command: typeof request.command === "string" ? request.command : "",
            ...(textOf(request.cwd) ? { cwd: request.cwd as string } : {}),
          },
          {
            agentId: textOf(request.agentId) ?? agentIdFromSessionKey(textOf(request.sessionKey)),
            ...(typeof p.createdAtMs === "number" ? { createdAtMs: p.createdAtMs } : {}),
          },
        );
        return;
      }
      case "exec.approval.resolved": {
        const p = payload as { id?: unknown };
        if (typeof p.id === "string") {
          markResolved(`approval.exec:${p.id}`);
        }
        return;
      }
      case "plugin.approval.requested": {
        const p = payload as {
          id?: unknown;
          request?: { pluginId?: unknown; severity?: unknown; packageName?: unknown };
          createdAtMs?: unknown;
        };
        if (typeof p.id !== "string") {
          return;
        }
        const request = (typeof p.request === "object" && p.request !== null ? p.request : {}) as {
          pluginId?: unknown;
          severity?: unknown;
          packageName?: unknown;
        };
        upsert(
          `approval.plugin:${p.id}`,
          "approval.plugin",
          {
            kind: "approval.plugin",
            approvalId: p.id,
            ...(textOf(request.pluginId) ? { pluginId: request.pluginId as string } : {}),
            ...(textOf(request.packageName) ? { packageName: request.packageName as string } : {}),
            ...(textOf(request.severity) ? { severity: request.severity as string } : {}),
          },
          typeof p.createdAtMs === "number" ? { createdAtMs: p.createdAtMs } : {},
        );
        return;
      }
      case "plugin.approval.resolved": {
        const p = payload as { id?: unknown };
        if (typeof p.id === "string") {
          markResolved(`approval.plugin:${p.id}`);
        }
        return;
      }
      case "device.pair.requested":
      case "node.pair.requested": {
        const source = event === "device.pair.requested" ? "device" : "node";
        const p = payload as {
          requestId?: unknown;
          displayName?: unknown;
          platform?: unknown;
          clientId?: unknown;
        };
        if (typeof p.requestId !== "string") {
          return;
        }
        upsert(`pairing:${source}:${p.requestId}`, "pairing", {
          kind: "pairing",
          requestId: p.requestId,
          source,
          ...(textOf(p.displayName) ? { displayName: p.displayName as string } : {}),
          ...(textOf(p.platform) ? { platform: p.platform as string } : {}),
          ...(textOf(p.clientId) ? { clientId: p.clientId as string } : {}),
        });
        return;
      }
      case "device.pair.resolved":
      case "node.pair.resolved": {
        const source = event === "device.pair.resolved" ? "device" : "node";
        const p = payload as { requestId?: unknown };
        if (typeof p.requestId === "string") {
          markResolved(`pairing:${source}:${p.requestId}`);
        }
        return;
      }
      case "agent":
        handleAgentEvent(payload);
        return;
      case "chat":
        handleChatEvent(payload);
        return;
      case "sessions.changed":
        handleSessionsChanged(payload);
        return;
      default:
        return;
    }
  }

  /** Spec §8.2: retention/cap cleanup runs on every change (plus the interval backstop). */
  function prune(ts: number): void {
    const removed: AttentionItem[] = [];
    for (const [id, item] of items) {
      const age = ts - item.updatedAtMs;
      if (item.status === "resolved" && age >= RESOLVED_TTL_MS) {
        items.delete(id);
        removed.push(item);
      } else if (item.status === "acknowledged" && age >= ACKNOWLEDGED_TTL_MS) {
        items.delete(id);
        removed.push(item);
      }
    }
    if (items.size > MAX_ITEMS) {
      const oldestFirst = (a: { updatedAtMs: number }, b: { updatedAtMs: number }) =>
        a.updatedAtMs - b.updatedAtMs;
      for (const victim of Array.from(items.values())
        .filter((item) => item.status !== "open")
        .toSorted(oldestFirst)) {
        if (items.size <= MAX_ITEMS) {
          break;
        }
        items.delete(victim.id);
        removed.push(victim);
      }
      // Still over the cap with only open items left: drop the oldest open ones.
      for (const victim of Array.from(items.values()).toSorted(oldestFirst)) {
        if (items.size <= MAX_ITEMS) {
          break;
        }
        items.delete(victim.id);
        removed.push(victim);
      }
    }
    // The fold bookkeeping only explains the items above and must not outlive them: without
    // this a long gateway run keeps one entry per run and per session ever seen.
    for (const [runId, endedAt] of endedRuns) {
      if (ts - endedAt >= RESOLVED_TTL_MS) {
        endedRuns.delete(runId);
      }
    }
    for (const runId of errorRunSessions.keys()) {
      if (!items.has(`run.error:${runId}`)) {
        errorRunSessions.delete(runId);
      }
    }
    for (const [key, track] of sessions) {
      if (!track.running && ts - track.updatedAt >= ACKNOWLEDGED_TTL_MS) {
        sessions.delete(key);
      }
    }
    // Retention is a change like any other (the `removed` reason): without it a connected
    // client keeps the card and counts it in the badge until its next pull.
    for (const item of removed) {
      emit(item, "removed");
    }
  }

  function rebuild(pending: {
    execApprovals: unknown[];
    pluginApprovals: unknown[];
    pairing: unknown[];
  }): void {
    // Stored records already match their live event payloads ({id, request, createdAtMs} /
    // pending pairing requests), so rebuild replays them through `observe`.
    for (const record of pending.execApprovals) {
      observe("exec.approval.requested", record);
    }
    for (const record of pending.pluginApprovals) {
      observe("plugin.approval.requested", record);
    }
    for (const entry of pending.pairing) {
      observe(isNodePairingEntry(entry) ? "node.pair.requested" : "device.pair.requested", entry);
    }
  }

  return {
    observe,
    rebuild,
    list(status, limit) {
      const all = Array.from(items.values())
        .filter((item) => (status === "open" ? item.status === "open" : true))
        .toSorted((a, b) => {
          const aMust =
            a.kind === "approval.exec" ||
            a.kind === "approval.plugin" ||
            a.kind === "pairing" ||
            a.kind === "question";
          const bMust =
            b.kind === "approval.exec" ||
            b.kind === "approval.plugin" ||
            b.kind === "pairing" ||
            b.kind === "question";
          if (aMust !== bMust) {
            return aMust ? -1 : 1;
          }
          return b.createdAtMs - a.createdAtMs;
        });
      return typeof limit === "number" ? all.slice(0, limit) : all;
    },
    get(id) {
      return items.get(id);
    },
    ack(id) {
      const item = items.get(id);
      if (!item) {
        return { ok: false, error: "unknown attention id" };
      }
      if (!NOTICE_KINDS.has(item.kind)) {
        return { ok: false, error: ACK_BLOCKED_MESSAGE };
      }
      if (item.status === "open") {
        item.status = "acknowledged";
        item.updatedAtMs = now();
        prune(item.updatedAtMs);
        emit(item, "acknowledged");
      }
      return { ok: true, item };
    },
    ackAllNotices() {
      let count = 0;
      for (const item of items.values()) {
        if (item.status === "open" && NOTICE_KINDS.has(item.kind)) {
          item.status = "acknowledged";
          item.updatedAtMs = now();
          emit(item, "acknowledged");
          count += 1;
        }
      }
      if (count > 0) {
        prune(now());
      }
      return count;
    },
    onRunEnded(cb) {
      runEndedCbs.add(cb);
      return () => runEndedCbs.delete(cb);
    },
    onRunStarted(cb) {
      runStartedCbs.add(cb);
      return () => runStartedCbs.delete(cb);
    },
    upsertHandoffDone(record) {
      upsert(
        `handoff.done:${record.id}`,
        "handoff.done",
        {
          kind: "handoff.done",
          handoffId: record.id,
          ...(record.fromAgentId ? { fromAgentId: record.fromAgentId } : {}),
          toAgentId: record.toAgentId,
          outcome: record.outcome,
          ...(record.runId ? { runId: record.runId } : {}),
        },
        { agentId: record.toAgentId },
      );
    },
    /** The ask_user question (spec §8.8): one registry item per open question, keyed by the
     * record id (already question-prefixed), so attention.list sees it like every kind. */
    upsertQuestion(record: {
      id: string;
      question: string;
      options?: string[];
      agentId?: string;
      createdAtMs?: number;
    }): AttentionItem {
      return upsert(
        record.id,
        "question",
        {
          kind: "question",
          questionId: record.id,
          question: record.question,
          options: record.options ?? [],
        },
        {
          agentId: record.agentId,
          ...(typeof record.createdAtMs === "number" ? { createdAtMs: record.createdAtMs } : {}),
        },
      );
    },
    resolveQuestion(id: string): AttentionItem | undefined {
      return markResolved(id);
    },
    setLivenessChecker(check) {
      liveness = check;
    },
    async refreshLiveness() {
      const check = liveness;
      if (!check) {
        return;
      }
      const idsToCheck: Array<{ id: string; kind: AttentionKind; key: string }> = [];
      for (const item of items.values()) {
        if (item.status !== "open") {
          continue;
        }
        if (item.kind === "approval.exec" || item.kind === "approval.plugin") {
          const approvalId = item.detail.approvalId ?? item.id.split(":").slice(1).join(":");
          idsToCheck.push({ id: approvalId, kind: item.kind, key: item.id });
        } else if (item.kind === "pairing") {
          idsToCheck.push({
            id: `${item.detail.source ?? "device"}:${item.detail.requestId ?? ""}`,
            kind: item.kind,
            key: item.id,
          });
        }
      }
      for (const entry of idsToCheck) {
        let stillPending: boolean | Promise<boolean>;
        try {
          stillPending = check(entry.kind, entry.id);
        } catch {
          continue;
        }
        try {
          const stillThere = await stillPending;
          if (!stillThere) {
            markResolved(entry.key);
          }
        } catch {
          /* a failing source check skips that item */
        }
      }
    },
    onChange(cb) {
      changeCbs.add(cb);
      return () => changeCbs.delete(cb);
    },
    dispose() {
      if (pruneTimer) {
        clearInterval(pruneTimer);
      }
      runEndedCbs.clear();
      runStartedCbs.clear();
      changeCbs.clear();
    },
  };
}

function isNodePairingEntry(entry: unknown): boolean {
  return (
    typeof entry === "object" &&
    entry !== null &&
    typeof (entry as { nodeId?: unknown }).nodeId === "string"
  );
}
