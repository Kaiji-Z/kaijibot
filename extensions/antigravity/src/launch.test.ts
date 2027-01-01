import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGY_SKIP_PERMISSIONS_FLAG,
  buildAntigravityLaunch,
  resolveAgyCommand,
  ANTIGRAVITY_INSTALL_DIRECTORIES_RELATIVE,
} from "./launch.ts";

describe("Antigravity launch (Orca's host agy route)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function fixture(
    input: {
      pathHasAgy?: boolean;
      geminiBinAgy?: boolean;
      localBinAgy?: boolean;
      inherited?: Record<string, string>;
    } = {},
  ) {
    const root = mkdtempSync(join(tmpdir(), "kaijibot-antigravity-launch-"));
    dirs.push(root);
    const home = join(root, "home");
    const pathDir = join(root, "path-bin");
    mkdirSync(home, { recursive: true });
    mkdirSync(pathDir, { recursive: true });
    const install = (file: string) => {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "#!/bin/sh\n", { mode: 0o755 });
      chmodSync(file, 0o755);
    };
    if (input.pathHasAgy) {
      install(join(pathDir, "agy"));
    }
    if (input.geminiBinAgy) {
      install(join(home, ".gemini", "bin", "agy"));
    }
    if (input.localBinAgy) {
      install(join(home, ".local", "bin", "agy"));
    }
    const env = { HOME: home, USERPROFILE: home, PATH: pathDir, ...input.inherited };
    return { root, home, pathDir, env };
  }

  it("names the directories agy installs itself into", () => {
    expect(ANTIGRAVITY_INSTALL_DIRECTORIES_RELATIVE).toEqual([
      join(".gemini", "bin"),
      join(".local", "bin"),
    ]);
  });

  it("finds agy on PATH first, then in ~/.gemini/bin, then ~/.local/bin, and refuses when it is nowhere", () => {
    expect(resolveAgyCommand({ env: fixture({ pathHasAgy: true, geminiBinAgy: true }).env })).toBe(
      "agy",
    );
    const geminiBin = fixture({ geminiBinAgy: true });
    expect(resolveAgyCommand({ env: geminiBin.env })).toBe(
      join(geminiBin.home, ".gemini", "bin", "agy"),
    );
    const localBin = fixture({ localBinAgy: true });
    expect(resolveAgyCommand({ env: localBin.env })).toBe(
      join(localBin.home, ".local", "bin", "agy"),
    );
    expect(() => resolveAgyCommand({ env: fixture().env })).toThrow(
      expect.objectContaining({ code: "AGY_NOT_FOUND" }),
    );
  });

  it("takes an explicit command over anything it could find", () => {
    expect(resolveAgyCommand({ env: fixture({ pathHasAgy: true }).env, command: "/opt/agy" })).toBe(
      "/opt/agy",
    );
  });

  it("launches `agy acp` on agy's own home with one isolated session slot, and without the skip flag", () => {
    const { env, home } = fixture({
      pathHasAgy: true,
      inherited: { GEMINI_API_KEY: "inherited-key" },
    });
    const launch = buildAntigravityLaunch({ env, sessionKey: "agent:main:acp:s1" });
    expect(launch.command).toBe("agy");
    expect(launch.args).toEqual([
      "acp",
      "--gemini-dir",
      join(home, ".gemini"),
      "--app-data-dir",
      `sessions/kaijibot-${launch.slot.name}`,
    ]);
    expect(launch.args).not.toContain(AGY_SKIP_PERMISSIONS_FLAG);
    expect(launch.slot.dir).toBe(join(home, ".gemini", "sessions", `kaijibot-${launch.slot.name}`));
    expect(launch.slot.geminiDir).toBe(join(home, ".gemini"));
    expect(launch.env).toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
    // Orca's host route leaves a key alone: agy uses it only where its own settings pick a key provider.
    expect(launch.envRemove).toEqual([]);
    expect(launch.env).not.toHaveProperty("GEMINI_API_KEY");
  });

  it("adds the skip-permissions flag only when full access was chosen", () => {
    const { env } = fixture({ pathHasAgy: true });
    expect(
      buildAntigravityLaunch({ env, sessionKey: "s", fullAccess: true }).args.slice(0, 2),
    ).toEqual(["acp", AGY_SKIP_PERMISSIONS_FLAG]);
    expect(AGY_SKIP_PERMISSIONS_FLAG).toBe("--dangerously-skip-permissions");
  });

  it("gives each session its own slot name, the same one every time", () => {
    const { env } = fixture({ pathHasAgy: true });
    const first = buildAntigravityLaunch({ env, sessionKey: "agent:main:acp:s1" });
    const again = buildAntigravityLaunch({ env, sessionKey: "agent:main:acp:s1" });
    const other = buildAntigravityLaunch({ env, sessionKey: "agent:main:acp:s2" });
    expect(first.slot.name).toBe(again.slot.name);
    expect(first.slot.name).not.toBe(other.slot.name);
    expect(first.slot.name).toMatch(/^[0-9a-f]{16}$/);
  });

  it("removes a differently-cased updater flag on Windows, where it would shadow the configured one", () => {
    const { env } = fixture({
      pathHasAgy: true,
      inherited: { agy_cli_disable_auto_update: "false" },
    });
    const launch = buildAntigravityLaunch({ env, sessionKey: "s", platform: "win32" });
    expect(launch.envRemove).toEqual(["agy_cli_disable_auto_update"]);
    expect(buildAntigravityLaunch({ env, sessionKey: "s", platform: "darwin" }).envRemove).toEqual(
      [],
    );
  });
});
