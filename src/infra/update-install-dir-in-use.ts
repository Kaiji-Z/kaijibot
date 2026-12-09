import fs from "node:fs/promises";
import path from "node:path";

/**
 * How a package manager's attempt to rename the package folder itself failed.
 *
 * A global install replaces the package folder, and npm's first step is to rename the old one
 * to `.<name>-<suffix>`. On Windows that rename fails while anything else holds the folder:
 * with EBUSY when a process keeps the folder as its working directory, with EPERM when a file
 * or a subfolder inside is open (measured 2026-12-09 on Windows 11 against
 * `npm i -g kaijibot@latest`; a running gateway that has a native addon loaded does not block
 * it). The manager's own lines say none of that.
 */
export type InstallDirRenameFailure = {
  code: "EBUSY" | "EPERM";
  /** The folder as the manager printed it; null when the output does not name it. */
  packageRoot: string | null;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Recognizes a failed rename of the package folder in a package manager's output. A rename
 * below that folder (one of its dependencies) is not this failure.
 */
export function detectInstallDirRenameFailure(params: {
  stderr: string;
  packageName: string;
}): InstallDirRenameFailure | null {
  const name = params.packageName.trim();
  if (!name) {
    return null;
  }
  // `...\node_modules\<name>` ended by a quote, a space or the end of the line: not one of the
  // packages below it (`...\node_modules\<name>\node_modules\...`).
  const packageFolder = new RegExp(`(?:^|[\\\\/])${escapeRegExp(name)}(?=$|[^\\\\/\\w.-])`);

  let code: InstallDirRenameFailure["code"] | null = null;
  for (const rawLine of params.stderr.split(/\r?\n/)) {
    const line = rawLine.toLowerCase();
    if (!line.includes("rename") || !packageFolder.test(line)) {
      continue;
    }
    if (/\bebusy\b/.test(line)) {
      code = "EBUSY";
      break;
    }
    if (/\beperm\b/.test(line)) {
      // An EBUSY line may still follow; it names the more specific remedy.
      code = "EPERM";
    }
  }
  if (!code) {
    return null;
  }
  const pathMatch = /^npm (?:error|ERR!) path (.+)$/m.exec(params.stderr);
  const packageRoot = pathMatch?.[1]?.trim() || null;
  return { code, packageRoot };
}

/**
 * Whether `workingDirectory` is `folder` itself or lies below it. Compared without regard to
 * case and separator, the way Windows paths are: on Windows a profile folder is often a
 * junction (`C:\Users\x` -> `D:\Users\x`), so the same folder arrives spelled both ways.
 */
export function isWorkingDirectoryInside(workingDirectory: string, folder: string): boolean {
  const normalize = (value: string) =>
    value
      .trim()
      .replace(/[\\/]+/g, "/")
      .replace(/\/+$/, "")
      .toLowerCase();
  const base = normalize(folder);
  const candidate = normalize(workingDirectory);
  if (!base || !candidate) {
    return false;
  }
  return candidate === base || candidate.startsWith(`${base}/`);
}

async function tryRealPath(targetPath: string): Promise<string | null> {
  try {
    return await fs.realpath(targetPath);
  } catch {
    return null;
  }
}

/**
 * `isWorkingDirectoryInside` for folders as they are on disk. One folder can be spelled two
 * ways: on Windows a profile folder is often a junction (`C:\Users\x` -> `D:\Users\x`), and a
 * program started through the other spelling reports that one (measured 2026-12-09:
 * `fs.realpath` gives both spellings the same `D:\Users\x` path). The real paths are compared
 * first and the spellings when either cannot be resolved.
 */
export async function isWorkingDirectoryInsideOnDisk(
  workingDirectory: string,
  folder: string,
): Promise<boolean> {
  const [realDirectory, realFolder] = await Promise.all([
    tryRealPath(workingDirectory),
    tryRealPath(folder),
  ]);
  if (realDirectory !== null && realFolder !== null) {
    return isWorkingDirectoryInside(realDirectory, realFolder);
  }
  return isWorkingDirectoryInside(workingDirectory, folder);
}

/**
 * Moves this process's working directory out of the package folders when it is inside one, so
 * that this process is not among the programs holding the folder while it is replaced. Windows
 * only, where a working directory in the folder blocks the rename (see above); elsewhere the
 * working directory is left alone. Returns whether it was moved.
 */
export async function leavePackageFoldersForInstall(params: {
  cwd: string | undefined;
  packageRoots: ReadonlyArray<string | null | undefined>;
  /** The working directory the process moves to. */
  fallback: string;
  platform?: NodeJS.Platform;
}): Promise<boolean> {
  if ((params.platform ?? process.platform) !== "win32" || !params.cwd) {
    return false;
  }
  for (const packageRoot of params.packageRoots) {
    if (packageRoot && (await isWorkingDirectoryInsideOnDisk(params.cwd, packageRoot))) {
      process.chdir(params.fallback);
      return true;
    }
  }
  return false;
}

/**
 * A working directory for a global install that is outside the package folder: the one that
 * owns its global node_modules, which exists whenever the package does.
 * `KAIJIBOT_UPDATE_INSTALL_CWD` names another one; it has to be an absolute path.
 */
export function resolveGlobalInstallCwd(
  pkgRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const pinned = env.KAIJIBOT_UPDATE_INSTALL_CWD?.trim();
  if (pinned && path.isAbsolute(pinned)) {
    return path.resolve(pinned);
  }
  return path.dirname(path.dirname(pkgRoot));
}
