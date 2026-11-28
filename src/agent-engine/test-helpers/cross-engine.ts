import { asRecord, sessionMessages } from "./artifacts.js";
import { normalizeValue } from "./normalize.js";
import type { RecordedAgentEvent, ScenarioArtifacts } from "./run-scenario.js";

/**
 * The part of a scenario's artifacts that two engines must produce identically.
 * Used by the cross-engine parity test; the per-engine tests assert the same
 * data against explicit expectations.
 *
 * What is left out differs between two runs of the same scenario rather than
 * between engines: wall-clock values, entry ids, the temp-home paths and the
 * engine name inside the run id. The completion events of parallel tool calls
 * are reordered per call (`groupParallelCompletions`) for the same reason.
 */

/** Object keys whose values are wall-clock measurements. */
const VOLATILE_KEYS: ReadonlySet<string> = new Set([
  "startedAt",
  "endedAt",
  "durationMs",
  "elapsedMs",
  "timestamp",
  "ts",
  "generatedAt",
  "receivedAt",
]);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function stripVolatile(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripVolatile(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (!VOLATILE_KEYS.has(key)) {
        out[key] = stripVolatile(item);
      }
    }
    return out;
  }
  return value;
}

/**
 * Normalizes paths, host details, generated ids, the engine in a run id and the
 * one value that depends on the length of the temp-home path.
 */
function normalizeComparable<T>(value: T, artifacts: ScenarioArtifacts): T {
  const normalized = normalizeValue(stripVolatile(value), artifacts.paths);
  return normalizeRunSpecificValues(normalized) as T;
}

function normalizeRunSpecificValues(value: unknown): unknown {
  if (typeof value === "string") {
    if (UUID_PATTERN.test(value)) {
      return "<UUID>";
    }
    return value.replace(/\bparity-(pi|native)-/gu, "parity-<ENGINE>-");
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeRunSpecificValues(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = normalizeRunSpecificValues(item);
    }
    // A workspace file the bootstrap context injects is reported with its
    // character counts. For a missing file the injected placeholder quotes the
    // file path, so the count follows the length of the temp-home path.
    if (out.missing === true) {
      delete out.injectedChars;
    }
    return out;
  }
  return value;
}

/** The tool definitions whose name is allowed; everything else is dropped. */
function keepAllowedTools(tools: unknown, allowedToolNames: ReadonlySet<string>): unknown {
  if (!Array.isArray(tools)) {
    return tools;
  }
  return tools.filter((tool) =>
    allowedToolNames.has(String(asRecord(asRecord(tool).function).name)),
  );
}

/** The tool call an event belongs to, when it names one. */
function toolCallIdOf(event: RecordedAgentEvent | undefined): string | undefined {
  const toolCallId = asRecord(event?.data).toolCallId;
  return typeof toolCallId === "string" ? toolCallId : undefined;
}

/**
 * The id of a finished tool call's event: a `tool` result or the `item` end of
 * a tool. Undefined for every other event.
 */
function completionCallId(event: RecordedAgentEvent | undefined): string | undefined {
  const phase = asRecord(event?.data).phase;
  const isCompletion =
    (event?.stream === "tool" && phase === "result") ||
    (event?.stream === "item" && phase === "end");
  return isCompletion ? toolCallIdOf(event) : undefined;
}

/**
 * Parallel tool calls finish in file-system order, not in call order, and an
 * engine reports each completion as it happens. The order of the completion
 * events inside one parallel batch is timing, not engine behavior. They are
 * grouped per tool call, and the groups go in the order the calls first
 * appeared (their start events). Every other event keeps its place.
 */
export function groupParallelCompletions(
  events: readonly RecordedAgentEvent[],
): RecordedAgentEvent[] {
  const firstSeen = new Map<string, number>();
  events.forEach((event, index) => {
    const id = toolCallIdOf(event);
    if (id !== undefined && !firstSeen.has(id)) {
      firstSeen.set(id, index);
    }
  });
  // A call the events never started sorts after the started ones.
  const rank = (id: string): number => firstSeen.get(id) ?? events.length;
  const out: RecordedAgentEvent[] = [];
  let index = 0;
  while (index < events.length) {
    // A run of completion events: its tool call ids and the events themselves.
    const run: Array<{ id: string; event: RecordedAgentEvent }> = [];
    while (index < events.length) {
      const event = events[index];
      const id = event === undefined ? undefined : completionCallId(event);
      if (event === undefined || id === undefined) {
        break;
      }
      run.push({ id, event });
      index += 1;
    }
    if (run.length === 0) {
      const event = events[index];
      if (event) {
        out.push(event);
      }
      index += 1;
      continue;
    }
    const groups = new Map<string, RecordedAgentEvent[]>();
    for (const { id, event } of run) {
      const group = groups.get(id);
      if (group) {
        group.push(event);
      } else {
        groups.set(id, [event]);
      }
    }
    if (groups.size < 2) {
      for (const group of groups.values()) {
        out.push(...group);
      }
      continue;
    }
    const ordered = [...groups.keys()].toSorted((left, right) => rank(left) - rank(right));
    for (const id of ordered) {
      const group = groups.get(id);
      if (group) {
        out.push(...group);
      }
    }
  }
  return out;
}

export type ComparableArtifacts = {
  /** Every model request in order, with only the allowed tool definitions. */
  requests: unknown[];
  /** Per turn: what the gateway saw and what the run returned. */
  turns: unknown[];
  /** What the engine wrote to the session file. */
  session: {
    exists: boolean;
    entries: unknown[];
    messages: unknown[];
  };
};

export function comparableArtifacts(
  artifacts: ScenarioArtifacts,
  params: { allowedToolNames: readonly string[] },
): ComparableArtifacts {
  const allowedToolNames = new Set(params.allowedToolNames);
  const requests = artifacts.requests.map((request) => {
    const body = asRecord(normalizeComparable(request.body, artifacts));
    return {
      method: request.method,
      path: request.path,
      bearer: request.bearer,
      response: request.response,
      clientAborted: request.clientAborted,
      body: { ...body, tools: keepAllowedTools(body.tools, allowedToolNames) },
    };
  });
  const turns = artifacts.turns.map((turn) => ({
    blockReplies: turn.blockReplies,
    partialReplyTexts: turn.partialReplyTexts,
    skippedActions: turn.skippedActions,
    // Error messages can quote a path inside the temp home.
    error: normalizeComparable(turn.error, artifacts),
    events: normalizeComparable(groupParallelCompletions(turn.events), artifacts),
    toolResults: normalizeComparable(turn.toolResults, artifacts),
    result: normalizeComparable(turn.result, artifacts),
  }));
  // Entry ids are generated per run, and a compaction names the entry it keeps
  // by id: that reference is compared by the position of the entry it names.
  const entryIndexById = new Map(
    artifacts.sessionEntries.flatMap((entry, index) => {
      const id = asRecord(entry).id;
      return typeof id === "string" ? [[id, index] as const] : [];
    }),
  );
  const entries = artifacts.sessionEntries.map((entry) => {
    const record = asRecord(entry);
    // Custom entries carry their type in a field; keep it so two different
    // custom entries never compare equal.
    const kind =
      record.type === "custom" || record.type === "custom_message"
        ? `${String(record.type)}:${String(record.customType)}`
        : record.type;
    const { id, parentId, firstKeptEntryId, ...rest } = record;
    void id;
    void parentId;
    let kept: Record<string, unknown> = {};
    if (firstKeptEntryId !== undefined) {
      const keptIndex =
        typeof firstKeptEntryId === "string" ? entryIndexById.get(firstKeptEntryId) : undefined;
      kept = {
        firstKeptEntry:
          keptIndex === undefined ? `unresolved:${String(firstKeptEntryId)}` : keptIndex,
      };
    }
    return { kind, ...kept, ...normalizeComparable(rest, artifacts) };
  });
  return {
    requests,
    turns,
    session: {
      exists: artifacts.sessionFileExists,
      entries,
      messages: normalizeComparable(sessionMessages(artifacts), artifacts),
    },
  };
}
