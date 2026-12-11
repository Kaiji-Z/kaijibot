import type { ThinkingLevel } from "../../agent-engine/types.js";
import type { ReasoningLevel, ThinkLevel } from "../../auto-reply/thinking.js";

export function mapThinkingLevel(level?: ThinkLevel): ThinkingLevel {
  // pi-agent-core supports "xhigh"; KaijiBot enables it for specific models.
  if (!level) {
    return "off";
  }
  // "adaptive" maps to "medium" at the pi-agent-core layer.  The Pi SDK
  // provider then translates this to `thinking.type: "adaptive"` with
  // `output_config.effort: "medium"` for models that support it (Opus 4.6,
  // Sonnet 4.6).
  if (level === "adaptive") {
    return "medium";
  }
  // Defensive: an unconverted "auto" (the reply path resolves it earlier)
  // keeps the legacy auto → adaptive → medium semantic.
  if (level === "auto") {
    return "medium";
  }
  return level;
}

export type { ReasoningLevel, ThinkLevel };
