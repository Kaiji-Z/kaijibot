/**
 * What changed between two consecutive model requests of one attempt, read
 * from the gateway's cache trace (`KAIJIBOT_CACHE_TRACE=1`, on in the eval
 * gateway): whether the system prompt is byte-identical, how much of the
 * earlier request's messages the later one repeats as the same prefix, and —
 * when the system prompt changed — which lines differ. The provider's numbers
 * (`usage`) say what a change cost; this says what changed.
 *
 * A request of the trace is matched to the transcript by order: the trace
 * lists the model requests of a session as they were sent, the transcript
 * counts them per turn. When the two disagree the attempt is reported as
 * unaligned and contributes nothing, rather than a guess.
 */

import fs from "node:fs";
import { type AttemptRow, median } from "./report.js";

export type TraceRequest = {
  seq: number;
  runId: string | null;
  sessionKey: string | null;
  systemDigest: string | null;
  /** The system prompt text, when the trace was set to record it. */
  system: string | null;
  /** One fingerprint per message of the request, in order. */
  fingerprints: string[];
};

export type SystemDiff = {
  /** Lines of the earlier prompt that the later one does not have. */
  removed: string[];
  /** Lines of the later prompt that the earlier one did not have. */
  added: string[];
  /** The heading lines among them. */
  headings: string[];
};

export type RequestStability = {
  /** The turns the two requests belong to, 0-based within the attempt. */
  fromTurn: number;
  toTurn: number;
  /** Index of the later request within its turn, 0-based. */
  toCall: number;
  /** The later request is the first of its turn. */
  turnBoundary: boolean;
  sameSession: boolean;
  systemChanged: boolean;
  /**
   * Same session and the later request repeats fewer leading messages than
   * the earlier one had: something older than the new messages was rewritten
   * or dropped.
   */
  historyChanged: boolean;
  sharedMessages: number;
  /** Messages of the earlier request. */
  previousMessages: number;
  newMessages: number;
  systemDiff: SystemDiff | null;
  /** Usage of the later request; null when it was not matched to a transcript entry. */
  uncached: number | null;
  cached: number | null;
};

export type AttemptStability = {
  /** The trace holds exactly the requests the transcript says the attempt made. */
  aligned: boolean;
  requests: RequestStability[];
};

export type CacheClass = {
  count: number;
  medianUncached: number | null;
  medianCached: number | null;
};

export type CacheSummary = {
  /** Attempts with at least two requests whose trace matched the transcript. */
  measuredAttempts: number;
  unalignedAttempts: number;
  /** First requests of a later turn, by what changed since the request before. */
  turnBoundaries: {
    systemChanged: CacheClass;
    historyChanged: CacheClass;
    unchanged: CacheClass;
  };
  /** Consecutive requests inside one turn. */
  withinTurn: { changed: number; unchanged: number };
  /** Every first request of a later turn, for the report's table. */
  boundaries: Array<{ taskId: string; attempt: number; request: RequestStability }>;
  /** The requests inside a turn that followed a change. */
  withinTurnChanges: Array<{ taskId: string; attempt: number; request: RequestStability }>;
  /** The differing system-prompt lines from one turn to the next, most frequent first. */
  systemDiffs: Array<{ key: string; count: number; sample: string }>;
};

const DIFF_LINE_CHARS = 160;
const DIFF_LINE_LIMIT = 8;
const SYSTEM_DIFF_GROUPS = 12;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** The `stream:context` events of a cache trace file, in order; an absent file is an empty list. */
export function readCacheTrace(file: string): TraceRequest[] {
  if (!fs.existsSync(file)) {
    return [];
  }
  const requests: TraceRequest[] = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      continue;
    }
    if (!isRecord(parsed) || parsed.stage !== "stream:context") {
      continue;
    }
    const fingerprints = Array.isArray(parsed.messageFingerprints)
      ? parsed.messageFingerprints.filter((value): value is string => typeof value === "string")
      : [];
    requests.push({
      seq: typeof parsed.seq === "number" ? parsed.seq : requests.length,
      runId: text(parsed.runId),
      sessionKey: text(parsed.sessionKey),
      systemDigest: text(parsed.systemDigest),
      system: text(parsed.system),
      fingerprints,
    });
  }
  return requests.toSorted((a, b) => a.seq - b.seq);
}

const cutLines = (lines: readonly string[]): string[] =>
  lines.slice(0, DIFF_LINE_LIMIT).map((line) => line.trim().slice(0, DIFF_LINE_CHARS));

/** The lines two system prompts differ in: the block between their common head and their common tail. */
export function diffSystemText(previous: string, next: string): SystemDiff {
  const before = previous.split("\n");
  const after = next.split("\n");
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) {
    head += 1;
  }
  let tailBefore = before.length;
  let tailAfter = after.length;
  while (tailBefore > head && tailAfter > head && before[tailBefore - 1] === after[tailAfter - 1]) {
    tailBefore -= 1;
    tailAfter -= 1;
  }
  const removed = cutLines(before.slice(head, tailBefore));
  const added = cutLines(after.slice(head, tailAfter));
  const headings = [...new Set([...removed, ...added].filter((line) => /^#{1,4} /.test(line)))];
  return { removed, added, headings };
}

function sharedPrefixLength(previous: readonly string[], next: readonly string[]): number {
  let shared = 0;
  while (shared < previous.length && shared < next.length && previous[shared] === next[shared]) {
    shared += 1;
  }
  return shared;
}

/** The trace's requests indexed by session key, each list in order. */
export function requestsBySession(requests: readonly TraceRequest[]): Map<string, TraceRequest[]> {
  const indexed = new Map<string, TraceRequest[]>();
  for (const request of requests) {
    if (request.sessionKey === null) {
      continue;
    }
    const list = indexed.get(request.sessionKey);
    if (list === undefined) {
      indexed.set(request.sessionKey, [request]);
    } else {
      list.push(request);
    }
  }
  return indexed;
}

type PlacedRequest = {
  turn: number;
  /** Index of the request within its turn. */
  call: number;
  request: TraceRequest;
};

/**
 * The attempt's requests in play order, each with its turn, when the trace has
 * exactly as many for each of its sessions as the transcript recorded.
 */
function placeRequests(
  row: Pick<AttemptRow, "sessionKeys" | "turns">,
  bySession: ReadonlyMap<string, readonly TraceRequest[]>,
): PlacedRequest[] | null {
  const cursors = new Map<string, number>();
  const placed: PlacedRequest[] = [];
  const usedSessions = new Set<string>();
  for (const [turn, key] of row.sessionKeys.entries()) {
    usedSessions.add(key);
    const list = bySession.get(key) ?? [];
    const cursor = cursors.get(key) ?? 0;
    const calls = row.turns[turn]?.modelCalls ?? 0;
    for (let call = 0; call < calls; call += 1) {
      const request = list[cursor + call];
      if (request === undefined) {
        return null;
      }
      placed.push({ turn, call, request });
    }
    cursors.set(key, cursor + calls);
  }
  // A request the transcript does not know (a retry, a turn that errored) is a mismatch too.
  for (const key of usedSessions) {
    if ((cursors.get(key) ?? 0) !== (bySession.get(key) ?? []).length) {
      return null;
    }
  }
  return placed;
}

/** What changed from each request of an attempt to the next. */
export function stabilityOfAttempt(
  row: Pick<AttemptRow, "sessionKeys" | "turns">,
  bySession: ReadonlyMap<string, readonly TraceRequest[]>,
): AttemptStability {
  const placed = placeRequests(row, bySession);
  if (placed === null) {
    return { aligned: false, requests: [] };
  }
  const requests: RequestStability[] = [];
  for (let index = 1; index < placed.length; index += 1) {
    const previous = placed[index - 1];
    const next = placed[index];
    if (previous === undefined || next === undefined) {
      continue;
    }
    const sameSession = previous.request.sessionKey === next.request.sessionKey;
    const systemChanged = previous.request.systemDigest !== next.request.systemDigest;
    const shared = sameSession
      ? sharedPrefixLength(previous.request.fingerprints, next.request.fingerprints)
      : 0;
    const systemDiff =
      systemChanged && previous.request.system !== null && next.request.system !== null
        ? diffSystemText(previous.request.system, next.request.system)
        : null;
    requests.push({
      fromTurn: previous.turn,
      toTurn: next.turn,
      toCall: next.call,
      turnBoundary: next.turn !== previous.turn || !sameSession,
      sameSession,
      systemChanged,
      historyChanged: sameSession && shared < previous.request.fingerprints.length,
      sharedMessages: shared,
      previousMessages: previous.request.fingerprints.length,
      newMessages: next.request.fingerprints.length - shared,
      systemDiff,
      uncached: row.turns[next.turn]?.calls[next.call]?.uncached ?? null,
      cached: row.turns[next.turn]?.calls[next.call]?.cached ?? null,
    });
  }
  return { aligned: true, requests };
}

const emptyClass = (): CacheClass => ({ count: 0, medianUncached: null, medianCached: null });

function fillClass(target: CacheClass, requests: readonly RequestStability[]): void {
  const uncached = requests
    .map((request) => request.uncached)
    .filter((value): value is number => value !== null);
  const cached = requests
    .map((request) => request.cached)
    .filter((value): value is number => value !== null);
  target.count = requests.length;
  target.medianUncached = median(uncached);
  target.medianCached = median(cached);
}

type BoundaryClass = "systemChanged" | "historyChanged" | "unchanged";

/** The summary over every attempt: turn boundaries by what changed, and the lines that differed. */
export function summarizeCache(rows: readonly AttemptRow[]): CacheSummary {
  const summary: CacheSummary = {
    measuredAttempts: 0,
    unalignedAttempts: 0,
    turnBoundaries: {
      systemChanged: emptyClass(),
      historyChanged: emptyClass(),
      unchanged: emptyClass(),
    },
    withinTurn: { changed: 0, unchanged: 0 },
    boundaries: [],
    withinTurnChanges: [],
    systemDiffs: [],
  };
  const boundaries: Record<BoundaryClass, RequestStability[]> = {
    systemChanged: [],
    historyChanged: [],
    unchanged: [],
  };
  const diffGroups = new Map<string, { count: number; sample: string }>();
  for (const row of rows) {
    const requests = row.requests ?? [];
    if (requests.length === 0) {
      // Nothing to align for a single request; only a longer attempt with no pairs is a mismatch.
      if (row.turns.reduce((total, turn) => total + turn.modelCalls, 0) > 1) {
        summary.unalignedAttempts += 1;
      }
      continue;
    }
    summary.measuredAttempts += 1;
    for (const request of requests) {
      const changed = request.systemChanged || request.historyChanged;
      if (!request.turnBoundary) {
        if (changed) {
          summary.withinTurn.changed += 1;
          summary.withinTurnChanges.push({ taskId: row.taskId, attempt: row.attempt, request });
        } else {
          summary.withinTurn.unchanged += 1;
        }
        continue;
      }
      summary.boundaries.push({ taskId: row.taskId, attempt: row.attempt, request });
      const group = request.systemChanged
        ? boundaries.systemChanged
        : request.historyChanged
          ? boundaries.historyChanged
          : boundaries.unchanged;
      group.push(request);
      if (request.systemDiff !== null) {
        const key =
          request.systemDiff.headings.length > 0
            ? request.systemDiff.headings.join(" | ")
            : "(lines without a heading)";
        const entry = diffGroups.get(key) ?? {
          count: 0,
          sample: (request.systemDiff.added[0] ?? request.systemDiff.removed[0] ?? "").slice(
            0,
            120,
          ),
        };
        entry.count += 1;
        diffGroups.set(key, entry);
      }
    }
  }
  fillClass(summary.turnBoundaries.systemChanged, boundaries.systemChanged);
  fillClass(summary.turnBoundaries.historyChanged, boundaries.historyChanged);
  fillClass(summary.turnBoundaries.unchanged, boundaries.unchanged);
  summary.systemDiffs = [...diffGroups.entries()]
    .map(([key, entry]) => ({ key, count: entry.count, sample: entry.sample }))
    .toSorted((a, b) => b.count - a.count)
    .slice(0, SYSTEM_DIFF_GROUPS);
  return summary;
}
