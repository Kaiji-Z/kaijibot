/**
 * The file lock on its own: what taking, holding, waiting for and losing a
 * lock means for the settings manager and the auth storage.
 */

import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireFileLock,
  acquireFileLockSync,
  acquireFileLockSyncWithRetry,
  FileLockError,
} from "./file-lock.js";

const roots: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeLockedFile(name = "locked.json"): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "kaijibot-file-lock-"));
  roots.push(root);
  const file = path.join(root, name);
  await writeFile(file, "{}");
  return file;
}

/**
 * Lets the refresh a fake timer started finish its file system work: the
 * timers are real again from here, and a real tick waits for the stat.
 */
async function settleRefresh(): Promise<void> {
  vi.useRealTimers();
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe("acquireFileLockSync", () => {
  it("takes the lock as a `<file>.lock` directory and removes it on release", async () => {
    const file = await makeLockedFile();
    const release = acquireFileLockSync(file);

    expect(existsSync(`${file}.lock`)).toBe(true);
    release();
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  it("refuses a lock another holder has, with the code and message pi's callers expect", async () => {
    const file = await makeLockedFile();
    await mkdir(`${file}.lock`);

    let error: unknown;
    try {
      acquireFileLockSync(file);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(FileLockError);
    expect(error).toMatchObject({ code: "ELOCKED", message: "Lock file is already being held" });
    // The holder's lock is not stale and stays
    expect(existsSync(`${file}.lock`)).toBe(true);
  });

  it("retries up to the given attempts while the lock is held", async () => {
    const file = await makeLockedFile();
    await mkdir(`${file}.lock`);

    const started = Date.now();
    expect(() => acquireFileLockSyncWithRetry(file, { attempts: 4, delayMs: 15 })).toThrow(
      FileLockError,
    );
    // Four attempts, three waits of 15 ms between them
    expect(Date.now() - started).toBeGreaterThanOrEqual(40);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("gets the lock when the holder releases it while it retries", async () => {
    const file = await makeLockedFile();
    const lockDir = `${file}.lock`;
    await mkdir(lockDir);
    // The retries sleep synchronously, so another thread has to let go
    const worker = new Worker(
      [
        'const { rmdirSync } = require("node:fs");',
        'const { parentPort } = require("node:worker_threads");',
        "setTimeout(() => {",
        "  rmdirSync(process.argv[2]);",
        '  parentPort.postMessage("released");',
        "}, 60);",
        'parentPort.postMessage("ready");',
      ].join("\n"),
      { eval: true, argv: [lockDir] },
    );
    try {
      await once(worker, "message");

      const release = acquireFileLockSyncWithRetry(file, { attempts: 40, delayMs: 10 });

      expect(existsSync(lockDir)).toBe(true);
      release();
      expect(existsSync(lockDir)).toBe(false);
    } finally {
      await worker.terminate();
    }
  });

  it("removes a lock that stopped being updated and takes it", async () => {
    const file = await makeLockedFile();
    const lockDir = `${file}.lock`;
    await mkdir(lockDir);
    const abandoned = new Date(Date.now() - 60_000);
    await utimes(lockDir, abandoned, abandoned);

    const release = acquireFileLockSync(file);

    expect(existsSync(lockDir)).toBe(true);
    release();
    expect(existsSync(lockDir)).toBe(false);
  });
});

describe("acquireFileLock", () => {
  it("refuses a held lock when there are no retries", async () => {
    const file = await makeLockedFile();
    await mkdir(`${file}.lock`);

    await expect(acquireFileLock(file)).rejects.toMatchObject({
      code: "ELOCKED",
      message: "Lock file is already being held",
    });
  });

  it("waits through its retries until the holder releases the lock", async () => {
    const file = await makeLockedFile();
    const lockDir = `${file}.lock`;
    await mkdir(lockDir);
    setTimeout(() => void rm(lockDir, { recursive: true }), 200);

    const release = await acquireFileLock(file, {
      retries: 8,
      minTimeoutMs: 20,
      maxTimeoutMs: 50,
    });

    expect(existsSync(lockDir)).toBe(true);
    await release();
    expect(existsSync(lockDir)).toBe(false);
    // Releasing twice is the caller's mistake; the lock is gone either way
    await expect(release()).rejects.toThrow("Lock is already released");
  });

  it("takes over a lock directory that stopped being updated", async () => {
    const file = await makeLockedFile();
    const lockDir = `${file}.lock`;
    await mkdir(lockDir);
    const abandoned = new Date(Date.now() - 120_000);
    await utimes(lockDir, abandoned, abandoned);

    const release = await acquireFileLock(file, { staleMs: 30_000 });

    expect(existsSync(lockDir)).toBe(true);
    await release();
    expect(existsSync(lockDir)).toBe(false);
  });

  it("reports a held lock as compromised when its directory is removed", async () => {
    vi.useFakeTimers();
    const file = await makeLockedFile();
    const onCompromised = vi.fn();

    const release = await acquireFileLock(file, { staleMs: 2_000, onCompromised });
    // The lock is refreshed at half the stale window
    await rm(`${file}.lock`, { recursive: true });
    await vi.advanceTimersByTimeAsync(1_100);
    await settleRefresh();

    expect(onCompromised).toHaveBeenCalledTimes(1);
    expect(onCompromised.mock.calls[0]?.[0]).toMatchObject({ code: "ECOMPROMISED" });
    await expect(release()).rejects.toThrow("Lock is already released");
  });

  it("reports a held lock as compromised when someone else touched its directory", async () => {
    vi.useFakeTimers();
    const file = await makeLockedFile();
    const lockDir = `${file}.lock`;
    const onCompromised = vi.fn();

    const release = await acquireFileLock(file, { staleMs: 2_000, onCompromised });
    const foreign = new Date(Date.now() + 3_600_000);
    await utimes(lockDir, foreign, foreign);
    await vi.advanceTimersByTimeAsync(1_100);
    await settleRefresh();

    expect(onCompromised).toHaveBeenCalledTimes(1);
    expect(onCompromised.mock.calls[0]?.[0]).toMatchObject({
      code: "ECOMPROMISED",
      message: "Unable to update lock within the stale threshold",
    });
    await release().catch((error: unknown) => error);
  });

  it("keeps a held lock fresh", async () => {
    vi.useFakeTimers();
    const file = await makeLockedFile();
    const lockDir = `${file}.lock`;
    const onCompromised = vi.fn();

    const release = await acquireFileLock(file, { staleMs: 2_000, onCompromised });
    await vi.advanceTimersByTimeAsync(1_100);
    await settleRefresh();

    expect(onCompromised).not.toHaveBeenCalled();
    await release();
    expect(existsSync(lockDir)).toBe(false);
  });
});
