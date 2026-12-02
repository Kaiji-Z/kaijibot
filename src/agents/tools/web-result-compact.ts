/**
 * Compact shaping for `web_fetch` (`agents.defaults.loop.webFetchExtract`) and
 * `web_search` (`agents.defaults.loop.webSearchCompact`) tool results.
 */

export const COMPACT_FETCH_MAX_CHARS = 8_000;
export const COMPACT_FETCH_MIN_CHARS = 2_000;
export const COMPACT_SEARCH_SNIPPET_CHARS = 220;
export const COMPACT_SEARCH_ANSWER_CHARS = 400;

export function resolveCompactFetchMaxChars(contextBudgetTokens?: number): number {
  if (
    typeof contextBudgetTokens === "number" &&
    Number.isFinite(contextBudgetTokens) &&
    contextBudgetTokens > 0
  ) {
    return Math.min(
      COMPACT_FETCH_MAX_CHARS,
      Math.max(COMPACT_FETCH_MIN_CHARS, Math.floor(contextBudgetTokens * 0.1)),
    );
  }
  return COMPACT_FETCH_MAX_CHARS;
}

export function compactFetchedText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function truncateSnippet(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return undefined;
  }
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function compactWebSearchPayload(
  raw: Record<string, unknown>,
  provider: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = { provider };
  if (typeof raw.query === "string") {
    out.query = raw.query;
  }
  const answer = truncateSnippet(raw.answer, COMPACT_SEARCH_ANSWER_CHARS);
  if (answer) {
    out.answer = answer;
  }
  if (Array.isArray(raw.results)) {
    out.results = raw.results.map((entry) => {
      if (!entry || typeof entry !== "object") {
        return entry;
      }
      const item = entry as Record<string, unknown>;
      const compacted: Record<string, unknown> = {};
      if (typeof item.title === "string") {
        compacted.title = item.title.trim();
      }
      if (typeof item.url === "string") {
        compacted.url = item.url.trim();
      }
      const snippet = truncateSnippet(
        item.snippet ?? item.description ?? item.content ?? item.text,
        COMPACT_SEARCH_SNIPPET_CHARS,
      );
      if (snippet) {
        compacted.snippet = snippet;
      }
      return compacted;
    });
  }
  return out;
}
