/**
 * Tool-call accounting and timing from the session transcript. Both engines
 * write the same JSONL v3 session format, so reading it does not depend on
 * gateway events or on which loop ran the turn.
 *
 * Two clock readings matter. An assistant message carries the moment its
 * request started; the entry that holds it is written when the answer is
 * complete. A tool result is written when its tool has run, and the next
 * request starts right after it — or should.
 */

import fs from "node:fs";
import path from "node:path";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export type TranscriptStats = {
  /** Tool results: one per executed tool call. */
  toolResults: number;
  toolErrors: number;
  /** `toolCall` content items across assistant messages; equals toolResults when every call ran. */
  toolCallItems: number;
  /** Model requests of the turn: one per assistant message. */
  requests: number;
  /**
   * The model's answer time, summed over the requests: from a request's start
   * to the moment its message is written to the session, when the answer is
   * complete.
   */
  responseMs: number;
  /** Running the tools, summed: from an answer written to its last tool result written. */
  toolMs: number;
  /**
   * The loop's own time, summed over `steps`: from a tool result written to
   * the next request started. This is what the loop adds between two steps.
   */
  stepGapMs: number;
  /** Requests that followed a tool result. */
  steps: number;
  /** From the user's message to the last entry of the transcript; null without a user message. */
  spanMs: number | null;
  /** Clock readings (epoch ms, the gateway's clock), for placing the turn on the driver's timeline. */
  userAt: number | null;
  firstRequestAt: number | null;
  lastEntryAt: number | null;
};

export const EMPTY_TRANSCRIPT_STATS: TranscriptStats = {
  toolResults: 0,
  toolErrors: 0,
  toolCallItems: 0,
  requests: 0,
  responseMs: 0,
  toolMs: 0,
  stepGapMs: 0,
  steps: 0,
  spanMs: null,
  userAt: null,
  firstRequestAt: null,
  lastEntryAt: null,
};

/** Locates the transcript file of a session through the agent's session store. */
export function resolveSessionTranscript(params: {
  sessionsDir: string;
  sessionKey: string;
}): string | null {
  const storePath = path.join(params.sessionsDir, "sessions.json");
  if (!fs.existsSync(storePath)) {
    return null;
  }
  let store: unknown;
  try {
    store = JSON.parse(fs.readFileSync(storePath, "utf8")) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(store)) {
    return null;
  }
  const direct = store[params.sessionKey];
  const entry = isRecord(direct)
    ? direct
    : Object.values(store).find(
        (value): value is Record<string, unknown> =>
          isRecord(value) && value.key === params.sessionKey,
      );
  if (!entry || typeof entry.sessionFile !== "string") {
    return null;
  }
  const candidate = path.resolve(params.sessionsDir, entry.sessionFile);
  return fs.existsSync(candidate) ? candidate : null;
}

type TranscriptEntry = {
  /** Role of a message entry; null for the session header and bookkeeping entries. */
  role: string | null;
  /** When the entry was written. Entries carry an ISO string. */
  appendedAt: number | null;
  /** When the message was created. Messages carry epoch milliseconds. */
  createdAt: number | null;
  isError: boolean;
  toolCallItems: number;
};

function readTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

/** Every entry of the transcript with what the statistics need, in file order. */
function readTranscriptEntries(file: string): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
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
    if (!isRecord(parsed)) {
      continue;
    }
    const message = isRecord(parsed.message) ? parsed.message : null;
    entries.push({
      role: typeof message?.role === "string" ? message.role : null,
      appendedAt: readTime(parsed.timestamp),
      createdAt: message === null ? null : readTime(message.timestamp),
      isError: message?.isError === true,
      toolCallItems:
        message !== null && Array.isArray(message.content)
          ? message.content.filter(
              (item): item is Record<string, unknown> => isRecord(item) && item.type === "toolCall",
            ).length
          : 0,
    });
  }
  return entries;
}

type OpenRequest = {
  startedAt: number | null;
  writtenAt: number | null;
  lastToolResultAt: number | null;
};

export function readTranscriptStats(file: string): TranscriptStats {
  const stats: TranscriptStats = { ...EMPTY_TRANSCRIPT_STATS };
  let request: OpenRequest | null = null;
  let lastToolResultAt: number | null = null;
  // A request is closed by the next one, or by the end of the file: its answer time, then its tools'.
  const close = (current: OpenRequest): void => {
    if (current.startedAt === null || current.writtenAt === null) {
      return;
    }
    stats.responseMs += Math.max(0, current.writtenAt - current.startedAt);
    if (current.lastToolResultAt !== null) {
      stats.toolMs += Math.max(0, current.lastToolResultAt - current.writtenAt);
    }
  };
  for (const entry of readTranscriptEntries(file)) {
    const createdAt = entry.createdAt ?? entry.appendedAt;
    if (entry.appendedAt !== null) {
      stats.lastEntryAt = entry.appendedAt;
    }
    if (entry.role === "user" && stats.userAt === null) {
      stats.userAt = createdAt;
    }
    if (entry.role === "assistant") {
      if (request !== null) {
        close(request);
      }
      stats.requests += 1;
      stats.toolCallItems += entry.toolCallItems;
      if (createdAt !== null) {
        if (stats.firstRequestAt === null) {
          stats.firstRequestAt = createdAt;
        }
        if (lastToolResultAt !== null) {
          stats.steps += 1;
          stats.stepGapMs += Math.max(0, createdAt - lastToolResultAt);
        }
      }
      request = { startedAt: createdAt, writtenAt: entry.appendedAt, lastToolResultAt: null };
      lastToolResultAt = null;
    } else if (entry.role === "toolResult") {
      stats.toolResults += 1;
      if (entry.isError) {
        stats.toolErrors += 1;
      }
      lastToolResultAt = createdAt;
      if (request !== null) {
        request.lastToolResultAt = createdAt;
      }
    }
  }
  if (request !== null) {
    close(request);
  }
  stats.spanMs =
    stats.userAt !== null && stats.lastEntryAt !== null
      ? Math.max(0, stats.lastEntryAt - stats.userAt)
      : null;
  return stats;
}

/** Text of the last assistant message, for the per-round table. */
export function lastAssistantText(file: string): string {
  let text = "";
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    let entry: unknown;
    try {
      entry = JSON.parse(line) as unknown;
    } catch {
      continue;
    }
    if (!isRecord(entry) || !isRecord(entry.message) || entry.message.role !== "assistant") {
      continue;
    }
    if (Array.isArray(entry.message.content)) {
      const parts = entry.message.content
        .filter((item): item is Record<string, unknown> => isRecord(item) && item.type === "text")
        .map((item) => String(item.text))
        .filter((part) => part.trim() !== "");
      if (parts.length > 0) {
        text = parts.join("\n");
      }
    }
  }
  return text;
}
