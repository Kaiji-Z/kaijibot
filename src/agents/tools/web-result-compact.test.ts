import { describe, expect, it } from "vitest";
import {
  COMPACT_FETCH_MAX_CHARS,
  COMPACT_FETCH_MIN_CHARS,
  compactFetchedText,
  compactWebSearchPayload,
  resolveCompactFetchMaxChars,
} from "./web-result-compact.js";

describe("web-result-compact", () => {
  it("scales compact web_fetch char cap with contextBudgetTokens", () => {
    expect(resolveCompactFetchMaxChars(undefined)).toBe(COMPACT_FETCH_MAX_CHARS);
    expect(resolveCompactFetchMaxChars(100_000)).toBe(COMPACT_FETCH_MAX_CHARS);
    expect(resolveCompactFetchMaxChars(40_000)).toBe(4_000);
    expect(resolveCompactFetchMaxChars(5_000)).toBe(COMPACT_FETCH_MIN_CHARS);
  });

  it("collapses excessive blank lines and trailing spaces in fetched text", () => {
    expect(compactFetchedText("Line 1   \r\n\r\n\r\n\r\nLine 2\t\n")).toBe("Line 1\n\nLine 2");
  });

  it("compacts web_search payloads by >= 60% while keeping title, url, and snippet", () => {
    const bulky = {
      query: "kaijibot agent loop",
      answer: "A ".repeat(500),
      requestId: "req_1234567890",
      tookMs: 420,
      results: Array.from({ length: 5 }, (_, i) => ({
        title: `Result ${i + 1}`,
        url: `https://example.com/${i + 1}`,
        description: "Long description text ".repeat(80),
        raw_content: "Huge raw HTML or markdown dump ".repeat(200),
        score: 0.98,
        publishedDate: "2026-12-01T00:00:00Z",
        favicon: "https://example.com/favicon.ico",
      })),
    };

    const beforeChars = JSON.stringify({ ...bulky, provider: "tavily" }).length;
    const compacted = compactWebSearchPayload(bulky, "tavily");
    const afterChars = JSON.stringify(compacted).length;

    expect(afterChars).toBeLessThan(beforeChars * 0.4);
    expect(compacted.provider).toBe("tavily");
    expect(compacted.query).toBe("kaijibot agent loop");
    const results = compacted.results as Array<Record<string, unknown>>;
    expect(results).toHaveLength(5);
    expect(results[0]).toEqual({
      title: "Result 1",
      url: "https://example.com/1",
      snippet: expect.any(String),
    });
    expect("raw_content" in results[0]!).toBe(false);
  });
});
