import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withEnvAsync } from "../../test-utils/env.js";
import { createCliRuntimeCapture } from "../test-runtime-capture.js";

// Measured on a zh-CN Windows 11 machine: `completion --write-state` is a full CLI start
// (238 s there) and `kaijibot update` ran it unconditionally, with no timeout, even when no
// shell had completion installed and the update had installed nothing.
const mocks = vi.hoisted(() => ({ spawnSync: vi.fn() }));

const { defaultRuntime: runtimeCapture, resetRuntimeCapture } = createCliRuntimeCapture();

vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  return { ...actual, spawnSync: (...args: unknown[]) => mocks.spawnSync(...args) };
});

vi.mock("../../runtime.js", () => ({
  defaultRuntime: runtimeCapture,
}));

// Loaded after the mock above: a static import would evaluate the runtime mock while
// `runtimeCapture` is still in its temporal dead zone.
const { resolveCompletionCachePath } = await import("../completion-cli.js");
const { tryWriteCompletionCache } = await import("./shared.js");

describe("tryWriteCompletionCache", () => {
  // Completion state lives under the state dir and the shell profiles under HOME, so both
  // are pointed at a sandbox: the real completion checks answer from it, never from this
  // machine.
  let sandbox: string;
  let packageRoot: string;

  const run = (jsonMode: boolean) =>
    withEnvAsync(
      {
        HOME: sandbox,
        USERPROFILE: sandbox,
        KAIJIBOT_STATE_DIR: path.join(sandbox, "state"),
      },
      () => tryWriteCompletionCache(packageRoot, jsonMode),
    );

  const collectLogs = () =>
    vi
      .mocked(runtimeCapture.log)
      .mock.calls.map((call) => String(call[0]))
      .join("\n");

  beforeEach(() => {
    vi.clearAllMocks();
    resetRuntimeCapture();
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-completion-cache-"));
    packageRoot = path.join(sandbox, "pkg");
    fs.mkdirSync(packageRoot);
    fs.writeFileSync(path.join(packageRoot, "kaijibot.mjs"), "");
    mocks.spawnSync.mockReturnValue({ status: 0, stdout: "", stderr: "", signal: null });
  });

  afterEach(() => {
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  it("skips the refresh when no shell has completion installed", async () => {
    await run(false);

    expect(mocks.spawnSync).not.toHaveBeenCalled();
    expect(runtimeCapture.log).not.toHaveBeenCalled();
  });

  it("refreshes the cache with a time bound so a hung CLI start cannot block the update", async () => {
    await withEnvAsync({ KAIJIBOT_STATE_DIR: path.join(sandbox, "state") }, async () => {
      const cachePath = resolveCompletionCachePath("zsh", "kaijibot");
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(cachePath, "#completion\n");
    });

    await run(false);

    expect(mocks.spawnSync).toHaveBeenCalledTimes(1);
    const [command, args, options] = mocks.spawnSync.mock.calls[0] ?? [];
    expect(command).toBeTruthy();
    expect(args).toEqual([path.join(packageRoot, "kaijibot.mjs"), "completion", "--write-state"]);
    expect(options.cwd).toBe(packageRoot);
    expect(options.timeout).toBeGreaterThan(0);
    expect(collectLogs()).toContain("Refreshing shell completion cache");
  });

  it("warns instead of hanging when the refresh times out", async () => {
    fs.mkdirSync(path.join(sandbox, "state", "completions"), { recursive: true });
    fs.writeFileSync(path.join(sandbox, "state", "completions", "kaijibot.bash"), "#completion\n");
    mocks.spawnSync.mockReturnValue({ error: new Error("spawnSync node ETIMEDOUT") });

    await expect(run(false)).resolves.toBeUndefined();

    expect(collectLogs()).toContain("Completion cache update failed");
  });

  it("stays silent in JSON mode", async () => {
    fs.mkdirSync(path.join(sandbox, "state", "completions"), { recursive: true });
    fs.writeFileSync(path.join(sandbox, "state", "completions", "kaijibot.bash"), "#completion\n");
    mocks.spawnSync.mockReturnValue({ error: new Error("spawnSync node ETIMEDOUT") });

    await run(true);

    expect(mocks.spawnSync).toHaveBeenCalledTimes(1);
    expect(runtimeCapture.log).not.toHaveBeenCalled();
  });
});
