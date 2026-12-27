import fs from "node:fs/promises";

/**
 * Remove a test's temporary directory. A run the test has just aborted goes on writing its
 * transcript into that directory (the gateway fires `emitUserTranscriptUpdate` without awaiting
 * it): a plain rm lists the directory, the writer creates a file, and rmdir reports ENOTEMPTY.
 * rm's own retries wait for such a writer; a write that lands after the last attempt fails on a
 * directory that is gone, which is what the test wanted.
 */
export async function removeTempDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
