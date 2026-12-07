import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildWatchdogCmdScript,
  buildWatchdogVbsScript,
  resolveWatchdogScriptsDir,
  syncWatchdogScriptBeforeHold,
  syncWatchdogScripts,
} from "./schtasks.js";
import { publishedWatchdogScript } from "./test-helpers/watchdog-script-fixture.js";

const TASK_NAME = "KaijiBot Gateway";

// Only the watchdog script this build renders honors the restart hold and the stopped marker,
// and the install writes it last. Measured 2026-12-07 on a zh-CN Windows 11: the service refresh
// `kaijibot update` runs was killed at its 180 s before it got that far, the previous version's
// script stayed, and it started a second gateway in the gap of the restart that followed.
describe("syncWatchdogScripts", () => {
  let stateDir: string;
  let env: Record<string, string>;
  let scriptsDir: string;
  let cmdPath: string;
  let vbsPath: string;

  beforeEach(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-watchdog-sync-"));
    env = { USERPROFILE: stateDir, KAIJIBOT_PROFILE: "default" };
    scriptsDir = resolveWatchdogScriptsDir(env);
    cmdPath = path.join(scriptsDir, "watchdog.cmd");
    vbsPath = path.join(scriptsDir, "watchdog.vbs");
  });

  afterEach(async () => {
    await fs.rm(stateDir, { recursive: true, force: true });
  });

  async function install(cmd: string): Promise<void> {
    await fs.mkdir(scriptsDir, { recursive: true });
    await fs.writeFile(cmdPath, cmd, "utf8");
    await fs.writeFile(vbsPath, buildWatchdogVbsScript(env), "utf8");
  }

  it("installs nothing where no watchdog is installed", async () => {
    await expect(syncWatchdogScripts(env)).resolves.toBe("absent");
    await expect(fs.stat(scriptsDir)).rejects.toThrow();
  });

  it("leaves the script of this build alone", async () => {
    await install(buildWatchdogCmdScript(env));
    const written = (await fs.stat(cmdPath)).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 30));

    await expect(syncWatchdogScripts(env)).resolves.toBe("current");

    expect((await fs.stat(cmdPath)).mtimeMs).toBe(written);
  });

  it("replaces the script of an older version that serves the same install", async () => {
    await install(publishedWatchdogScript(env, TASK_NAME));

    await expect(syncWatchdogScripts(env)).resolves.toBe("refreshed");

    expect(await fs.readFile(cmdPath, "utf8")).toBe(buildWatchdogCmdScript(env));
    expect(await fs.readFile(vbsPath, "utf8")).toBe(buildWatchdogVbsScript(env));
  });

  // The environment is not the installed service's: a script rendered from it would start
  // another task, or read markers in another directory.
  it("leaves a script that starts another task alone", async () => {
    const published = publishedWatchdogScript(env, "KaijiBot Other");
    await install(published);

    await expect(syncWatchdogScripts(env)).resolves.toBe("foreign");

    expect(await fs.readFile(cmdPath, "utf8")).toBe(published);
  });

  it("leaves a script that logs to another directory alone", async () => {
    await install(
      publishedWatchdogScript(env, TASK_NAME).replace('set "LOGDIR=', 'set "LOGDIR=elsewhere'),
    );
    const foreign = await fs.readFile(cmdPath, "utf8");

    await expect(syncWatchdogScripts(env)).resolves.toBe("foreign");

    expect(await fs.readFile(cmdPath, "utf8")).toBe(foreign);
  });

  it("writes a wrapper that went missing", async () => {
    await install(buildWatchdogCmdScript(env));
    await fs.rm(vbsPath);

    await expect(syncWatchdogScripts(env)).resolves.toBe("refreshed");

    expect(await fs.readFile(vbsPath, "utf8")).toBe(buildWatchdogVbsScript(env));
  });

  it("replaces nothing the next sync would find out of date", async () => {
    await install(publishedWatchdogScript(env, TASK_NAME));

    await syncWatchdogScripts(env);

    await expect(syncWatchdogScripts(env)).resolves.toBe("current");
  });
});

describe("syncWatchdogScriptBeforeHold", () => {
  let stateDir: string;
  let env: Record<string, string>;
  let scriptsDir: string;

  beforeEach(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-watchdog-hold-"));
    env = { USERPROFILE: stateDir, KAIJIBOT_PROFILE: "default" };
    scriptsDir = resolveWatchdogScriptsDir(env);
  });

  afterEach(async () => {
    await fs.rm(stateDir, { recursive: true, force: true });
  });

  it("says nothing while the watchdog is current or not installed", async () => {
    const onProblem = vi.fn();

    await syncWatchdogScriptBeforeHold(env, onProblem);
    await fs.mkdir(scriptsDir, { recursive: true });
    await fs.writeFile(
      path.join(scriptsDir, "watchdog.cmd"),
      publishedWatchdogScript(env, TASK_NAME),
    );
    await syncWatchdogScriptBeforeHold(env, onProblem);

    expect(onProblem).not.toHaveBeenCalled();
  });

  // A hold the watchdog does not know is no hold: whoever restarts gets to see why it is not
  // protected, instead of finding two gateways afterwards.
  it("reports a watchdog script it had to leave alone", async () => {
    await fs.mkdir(scriptsDir, { recursive: true });
    await fs.writeFile(
      path.join(scriptsDir, "watchdog.cmd"),
      publishedWatchdogScript(env, "KaijiBot Other"),
    );
    const onProblem = vi.fn();

    await syncWatchdogScriptBeforeHold(env, onProblem);

    expect(onProblem).toHaveBeenCalledExactlyOnceWith(
      "the installed watchdog script serves another task or directory and was left as it is",
    );
  });

  // A directory nothing can be written to stands in for a script that cannot be replaced.
  it.skipIf(process.getuid?.() === 0)("reports a script it could not replace", async () => {
    await fs.mkdir(scriptsDir, { recursive: true });
    const cmdPath = path.join(scriptsDir, "watchdog.cmd");
    await fs.writeFile(cmdPath, publishedWatchdogScript(env, TASK_NAME));
    await fs.chmod(scriptsDir, 0o500);
    const onProblem = vi.fn();

    try {
      await syncWatchdogScriptBeforeHold(env, onProblem);
    } finally {
      await fs.chmod(scriptsDir, 0o700);
    }

    expect(onProblem).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(onProblem).mock.calls[0]?.[0])).toMatch(
      /^the watchdog script could not be updated \(/,
    );
    expect(await fs.readFile(cmdPath, "utf8")).toBe(publishedWatchdogScript(env, TASK_NAME));
  });
});
