import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// What a thing is called in Chinese (operator's pick, 2027-01-01, the 系统 page review): a bot
// is 「机器人」 — the 对话 tab and the section list already said so — and a provider is
// 「提供商」. The rest of the locale said 「bot」, 「供应商」 and 「提供方」 in the same breath.

const read = (relative: string) => readFileSync(path.join(import.meta.dirname, relative), "utf8");

/** The quoted part of every line of a locale file — the values; the keys stay out of it. */
function localeValues(source: string): string[] {
  return source
    .split("\n")
    .map((line) => {
      const first = line.search(/["']/);
      return first < 0 ? "" : line.slice(first);
    })
    .filter(Boolean);
}

const STANDALONE_BOT = /(?<![A-Za-z])[Bb]ot(?![A-Za-z])/;

describe("Chinese terminology", () => {
  it("the zh-CN locale never says 「bot」 — it says 「机器人」", () => {
    const offenders = localeValues(read("./locales/zh-CN.ts")).filter((value) =>
      STANDALONE_BOT.test(value),
    );
    expect(offenders).toEqual([]);
  });

  it("the zh-CN locale names a provider one way: 「提供商」", () => {
    const offenders = localeValues(read("./locales/zh-CN.ts")).filter((value) =>
      /供应商|提供方/.test(value),
    );
    expect(offenders).toEqual([]);
  });

  it("the method notes the console shows follow the same words", () => {
    const notes = [...read("../gateway/method-notes.ts").matchAll(/zh: "([^"]*)"/g)].map(
      (match) => match[1] ?? "",
    );
    expect(notes.length).toBeGreaterThan(100);
    expect(notes.filter((note) => STANDALONE_BOT.test(note) || /供应商|提供方/.test(note))).toEqual(
      [],
    );
  });
});
