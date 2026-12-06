import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const childProcessMocks = vi.hoisted(() => ({
  execFileSync: vi.fn(),
}));

const fsMocks = vi.hoisted(() => ({
  access: vi.fn(),
  realpath: vi.fn(),
}));

vi.mock("node:fs/promises", async () => {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  return {
    ...actual,
    default: {
      ...actual,
      access: fsMocks.access,
      realpath: fsMocks.realpath,
    },
    access: fsMocks.access,
    realpath: fsMocks.realpath,
  };
});

vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  return {
    ...actual,
    execFileSync: childProcessMocks.execFileSync,
  };
});

import { listCliDistEntrypoints, resolveGatewayProgramArguments } from "./program-args.js";

const originalArgv = [...process.argv];

afterEach(() => {
  process.argv = [...originalArgv];
  vi.resetAllMocks();
});

describe("resolveGatewayProgramArguments", () => {
  it("uses realpath-resolved dist entry when running via npx shim", async () => {
    const argv1 = path.resolve("/tmp/.npm/_npx/63c3/node_modules/.bin/kaijibot");
    const entryPath = path.resolve("/tmp/.npm/_npx/63c3/node_modules/kaijibot/dist/entry.js");
    process.argv = ["node", argv1];
    fsMocks.realpath.mockResolvedValue(entryPath);
    fsMocks.access.mockImplementation(async (target: string) => {
      if (target === entryPath) {
        return;
      }
      throw new Error("missing");
    });

    const result = await resolveGatewayProgramArguments({ port: 18789 });

    expect(result.programArguments).toEqual([
      process.execPath,
      entryPath,
      "gateway",
      "--port",
      "18789",
    ]);
  });

  it("prefers symlinked path over realpath for stable service config", async () => {
    // Simulates pnpm global install where node_modules/kaijibot is a symlink
    // to .pnpm/kaijibot@X.Y.Z/node_modules/kaijibot
    const symlinkPath = path.resolve(
      "/Users/test/Library/pnpm/global/5/node_modules/kaijibot/dist/entry.js",
    );
    const realpathResolved = path.resolve(
      "/Users/test/Library/pnpm/global/5/node_modules/.pnpm/kaijibot@2026.1.21-2/node_modules/kaijibot/dist/entry.js",
    );
    process.argv = ["node", symlinkPath];
    fsMocks.realpath.mockResolvedValue(realpathResolved);
    fsMocks.access.mockResolvedValue(undefined); // Both paths exist

    const result = await resolveGatewayProgramArguments({ port: 18789 });

    // Should use the symlinked path, not the realpath-resolved versioned path
    expect(result.programArguments[1]).toBe(symlinkPath);
    expect(result.programArguments[1]).not.toContain("@2026.1.21-2");
  });

  it("falls back to node_modules package dist when .bin path is not resolved", async () => {
    const argv1 = path.resolve("/tmp/.npm/_npx/63c3/node_modules/.bin/kaijibot");
    const indexPath = path.resolve("/tmp/.npm/_npx/63c3/node_modules/kaijibot/dist/index.js");
    process.argv = ["node", argv1];
    fsMocks.realpath.mockRejectedValue(new Error("no realpath"));
    fsMocks.access.mockImplementation(async (target: string) => {
      if (target === indexPath) {
        return;
      }
      throw new Error("missing");
    });

    const result = await resolveGatewayProgramArguments({ port: 18789 });

    expect(result.programArguments).toEqual([
      process.execPath,
      indexPath,
      "gateway",
      "--port",
      "18789",
    ]);
  });

  it("registers the entry file the bin loads when the dist has both entry files", async () => {
    // `kaijibot` (kaijibot.mjs) runs dist/entry.js, and so does the service refresh after an
    // update. This resolver preferred dist/index.js until 2026-12-06: a service registered
    // through the bin and one refreshed by `update` then named different files, and doctor
    // reported "entrypoint does not match the current install" after every update.
    const packageRoot = path.resolve("/tmp/.npm/_npx/63c3/node_modules/kaijibot");
    process.argv = ["node", path.join(packageRoot, "kaijibot.mjs")];
    fsMocks.realpath.mockImplementation(async (value: string) => value);
    // The package's own dist has both entry files; nothing else does.
    const packageDist = path.join(packageRoot, "dist") + path.sep;
    fsMocks.access.mockImplementation(async (target: string) => {
      if (target.startsWith(packageDist)) {
        return;
      }
      throw new Error("missing");
    });

    const result = await resolveGatewayProgramArguments({ port: 18789 });

    expect(result.programArguments[1]).toBe(path.join(packageRoot, "dist", "entry.js"));
  });

  it("offers the bin's entry file first and keeps the library entry as a fallback", () => {
    expect(
      listCliDistEntrypoints(path.resolve("/pkg/dist")).map((entry) => path.basename(entry)),
    ).toEqual(["entry.js", "entry.mjs", "index.js", "index.mjs"]);
  });

  it("uses src/entry.ts for bun dev mode", async () => {
    const repoIndexPath = path.resolve("/repo/src/index.ts");
    const repoEntryPath = path.resolve("/repo/src/entry.ts");
    process.argv = ["/usr/local/bin/node", repoIndexPath];
    fsMocks.realpath.mockResolvedValue(repoIndexPath);
    fsMocks.access.mockResolvedValue(undefined);
    childProcessMocks.execFileSync.mockReturnValue("/usr/local/bin/bun\n");

    const result = await resolveGatewayProgramArguments({
      dev: true,
      port: 18789,
      runtime: "bun",
    });

    expect(result.programArguments).toEqual([
      "/usr/local/bin/bun",
      repoEntryPath,
      "gateway",
      "--port",
      "18789",
    ]);
    expect(result.workingDirectory).toBe(path.resolve("/repo"));
  });
});
