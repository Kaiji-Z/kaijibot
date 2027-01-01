import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareAntigravitySessionSlot, removeAntigravitySessionSlot } from "./session-slot.ts";

describe("Antigravity session slot", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function homeWithAntigravityCli(files: Record<string, string> = {}, folders: string[] = []) {
    const root = mkdtempSync(join(tmpdir(), "kaijibot-antigravity-slot-"));
    dirs.push(root);
    const home = join(root, "home");
    const cli = join(home, ".gemini", "antigravity-cli");
    mkdirSync(cli, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(cli, name, ".."), { recursive: true });
      writeFileSync(join(cli, name), content);
    }
    for (const folder of folders) {
      mkdirSync(join(cli, folder, "kaijibot-marker"), { recursive: true });
    }
    return { home, cli };
  }

  it("makes a private conversations folder under agy's own home, named for the session", async () => {
    const { home } = homeWithAntigravityCli();
    const slot = await prepareAntigravitySessionSlot({
      homeDir: home,
      sessionKey: "agent:main:acp:s1",
    });
    expect(slot.geminiDir).toBe(join(home, ".gemini"));
    expect(slot.dir).toBe(join(home, ".gemini", "sessions", `kaijibot-${slot.name}`));
    // agy joins --app-data-dir beneath --gemini-dir even when it is absolute, so the argument stays relative.
    expect(slot.appDataArg).toBe(`sessions/kaijibot-${slot.name}`);
    expect(existsSync(join(slot.dir, "conversations"))).toBe(true);
    if (process.platform !== "win32") {
      expect(lstatSync(slot.dir).mode & 0o777).toBe(0o700);
    }
    expect(existsSync(join(home, ".gemini", "antigravity-cli", "conversations"))).toBe(false);
  });

  it("copies agy's own settings into the slot and links its plugins and skills, copying nothing else", async () => {
    const { home } = homeWithAntigravityCli(
      {
        "settings.json": '{"model":"gemini-pro"}',
        "mcp_oauth_tokens.json": '{"secret":1}',
        "antigravity-oauth-token": "credential",
      },
      ["plugin_data", "skills", "unrelated"],
    );
    const slot = await prepareAntigravitySessionSlot({ homeDir: home, sessionKey: "s" });
    expect(readFileSync(join(slot.dir, "settings.json"), "utf8")).toBe('{"model":"gemini-pro"}');
    expect(lstatSync(join(slot.dir, "plugin_data")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(slot.dir, "skills")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(slot.dir, "unrelated"))).toBe(false);
    // A slot never carries a credential: agy finds its own sign-in where it keeps it.
    expect(existsSync(join(slot.dir, "mcp_oauth_tokens.json"))).toBe(false);
    expect(existsSync(join(slot.dir, "antigravity-oauth-token"))).toBe(false);
  });

  it("works on a machine where agy has not written settings yet, and never touches the real home", async () => {
    const { home } = homeWithAntigravityCli();
    const slot = await prepareAntigravitySessionSlot({ homeDir: home, sessionKey: "s" });
    expect(existsSync(join(slot.dir, "settings.json"))).toBe(false);
    expect(slot.appDataArg.startsWith("sessions/")).toBe(true);
  });

  it("reuses the slot of a session that came back, and removes it when asked", async () => {
    const { home } = homeWithAntigravityCli({ "settings.json": "{}" });
    const first = await prepareAntigravitySessionSlot({ homeDir: home, sessionKey: "s" });
    mkdirSync(join(first.dir, "conversations", "abc.db"), { recursive: true });
    const second = await prepareAntigravitySessionSlot({ homeDir: home, sessionKey: "s" });
    expect(second.dir).toBe(first.dir);
    expect(existsSync(join(second.dir, "conversations", "abc.db"))).toBe(true);
    removeAntigravitySessionSlot(second);
    expect(existsSync(second.dir)).toBe(false);
    expect(existsSync(join(home, ".gemini", "antigravity-cli", "settings.json"))).toBe(true);
  });

  it("refuses a slot whose name would leave agy's sessions folder", () => {
    expect(() =>
      removeAntigravitySessionSlot({
        name: "../evil",
        dir: join(tmpdir(), "x"),
        appDataArg: "x",
        geminiDir: tmpdir(),
      }),
    ).toThrow(/Refusing to remove a slot/);
  });
});
