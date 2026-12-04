import { normalizeProviderId } from "../agents/provider-id.js";
import {
  formatThinkingLevels as formatThinkingLevelsFallback,
  listThinkingLevelLabels as listThinkingLevelLabelsFallback,
  listThinkingLevels as listThinkingLevelsFallback,
  resolveThinkingDefaultForModel as resolveThinkingDefaultForModelFallback,
} from "./thinking.shared.js";
import type { ThinkLevel, ThinkingCatalogEntry } from "./thinking.shared.js";
export {
  formatXHighModelHint,
  normalizeElevatedLevel,
  normalizeFastMode,
  normalizeNoticeLevel,
  normalizeReasoningLevel,
  normalizeThinkLevel,
  normalizeUsageDisplay,
  normalizeVerboseLevel,
  resolveResponseUsageMode,
  resolveElevatedMode,
} from "./thinking.shared.js";
export type {
  ElevatedLevel,
  ElevatedMode,
  NoticeLevel,
  ReasoningLevel,
  ThinkLevel,
  ThinkingCatalogEntry,
  UsageDisplayLevel,
  VerboseLevel,
} from "./thinking.shared.js";
import { getModel, getSupportedThinkingLevels } from "@earendil-works/pi-ai/compat";
import {
  resolveProviderBinaryThinking,
  resolveProviderDefaultThinkingLevel,
  resolveProviderXHighThinking,
} from "../plugins/provider-thinking.js";
import {
  normalizeOptionalLowercaseString,
  normalizeOptionalString,
} from "../shared/string-coerce.js";

export function isBinaryThinkingProvider(provider?: string | null, model?: string | null): boolean {
  const providerRaw = normalizeOptionalString(provider);
  const normalizedProvider = providerRaw ? normalizeProviderId(providerRaw) : "";
  if (!normalizedProvider) {
    return false;
  }

  const pluginDecision = resolveProviderBinaryThinking({
    provider: normalizedProvider,
    context: {
      provider: normalizedProvider,
      modelId: normalizeOptionalString(model) ?? "",
    },
  });
  if (typeof pluginDecision === "boolean") {
    return pluginDecision;
  }
  return false;
}

export function supportsXHighThinking(provider?: string | null, model?: string | null): boolean {
  return getSupportedThinkingLevelsForModel(provider, model).includes("xhigh");
}

type OfferedThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

/**
 * A pi-ai thinking level in the level set offered here. pi-ai 1.7 has "max" above
 * "xhigh", and its catalog names the top effort of many models "max". This set has
 * one top level, so "max" is offered as "xhigh"; the loop clamps a request for it
 * back to the level the model names.
 */
function toOfferedThinkingLevel(level: string): OfferedThinkingLevel | undefined {
  switch (level) {
    case "xhigh":
    case "max":
      return "xhigh";
    case "off":
    case "minimal":
    case "low":
    case "medium":
    case "high":
      return level;
    default:
      return undefined;
  }
}

export function getSupportedThinkingLevelsForModel(
  provider?: string | null,
  model?: string | null,
): OfferedThinkingLevel[] {
  const modelKey = normalizeOptionalLowercaseString(model);
  if (!modelKey) {
    return ["off", "minimal", "low", "medium", "high"];
  }
  const providerRaw = normalizeOptionalString(provider);
  const providerKey = providerRaw ? normalizeProviderId(providerRaw) : "";

  if (providerKey) {
    const pluginDecision = resolveProviderXHighThinking({
      provider: providerKey,
      context: {
        provider: providerKey,
        modelId: modelKey,
      },
    });
    if (typeof pluginDecision === "boolean") {
      const base: Array<"off" | "minimal" | "low" | "medium" | "high" | "xhigh"> = [
        "off",
        "minimal",
        "low",
        "medium",
        "high",
      ];
      return pluginDecision ? [...base, "xhigh"] : base;
    }
  }

  try {
    const piModel = getModel(providerKey as never, modelKey as never);
    if (piModel) {
      return [
        ...new Set(
          getSupportedThinkingLevels(piModel)
            .map(toOfferedThinkingLevel)
            .filter((level): level is OfferedThinkingLevel => level !== undefined),
        ),
      ];
    }
  } catch {
    // Model not in pi-ai registry — use default
  }

  return ["off", "minimal", "low", "medium", "high"];
}

export function listThinkingLevels(provider?: string | null, model?: string | null): ThinkLevel[] {
  const levels = listThinkingLevelsFallback(provider, model);
  if (supportsXHighThinking(provider, model)) {
    levels.splice(levels.length - 1, 0, "xhigh");
  }
  return levels;
}

export function listThinkingLevelLabels(provider?: string | null, model?: string | null): string[] {
  if (isBinaryThinkingProvider(provider, model)) {
    return ["off", "on"];
  }
  return listThinkingLevelLabelsFallback(provider, model);
}

export function formatThinkingLevels(
  provider?: string | null,
  model?: string | null,
  separator = ", ",
): string {
  return supportsXHighThinking(provider, model)
    ? listThinkingLevelLabels(provider, model).join(separator)
    : formatThinkingLevelsFallback(provider, model, separator);
}

export function resolveThinkingDefaultForModel(params: {
  provider: string;
  model: string;
  catalog?: ThinkingCatalogEntry[];
}): ThinkLevel {
  const normalizedProvider = normalizeProviderId(params.provider);
  const candidate = params.catalog?.find(
    (entry) => entry.provider === params.provider && entry.id === params.model,
  );
  const pluginDecision = resolveProviderDefaultThinkingLevel({
    provider: normalizedProvider,
    context: {
      provider: normalizedProvider,
      modelId: params.model,
      reasoning: candidate?.reasoning,
    },
  });
  if (pluginDecision) {
    return pluginDecision;
  }
  return resolveThinkingDefaultForModelFallback(params);
}
