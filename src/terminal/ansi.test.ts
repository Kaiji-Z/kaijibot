import { describe, expect, it } from "vitest";
import { sanitizeForLog, splitGraphemes, stripAnsi, visibleWidth } from "./ansi.js";

describe("terminal ansi helpers", () => {
  it("strips ANSI and OSC8 sequences", () => {
    expect(stripAnsi("\u001B[31mred\u001B[0m")).toBe("red");
    expect(stripAnsi("\u001B[2K\u001B[1Ared")).toBe("red");
    expect(stripAnsi("\u001B]8;;https://example.com\u001B\\link\u001B]8;;\u001B\\")).toBe("link");
  });

  it("sanitizes control characters for log-safe interpolation", () => {
    const input = "\u001B[31mwarn\u001B[0m\r\nnext\u0000line\u007f";
    expect(sanitizeForLog(input)).toBe("warnnextline");
  });

  it("measures wide graphemes by terminal cell width", () => {
    expect(visibleWidth("abc")).toBe(3);
    expect(visibleWidth("📸 skill")).toBe(8);
    expect(visibleWidth("表")).toBe(2);
    expect(visibleWidth("\u001B[31m📸\u001B[0m")).toBe(2);
  });

  it("keeps emoji zwj sequences as single graphemes", () => {
    expect(splitGraphemes("👨‍👩‍👧‍👦")).toEqual(["👨‍👩‍👧‍👦"]);
    expect(visibleWidth("👨‍👩‍👧‍👦")).toBe(2);
  });

  // pi-tui 1.7 draws the editor cursor between two zero-width APC strings; a line that
  // carries them still has the width of its text.
  it("ignores the APC strings pi-tui marks the cursor with", () => {
    // An 8-cell prompt and the editor's 72 cells, padded out to an 80-cell terminal.
    const padding = " ".repeat(61);
    const marked = `search: > provider\u001B_pi:fc\u0007 \u001B_pi:/fc\u0007${padding}`;

    expect(stripAnsi(marked)).toBe(`search: > provider ${padding}`);
    expect(visibleWidth(marked)).toBe(80);
    expect(sanitizeForLog(`warn\u001B_pi:fc\u0007x\u001B_pi:/fc\u0007`)).toBe("warnx");
  });

  it("ignores an APC string that a truncated line leaves unterminated", () => {
    expect(visibleWidth("abc\u001B_pi:fc\u0007x")).toBe(4);
    expect(stripAnsi("abc\u001B_pi:fc\u0007x")).toBe("abcx");
  });

  it("ignores the other string sequences a terminal does not print", () => {
    expect(visibleWidth("a\u001BP0;0;0q\u001B\\b")).toBe(2);
    expect(stripAnsi("\u001BXhidden\u0007text")).toBe("text");
  });
});
