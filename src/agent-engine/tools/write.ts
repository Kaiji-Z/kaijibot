/**
 * The write tool, ported from pi-coding-agent 0.79.4 (`dist/core/tools/write.js`,
 * MIT License, Copyright Mario Zechner, https://github.com/earendil-works/pi).
 * The terminal renderers are not ported.
 */

import { mkdir as fsMkdir, writeFile as fsWriteFile } from "node:fs/promises";
import { dirname } from "node:path";
import { Type } from "typebox";
import type { Static } from "typebox";
import type { AgentTool } from "../types.js";
import { withFileMutationQueue } from "./file-mutation-queue.js";
import { resolveToCwd } from "./path-utils.js";

const writeSchema = Type.Object({
  path: Type.String({ description: "Path to the file to write (relative or absolute)" }),
  content: Type.String({ description: "Content to write to the file" }),
});

export type WriteToolInput = Static<typeof writeSchema>;

/**
 * Pluggable operations for the write tool.
 * Override these to delegate file writing to remote systems (for example SSH).
 */
export interface WriteOperations {
  /** Write content to a file */
  writeFile: (absolutePath: string, content: string) => Promise<void>;
  /** Create directory recursively */
  mkdir: (dir: string) => Promise<void>;
}

export interface WriteToolOptions {
  /** Custom operations for file writing. Default: local filesystem */
  operations?: WriteOperations;
}

const defaultWriteOperations: WriteOperations = {
  writeFile: (filePath, content) => fsWriteFile(filePath, content, "utf-8"),
  mkdir: async (dir) => {
    await fsMkdir(dir, { recursive: true });
  },
};

export function createWriteTool(
  cwd: string,
  options?: WriteToolOptions,
): AgentTool<typeof writeSchema, undefined> {
  const ops = options?.operations ?? defaultWriteOperations;
  return {
    name: "write",
    label: "write",
    description:
      "Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
    parameters: writeSchema,
    async execute(_toolCallId, { path, content }, signal) {
      const absolutePath = resolveToCwd(path, cwd);
      const dir = dirname(absolutePath);
      return withFileMutationQueue(absolutePath, async () => {
        // Do not reject from an abort event listener here: that would release the
        // mutation queue while an in-flight filesystem operation may still finish.
        // Checking signal.aborted after each await observes the same aborts while
        // keeping the queue locked until the current operation has settled.
        const throwIfAborted = () => {
          if (signal?.aborted) {
            throw new Error("Operation aborted");
          }
        };
        throwIfAborted();
        // Create parent directories if needed.
        await ops.mkdir(dir);
        throwIfAborted();
        // Write the file contents.
        await ops.writeFile(absolutePath, content);
        throwIfAborted();
        return {
          content: [
            { type: "text", text: `Successfully wrote ${content.length} bytes to ${path}` },
          ],
          details: undefined,
        };
      });
    },
  };
}
