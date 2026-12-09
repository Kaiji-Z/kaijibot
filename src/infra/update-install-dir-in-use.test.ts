import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  detectInstallDirRenameFailure,
  isWorkingDirectoryInside,
  isWorkingDirectoryInsideOnDisk,
  leavePackageFoldersForInstall,
  resolveGlobalInstallCwd,
} from "./update-install-dir-in-use.js";
import {
  NPM_INSTALL_DIR_IN_USE_OUTPUT,
  NPM_INSTALL_DIR_IN_USE_ROOT,
} from "./update-install-dir-in-use.test-helpers.js";

describe("detectInstallDirRenameFailure", () => {
  it("recognizes an install folder that another program keeps as its working directory", () => {
    expect(
      detectInstallDirRenameFailure({
        stderr: NPM_INSTALL_DIR_IN_USE_OUTPUT,
        packageName: "kaijibot",
      }),
    ).toEqual({ code: "EBUSY", packageRoot: NPM_INSTALL_DIR_IN_USE_ROOT });
  });

  it("reads the older npm ERR! wording", () => {
    const stderr = [
      "npm ERR! code EBUSY",
      "npm ERR! syscall rename",
      "npm ERR! path /home/kaiji/.npm-global/lib/node_modules/kaijibot",
      "npm ERR! EBUSY: resource busy or locked, rename '/home/kaiji/.npm-global/lib/node_modules/kaijibot' -> '/home/kaiji/.npm-global/lib/node_modules/.kaijibot-abc123'",
    ].join("\n");

    expect(detectInstallDirRenameFailure({ stderr, packageName: "kaijibot" })).toEqual({
      code: "EBUSY",
      packageRoot: "/home/kaiji/.npm-global/lib/node_modules/kaijibot",
    });
  });

  it("tells an open file or subfolder (EPERM) from a working directory (EBUSY)", () => {
    const stderr = [
      "npm error code EPERM",
      "npm error syscall rename",
      "npm error path C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot",
      "npm error EPERM: operation not permitted, rename 'C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot' -> 'C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\.kaijibot-aJIrarD9'",
    ].join("\n");

    expect(detectInstallDirRenameFailure({ stderr, packageName: "kaijibot" })).toEqual({
      code: "EPERM",
      packageRoot: NPM_INSTALL_DIR_IN_USE_ROOT,
    });
  });

  it("ignores rename failures below the package folder", () => {
    const stderr = [
      "npm error code EBUSY",
      "npm error syscall rename",
      "npm error path C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot\\node_modules\\sharp",
      "npm error EBUSY: resource busy or locked, rename 'C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot\\node_modules\\sharp' -> 'C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot\\node_modules\\.sharp-abc123'",
    ].join("\n");

    expect(detectInstallDirRenameFailure({ stderr, packageName: "kaijibot" })).toBeNull();
  });

  it("ignores failures that are not a rename of the package folder", () => {
    const busyRmdir = NPM_INSTALL_DIR_IN_USE_OUTPUT.replace(/rename/g, "rmdir");
    expect(
      detectInstallDirRenameFailure({ stderr: busyRmdir, packageName: "kaijibot" }),
    ).toBeNull();

    const permission = "npm error code EACCES\nnpm error syscall rename";
    expect(
      detectInstallDirRenameFailure({ stderr: permission, packageName: "kaijibot" }),
    ).toBeNull();
  });

  it("leaves the folder out when the output does not name it", () => {
    const stderr =
      "npm error code EBUSY\nnpm error EBUSY: resource busy or locked, rename 'C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot' -> 'C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\.kaijibot-aJIrarD9'";

    expect(detectInstallDirRenameFailure({ stderr, packageName: "kaijibot" })).toEqual({
      code: "EBUSY",
      packageRoot: null,
    });
  });
});

describe("isWorkingDirectoryInside", () => {
  it("is true for the folder itself and for folders below it", () => {
    expect(
      isWorkingDirectoryInside("/opt/lib/node_modules/kaijibot", "/opt/lib/node_modules/kaijibot"),
    ).toBe(true);
    expect(
      isWorkingDirectoryInside(
        "/opt/lib/node_modules/kaijibot/dist",
        "/opt/lib/node_modules/kaijibot",
      ),
    ).toBe(true);
  });

  it("is false for other folders, including ones that only share a name prefix", () => {
    expect(
      isWorkingDirectoryInside(
        "/opt/lib/node_modules/kaijibot-extra",
        "/opt/lib/node_modules/kaijibot",
      ),
    ).toBe(false);
    expect(
      isWorkingDirectoryInside("/opt/lib/node_modules", "/opt/lib/node_modules/kaijibot"),
    ).toBe(false);
    expect(
      isWorkingDirectoryInside(
        "/opt/lib/node_modules/.kaijibot-aJIrarD9",
        "/opt/lib/node_modules/kaijibot",
      ),
    ).toBe(false);
  });

  it("compares case and separators the way Windows paths are compared", () => {
    expect(
      isWorkingDirectoryInside(
        "c:\\users\\kaiji\\appdata\\roaming\\npm\\node_modules\\kaijibot\\dist",
        NPM_INSTALL_DIR_IN_USE_ROOT,
      ),
    ).toBe(true);
    expect(
      isWorkingDirectoryInside(
        "C:/Users/kaiji/AppData/Roaming/npm/node_modules/kaijibot",
        NPM_INSTALL_DIR_IN_USE_ROOT,
      ),
    ).toBe(true);
  });
});

describe("isWorkingDirectoryInsideOnDisk", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), `kaijibot-install-dir-${prefix}-`));
    tempDirs.push(dir);
    return dir;
  }

  it("agrees with the comparison of the spellings for folders that are there", async () => {
    const base = await makeTempDir("base");
    const pkg = path.join(base, "node_modules", "kaijibot");
    await fs.mkdir(path.join(pkg, "dist"), { recursive: true });

    await expect(isWorkingDirectoryInsideOnDisk(path.join(pkg, "dist"), pkg)).resolves.toBe(true);
    await expect(isWorkingDirectoryInsideOnDisk(base, pkg)).resolves.toBe(false);
  });

  // The same folder under two names, the way a Windows profile folder is a junction
  // (`C:\Users\x` -> `D:\Users\x`): the command's path comes from one spelling, npm's from
  // the other.
  it("sees through a link and compares the folders themselves", async () => {
    const base = await makeTempDir("base");
    const real = path.join(base, "real", "node_modules", "kaijibot");
    await fs.mkdir(path.join(real, "dist"), { recursive: true });
    const link = path.join(base, "link", "node_modules", "kaijibot");
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(real, link, process.platform === "win32" ? "junction" : "dir");

    await expect(isWorkingDirectoryInsideOnDisk(path.join(link, "dist"), real)).resolves.toBe(true);
    await expect(isWorkingDirectoryInsideOnDisk(path.join(real, "dist"), link)).resolves.toBe(true);
    await expect(isWorkingDirectoryInsideOnDisk(base, real)).resolves.toBe(false);
  });

  it("compares the spellings when a path is not on disk", async () => {
    const gone = path.join(os.tmpdir(), "kaijibot-gone", "node_modules", "kaijibot");

    await expect(isWorkingDirectoryInsideOnDisk(path.join(gone, "dist"), gone)).resolves.toBe(true);
    await expect(
      isWorkingDirectoryInsideOnDisk(path.join(gone, "..", "other"), gone),
    ).resolves.toBe(false);
  });
});

describe("leavePackageFoldersForInstall", () => {
  const pkg = "/usr/lib/node_modules/kaijibot";

  async function withRecordedChdir(run: (chdir: ReturnType<typeof vi.spyOn>) => Promise<void>) {
    const chdir = vi.spyOn(process, "chdir").mockImplementation(() => {});
    try {
      await run(chdir);
    } finally {
      chdir.mockRestore();
    }
  }

  it("moves the working directory out of a package folder on Windows", async () => {
    await withRecordedChdir(async (chdir) => {
      for (const cwd of [pkg, `${pkg}/dist`, "/usr/lib/NODE_MODULES/KaijiBot"]) {
        await expect(
          leavePackageFoldersForInstall({
            cwd,
            packageRoots: [pkg],
            fallback: "/usr",
            platform: "win32",
          }),
        ).resolves.toBe(true);
      }
      expect(chdir.mock.calls).toEqual([["/usr"], ["/usr"], ["/usr"]]);
    });
  });

  it("leaves a working directory outside the package folders alone", async () => {
    await withRecordedChdir(async (chdir) => {
      for (const cwd of ["/home/kaiji", "/usr/lib/node_modules", undefined]) {
        await expect(
          leavePackageFoldersForInstall({
            cwd,
            packageRoots: [pkg],
            fallback: "/usr",
            platform: "win32",
          }),
        ).resolves.toBe(false);
      }
      expect(chdir).not.toHaveBeenCalled();
    });
  });

  it("moves nothing on other systems, where a working directory in the folder does not block the install", async () => {
    await withRecordedChdir(async (chdir) => {
      for (const platform of ["linux", "darwin"] as const) {
        await expect(
          leavePackageFoldersForInstall({
            cwd: `${pkg}/dist`,
            packageRoots: [pkg],
            fallback: "/usr",
            platform,
          }),
        ).resolves.toBe(false);
      }
      expect(chdir).not.toHaveBeenCalled();
    });
  });

  it("moves once, for the first package folder that holds the working directory", async () => {
    await withRecordedChdir(async (chdir) => {
      await expect(
        leavePackageFoldersForInstall({
          cwd: "/opt/kaijibot/dist",
          packageRoots: [null, undefined, "/opt/kaijibot", "/opt/kaijibot/dist"],
          fallback: "/opt",
          platform: "win32",
        }),
      ).resolves.toBe(true);
      expect(chdir.mock.calls).toEqual([["/opt"]]);
    });
  });
});

describe("resolveGlobalInstallCwd", () => {
  it("is the folder that owns the global node_modules", () => {
    expect(resolveGlobalInstallCwd("/usr/local/lib/node_modules/kaijibot", {})).toBe(
      "/usr/local/lib",
    );
  });
});
