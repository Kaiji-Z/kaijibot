import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeTextAtomic } from "../../infra/json-files.js";

/**
 * Compact shaping for `web_fetch` (`agents.defaults.loop.webFetchExtract`) and
 * `web_search` (`agents.defaults.loop.webSearchCompact`) tool results.
 *
 * `webFetchExtract` uses the write-to-disk + pointer + preview pattern
 * (Claude Code / Manus): large pages are saved in full to a temp file so no
 * information is ever lost, while the tool returns a compact preview plus the
 * file path for on-demand `read`/`grep`.
 */

export const COMPACT_FETCH_MAX_CHARS = 6_000;
export const COMPACT_FETCH_MIN_CHARS = 2_000;
export const COMPACT_FETCH_PREVIEW_THRESHOLD = 4_000;
export const COMPACT_FETCH_PREVIEW_CHARS = 3_200;
export const COMPACT_SEARCH_SNIPPET_CHARS = 160;
export const COMPACT_SEARCH_ANSWER_CHARS = 320;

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

export interface SpillFetchedTextResult {
  text: string;
  spilled: boolean;
  savedTo?: string;
  totalChars: number;
  totalLines: number;
}

/**
 * If `text` exceeds `previewThreshold`, write the full text to a temp file and
 * return a compact preview + file pointer so the agent can `read`/`grep` the
 * rest on demand without losing any content.
 */
export async function spillOrPreviewFetchedText(params: {
  text: string;
  url?: string;
  previewThreshold?: number;
  previewChars?: number;
  spillDir?: string;
}): Promise<SpillFetchedTextResult> {
  const compacted = compactFetchedText(params.text);
  const totalChars = compacted.length;
  const totalLines = compacted ? compacted.split("\n").length : 0;
  const threshold = params.previewThreshold ?? COMPACT_FETCH_PREVIEW_THRESHOLD;
  const previewChars = params.previewChars ?? COMPACT_FETCH_PREVIEW_CHARS;

  if (totalChars <= threshold) {
    return { text: compacted, spilled: false, totalChars, totalLines };
  }

  const digest = createHash("sha256")
    .update(params.url ?? "")
    .update("\n")
    .update(compacted)
    .digest("hex")
    .slice(0, 16);
  const dir = params.spillDir ?? join(tmpdir(), "kaijibot-web-fetch");
  const savedTo = join(dir, `fetch-${digest}.md`);
  await writeTextAtomic(savedTo, compacted);

  const preview = compacted.slice(0, previewChars).trimEnd();
  const pointer = `\n\n[Full fetched content saved to ${savedTo} (${totalChars} chars, ${totalLines} lines). Use read or grep on that file if you need details beyond this preview.]`;
  return {
    text: `${preview}${pointer}`,
    spilled: true,
    savedTo,
    totalChars,
    totalLines,
  };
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
