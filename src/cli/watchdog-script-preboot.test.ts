import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildWatchdogCmdScript, resolveWatchdogScriptsDir } from "../daemon/schtasks.js";
import { publishedWatchdogScript } from "../daemon/test-helpers/watchdog-script-fixture.js";
import {
  isGatewayInstallInvocation,
  syncWatchdogScriptBeforeCliBoot,
} from "./watchdog-script-preboot.js";

const argv = (...args: string[]) => ["node", "kaijibot", ...args];

describe("isGatewayInstallInvocation", () => {
  it("is `gateway install`, with whatever flags the install takes", () => {
    expect(isGatewayInstallInvocation(argv("gateway", "install"))).toBe(true);
    expect(isGatewayInstallInvocation(argv("gateway", "install", "--force"))).toBe(true);
    expect(isGatewayInstallInvocation(argv("gateway", "install", "--force", "--json"))).toBe(true);
  });

  it("is no other command: those do not touch the watchdog script", () => {
    for (const other of [
      argv("gateway", "status"),
      argv("gateway", "--port", "18997"),
      argv("gateway", "restart"),
      argv("gateway", "uninstall"),
      argv("gateway", "install", "--help"),
      argv("update", "--force", "--yes"),
      argv("onboard"),
    ]) {
      expect(isGatewayInstallInvocation(other)).toBe(false);
    }
  });

  // The environment of the install they name is applied while the CLI starts; a script rendered
  // before that would be another install's.
  it("is not an install of a profile or a container", () => {
    for (const other of [
      argv("--profile", "work", "gateway", "install", "--force"),
      argv("--profile=work", "gateway", "install", "--force"),
      argv("--dev", "gateway", "install", "--force"),
      argv("--container", "kaijibot", "gateway", "install", "--force"),
    ]) {
      expect(isGatewayInstallInvocation(other)).toBe(false);
    }
  });
});

// `gateway install` writes the watchdog script last, and the refresh `kaijibot update` runs is
// killed after three minutes. Measured 2026-12-07 on a zh-CN Windows 11: on a slow machine the
// freshly installed CLI had not started by then, the old script stayed, and it started a second
// gateway in the restart's gap. So the script goes first, before the CLI loads anything else.
describe("syncWatchdogScriptBeforeCliBoot", () => {
  let stateDir: string;
  let env: Record<string, string>;
  let scriptsDir: string;
  let cmdPath: string;
  let published: string;

  beforeEach(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-watchdog-preboot-"));
    env = { USERPROFILE: stateDir, KAIJIBOT_PROFILE: "default" };
    scriptsDir = resolveWatchdogScriptsDir(env);
    cmdPath = path.join(scriptsDir, "watchdog.cmd");
    await fs.mkdir(scriptsDir, { recursive: true });
    published = publishedWatchdogScript(env, "KaijiBot Gateway");
    await fs.writeFile(cmdPath, published, "utf8");
  });

  afterEach(async () => {
    await fs.rm(stateDir, { recursive: true, force: true });
  });

  it("brings an installed watchdog script of an older version up to date", async () => {
    await expect(
      syncWatchdogScriptBeforeCliBoot(argv("gateway", "install", "--force"), env, "win32"),
    ).resolves.toBe(true);

    expect(await fs.readFile(cmdPath, "utf8")).toBe(buildWatchdogCmdScript(env));
  });

  it("does nothing off Windows", async () => {
    await expect(
      syncWatchdogScriptBeforeCliBoot(argv("gateway", "install", "--force"), env, "linux"),
    ).resolves.toBe(false);

    expect(await fs.readFile(cmdPath, "utf8")).toBe(published);
  });

  it("does nothing for other commands", async () => {
    await expect(
      syncWatchdogScriptBeforeCliBoot(argv("gateway", "status"), env, "win32"),
    ).resolves.toBe(false);
    await expect(
      syncWatchdogScriptBeforeCliBoot(argv("update", "--force"), env, "win32"),
    ).resolves.toBe(false);

    expect(await fs.readFile(cmdPath, "utf8")).toBe(published);
  });

  // The install writes the script again: the CLI must start whatever happened here.
  it.skipIf(process.getuid?.() === 0)("does not keep the CLI from starting", async () => {
    await fs.chmod(scriptsDir, 0o500);

    try {
      await expect(
        syncWatchdogScriptBeforeCliBoot(argv("gateway", "install", "--force"), env, "win32"),
      ).resolves.toBe(true);
    } finally {
      await fs.chmod(scriptsDir, 0o700);
    }

    expect(await fs.readFile(cmdPath, "utf8")).toBe(published);
  });
});
