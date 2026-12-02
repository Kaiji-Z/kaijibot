/**
 * CJK-aware token estimation — the single estimator shared by the agent loop,
 * compaction arithmetic, system-prompt debug breakdown, and context-show tool.
 *
 * Pure `chars / 4` works for English / ASCII text but severely under-estimates
 * Chinese, Japanese, and Korean text. This module classifies CJK code points
 * and applies a per-character ratio that matches modern BPE tokenizers closely:
 *
 *   ASCII / Latin / other:   1 token per 4 chars   (chars / 4)
 *   CJK Unified Ideographs:  1 token per 1.5 chars (~0.67 token/char)
 *   CJK Extensions / Kana /  1 token per 1.5 chars (~0.67 token/char)
 *   Hangul / Fullwidth:
 *   Image content block:     1200 tokens
 */

import type { AgentMessage } from "./types.js";

export const ESTIMATED_IMAGE_TOKENS = 1200;

const CJK_RATIO_1_5_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x4e00, 0x9fff], // CJK Unified Ideographs
  [0x3400, 0x4dbf], // CJK Unified Ideographs Extension A
  [0xf900, 0xfaff], // CJK Compatibility Ideographs
];

const CJK_RATIO_2_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x3040, 0x309f], // Hiragana
  [0x30a0, 0x30ff], // Katakana
  [0xac00, 0xd7af], // Hangul Syllables
  [0x20000, 0x2a6df], // CJK Unified Ideographs Extension B
  [0x2a700, 0x2b73f], // CJK Unified Ideographs Extension C
  [0x2b740, 0x2b81f], // CJK Unified Ideographs Extension D
  [0x2b820, 0x2ceaf], // CJK Unified Ideographs Extension E
  [0x2ceb0, 0x2ebef], // CJK Unified Ideographs Extension F
  [0x3000, 0x303f], // CJK Symbols and Punctuation
  [0xff00, 0xffef], // Fullwidth Forms
];

function isCJKRatio15(cp: number): boolean {
  for (const [lo, hi] of CJK_RATIO_1_5_RANGES) {
    if (cp >= lo && cp <= hi) {
      return true;
    }
  }
  return false;
}

function isCJKRatio2(cp: number): boolean {
  for (const [lo, hi] of CJK_RATIO_2_RANGES) {
    if (cp >= lo && cp <= hi) {
      return true;
    }
  }
  return false;
}

/**
 * Estimate the token count for a plain-text string, accounting for CJK
 * characters that tokenize more densely than ASCII.
 */
export function estimateTextTokens(text: string): number {
  let cjk15Chars = 0;
  let cjk2Chars = 0;
  let otherChars = 0;

  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (isCJKRatio15(cp)) {
      cjk15Chars++;
    } else if (isCJKRatio2(cp)) {
      cjk2Chars++;
    } else {
      otherChars++;
    }
  }

  return Math.ceil(cjk15Chars / 1.5) + Math.ceil(cjk2Chars / 1.5) + Math.ceil(otherChars / 4);
}

function estimateContentBlocksTokens(content: unknown): number {
  if (typeof content === "string") {
    return estimateTextTokens(content);
  }
  if (!Array.isArray(content)) {
    return 0;
  }
  let total = 0;
  for (const block of content) {
    const b = block as Record<string, unknown>;
    if (b.type === "text" && typeof b.text === "string") {
      total += estimateTextTokens(b.text);
    } else if (b.type === "image") {
      total += ESTIMATED_IMAGE_TOKENS;
    }
  }
  return total;
}

/**
 * Estimate token count for an `AgentMessage`, accounting for CJK text.
 */
export function estimateMessageTokens(message: AgentMessage): number {
  const msg = message as unknown as Record<string, unknown>;
  const role = msg.role as string;

  switch (role) {
    case "user":
    case "system":
    case "toolResult":
    case "custom":
      return estimateContentBlocksTokens(msg.content);
    case "assistant": {
      let total = 0;
      const content = msg.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          const b = block as Record<string, unknown>;
          if (b.type === "text" && typeof b.text === "string") {
            total += estimateTextTokens(b.text);
          } else if (b.type === "thinking" && typeof b.thinking === "string") {
            total += estimateTextTokens(b.thinking);
          } else if (b.type === "toolCall") {
            const name = typeof b.name === "string" ? b.name : "";
            const args =
              typeof b.arguments === "string" ? b.arguments : JSON.stringify(b.arguments ?? "");
            total += estimateTextTokens(name + args);
          }
        }
      }
      return total;
    }
    case "bashExecution": {
      const command = typeof msg.command === "string" ? msg.command : "";
      const output = typeof msg.output === "string" ? msg.output : "";
      return estimateTextTokens(command + output);
    }
    case "branchSummary":
    case "compactionSummary": {
      const summary = typeof msg.summary === "string" ? msg.summary : "";
      return estimateTextTokens(summary);
    }
    default: {
      const text = JSON.stringify(message);
      return text ? estimateTextTokens(text) : 0;
    }
  }
}
