import { normalizeLowercaseStringOrEmpty } from "./string-coerce.ts";

// "auto" (the per-turn tier router) sorts first so pickers offer Auto up top.
const BASE_THINKING_LEVELS = [
  "auto",
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "adaptive",
] as const;
const BINARY_THINKING_LEVELS = ["auto", "off", "on"] as const;
const GLM53_THINKING_LEVELS = ["auto", "off", "minimal", "low", "medium", "high", "xhigh"] as const;
const ANTHROPIC_CLAUDE_46_MODEL_RE = /^claude-(?:opus|sonnet)-4(?:\.|-)6(?:$|[-.])/i;
const AMAZON_BEDROCK_CLAUDE_46_MODEL_RE = /claude-(?:opus|sonnet)-4(?:\.|-)6(?:$|[-.])/i;
const ZAI_GLM53_MODEL_RE = /^glm-5\.3(?:$|-)/i;

export function normalizeThinkingProviderId(provider?: string | null): string {
  if (!provider) {
    return "";
  }
  const normalized = normalizeLowercaseStringOrEmpty(provider);
  if (normalized === "z.ai" || normalized === "z-ai") {
    return "zai";
  }
  if (normalized === "bedrock" || normalized === "aws-bedrock") {
    return "amazon-bedrock";
  }
  return normalized;
}

// GLM-5.3 models always think, and Z.AI takes a thinking level as a reasoning effort. They
// offer every level up to xhigh where the other Z.AI models only switch thinking on or off.
export function isZaiGlm53Model(provider?: string | null, model?: string | null): boolean {
  return (
    normalizeThinkingProviderId(provider) === "zai" &&
    ZAI_GLM53_MODEL_RE.test(normalizeLowercaseStringOrEmpty(model).trim())
  );
}

export function isBinaryThinkingProvider(provider?: string | null, model?: string | null): boolean {
  return normalizeThinkingProviderId(provider) === "zai" && !isZaiGlm53Model(provider, model);
}

export function normalizeThinkLevel(raw?: string | null): string | undefined {
  if (!raw) {
    return undefined;
  }
  const key = normalizeLowercaseStringOrEmpty(raw);
  const collapsed = key.replace(/[\s_-]+/g, "");
  if (collapsed === "adaptive") {
    return "adaptive";
  }
  // "auto" is preserved as its own value (per-turn tier router); the gateway
  // resolves it to a concrete level per turn.
  if (collapsed === "auto") {
    return "auto";
  }
  if (collapsed === "xhigh" || collapsed === "extrahigh") {
    return "xhigh";
  }
  if (key === "off") {
    return "off";
  }
  if (["on", "enable", "enabled"].includes(key)) {
    return "low";
  }
  if (["min", "minimal"].includes(key)) {
    return "minimal";
  }
  if (["low", "thinkhard", "think-hard", "think_hard"].includes(key)) {
    return "low";
  }
  if (["mid", "med", "medium", "thinkharder", "think-harder", "harder"].includes(key)) {
    return "medium";
  }
  if (
    ["high", "ultra", "ultrathink", "think-hard", "thinkhardest", "highest", "max"].includes(key)
  ) {
    return "high";
  }
  if (key === "think") {
    return "minimal";
  }
  return undefined;
}

export function listThinkingLevelLabels(
  provider?: string | null,
  model?: string | null,
): readonly string[] {
  if (isZaiGlm53Model(provider, model)) {
    return GLM53_THINKING_LEVELS;
  }
  return isBinaryThinkingProvider(provider, model) ? BINARY_THINKING_LEVELS : BASE_THINKING_LEVELS;
}

export function formatThinkingLevels(provider?: string | null, model?: string | null): string {
  return listThinkingLevelLabels(provider, model).join(", ");
}

// The level an unset session runs at, for display only (the gateway resolves
// the real level). Unset means "auto": every user turn is routed per turn
// (docs/auto-thinking-levels.md §5). A configured default
// (agents.defaults.thinkingDefault) is not visible here.
export function resolveThinkingDefaultForModel(params: {
  provider: string;
  model: string;
}): string {
  const normalizedProvider = normalizeThinkingProviderId(params.provider);
  const modelId = params.model.trim();
  // Claude 4.6 keeps its configured "adaptive" rule on the gateway side.
  if (normalizedProvider === "anthropic" && ANTHROPIC_CLAUDE_46_MODEL_RE.test(modelId)) {
    return "adaptive";
  }
  if (normalizedProvider === "amazon-bedrock" && AMAZON_BEDROCK_CLAUDE_46_MODEL_RE.test(modelId)) {
    return "adaptive";
  }
  return "auto";
}
