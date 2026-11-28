import { asRecord, sessionMessages } from "./artifacts.js";
import { normalizeValue } from "./normalize.js";
import type { ScenarioArtifacts } from "./run-scenario.js";

/**
 * The part of a scenario's artifacts that two engines must produce identically.
 * Used by the cross-engine parity test; the per-engine tests assert the same
 * data against explicit expectations.
 *
 * What is left out differs between two runs of the same scenario rather than
 * between engines: wall-clock values, entry ids, the temp-home paths and the
 * engine name inside the run id.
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
    events: normalizeComparable(turn.events, artifacts),
    toolResults: normalizeComparable(turn.toolResults, artifacts),
    result: normalizeComparable(turn.result, artifacts),
  }));
  const entries = artifacts.sessionEntries.map((entry) => {
    const record = asRecord(entry);
    // Custom entries carry their type in a field; keep it so two different
    // custom entries never compare equal.
    const kind =
      record.type === "custom" || record.type === "custom_message"
        ? `${String(record.type)}:${String(record.customType)}`
        : record.type;
    const { id, parentId, ...rest } = record;
    void id;
    void parentId;
    return { kind, ...normalizeComparable(rest, artifacts) };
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
