/**
 * Session store: conversation sessions as append-only trees stored in JSONL
 * files.
 *
 * Each session entry has an id and parentId forming a tree structure. The
 * "leaf" pointer tracks the current position. Appending creates a child of the
 * current leaf. Branching moves the leaf to an earlier entry, allowing new
 * branches without modifying history.
 *
 * Use `buildSessionContext()` to get the resolved message list for the LLM,
 * which handles compaction summaries and follows the path from root to the
 * current leaf.
 *
 * Ported from pi-coding-agent 0.79.4 (`dist/core/session-manager.js`, MIT
 * License, Copyright Mario Zechner, https://github.com/earendil-works/pi) so
 * the files pi's loop wrote stay valid and are written the same way. The
 * session-listing helpers are left out: KaijiBot lists sessions in its gateway
 * code. One deliberate difference, marked at `_persist`: a file the caller
 * emptied on purpose is replaced instead of failing with EEXIST.
 */

import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai/compat";
import { normalizePath, resolvePath } from "./paths.js";
import {
  CURRENT_SESSION_VERSION,
  assertValidSessionId,
  buildSessionContext,
  createSessionId,
  generateId,
  isSessionEntry,
  loadEntriesFromFile,
  migrateToCurrentVersion,
} from "./session-entries.js";
import type {
  FileEntry,
  NewSessionOptions,
  SessionContext,
  SessionEntry,
  SessionHeader,
  SessionStore,
  SessionTreeNode,
  StorableMessage,
} from "./types.js";

// Callers of the store take the on-disk format version from the same module,
// as they did from pi-coding-agent.
export { CURRENT_SESSION_VERSION } from "./session-entries.js";

/**
 * Manages one conversation session. See the module doc for the tree model.
 *
 * `fileEntries`, `byId`, `leafId`, `flushed` and `_rewriteFile` are the
 * supported surface for transcript surgery (rewinding a session to an earlier
 * entry and rewriting the file); everything else goes through `append*`.
 */
export class SessionManager implements SessionStore {
  sessionId = "";
  sessionFile: string | undefined;
  private readonly sessionDir: string;
  private readonly cwd: string;
  private readonly persist: boolean;
  /** True once the file holds every entry of `fileEntries`. */
  flushed = false;
  fileEntries: FileEntry[] = [];
  byId = new Map<string, SessionEntry>();
  private readonly labelsById = new Map<string, string>();
  private readonly labelTimestampsById = new Map<string, string>();
  leafId: string | null = null;

  private constructor(
    cwd: string,
    sessionDir: string,
    sessionFile: string | undefined,
    persist: boolean,
    newSessionOptions?: NewSessionOptions,
  ) {
    this.cwd = resolvePath(cwd);
    this.sessionDir = normalizePath(sessionDir);
    this.persist = persist;
    if (persist && this.sessionDir && !existsSync(this.sessionDir)) {
      mkdirSync(this.sessionDir, { recursive: true });
    }
    if (sessionFile) {
      this.setSessionFile(sessionFile);
    } else {
      this.newSession(newSessionOptions);
    }
  }

  /** Switch to a different session file (used for resume and branching). */
  setSessionFile(sessionFile: string): void {
    this.sessionFile = resolvePath(sessionFile);
    if (existsSync(this.sessionFile)) {
      this.fileEntries = loadEntriesFromFile(this.sessionFile);
      // If the file was empty or corrupted (no valid header), truncate and
      // start fresh: appending without a session header breaks the session.
      if (this.fileEntries.length === 0) {
        const explicitPath = this.sessionFile;
        this.newSession();
        this.sessionFile = explicitPath;
        this._rewriteFile();
        this.flushed = true;
        return;
      }
      const header = this.getHeader();
      this.sessionId = header?.id ?? createSessionId();
      if (migrateToCurrentVersion(this.fileEntries)) {
        this._rewriteFile();
      }
      this._buildIndex();
      this.flushed = true;
      return;
    }
    // Preserve the explicit path the caller asked for
    const explicitPath = this.sessionFile;
    this.newSession();
    this.sessionFile = explicitPath;
  }

  newSession(options?: NewSessionOptions): string | undefined {
    if (options?.id !== undefined) {
      assertValidSessionId(options.id);
    }
    this.sessionId = options?.id ?? createSessionId();
    const timestamp = new Date().toISOString();
    const header: SessionHeader = {
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: this.sessionId,
      timestamp,
      cwd: this.cwd,
      parentSession: options?.parentSession,
    };
    this.fileEntries = [header];
    this.byId.clear();
    this.labelsById.clear();
    this.leafId = null;
    this.flushed = false;
    if (this.persist) {
      const fileTimestamp = timestamp.replace(/[:.]/gu, "-");
      this.sessionFile = join(this.sessionDir, `${fileTimestamp}_${this.sessionId}.jsonl`);
    }
    return this.sessionFile;
  }

  private _buildIndex(): void {
    this.byId.clear();
    this.labelsById.clear();
    this.labelTimestampsById.clear();
    this.leafId = null;
    for (const entry of this.fileEntries) {
      if (entry.type === "session") {
        continue;
      }
      this.byId.set(entry.id, entry);
      this.leafId = entry.id;
      if (entry.type === "label") {
        if (entry.label) {
          this.labelsById.set(entry.targetId, entry.label);
          this.labelTimestampsById.set(entry.targetId, entry.timestamp);
        } else {
          this.labelsById.delete(entry.targetId);
          this.labelTimestampsById.delete(entry.targetId);
        }
      }
    }
  }

  /** Rewrite the whole file from `fileEntries`. */
  _rewriteFile(): void {
    const sessionFile = this.sessionFile;
    if (!this.persist || !sessionFile) {
      return;
    }
    const fd = openSync(sessionFile, "w");
    try {
      for (const entry of this.fileEntries) {
        writeFileSync(fd, `${JSON.stringify(entry)}\n`);
      }
    } finally {
      closeSync(fd);
    }
  }

  isPersisted(): boolean {
    return this.persist;
  }

  getCwd(): string {
    return this.cwd;
  }

  getSessionDir(): string {
    return this.sessionDir;
  }

  getSessionId(): string {
    return this.sessionId;
  }

  getSessionFile(): string | undefined {
    return this.sessionFile;
  }

  /**
   * Append one entry to the file.
   *
   * A new session's file is created only once it holds an assistant message,
   * so a turn that never got a reply leaves no file behind. Until then entries
   * accumulate in memory and are written together.
   *
   * Unlike pi, an empty file left at the path is replaced rather than failing
   * with EEXIST: the caller emptied it on purpose (the session is restarted on
   * the same path), and pi's behavior made such a session unusable until it
   * was reset elsewhere (findings list, F2). A non-empty file is never
   * overwritten.
   */
  _persist(entry: SessionEntry): void {
    const sessionFile = this.sessionFile;
    if (!this.persist || !sessionFile) {
      return;
    }
    const hasAssistant = this.fileEntries.some(
      (existing) => existing.type === "message" && existing.message.role === "assistant",
    );
    if (!hasAssistant) {
      if (this.flushed) {
        appendFileSync(sessionFile, `${JSON.stringify(entry)}\n`);
      } else {
        // Keep unflushed so that when the assistant arrives, all entries get written
        this.flushed = false;
      }
      return;
    }
    if (!this.flushed) {
      const fd = openSessionFileForRewrite(sessionFile);
      try {
        for (const existing of this.fileEntries) {
          writeFileSync(fd, `${JSON.stringify(existing)}\n`);
        }
      } finally {
        closeSync(fd);
      }
      this.flushed = true;
    } else {
      appendFileSync(sessionFile, `${JSON.stringify(entry)}\n`);
    }
  }

  private _appendEntry(entry: SessionEntry): void {
    this.fileEntries.push(entry);
    this.byId.set(entry.id, entry);
    this.leafId = entry.id;
    this._persist(entry);
  }

  /** Append a message as child of the current leaf, then advance the leaf. Returns the entry id. */
  appendMessage(message: StorableMessage): string {
    const entry: SessionEntry = {
      type: "message",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      message,
    };
    this._appendEntry(entry);
    return entry.id;
  }

  appendThinkingLevelChange(thinkingLevel: string): string {
    const entry: SessionEntry = {
      type: "thinking_level_change",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      thinkingLevel,
    };
    this._appendEntry(entry);
    return entry.id;
  }

  appendModelChange(provider: string, modelId: string): string {
    const entry: SessionEntry = {
      type: "model_change",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      provider,
      modelId,
    };
    this._appendEntry(entry);
    return entry.id;
  }

  appendCompaction<T = unknown>(
    summary: string,
    firstKeptEntryId: string,
    tokensBefore: number,
    details?: T,
    fromHook?: boolean,
  ): string {
    const entry: SessionEntry = {
      type: "compaction",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      summary,
      firstKeptEntryId,
      tokensBefore,
      details,
      fromHook,
    };
    this._appendEntry(entry);
    return entry.id;
  }

  /** Append a custom entry that does not take part in the LLM context. */
  appendCustomEntry(customType: string, data?: unknown): string {
    const entry: SessionEntry = {
      type: "custom",
      customType,
      data,
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
    };
    this._appendEntry(entry);
    return entry.id;
  }

  appendSessionInfo(name: string): string {
    const entry: SessionEntry = {
      type: "session_info",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      name: name.trim(),
    };
    this._appendEntry(entry);
    return entry.id;
  }

  /** The current session name from the latest session_info entry, if any. */
  getSessionName(): string | undefined {
    // Walk entries in reverse; an empty name explicitly clears the title.
    const entries = this.getEntries();
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry?.type === "session_info") {
        return entry.name?.trim() || undefined;
      }
    }
    return undefined;
  }

  /** Append a custom message entry that takes part in the LLM context. */
  appendCustomMessageEntry<T = unknown>(
    customType: string,
    content: string | (TextContent | ImageContent)[],
    display: boolean,
    details?: T,
  ): string {
    const entry: SessionEntry = {
      type: "custom_message",
      customType,
      content,
      display,
      details,
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
    };
    this._appendEntry(entry);
    return entry.id;
  }

  // ── Tree traversal ────────────────────────────────────────────────────────

  getLeafId(): string | null {
    return this.leafId;
  }

  getLeafEntry(): SessionEntry | undefined {
    return this.leafId ? this.byId.get(this.leafId) : undefined;
  }

  getEntry(id: string): SessionEntry | undefined {
    return this.byId.get(id);
  }

  /** All direct children of an entry. */
  getChildren(parentId: string): SessionEntry[] {
    const children: SessionEntry[] = [];
    for (const entry of this.byId.values()) {
      if (entry.parentId === parentId) {
        children.push(entry);
      }
    }
    return children;
  }

  getLabel(id: string): string | undefined {
    return this.labelsById.get(id);
  }

  /** Set or clear (undefined or empty string) the label on an entry. */
  appendLabelChange(targetId: string, label: string | undefined): string {
    if (!this.byId.has(targetId)) {
      throw new Error(`Entry ${targetId} not found`);
    }
    const entry: SessionEntry = {
      type: "label",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      targetId,
      label,
    };
    this._appendEntry(entry);
    if (label) {
      this.labelsById.set(targetId, label);
      this.labelTimestampsById.set(targetId, entry.timestamp);
    } else {
      this.labelsById.delete(targetId);
      this.labelTimestampsById.delete(targetId);
    }
    return entry.id;
  }

  /** Walk from an entry (the leaf by default) to root, returning the path in order. */
  getBranch(fromId?: string): SessionEntry[] {
    const path: SessionEntry[] = [];
    const startId = fromId ?? this.leafId;
    let current = startId ? this.byId.get(startId) : undefined;
    while (current) {
      path.unshift(current);
      current = current.parentId ? this.byId.get(current.parentId) : undefined;
    }
    return path;
  }

  /** The session context (what gets sent to the LLM), from the current leaf. */
  buildSessionContext(): SessionContext {
    return buildSessionContext(this.getEntries(), this.leafId, this.byId);
  }

  getHeader(): SessionHeader | null {
    return (
      this.fileEntries.find((entry): entry is SessionHeader => entry.type === "session") ?? null
    );
  }

  /** All session entries except the header, as a shallow copy. */
  getEntries(): SessionEntry[] {
    return this.fileEntries.filter(isSessionEntry);
  }

  /**
   * The session as a tree structure: a shallow defensive copy of all entries.
   * A well-formed session has exactly one root; orphaned entries (broken
   * parent chain) are returned as roots too.
   */
  getTree(): SessionTreeNode[] {
    const entries = this.getEntries();
    const nodeMap = new Map<string, SessionTreeNode>();
    const roots: SessionTreeNode[] = [];
    for (const entry of entries) {
      nodeMap.set(entry.id, {
        entry,
        children: [],
        label: this.labelsById.get(entry.id),
        labelTimestamp: this.labelTimestampsById.get(entry.id),
      });
    }
    for (const entry of entries) {
      const node = nodeMap.get(entry.id);
      if (!node) {
        continue;
      }
      if (entry.parentId === null || entry.parentId === entry.id) {
        roots.push(node);
        continue;
      }
      const parent = nodeMap.get(entry.parentId);
      if (parent) {
        parent.children.push(node);
      } else {
        // Orphan: treat as root
        roots.push(node);
      }
    }
    // Sort children by timestamp (oldest first); iterative to stay safe on deep trees
    const stack = [...roots];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) {
        continue;
      }
      node.children.sort(
        (left, right) =>
          new Date(left.entry.timestamp).getTime() - new Date(right.entry.timestamp).getTime(),
      );
      stack.push(...node.children);
    }
    return roots;
  }

  // ── Branching ─────────────────────────────────────────────────────────────

  /** Start a new branch from an earlier entry: move the leaf pointer there. */
  branch(branchFromId: string): void {
    if (!this.byId.has(branchFromId)) {
      throw new Error(`Entry ${branchFromId} not found`);
    }
    this.leafId = branchFromId;
  }

  /** Reset the leaf pointer to null (before any entries). */
  resetLeaf(): void {
    this.leafId = null;
  }

  /** Branch, and append a `branch_summary` entry capturing the abandoned path. */
  branchWithSummary(
    branchFromId: string | null,
    summary: string,
    details?: unknown,
    fromHook?: boolean,
  ): string {
    if (branchFromId !== null && !this.byId.has(branchFromId)) {
      throw new Error(`Entry ${branchFromId} not found`);
    }
    this.leafId = branchFromId;
    const entry: SessionEntry = {
      type: "branch_summary",
      id: generateId(this.byId),
      parentId: branchFromId,
      timestamp: new Date().toISOString(),
      fromId: branchFromId ?? "root",
      summary,
      details,
      fromHook,
    };
    this._appendEntry(entry);
    return entry.id;
  }

  /**
   * Create a new session file containing only the path from root to the given
   * leaf, with a new session id. Returns the new session file path, or
   * undefined when not persisting.
   */
  createBranchedSession(leafId: string): string | undefined {
    const previousSessionFile = this.sessionFile;
    const path = this.getBranch(leafId);
    if (path.length === 0) {
      throw new Error(`Entry ${leafId} not found`);
    }
    // Labels are real tree entries, so later entries can be children of labels;
    // removing them requires re-chaining the retained path.
    const pathWithoutLabels: SessionEntry[] = [];
    let pathParentId: string | null = null;
    for (const entry of path) {
      if (entry.type === "label") {
        continue;
      }
      pathWithoutLabels.push({ ...entry, parentId: pathParentId });
      pathParentId = entry.id;
    }
    const newSessionId = createSessionId();
    const timestamp = new Date().toISOString();
    const fileTimestamp = timestamp.replace(/[:.]/gu, "-");
    const newSessionFile = join(this.sessionDir, `${fileTimestamp}_${newSessionId}.jsonl`);
    const header: SessionHeader = {
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: newSessionId,
      timestamp,
      cwd: this.cwd,
      parentSession: this.persist ? previousSessionFile : undefined,
    };
    // Collect the labels of the entries on the path
    const pathEntryIds = new Set(pathWithoutLabels.map((entry) => entry.id));
    const labelsToWrite: Array<{ targetId: string; label: string; timestamp: string | undefined }> =
      [];
    for (const [targetId, label] of this.labelsById) {
      if (pathEntryIds.has(targetId)) {
        labelsToWrite.push({ targetId, label, timestamp: this.labelTimestampsById.get(targetId) });
      }
    }
    const labelEntries: SessionEntry[] = [];
    let parentId = pathWithoutLabels.at(-1)?.id ?? null;
    for (const { targetId, label, timestamp: labelTimestamp } of labelsToWrite) {
      const labelEntry: SessionEntry = {
        type: "label",
        id: generateId(pathEntryIds),
        parentId,
        timestamp: labelTimestamp ?? timestamp,
        targetId,
        label,
      };
      pathEntryIds.add(labelEntry.id);
      labelEntries.push(labelEntry);
      parentId = labelEntry.id;
    }
    this.fileEntries = [header, ...pathWithoutLabels, ...labelEntries];
    this.sessionId = newSessionId;
    if (!this.persist) {
      this._buildIndex();
      return undefined;
    }
    this.sessionFile = newSessionFile;
    this._buildIndex();
    // Only write the file now if it contains an assistant message (see _persist)
    const hasAssistant = this.fileEntries.some(
      (entry) => entry.type === "message" && entry.message.role === "assistant",
    );
    if (hasAssistant) {
      this._rewriteFile();
      this.flushed = true;
    } else {
      this.flushed = false;
    }
    return newSessionFile;
  }

  // ── Constructors ──────────────────────────────────────────────────────────

  /** Open a specific session file. `sessionDir` defaults to the file's parent. */
  static open(path: string, sessionDir?: string, cwdOverride?: string): SessionManager {
    const resolvedFile = resolvePath(path);
    const entries = loadEntriesFromFile(resolvedFile);
    const cwd =
      cwdOverride ?? entries.find((entry) => entry.type === "session")?.cwd ?? process.cwd();
    const dir = sessionDir ? normalizePath(sessionDir) : resolve(resolvedFile, "..");
    return new SessionManager(cwd, dir, resolvedFile, true);
  }

  /** Create an in-memory session (no file persistence). */
  static inMemory(cwd = process.cwd()): SessionManager {
    return new SessionManager(cwd, "", undefined, false);
  }

  /**
   * Fork a session into a target directory: a new session file with a new id
   * and the full history of the source session.
   */
  static forkFrom(
    sourcePath: string,
    targetCwd: string,
    sessionDir?: string,
    options?: NewSessionOptions,
  ): SessionManager {
    const resolvedSourcePath = resolvePath(sourcePath);
    const resolvedTargetCwd = resolvePath(targetCwd);
    const sourceEntries = loadEntriesFromFile(resolvedSourcePath);
    if (sourceEntries.length === 0) {
      throw new Error(
        `Cannot fork: source session file is empty or invalid: ${resolvedSourcePath}`,
      );
    }
    const sourceHeader = sourceEntries.find((entry) => entry.type === "session");
    if (!sourceHeader) {
      throw new Error(`Cannot fork: source session has no header: ${resolvedSourcePath}`);
    }
    // Callers pass the target directory; without one the fork lives next to the source.
    const dir = sessionDir ? normalizePath(sessionDir) : resolve(resolvedSourcePath, "..");
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    if (options?.id !== undefined) {
      assertValidSessionId(options.id);
    }
    const newSessionId = options?.id ?? createSessionId();
    const timestamp = new Date().toISOString();
    const fileTimestamp = timestamp.replace(/[:.]/gu, "-");
    const newSessionFile = join(dir, `${fileTimestamp}_${newSessionId}.jsonl`);
    const newHeader: SessionHeader = {
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: newSessionId,
      timestamp,
      cwd: resolvedTargetCwd,
      parentSession: resolvedSourcePath,
    };
    writeFileSync(newSessionFile, `${JSON.stringify(newHeader)}\n`, { flag: "wx" });
    for (const entry of sourceEntries) {
      if (entry.type !== "session") {
        appendFileSync(newSessionFile, `${JSON.stringify(entry)}\n`);
      }
    }
    return new SessionManager(resolvedTargetCwd, dir, newSessionFile, true);
  }
}

/**
 * Opens a session file for a full rewrite when entries are first flushed.
 * The exclusive create keeps an unknown, non-empty file from being clobbered;
 * an empty one is the caller's doing and is replaced.
 */
function openSessionFileForRewrite(sessionFile: string): number {
  try {
    return openSync(sessionFile, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
    if (statSync(sessionFile).size !== 0) {
      throw error;
    }
    return openSync(sessionFile, "w");
  }
}
