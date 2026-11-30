import type { ExtensionFactory } from "../../agent-engine/extensions.js";
import type { KaijiBotConfig } from "../../config/config.js";
import type { ProviderRuntimeModel } from "../../plugins/types.js";
import { resolveContextWindowInfo } from "../context-window-guard.js";
import { DEFAULT_CONTEXT_TOKENS } from "../defaults.js";
import { setCompactionSafeguardRuntime } from "../pi-hooks/compaction-safeguard-runtime.js";
import compactionSafeguardExtension from "../pi-hooks/compaction-safeguard.js";
import { ensurePiCompactionReserveTokens } from "../pi-settings.js";

/** The session an extension runs on. Its runtime state is keyed by identity, never read through its shape. */
type SessionForExtensions = object;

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
 * The extension is written against the engine's `ExtensionAPI`; the in-house
 * loop runs it as its compaction hook (`run/native-compaction-hook.ts`).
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

export { ensurePiCompactionReserveTokens };
