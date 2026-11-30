/**
 * The file lock pi's settings manager and auth storage took through
 * `proper-lockfile`: the lock is a `<file>.lock` directory, created with one
 * atomic `mkdir`, and a lock directory that stopped being updated counts as
 * stale. Ported from proper-lockfile 4.1.2 (`lib/lockfile.js`,
 * `lib/mtime-precision.js`; MIT License, Copyright (c) 2018 Made With MOXY
 * Lda) as pi-coding-agent 0.79.4 called it (`dist/core/settings-manager.js`,
 * `dist/core/auth-storage.js`). KaijiBot never declared proper-lockfile, so
 * the parts pi reached live here; the lock directory convention is kept, so
 * a lock either library leaves is seen by the other.
 */

import { mkdirSync, rmdirSync, statSync } from "node:fs";
import { mkdir, rmdir, stat, utimes } from "node:fs/promises";

/** `proper-lockfile`'s default: a lock directory older than this was abandoned. */
const DEFAULT_STALE_MS = 10_000;
const MIN_STALE_MS = 2_000;
const MIN_UPDATE_MS = 1_000;

export interface SyncLockOptions {
  /** Attempts before the lock counts as held; pi's callers make ten. */
  attempts?: number;
  /** Wait between attempts; pi's callers wait 20 ms. */
  delayMs?: number;
}

export interface AsyncLockOptions {
  /** A lock directory not updated for this long is removed. 10 s unless set. */
  staleMs?: number;
  /** Acquisitions after the first; each waits longer than the one before. */
  retries?: number;
  /** First wait between attempts; 100 ms unless set. */
  minTimeoutMs?: number;
  /** Longest wait between attempts; 10 s unless set. */
  maxTimeoutMs?: number;
  /** Called once when a held lock was removed or taken by someone else. */
  onCompromised?: (error: Error) => void;
}

/** Another holder has the lock. `code` is what pi's callers test. */
export class FileLockError extends Error {
  readonly code = "ELOCKED";

  constructor(message = "Lock file is already being held") {
    super(message);
    this.name = "FileLockError";
  }
}

/** A held lock was removed or taken by someone else. */
class FileLockCompromisedError extends Error {
  readonly code = "ECOMPROMISED";

  constructor(message: string) {
    super(message);
    this.name = "FileLockCompromisedError";
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function removeLockDirSync(lockDir: string): void {
  try {
    rmdirSync(lockDir);
  } catch (error) {
    // Released meanwhile
    if (errorCode(error) !== "ENOENT") {
      throw error;
    }
  }
}

async function removeLockDir(lockDir: string): Promise<void> {
  try {
    await rmdir(lockDir);
  } catch (error) {
    // Released meanwhile
    if (errorCode(error) !== "ENOENT") {
      throw error;
    }
  }
}

function isLockStale(mtimeMs: number, staleMs: number): boolean {
  return mtimeMs < Date.now() - staleMs;
}

/**
 * One acquisition. A lock that was released between the failed `mkdir` and the
 * `stat` counts as stale: removing it is a no-op and the lock is taken right
 * after. A stale lock is removed and the acquisition runs once more without
 * the stale check.
 */
function tryAcquireSync(file: string, staleMs: number): string {
  const lockDir = `${file}.lock`;
  try {
    mkdirSync(lockDir);
  } catch (error) {
    if (errorCode(error) !== "EEXIST") {
      throw error;
    }
    if (staleMs <= 0) {
      throw new FileLockError();
    }
    let mtimeMs: number;
    try {
      mtimeMs = statSync(lockDir).mtimeMs;
    } catch (statError) {
      if (errorCode(statError) === "ENOENT") {
        return tryAcquireSync(file, 0);
      }
      throw statError;
    }
    if (!isLockStale(mtimeMs, staleMs)) {
      throw new FileLockError();
    }
    removeLockDirSync(lockDir);
    return tryAcquireSync(file, 0);
  }
  return lockDir;
}

/**
 * Takes the lock on `file`, removing a stale one, and returns its release.
 * Throws `FileLockError` while another holder has it.
 */
export function acquireFileLockSync(file: string, staleMs = DEFAULT_STALE_MS): () => void {
  const lockDir = tryAcquireSync(file, Math.max(staleMs, MIN_STALE_MS));
  return () => removeLockDirSync(lockDir);
}

/** `acquireFileLockSync` up to `attempts` times, sleeping between failed ones. */
export function acquireFileLockSyncWithRetry(
  file: string,
  options: SyncLockOptions = {},
): () => void {
  const attempts = options.attempts ?? 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return acquireFileLockSync(file);
    } catch (error) {
      if (!(error instanceof FileLockError) || attempt === attempts) {
        throw error;
      }
      // Sleep synchronously: the callers of the sync lock cannot await
      sleepSync(options.delayMs ?? 0);
    }
  }
  throw new Error("Failed to acquire file lock");
}

type MtimePrecision = "s" | "ms";

let probedPrecision: MtimePrecision | undefined;

/**
 * Reads the lock directory's mtime and the file system's precision, as
 * `proper-lockfile` does after acquiring: a later refresh writes an mtime the
 * same precision can reproduce.
 */
async function probeMtime(lockDir: string): Promise<{ mtime: Date; precision: MtimePrecision }> {
  if (probedPrecision) {
    return { mtime: (await stat(lockDir)).mtime, precision: probedPrecision };
  }
  // Not on the second, so a file system with second precision is told apart
  const probed = new Date(Math.ceil(Date.now() / 1000) * 1000 + 5);
  await utimes(lockDir, probed, probed);
  const mtime = (await stat(lockDir)).mtime;
  probedPrecision = mtime.getTime() % 1000 === 0 ? "s" : "ms";
  return { mtime, precision: probedPrecision };
}

function currentMtime(precision: MtimePrecision): Date {
  const now = precision === "s" ? Math.ceil(Date.now() / 1000) * 1000 : Date.now();
  return new Date(now);
}

/** The `retry` package's wait before attempt `attempt` (from 0): doubled per attempt, randomized, capped. */
function retryDelayMs(attempt: number, minTimeoutMs: number, maxTimeoutMs: number): number {
  const timeout = Math.round((Math.random() + 1) * minTimeoutMs * 2 ** attempt);
  return Math.min(timeout, maxTimeoutMs);
}

type HeldLock = {
  lockDir: string;
  staleMs: number;
  updateMs: number;
  mtime: Date;
  precision: MtimePrecision;
  lastUpdate: number;
  updateTimeout: NodeJS.Timeout | null;
  updateDelay: number | null;
  released: boolean;
  onCompromised: (error: Error) => void;
};

/** The async locks held in this process, removed when it exits. */
const heldLocks = new Set<HeldLock>();

function releaseHeldLocksOnExit(): void {
  for (const lock of heldLocks) {
    try {
      rmdirSync(lock.lockDir);
    } catch {
      // Already removed
    }
  }
  heldLocks.clear();
}

let exitHandlerInstalled = false;

/** Marks a held lock as lost and tells its holder. */
function compromise(lock: HeldLock, error: Error): void {
  lock.released = true;
  if (lock.updateTimeout) {
    clearTimeout(lock.updateTimeout);
    lock.updateTimeout = null;
  }
  heldLocks.delete(lock);
  lock.onCompromised(error);
}

/**
 * Keeps a held lock fresh: every `updateMs` the lock directory's mtime is
 * checked against the one this holder wrote and moved to now. A directory
 * that is gone, that was touched by someone else, or that could not be
 * refreshed within the stale window compromises the lock.
 */
function updateLock(lock: HeldLock): void {
  if (lock.updateTimeout || lock.released) {
    return;
  }
  lock.updateDelay ??= lock.updateMs;
  lock.updateTimeout = setTimeout(() => {
    lock.updateTimeout = null;
    const compromised = (error: unknown): void => {
      const failure = toError(error);
      (failure as NodeJS.ErrnoException).code = "ECOMPROMISED";
      compromise(lock, failure);
    };
    const refresh = async (): Promise<void> => {
      let mtime: Date;
      try {
        const stats = await stat(lock.lockDir);
        if (lock.mtime.getTime() !== stats.mtime.getTime()) {
          compromised(
            new FileLockCompromisedError("Unable to update lock within the stale threshold"),
          );
          return;
        }
        mtime = currentMtime(lock.precision);
        await utimes(lock.lockDir, mtime, mtime);
      } catch (error) {
        // Released meanwhile
        if (lock.released) {
          return;
        }
        // Keep retrying unless the lock directory was deleted or is over the threshold
        if (errorCode(error) === "ENOENT" || lock.lastUpdate + lock.staleMs < Date.now()) {
          compromised(error);
          return;
        }
        lock.updateDelay = MIN_UPDATE_MS;
        updateLock(lock);
        return;
      }
      // Released while the directory was being updated
      if (lock.released) {
        return;
      }
      lock.mtime = mtime;
      lock.lastUpdate = Date.now();
      lock.updateDelay = null;
      updateLock(lock);
    };
    void refresh();
  }, lock.updateDelay);
  // The timer must not keep the process alive: held locks are removed on exit
  lock.updateTimeout.unref?.();
}

async function tryAcquire(
  file: string,
  staleMs: number,
): Promise<{ lockDir: string; mtime: Date; precision: MtimePrecision }> {
  const lockDir = `${file}.lock`;
  try {
    await mkdir(lockDir);
  } catch (error) {
    if (errorCode(error) !== "EEXIST") {
      throw error;
    }
    if (staleMs <= 0) {
      throw new FileLockError();
    }
    let mtimeMs: number;
    try {
      mtimeMs = (await stat(lockDir)).mtimeMs;
    } catch (statError) {
      if (errorCode(statError) === "ENOENT") {
        return tryAcquire(file, 0);
      }
      throw statError;
    }
    if (!isLockStale(mtimeMs, staleMs)) {
      throw new FileLockError();
    }
    await removeLockDir(lockDir);
    return tryAcquire(file, 0);
  }
  const { mtime, precision } = await probeMtime(lockDir);
  return { lockDir, mtime, precision };
}

/**
 * Takes the lock on `file`, waiting through `retries` acquisitions while
 * another holder has it, and returns its release. While held, the lock
 * directory is kept fresh; when it is lost anyway, `onCompromised` is told.
 */
export async function acquireFileLock(
  file: string,
  options: AsyncLockOptions = {},
): Promise<() => Promise<void>> {
  const staleMs = Math.max(options.staleMs ?? DEFAULT_STALE_MS, MIN_STALE_MS);
  const retries = options.retries ?? 0;
  const minTimeoutMs = options.minTimeoutMs ?? 100;
  const maxTimeoutMs = options.maxTimeoutMs ?? 10_000;
  let acquired: Awaited<ReturnType<typeof tryAcquire>>;
  for (let attempt = 0; ; attempt++) {
    try {
      acquired = await tryAcquire(file, staleMs);
      break;
    } catch (error) {
      if (attempt >= retries) {
        throw error;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, retryDelayMs(attempt, minTimeoutMs, maxTimeoutMs));
      });
    }
  }
  const lock: HeldLock = {
    lockDir: acquired.lockDir,
    staleMs,
    updateMs: Math.max(staleMs / 2, MIN_UPDATE_MS),
    mtime: acquired.mtime,
    precision: acquired.precision,
    lastUpdate: Date.now(),
    updateTimeout: null,
    updateDelay: null,
    released: false,
    onCompromised:
      options.onCompromised ??
      ((error: Error) => {
        throw error;
      }),
  };
  heldLocks.add(lock);
  if (!exitHandlerInstalled) {
    exitHandlerInstalled = true;
    process.on("exit", releaseHeldLocksOnExit);
  }
  updateLock(lock);
  return async () => {
    if (lock.released) {
      throw new Error("Lock is already released");
    }
    lock.released = true;
    if (lock.updateTimeout) {
      clearTimeout(lock.updateTimeout);
      lock.updateTimeout = null;
    }
    heldLocks.delete(lock);
    await removeLockDir(lock.lockDir);
  };
}
