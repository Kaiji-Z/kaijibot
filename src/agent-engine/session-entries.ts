/**
 * Entries of a session file (JSONL, format version 3): how they are parsed,
 * migrated from older versions and walked from the leaf to the root into the
 * context a model sees.
 *
 * Ported from pi-coding-agent 0.79.4 (`dist/core/session-manager.js`, MIT
 * License, Copyright Mario Zechner, https://github.com/earendil-works/pi) so
 * the files pi's loop wrote stay valid and are written the same way.
 */

import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { resolvePath } from "./paths.js";
import {
  createBranchSummaryMessage,
  createCompactionSummaryMessage,
  createCustomMessage,
} from "./session-messages.js";
import type { FileEntry, SessionContext, SessionEntry } from "./types.js";
import { uuidv7 } from "./uuid.js";

export const CURRENT_SESSION_VERSION = 3;

const SESSION_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/u;
const SESSION_READ_BUFFER_SIZE = 1024 * 1024;

export function createSessionId(): string {
  return uuidv7();
}

export function assertValidSessionId(id: string): void {
  if (!SESSION_ID_PATTERN.test(id)) {
    throw new Error(
      "Session id must be non-empty, contain only alphanumeric characters, '-', '_', and '.', and start and end with an alphanumeric character",
    );
  }
}

/** Generate a unique short ID (8 hex chars, collision-checked). */
export function generateId(taken: Has<string>): string {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const id = randomUUID().slice(0, 8);
    if (!taken.has(id)) {
      return id;
    }
  }
  return randomUUID();
}

type Has<T> = Pick<Set<T>, "has">;

/** A v1 entry: it carries no id/parentId yet, and compactions kept an index. */
type LegacyCompactionFields = { firstKeptEntryIndex?: number };

/** Migrate v1 → v2: add id/parentId tree structure. Mutates in place. */
function migrateV1ToV2(entries: FileEntry[]): void {
  const ids = new Set<string>();
  let previousId: string | null = null;
  for (const entry of entries) {
    if (entry.type === "session") {
      entry.version = 2;
      continue;
    }
    const legacy = entry as SessionEntry & LegacyCompactionFields;
    legacy.id = generateId(ids);
    legacy.parentId = previousId;
    previousId = legacy.id;
    // Convert firstKeptEntryIndex to firstKeptEntryId for compaction
    if (legacy.type === "compaction" && typeof legacy.firstKeptEntryIndex === "number") {
      const targetEntry = entries[legacy.firstKeptEntryIndex];
      if (targetEntry && targetEntry.type !== "session") {
        legacy.firstKeptEntryId = targetEntry.id;
      }
      delete legacy.firstKeptEntryIndex;
    }
  }
}

/** Migrate v2 → v3: rename the hookMessage role to custom. Mutates in place. */
function migrateV2ToV3(entries: FileEntry[]): void {
  for (const entry of entries) {
    if (entry.type === "session") {
      entry.version = 3;
      continue;
    }
    // v2 sessions stored plugin messages under a role that no longer exists
    if (entry.type === "message" && (entry.message as { role: string }).role === "hookMessage") {
      (entry.message as { role: string }).role = "custom";
    }
  }
}

/** Run all migrations that bring entries to the current version; true if any ran. */
export function migrateToCurrentVersion(entries: FileEntry[]): boolean {
  const header = entries.find((entry) => entry.type === "session");
  const version = header?.version ?? 1;
  if (version >= CURRENT_SESSION_VERSION) {
    return false;
  }
  if (version < 2) {
    migrateV1ToV2(entries);
  }
  if (version < 3) {
    migrateV2ToV3(entries);
  }
  return true;
}

export function migrateSessionEntries(entries: FileEntry[]): void {
  migrateToCurrentVersion(entries);
}

/**
 * Reads one persisted line. The file format is an external boundary: an entry
 * is accepted only when it is an object with a string `type`, which is what
 * every consumer keys on.
 */
export function parseSessionEntryLine(line: string): FileEntry | null {
  if (!line.trim()) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(line);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    return typeof (value as { type?: unknown }).type === "string" ? (value as FileEntry) : null;
  } catch {
    // Skip malformed lines
    return null;
  }
}

export function parseSessionEntries(content: string): FileEntry[] {
  const entries: FileEntry[] = [];
  for (const line of content.trim().split("\n")) {
    const entry = parseSessionEntryLine(line);
    if (entry) {
      entries.push(entry);
    }
  }
  return entries;
}

export function getLatestCompactionEntry(entries: SessionEntry[]): CompactionEntryOfEntry | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.type === "compaction") {
      return entry;
    }
  }
  return null;
}

type CompactionEntryOfEntry = Extract<SessionEntry, { type: "compaction" }>;

export function isSessionEntry(entry: FileEntry): entry is SessionEntry {
  return entry.type !== "session";
}

/**
 * Build the session context from entries using tree traversal. If leafId is
 * provided, walks from that entry to root; handles compaction and branch
 * summaries along the path.
 */
export function buildSessionContext(
  entries: SessionEntry[],
  leafId?: string | null,
  byId?: Map<string, SessionEntry>,
): SessionContext {
  const index = byId ?? new Map(entries.map((entry) => [entry.id, entry] as const));
  if (leafId === null) {
    // Explicitly null: navigated to before the first entry
    return { messages: [], thinkingLevel: "off", model: null };
  }
  const leaf = (leafId ? index.get(leafId) : undefined) ?? entries.at(-1);
  if (!leaf) {
    return { messages: [], thinkingLevel: "off", model: null };
  }
  // Walk from leaf to root, collecting the path
  const path: SessionEntry[] = [];
  let current: SessionEntry | undefined = leaf;
  while (current) {
    path.unshift(current);
    current = current.parentId ? index.get(current.parentId) : undefined;
  }
  // Extract settings and find the latest compaction on the path
  let thinkingLevel = "off";
  let model: SessionContext["model"] = null;
  let compaction: CompactionEntryOfEntry | undefined;
  for (const entry of path) {
    if (entry.type === "thinking_level_change") {
      thinkingLevel = entry.thinkingLevel;
    } else if (entry.type === "model_change") {
      model = { provider: entry.provider, modelId: entry.modelId };
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      model = { provider: entry.message.provider, modelId: entry.message.model };
    } else if (entry.type === "compaction") {
      compaction = entry;
    }
  }
  // With a compaction on the path the context is: the summary, then the kept
  // messages (from firstKeptEntryId up to the compaction), then everything after.
  const messages: SessionContext["messages"] = [];
  const appendMessage = (entry: SessionEntry): void => {
    if (entry.type === "message") {
      messages.push(entry.message);
    } else if (entry.type === "custom_message") {
      messages.push(
        createCustomMessage(
          entry.customType,
          entry.content,
          entry.display,
          entry.details,
          entry.timestamp,
        ),
      );
    } else if (entry.type === "branch_summary" && entry.summary) {
      messages.push(createBranchSummaryMessage(entry.summary, entry.fromId, entry.timestamp));
    }
  };
  const compactionIndex = compaction
    ? path.findIndex((entry) => entry.type === "compaction" && entry.id === compaction.id)
    : -1;
  if (compaction && compactionIndex >= 0) {
    messages.push(
      createCompactionSummaryMessage(
        compaction.summary,
        compaction.tokensBefore,
        compaction.timestamp,
      ),
    );
    let foundFirstKept = false;
    for (let index = 0; index < compactionIndex; index += 1) {
      const entry = path[index];
      if (entry) {
        if (entry.id === compaction.firstKeptEntryId) {
          foundFirstKept = true;
        }
        if (foundFirstKept) {
          appendMessage(entry);
        }
      }
    }
    for (let index = compactionIndex + 1; index < path.length; index += 1) {
      const entry = path[index];
      if (entry) {
        appendMessage(entry);
      }
    }
  } else {
    for (const entry of path) {
      appendMessage(entry);
    }
  }
  return { messages, thinkingLevel, model };
}

export function loadEntriesFromFile(filePath: string): FileEntry[] {
  const resolvedFilePath = resolvePath(filePath);
  if (!existsSync(resolvedFilePath)) {
    return [];
  }
  const entries: FileEntry[] = [];
  const fd = openSync(resolvedFilePath, "r");
  try {
    const decoder = new StringDecoder("utf8");
    const buffer = Buffer.allocUnsafe(SESSION_READ_BUFFER_SIZE);
    let pending = "";
    for (;;) {
      const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) {
        break;
      }
      pending += decoder.write(buffer.subarray(0, bytesRead));
      let lineStart = 0;
      let newlineIndex = pending.indexOf("\n", lineStart);
      while (newlineIndex !== -1) {
        const entry = parseSessionEntryLine(pending.slice(lineStart, newlineIndex));
        if (entry) {
          entries.push(entry);
        }
        lineStart = newlineIndex + 1;
        newlineIndex = pending.indexOf("\n", lineStart);
      }
      pending = pending.slice(lineStart);
    }
    pending += decoder.end();
    const finalEntry = parseSessionEntryLine(pending);
    if (finalEntry) {
      entries.push(finalEntry);
    }
  } finally {
    closeSync(fd);
  }
  // A file without a valid session header is treated as empty
  const header = entries[0];
  if (!header || header.type !== "session" || typeof header.id !== "string") {
    return [];
  }
  return entries;
}
