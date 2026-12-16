/**
 * Which wire dialects the byte-level fixtures cover, and which bundled
 * providers speak them. This registry is the contract the coverage test
 * enforces: a bundled extension that declares thinking control (a
 * `thinkingLevelMap`) must be registered here with a dialect the fixture
 * suite actually pins, so a new thinking-controlling plugin without a
 * registered dialect turns the suite red (goal criterion 4).
 */

/** Dialects with byte-exact fixtures in dialect-fixtures.test.ts. */
export const WIRED_DIALECTS = [
  "zai",
  "openai-style",
  "openai-responses",
  "openrouter",
  "deepseek",
  "qwen",
  "anthropic-messages",
  "google",
] as const;

export type ThinkingDialect = (typeof WIRED_DIALECTS)[number];

/**
 * Bundled provider id → wire dialect. The openai-completions API family
 * (zai excepted — it has its own thinking format) all speak the shared
 * "openai-style" shape pinned by the fixtures.
 */
export const PROVIDER_DIALECTS: Record<string, ThinkingDialect> = {
  zai: "zai",
  mistral: "openai-style",
  groq: "openai-style",
  openai: "openai-style",
  openrouter: "openrouter",
  deepseek: "deepseek",
  qwen: "qwen",
  anthropic: "anthropic-messages",
  "anthropic-vertex": "anthropic-messages",
  google: "google",
  // The xAI catalog models run the responses API; the xAI payload wrapper
  // preserves pi-ai's reasoning fields for models whose thinkingLevelMap
  // declares the effort (extensions/xai/stream.ts).
  xai: "openai-responses",
};
