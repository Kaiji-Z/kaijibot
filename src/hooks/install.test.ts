import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import * as tar from "tar";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runCommandWithTimeout } from "../process/exec.js";
import { expectSingleNpmPackIgnoreScriptsCall } from "../test-utils/exec-assertions.js";
import {
  expectInstallUsesIgnoreScripts,
  expectIntegrityDriftRejected,
  expectUnsupportedNpmSpec,
  mockNpmPackMetadataResult,
} from "../test-utils/npm-spec-install-test-helpers.js";
import { isAddressInUseError } from "./gmail-watcher-errors.js";
import {
  installHooksFromArchive,
  installHooksFromNpmSpec,
  installHooksFromPath,
} from "./install.js";
import * as hookInstallRuntime from "./install.runtime.js";

const fixtureRoot = path.join(process.cwd(), ".tmp", `kaijibot-hook-install-${randomUUID()}`);
const sharedArchiveDir = path.join(fixtureRoot, "_archives");
let tempDirIndex = 0;

vi.mock("../process/exec.js", () => ({
  runCommandWithTimeout: vi.fn(),
}));

function makeTempDir() {
  const dir = path.join(fixtureRoot, `case-${tempDirIndex++}`);
  fs.mkdirSync(dir);
  return dir;
}

afterAll(() => {
  try {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  } catch {
    // ignore cleanup failures
  }
});

beforeEach(() => {
  vi.clearAllMocks();
});

// The archive fixtures are built at test time instead of being read from
// test/fixtures: their content is fully derived from what the hook install
// flow validates (package.json with kaijibot.hooks, HOOK.md plus a handler per
// hook, and the traversal/reserved-id rejection shapes), so nothing depends on
// committed binaries and the suite runs identically on CI.
const archiveFixturePathByName = new Map<string, string>();
const HOOK_PACK_HANDLER = "export default async () => {};\n";

function writeHookMd(params: { dir: string; hookName: string }): void {
  fs.writeFileSync(
    path.join(params.dir, "HOOK.md"),
    [
      "---",
      `name: ${params.hookName}`,
      `description: ${params.hookName} hook`,
      'metadata: {"kaijibot":{"events":["command:new"]}}',
      "---",
      "",
      `# ${params.hookName} Hook`,
    ].join("\n"),
    "utf-8",
  );
}

function stageHookPackDir(params: { dirName: string; packName: string; hookName: string }): string {
  const stagedDir = path.join(fixtureRoot, params.dirName);
  const hookDir = path.join(stagedDir, "hooks", params.hookName);
  fs.mkdirSync(hookDir, { recursive: true });
  fs.writeFileSync(
    path.join(stagedDir, "package.json"),
    JSON.stringify({
      name: params.packName,
      version: "0.0.1",
      kaijibot: { hooks: [`./hooks/${params.hookName}`] },
    }),
    "utf-8",
  );
  writeHookMd({ dir: hookDir, hookName: params.hookName });
  fs.writeFileSync(path.join(hookDir, "handler.ts"), HOOK_PACK_HANDLER, "utf-8");
  return stagedDir;
}

async function packTar(params: {
  cwd: string;
  entries: readonly string[];
  outName: string;
  gzip?: boolean;
  onWriteEntry?: (entry: { path: string }) => void;
}): Promise<string> {
  const dest = path.join(sharedArchiveDir, params.outName);
  await tar.c(
    {
      file: dest,
      cwd: params.cwd,
      ...(params.gzip === true ? { gzip: true } : {}),
      ...(params.onWriteEntry ? { onWriteEntry: params.onWriteEntry } : {}),
    },
    [...params.entries],
  );
  return dest;
}

async function buildZipHookPack(): Promise<string> {
  const stagedDir = stageHookPackDir({
    dirName: "zip-hooks-src",
    packName: "zip-hooks",
    hookName: "zip-hook",
  });
  const zip = new JSZip();
  for (const relative of ["package.json", "hooks/zip-hook/HOOK.md", "hooks/zip-hook/handler.ts"]) {
    zip.file(`zip-hooks/${relative}`, fs.readFileSync(path.join(stagedDir, relative)));
  }
  const dest = path.join(sharedArchiveDir, "zip-hooks.zip");
  fs.writeFileSync(dest, await zip.generateAsync({ type: "nodebuffer" }));
  return dest;
}

async function buildTarHookPack(): Promise<string> {
  const stagedDir = stageHookPackDir({
    dirName: "tar-hooks-src",
    packName: "tar-hooks",
    hookName: "tar-hook",
  });
  return await packTar({
    cwd: path.dirname(stagedDir),
    entries: [path.basename(stagedDir)],
    outName: "tar-hooks.tar",
  });
}

async function buildZipTraversal(): Promise<string> {
  const zip = new JSZip();
  zip.file(
    "zip-hooks/package.json",
    JSON.stringify({
      name: "zip-hooks",
      version: "0.0.1",
      kaijibot: { hooks: ["./hooks/zip-hook"] },
    }),
  );
  zip.file("../../evil.txt", "escape");
  const dest = path.join(sharedArchiveDir, "zip-traversal.zip");
  fs.writeFileSync(dest, await zip.generateAsync({ type: "nodebuffer" }));
  return dest;
}

async function buildTarTraversal(): Promise<string> {
  const stagedDir = path.join(fixtureRoot, "tar-traversal-src");
  fs.mkdirSync(stagedDir, { recursive: true });
  fs.writeFileSync(path.join(stagedDir, "payload.txt"), "escape");
  return await packTar({
    cwd: stagedDir,
    entries: ["payload.txt"],
    outName: "tar-traversal.tar",
    onWriteEntry: (entry) => {
      entry.path = "../../evil.txt";
    },
  });
}

async function buildTarWithPackName(params: {
  packName: string;
  outName: string;
}): Promise<string> {
  const stagedDir = path.join(
    fixtureRoot,
    `stage-${params.outName.replaceAll(".", "-")}-${tempDirIndex++}`,
  );
  fs.mkdirSync(stagedDir, { recursive: true });
  fs.writeFileSync(
    path.join(stagedDir, "package.json"),
    JSON.stringify({
      name: params.packName,
      version: "0.0.1",
      kaijibot: { hooks: ["./hooks/one-hook"] },
    }),
    "utf-8",
  );
  return await packTar({
    cwd: path.dirname(stagedDir),
    entries: [path.basename(stagedDir)],
    outName: params.outName,
  });
}

async function buildNpmPackTgz(): Promise<string> {
  const stagedDir = stageHookPackDir({
    dirName: "npm-pack-hooks-src",
    packName: "@kaijibot/test-hooks",
    hookName: "one-hook",
  });
  return await packTar({
    cwd: path.dirname(stagedDir),
    entries: [path.basename(stagedDir)],
    outName: "npm-pack-hooks.tgz",
    gzip: true,
  });
}

beforeAll(async () => {
  fs.mkdirSync(fixtureRoot, { recursive: true });
  fs.mkdirSync(sharedArchiveDir, { recursive: true });
  archiveFixturePathByName.set("zip-hooks.zip", await buildZipHookPack());
  archiveFixturePathByName.set("tar-hooks.tar", await buildTarHookPack());
  archiveFixturePathByName.set("zip-traversal.zip", await buildZipTraversal());
  archiveFixturePathByName.set("tar-traversal.tar", await buildTarTraversal());
  archiveFixturePathByName.set(
    "tar-evil-id.tar",
    await buildTarWithPackName({ packName: "..", outName: "tar-evil-id.tar" }),
  );
  archiveFixturePathByName.set(
    "tar-reserved-id.tar",
    await buildTarWithPackName({ packName: ".", outName: "tar-reserved-id.tar" }),
  );
  archiveFixturePathByName.set("npm-pack-hooks.tgz", await buildNpmPackTgz());
});

function getArchiveFixturePath(archiveName: string): string {
  const archivePath = archiveFixturePathByName.get(archiveName);
  if (!archivePath) {
    throw new Error(`archive fixture not built: ${archiveName}`);
  }
  return archivePath;
}

async function installArchiveFixture(params: { archiveName: string }) {
  const stateDir = makeTempDir();
  const result = await installHooksFromArchive({
    archivePath: getArchiveFixturePath(params.archiveName),
    hooksDir: path.join(stateDir, "hooks"),
  });
  return { stateDir, result };
}

function expectInstallFailureContains(
  result: Awaited<ReturnType<typeof installHooksFromArchive>>,
  snippets: string[],
) {
  expect(result.ok).toBe(false);
  if (result.ok) {
    throw new Error("expected install failure");
  }
  for (const snippet of snippets) {
    expect(result.error).toContain(snippet);
  }
}

function writeHookPackManifest(params: {
  pkgDir: string;
  hooks: string[];
  dependencies?: Record<string, string>;
}) {
  fs.writeFileSync(
    path.join(params.pkgDir, "package.json"),
    JSON.stringify({
      name: "@kaijibot/test-hooks",
      version: "0.0.1",
      kaijibot: { hooks: params.hooks },
      ...(params.dependencies ? { dependencies: params.dependencies } : {}),
    }),
    "utf-8",
  );
}

function expectPathInstallFailureContains(
  result: Awaited<ReturnType<typeof installHooksFromPath>>,
  snippet: string,
) {
  expect(result.ok).toBe(false);
  if (result.ok) {
    throw new Error("expected install failure");
  }
  expect(result.error).toContain(snippet);
}

describe("installHooksFromArchive", () => {
  it.each([
    {
      name: "zip",
      archiveName: "zip-hooks.zip",
      expectedPackId: "zip-hooks",
      expectedHook: "zip-hook",
    },
    {
      name: "tar",
      archiveName: "tar-hooks.tar",
      expectedPackId: "tar-hooks",
      expectedHook: "tar-hook",
    },
  ])("installs hook packs from $name archives", async (tc) => {
    const { stateDir, result } = await installArchiveFixture({ archiveName: tc.archiveName });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.hookPackId).toBe(tc.expectedPackId);
    expect(result.hooks).toContain(tc.expectedHook);
    expect(result.targetDir).toBe(path.join(stateDir, "hooks", tc.expectedPackId));
    expect(fs.existsSync(path.join(result.targetDir, "hooks", tc.expectedHook, "HOOK.md"))).toBe(
      true,
    );
  });

  it.each([
    {
      name: "zip",
      archiveName: "zip-traversal.zip",
      expectedDetail: "archive entry",
    },
    {
      name: "tar",
      archiveName: "tar-traversal.tar",
      expectedDetail: "escapes destination",
    },
  ])("rejects $name archives with traversal entries", async (tc) => {
    const { result } = await installArchiveFixture({ archiveName: tc.archiveName });
    expectInstallFailureContains(result, ["failed to extract archive", tc.expectedDetail]);
  });

  it.each([
    {
      name: "traversal-like ids",
      archiveName: "tar-evil-id.tar",
    },
    {
      name: "reserved ids",
      archiveName: "tar-reserved-id.tar",
    },
  ])("rejects hook packs with $name", async (tc) => {
    const { result } = await installArchiveFixture({ archiveName: tc.archiveName });
    expectInstallFailureContains(result, ["reserved path segment"]);
  });
});

describe("installHooksFromPath", () => {
  it("uses --ignore-scripts for dependency install", async () => {
    const workDir = makeTempDir();
    const stateDir = makeTempDir();
    const pkgDir = path.join(workDir, "package");
    fs.mkdirSync(path.join(pkgDir, "hooks", "one-hook"), { recursive: true });
    writeHookPackManifest({
      pkgDir,
      hooks: ["./hooks/one-hook"],
      dependencies: { "left-pad": "1.3.0" },
    });
    fs.writeFileSync(
      path.join(pkgDir, "hooks", "one-hook", "HOOK.md"),
      [
        "---",
        "name: one-hook",
        "description: One hook",
        'metadata: {"kaijibot":{"events":["command:new"]}}',
        "---",
        "",
        "# One Hook",
      ].join("\n"),
      "utf-8",
    );
    fs.writeFileSync(
      path.join(pkgDir, "hooks", "one-hook", "handler.ts"),
      "export default async () => {};\n",
      "utf-8",
    );

    const run = vi.mocked(runCommandWithTimeout);
    await expectInstallUsesIgnoreScripts({
      run,
      install: async () =>
        await installHooksFromPath({
          path: pkgDir,
          hooksDir: path.join(stateDir, "hooks"),
        }),
    });
  });

  it("installs a single hook directory", async () => {
    const stateDir = makeTempDir();
    const workDir = makeTempDir();
    const hookDir = path.join(workDir, "my-hook");
    fs.mkdirSync(hookDir, { recursive: true });
    fs.writeFileSync(
      path.join(hookDir, "HOOK.md"),
      [
        "---",
        "name: my-hook",
        "description: My hook",
        'metadata: {"kaijibot":{"events":["command:new"]}}',
        "---",
        "",
        "# My Hook",
      ].join("\n"),
      "utf-8",
    );
    fs.writeFileSync(path.join(hookDir, "handler.ts"), "export default async () => {};\n");

    const hooksDir = path.join(stateDir, "hooks");
    const result = await installHooksFromPath({ path: hookDir, hooksDir });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.hookPackId).toBe("my-hook");
    expect(result.hooks).toEqual(["my-hook"]);
    expect(result.targetDir).toBe(path.join(stateDir, "hooks", "my-hook"));
    expect(fs.existsSync(path.join(result.targetDir, "HOOK.md"))).toBe(true);
  });

  it("rejects out-of-package hook entries", async () => {
    const cases = [
      {
        hooks: ["../outside"],
        setupLink: false,
        expected: "kaijibot.hooks entry escapes package directory",
      },
      {
        hooks: ["./linked"],
        setupLink: true,
        expected: "kaijibot.hooks entry resolves outside package directory",
      },
    ] as const;

    for (const testCase of cases) {
      const stateDir = makeTempDir();
      const workDir = makeTempDir();
      const pkgDir = path.join(workDir, "package");
      const outsideHookDir = path.join(workDir, "outside");
      const linkedDir = path.join(pkgDir, "linked");
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.mkdirSync(outsideHookDir, { recursive: true });
      fs.writeFileSync(path.join(outsideHookDir, "HOOK.md"), "---\nname: outside\n---\n", "utf-8");
      fs.writeFileSync(
        path.join(outsideHookDir, "handler.ts"),
        "export default async () => {};\n",
        "utf-8",
      );
      if (testCase.setupLink) {
        try {
          fs.symlinkSync(
            outsideHookDir,
            linkedDir,
            process.platform === "win32" ? "junction" : "dir",
          );
        } catch {
          continue;
        }
      }
      writeHookPackManifest({
        pkgDir,
        hooks: [...testCase.hooks],
      });

      const result = await installHooksFromPath({
        path: pkgDir,
        hooksDir: path.join(stateDir, "hooks"),
      });

      expectPathInstallFailureContains(result, testCase.expected);
    }
  });
});

describe("installHooksFromNpmSpec", () => {
  it("does not expose dangerous force unsafe install through npm-spec archive params", async () => {
    const installFromValidatedNpmSpecArchiveSpy = vi
      .spyOn(hookInstallRuntime, "installFromValidatedNpmSpecArchive")
      .mockImplementation(
        async (
          params: Parameters<typeof hookInstallRuntime.installFromValidatedNpmSpecArchive>[0],
        ) => {
          expect(
            (params.archiveInstallParams as Record<string, unknown>).dangerouslyForceUnsafeInstall,
          ).toBeUndefined();
          return {
            ok: true,
            hookPackId: "test-hooks",
            hooks: ["one-hook"],
            targetDir: "/tmp/hooks/test-hooks",
            version: "0.0.1",
          };
        },
      );

    try {
      const result = await installHooksFromNpmSpec({
        spec: "@kaijibot/test-hooks@0.0.1",
      });

      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      expect(result.hookPackId).toBe("test-hooks");
    } finally {
      installFromValidatedNpmSpecArchiveSpy.mockRestore();
    }
  });

  it("uses --ignore-scripts for npm pack and cleans up temp dir", async () => {
    const stateDir = makeTempDir();

    const run = vi.mocked(runCommandWithTimeout);
    let packTmpDir = "";
    const packedName = "test-hooks-0.0.1.tgz";
    run.mockImplementation(async (argv, opts) => {
      if (argv[0] === "npm" && argv[1] === "pack") {
        packTmpDir = String(typeof opts === "number" ? "" : (opts.cwd ?? ""));
        fs.copyFileSync(
          getArchiveFixturePath("npm-pack-hooks.tgz"),
          path.join(packTmpDir, packedName),
        );
        return {
          code: 0,
          stdout: JSON.stringify([
            {
              id: "@kaijibot/test-hooks@0.0.1",
              name: "@kaijibot/test-hooks",
              version: "0.0.1",
              filename: packedName,
              integrity: "sha512-hook-test",
              shasum: "hookshasum",
            },
          ]),
          stderr: "",
          signal: null,
          killed: false,
          termination: "exit",
        };
      }
      throw new Error(`unexpected command: ${argv.join(" ")}`);
    });

    const hooksDir = path.join(stateDir, "hooks");
    const result = await installHooksFromNpmSpec({
      spec: "@kaijibot/test-hooks@0.0.1",
      hooksDir,
      logger: { info: () => {}, warn: () => {} },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.hookPackId).toBe("test-hooks");
    expect(result.npmResolution?.resolvedSpec).toBe("@kaijibot/test-hooks@0.0.1");
    expect(result.npmResolution?.integrity).toBe("sha512-hook-test");
    expect(fs.existsSync(path.join(result.targetDir, "hooks", "one-hook", "HOOK.md"))).toBe(true);

    expectSingleNpmPackIgnoreScriptsCall({
      calls: run.mock.calls,
      expectedSpec: "@kaijibot/test-hooks@0.0.1",
    });

    expect(packTmpDir).not.toBe("");
    expect(fs.existsSync(packTmpDir)).toBe(false);
  });

  it("aborts when integrity drift callback rejects the fetched artifact", async () => {
    const run = vi.mocked(runCommandWithTimeout);
    mockNpmPackMetadataResult(run, {
      id: "@kaijibot/test-hooks@0.0.1",
      name: "@kaijibot/test-hooks",
      version: "0.0.1",
      filename: "test-hooks-0.0.1.tgz",
      integrity: "sha512-new",
      shasum: "newshasum",
    });

    const onIntegrityDrift = vi.fn(async () => false);
    const result = await installHooksFromNpmSpec({
      spec: "@kaijibot/test-hooks@0.0.1",
      expectedIntegrity: "sha512-old",
      onIntegrityDrift,
    });
    expectIntegrityDriftRejected({
      onIntegrityDrift,
      result,
      expectedIntegrity: "sha512-old",
      actualIntegrity: "sha512-new",
    });
  });

  it("rejects invalid npm spec shapes", async () => {
    await expectUnsupportedNpmSpec((spec) => installHooksFromNpmSpec({ spec }));

    const run = vi.mocked(runCommandWithTimeout);
    mockNpmPackMetadataResult(run, {
      id: "@kaijibot/test-hooks@0.0.2-beta.1",
      name: "@kaijibot/test-hooks",
      version: "0.0.2-beta.1",
      filename: "test-hooks-0.0.2-beta.1.tgz",
      integrity: "sha512-beta",
      shasum: "betashasum",
    });

    const result = await installHooksFromNpmSpec({
      spec: "@kaijibot/test-hooks",
      logger: { info: () => {}, warn: () => {} },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("prerelease version 0.0.2-beta.1");
      expect(result.error).toContain('"@kaijibot/test-hooks@beta"');
    }
  });
});

describe("gmail watcher", () => {
  it("detects address already in use errors", () => {
    expect(isAddressInUseError("listen tcp 127.0.0.1:8788: bind: address already in use")).toBe(
      true,
    );
    expect(isAddressInUseError("EADDRINUSE: address already in use")).toBe(true);
    expect(isAddressInUseError("some other error")).toBe(false);
  });
});
