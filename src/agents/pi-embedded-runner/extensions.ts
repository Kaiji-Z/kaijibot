import type { ExtensionFactory } from "../../agent-engine/extensions.js";
import type { KaijiBotConfig } from "../../config/config.js";
import type { ProviderRuntimeModel } from "../../plugins/types.js";
import { resolveContextWindowInfo } from "../context-window-guard.js";
import { DEFAULT_CONTEXT_TOKENS } from "../defaults.js";
import { setCompactionSafeguardRuntime } from "../pi-hooks/compaction-safeguard-runtime.js";
import compactionSafeguardExtension from "../pi-hooks/compaction-safeguard.js";
import contextPruningExtension from "../pi-hooks/context-pruning.js";
import { setContextPruningRuntime } from "../pi-hooks/context-pruning/runtime.js";
import { computeEffectiveSettings } from "../pi-hooks/context-pruning/settings.js";
import { makeToolPrunablePredicate } from "../pi-hooks/context-pruning/tools.js";
import { ensurePiCompactionReserveTokens } from "../pi-settings.js";
import { resolveTranscriptPolicy } from "../transcript-policy.js";
import { isCacheTtlEligibleProvider, readLastCacheTtlTimestamp } from "./cache-ttl.js";

/** The session an extension runs on. Its runtime state is keyed by identity, never read through its shape. */
type SessionForExtensions = object;

function resolveContextWindowTokens(params: {
  cfg: KaijiBotConfig | undefined;
  provider: string;
  modelId: string;
  model: ProviderRuntimeModel | undefined;
}): number {
  return resolveContextWindowInfo({
    cfg: params.cfg,
    provider: params.provider,
    modelId: params.modelId,
    modelContextTokens: params.model?.contextTokens,
    modelContextWindow: params.model?.contextWindow,
    defaultTokens: DEFAULT_CONTEXT_TOKENS,
  }).tokens;
}

function buildContextPruningFactory(params: {
  cfg: KaijiBotConfig | undefined;
  sessionManager: SessionForExtensions;
  provider: string;
  modelId: string;
  model: ProviderRuntimeModel | undefined;
}): ExtensionFactory | undefined {
  const raw = params.cfg?.agents?.defaults?.contextPruning;
  if (raw?.mode !== "cache-ttl") {
    return undefined;
  }
  if (!isCacheTtlEligibleProvider(params.provider, params.modelId, params.model?.api)) {
    return undefined;
  }

  const settings = computeEffectiveSettings(raw);
  if (!settings) {
    return undefined;
  }
  const transcriptPolicy = resolveTranscriptPolicy({
    modelApi: params.model?.api,
    provider: params.provider,
    modelId: params.modelId,
  });

  setContextPruningRuntime(params.sessionManager, {
    settings,
    contextWindowTokens: resolveContextWindowTokens(params),
    isToolPrunable: makeToolPrunablePredicate(settings.tools),
    dropThinkingBlocks: transcriptPolicy.dropThinkingBlocks,
    lastCacheTouchAt: readLastCacheTtlTimestamp(params.sessionManager, {
      provider: params.provider,
      modelId: params.modelId,
    }),
  });

  return contextPruningExtension;
}

function resolveCompactionMode(cfg?: KaijiBotConfig): "default" | "safeguard" {
  const compaction = cfg?.agents?.defaults?.compaction;
  // A registered compaction provider requires the safeguard extension path
  if (compaction?.provider) {
    return "safeguard";
  }
  return compaction?.mode === "safeguard" ? "safeguard" : "default";
}

/**
 * The compaction safeguard for one session: the runtime state its handler
 * reads, keyed by the session store, and the extension itself. Undefined unless
 * `compaction.mode` is `safeguard` or a compaction provider is configured.
 *
 * The extension is written against the engine's `ExtensionAPI`. pi's session
 * gets it through the resource loader (`buildEmbeddedExtensionFactories`; pi's
 * API satisfies the engine's, `agent-engine/type-compat.ts`), and the
 * in-house loop runs it as its compaction hook (`run/native-compaction-hook.ts`).
 * Both read the same state.
 */
export function buildCompactionSafeguard(params: {
  cfg: KaijiBotConfig | undefined;
  sessionManager: SessionForExtensions;
  provider: string;
  modelId: string;
  model: ProviderRuntimeModel | undefined;
}): ExtensionFactory | undefined {
  if (resolveCompactionMode(params.cfg) !== "safeguard") {
    return undefined;
  }
  const compactionCfg = params.cfg?.agents?.defaults?.compaction;
  const qualityGuardCfg = compactionCfg?.qualityGuard;
  const contextWindowInfo = resolveContextWindowInfo({
    cfg: params.cfg,
    provider: params.provider,
    modelId: params.modelId,
    modelContextTokens: params.model?.contextTokens,
    modelContextWindow: params.model?.contextWindow,
    defaultTokens: DEFAULT_CONTEXT_TOKENS,
  });
  setCompactionSafeguardRuntime(params.sessionManager, {
    maxHistoryShare: compactionCfg?.maxHistoryShare,
    contextWindowTokens: contextWindowInfo.tokens,
    identifierPolicy: compactionCfg?.identifierPolicy,
    identifierInstructions: compactionCfg?.identifierInstructions,
    customInstructions: compactionCfg?.customInstructions,
    qualityGuardEnabled: qualityGuardCfg?.enabled ?? false,
    qualityGuardMaxRetries: qualityGuardCfg?.maxRetries,
    model: params.model,
    recentTurnsPreserve: compactionCfg?.recentTurnsPreserve,
    provider: compactionCfg?.provider,
  });
  return compactionSafeguardExtension;
}

export function buildEmbeddedExtensionFactories(params: {
  cfg: KaijiBotConfig | undefined;
  sessionManager: SessionForExtensions;
  provider: string;
  modelId: string;
  model: ProviderRuntimeModel | undefined;
}): ExtensionFactory[] {
  const factories: ExtensionFactory[] = [];
  const safeguard = buildCompactionSafeguard(params);
  if (safeguard) {
    factories.push(safeguard);
  }
  const pruningFactory = buildContextPruningFactory(params);
  if (pruningFactory) {
    factories.push(pruningFactory);
  }
  return factories;
}

export { ensurePiCompactionReserveTokens };
