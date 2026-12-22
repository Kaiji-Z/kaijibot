import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { en } from "../i18n/locales/en.ts";
import { zh_CN } from "../i18n/locales/zh-CN.ts";
import { CHAT_COMMANDS } from "./chat-commands.ts";

// §9.13 mechanical check 2: the UI's command table keys equal buildBuiltinChatCommands()'s
// keys. Importing src/auto-reply/commands-registry.shared.ts from the ui package drags
// the pi-ai catalog in (thinking.ts), so the test uses the spec's sanctioned fallback: parse
// the `defineChatCommand({ … })` blocks out of that source file.

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

function registryKeys(): string[] {
  const source = readFileSync(
    path.join(REPO_ROOT, "src/auto-reply/commands-registry.shared.ts"),
    "utf8",
  );
  const lines = source.split("\n");
  const keys: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i]?.includes("defineChatCommand({")) {
      continue;
    }
    // The key is one of the first fields of the call — scan forward until it is found.
    for (let j = i; j < Math.min(i + 12, lines.length); j += 1) {
      const match = lines[j]?.match(/key: "([^"]+)"/);
      if (match) {
        keys.push(match[1]);
        break;
      }
    }
  }
  return keys;
}

describe("chat-commands-parity (§9.13)", () => {
  it("the parsed registry is not vacuously small", () => {
    // 43 defineChatCommand blocks at the time of writing; a formatting change that defeated
    // the parse must fail loudly instead of passing an empty parity (review finding).
    expect(registryKeys().length).toBeGreaterThanOrEqual(30);
  });

  it("the UI table's keys equal buildBuiltinChatCommands()'s keys", () => {
    const expected = registryKeys().toSorted();
    const actual = CHAT_COMMANDS.map((command) => command.name).toSorted();
    const missing = expected.filter((key) => !actual.includes(key));
    const extra = actual.filter((key) => !expected.includes(key));
    if (missing.length > 0 || extra.length > 0) {
      throw new Error(
        `parity drift — missing in UI: [${missing.join(", ")}]; UI-only: [${extra.join(", ")}]`,
      );
    }
    expect(actual).toEqual(expected);
  });

  it("every UI command names a description of its own and a category", () => {
    for (const command of CHAT_COMMANDS) {
      expect(command.descKey, `/${command.name} desc`).toBe(`composer.cmd.${command.name}`);
      expect(command.category, `/${command.name} category`).toBeTruthy();
    }
  });

  it("the panel's description of every command exists in both languages", () => {
    // The panel shows `t(command.descKey)`, and `t()` hands back the key itself when a
    // translation is missing — the words would read `composer.cmd.help`.
    type Locale = { composer?: { cmd?: Record<string, string> } };
    const english = (en as Locale).composer?.cmd ?? {};
    const chinese = (zh_CN as Locale).composer?.cmd ?? {};
    expect(Object.keys(english).toSorted()).toEqual(CHAT_COMMANDS.map((c) => c.name).toSorted());
    expect(Object.keys(chinese).toSorted()).toEqual(CHAT_COMMANDS.map((c) => c.name).toSorted());
    for (const command of CHAT_COMMANDS) {
      expect(english[command.name]?.trim().length, `/${command.name} en`).toBeGreaterThan(3);
      expect(chinese[command.name]?.trim().length, `/${command.name} zh`).toBeGreaterThan(3);
    }
  });
});
