/**
 * Replaces a file's content in one step: the new text is written beside the
 * file and renamed over it, so a reader never sees half of it. The synchronous
 * form of `src/infra/json-files.ts`'s atomic writes, for the engine's readers
 * that cannot await; a file that already exists keeps its mode.
 */

import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";

function errorCode(error: unknown): string | undefined {
  return error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
}

/** Windows can refuse to rename over a file another process holds open; then the text is copied into it. */
function renameOrCopySync(tempPath: string, path: string): void {
  try {
    renameSync(tempPath, path);
  } catch (error) {
    const code = errorCode(error);
    if (process.platform !== "win32" || (code !== "EPERM" && code !== "EEXIST")) {
      throw error;
    }
    copyFileSync(tempPath, path);
    rmSync(tempPath, { force: true });
  }
}

export function replaceFileContentSync(path: string, content: string): void {
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o666;
  const tempPath = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, content, { encoding: "utf-8", mode });
    renameOrCopySync(tempPath, path);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}
