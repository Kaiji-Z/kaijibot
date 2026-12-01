/**
 * Refuses writes under the real state directory. The eval gateway runs on a
 * copy and is pinned to it by environment, config and rewritten paths; this is
 * the last line behind those: a write that still targets the real directory
 * throws instead of happening, and the refusal is announced on stderr with a
 * marker the eval runner looks for in the gateway log.
 *
 * It patches the write entry points of `node:fs` (sync, callback and promises)
 * for the process that installs it. Reads are not touched. It is a tripwire,
 * not a sandbox: a child process that writes with its own tools is not seen.
 *
 * The eval gateway loads it through `tripwire-preload.mjs` (`NODE_OPTIONS
 * --import`), before any gateway code; the runner installs it in-process for
 * its own file operations.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TRIPWIRE_MARKER = "KAIJIBOT_EVAL_TRIPWIRE";
export const TRIPWIRE_ERROR_NAME = "EvalTripwireError";

/** `[method, index of the path argument]` of the synchronous calls that write. */
const SYNC_WRITES: ReadonlyArray<readonly [string, number]> = [
  ["writeFileSync", 0],
  ["appendFileSync", 0],
  ["mkdirSync", 0],
  ["renameSync", 0],
  ["renameSync", 1],
  ["copyFileSync", 1],
  ["cpSync", 1],
  ["rmSync", 0],
  ["rmdirSync", 0],
  ["unlinkSync", 0],
  ["truncateSync", 0],
  ["chmodSync", 0],
  ["chownSync", 0],
  ["utimesSync", 0],
  ["symlinkSync", 1],
  ["linkSync", 1],
];

/** The callback spellings of the same calls. */
const CALLBACK_WRITES: ReadonlyArray<readonly [string, number]> = [
  ["writeFile", 0],
  ["appendFile", 0],
  ["mkdir", 0],
  ["rename", 0],
  ["rename", 1],
  ["copyFile", 1],
  ["cp", 1],
  ["rm", 0],
  ["rmdir", 0],
  ["unlink", 0],
  ["truncate", 0],
  ["chmod", 0],
  ["chown", 0],
  ["utimes", 0],
  ["symlink", 1],
  ["link", 1],
];

/** The promise spellings: the same names on `fs.promises`. */
const PROMISE_WRITES: ReadonlyArray<readonly [string, number]> = CALLBACK_WRITES;

type AnyFunction = (...args: never[]) => unknown;
type FunctionTable = Record<string, AnyFunction>;

type Patch = { table: FunctionTable; key: string; original: AnyFunction };

/** True when `target` is `root` itself or lies below it. */
export function isUnder(target: string, root: string): boolean {
  const resolved = path.resolve(target);
  return resolved === root || resolved.startsWith(`${root}/`);
}

/** The path a path argument names; null when the argument is a file descriptor. */
function pathOf(argument: unknown): string | null {
  if (typeof argument === "string") {
    return argument;
  }
  if (Buffer.isBuffer(argument)) {
    return argument.toString("utf8");
  }
  if (argument instanceof URL) {
    return fileURLToPath(argument);
  }
  return null;
}

/** Whether `open` flags ask for writing: a string flag or the numeric `O_*` bits. */
function isWriteFlags(flags: unknown): boolean {
  if (typeof flags === "string") {
    return /[wax+]/.test(flags);
  }
  if (typeof flags === "number") {
    return (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0;
  }
  // The default of `open` is read-only.
  return false;
}

export function createTripwireError(target: string, root: string): Error {
  const error = new Error(
    `${TRIPWIRE_MARKER}: refused a write under the real state directory (${target} is below ${root})`,
  );
  error.name = TRIPWIRE_ERROR_NAME;
  return error;
}

/**
 * Installs the tripwire for `realStateDir` and returns its uninstaller.
 * `onRefusal` is told of every refused path (default: one stderr line).
 */
export function installWriteTripwire(
  realStateDir: string,
  onRefusal: (target: string) => void = (target) => {
    process.stderr.write(
      `${TRIPWIRE_MARKER}: refused a write to ${target} (the real state directory is off limits)\n`,
    );
  },
): () => void {
  const root = path.resolve(realStateDir);
  const patches: Patch[] = [];
  const refuse = (target: string): never => {
    onRefusal(target);
    throw createTripwireError(target, root);
  };
  const checkArgument = (
    args: readonly unknown[],
    index: number,
    transform: (value: string) => string = (value) => value,
  ): void => {
    const named = pathOf(args[index]);
    const target = named === null ? null : transform(named);
    if (target !== null && isUnder(target, root)) {
      refuse(target);
    }
  };
  const patch = (
    table: FunctionTable,
    key: string,
    inspect: (args: readonly unknown[]) => void,
    rejects = false,
  ): void => {
    const original = table[key];
    if (typeof original !== "function") {
      return;
    }
    const call = (self: unknown, args: never[]): unknown => {
      inspect(args);
      return Reflect.apply(original, self, args);
    };
    // The promise spellings reject where the others throw.
    const patched = (
      rejects
        ? async function (this: unknown, ...args: never[]): Promise<unknown> {
            return call(this, args);
          }
        : function (this: unknown, ...args: never[]): unknown {
            return call(this, args);
          }
    ) as AnyFunction;
    patches.push({ table, key, original });
    table[key] = patched;
  };

  const fsTable = fs as unknown as FunctionTable;
  for (const [key, index] of SYNC_WRITES) {
    patch(fsTable, key, (args) => checkArgument(args, index));
  }
  for (const [key, index] of CALLBACK_WRITES) {
    patch(fsTable, key, (args) => checkArgument(args, index));
  }
  const promisesTable = fs.promises as unknown as FunctionTable;
  for (const [key, index] of PROMISE_WRITES) {
    patch(promisesTable, key, (args) => checkArgument(args, index), true);
  }
  for (const table of [fsTable, promisesTable]) {
    patch(
      table,
      "open",
      (args) => {
        if (isWriteFlags(args[1])) {
          checkArgument(args, 0);
        }
      },
      table === promisesTable,
    );
    patch(table, "openSync", (args) => {
      if (isWriteFlags(args[1])) {
        checkArgument(args, 0);
      }
    });
  }
  patch(fsTable, "createWriteStream", (args) => checkArgument(args, 0));
  // `mkdtemp` creates its directory inside the parent of the prefix it is given.
  patch(fsTable, "mkdtempSync", (args) => checkArgument(args, 0, path.dirname));
  patch(fsTable, "mkdtemp", (args) => checkArgument(args, 0, path.dirname));
  patch(promisesTable, "mkdtemp", (args) => checkArgument(args, 0, path.dirname), true);

  syncExports();
  return () => {
    for (const { table, key, original } of patches) {
      table[key] = original;
    }
    patches.length = 0;
    syncExports();
  };
}

/** Makes the named ESM imports of `node:fs` see the patches; a no-op where the hook is absent. */
function syncExports(): void {
  const sync = (fs as unknown as { syncBuiltinESMExports?: () => void }).syncBuiltinESMExports;
  if (typeof sync === "function") {
    sync.call(fs);
  }
}
