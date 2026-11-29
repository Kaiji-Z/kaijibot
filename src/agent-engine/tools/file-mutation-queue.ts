/**
 * Serialization of file mutations, ported from pi-coding-agent 0.79.4
 * (`dist/core/tools/file-mutation-queue.js`, MIT License, Copyright Mario
 * Zechner, https://github.com/earendil-works/pi).
 */

import { realpath } from "node:fs/promises";
import { resolve } from "node:path";

/** A promise that settles when `release()` is called. */
class ReleaseGate {
  readonly released: Promise<void>;
  private resolveRelease: (() => void) | undefined;

  constructor() {
    this.released = new Promise<void>((resolveRelease) => {
      this.resolveRelease = resolveRelease;
    });
  }

  release(): void {
    this.resolveRelease?.();
  }
}

const fileMutationQueues = new Map<string, Promise<void>>();
let registrationQueue: Promise<void> = Promise.resolve();

function isMissingPathError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function getMutationQueueKey(filePath: string): Promise<string> {
  const resolvedPath = resolve(filePath);
  try {
    return await realpath(resolvedPath);
  } catch (error) {
    if (isMissingPathError(error)) {
      return resolvedPath;
    }
    throw error;
  }
}

/**
 * Serialize file mutation operations targeting the same file.
 * Operations for different files still run in parallel.
 */
export async function withFileMutationQueue<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const registration = registrationQueue.then(async () => {
    const key = await getMutationQueueKey(filePath);
    const currentQueue = fileMutationQueues.get(key) ?? Promise.resolve();
    const gate = new ReleaseGate();
    const chainedQueue = currentQueue.then(() => gate.released);
    fileMutationQueues.set(key, chainedQueue);
    return { key, currentQueue, chainedQueue, gate };
  });
  registrationQueue = registration.then(
    () => undefined,
    () => undefined,
  );
  const { key, currentQueue, chainedQueue, gate } = await registration;
  await currentQueue;
  try {
    return await fn();
  } finally {
    gate.release();
    if (fileMutationQueues.get(key) === chainedQueue) {
      fileMutationQueues.delete(key);
    }
  }
}
