import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGY_SKIP_PERMISSIONS_FLAG,
  ANTIGRAVITY_INSTALL_DIRECTORIES_RELATIVE,
  AntigravityLaunchError,
  antigravityProbeEnv,
  buildAntigravityLaunch,
  resolveAgyCommand,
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

  it("puts agy's state where the operator named it — a data directory of agy's own, apart from the inherited home", () => {
    // The data directory is where agy keeps settings and conversations. It is not the sign-in:
    // that follows agy's HOME (the next test).
    const { env, home, root, pathDir } = fixture({ pathHasAgy: true });
    const geminiDir = join(root, "agy-state", ".gemini");
    const launch = buildAntigravityLaunch({ env, sessionKey: "agent:main:main", geminiDir });
    expect(launch.args).toEqual([
      "acp",
      "--gemini-dir",
      geminiDir,
      "--app-data-dir",
      `sessions/kaijibot-${launch.slot.name}`,
    ]);
    expect(launch.slot.geminiDir).toBe(geminiDir);
    expect(launch.slot.dir).toBe(join(geminiDir, "sessions", `kaijibot-${launch.slot.name}`));
    expect(existsSync(join(home, ".gemini"))).toBe(false);

    // A relative one is refused.
    expect(() =>
      buildAntigravityLaunch({
        env: { PATH: pathDir },
        sessionKey: "agent:main:main",
        geminiDir: "relative/.gemini",
      }),
    ).toThrow(AntigravityLaunchError);
  });

  it("gives agy's own questions — sign-in and quota, which take no home flag — agy's home, when it was named", () => {
    const lab = { HOME: "/lab/home", USERPROFILE: "/lab/home", PATH: "/bin", KEEP: "yes" };
    // agy's sign-in follows its HOME; the named home is given to the questions and to the sign-in.
    expect(antigravityProbeEnv(lab, { agyHome: "/real/home" })).toEqual({
      HOME: "/real/home",
      USERPROFILE: "/real/home",
      PATH: "/bin",
      KEEP: "yes",
    });
    // Nothing named: agy is asked where it runs. A data directory of another name is no home to
    // guess from (measured 2027-01-01: it does not carry the sign-in anyway).
    expect(antigravityProbeEnv(lab, {})).toBe(lab);
    expect(antigravityProbeEnv(lab, { geminiDir: "/real/home/agy-state" })).toBe(lab);
  });

  it("gives agy itself the home the operator named — its sign-in follows HOME, not --gemini-dir", () => {
    // Measured on agy 1.6.7 (2027-01-01): with the real ~/.gemini named by --gemini-dir but HOME
    // inside a lab directory, session/new answered -32000; with HOME real and --gemini-dir empty,
    // it was signed in. A gateway running under another home names agy's own home here.
    const { env, home, root, pathDir } = fixture({ pathHasAgy: true });
    const agyHome = join(root, "real-home");
    const launch = buildAntigravityLaunch({ env, sessionKey: "agent:main:main", agyHome });
    expect(launch.env).toEqual({
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      HOME: agyHome,
      USERPROFILE: agyHome,
    });
    // The session slot is agy's own state and follows agy's home.
    expect(launch.slot.geminiDir).toBe(join(agyHome, ".gemini"));
    expect(launch.args).toEqual([
      "acp",
      "--gemini-dir",
      join(agyHome, ".gemini"),
      "--app-data-dir",
      `sessions/kaijibot-${launch.slot.name}`,
    ]);
    expect(home).not.toBe(agyHome);

    // Both named: the data directory is where it was put, the home is agy's own.
    const dataDir = join(root, "data", ".gemini");
    const both = buildAntigravityLaunch({ env, sessionKey: "s", agyHome, geminiDir: dataDir });
    expect(both.env?.HOME).toBe(agyHome);
    expect(both.slot.geminiDir).toBe(dataDir);

    // A relative home is refused.
    expect(() =>
      buildAntigravityLaunch({ env, sessionKey: "s", agyHome: "relative/home" }),
    ).toThrow(/absolute/);
    // With no inherited home, agy's named one is enough.
    expect(
      buildAntigravityLaunch({ env: { PATH: pathDir }, sessionKey: "s", agyHome }).slot.geminiDir,
    ).toBe(join(agyHome, ".gemini"));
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
