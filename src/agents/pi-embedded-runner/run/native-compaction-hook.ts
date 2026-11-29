/**
 * The compaction safeguard on the in-house loop.
 *
 * The safeguard is an extension written against the engine's `ExtensionAPI`
 * and `ExtensionContext` (`src/agent-engine/extensions.ts`;
 * `src/agents/pi-hooks/compaction-safeguard.ts`), and it reads KaijiBot's
 * runtime state with the session store as its key. The in-house engine has no
 * extension runner; it hands an automatic compaction to a hook (`beforeCompact`
 * on `EngineSession`). This module runs the extension's `session_before_compact`
 * handler for that hook the way pi's extension runner does (pi-coding-agent
 * 0.79.4 `dist/core/extensions/runner.js`, `emit`): handlers run one after
 * another, a cancel ends the compaction at once, the last compaction returned
 * wins, and a handler that throws is logged and skipped.
 */

import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionFactory,
  ExtensionHandler,
} from "../../../agent-engine/extensions.js";
import type {
  BeforeCompactEvent,
  BeforeCompactHook,
  BeforeCompactResult,
} from "../../../agent-engine/session-compaction.js";
import type { SessionStore } from "../../../agent-engine/types.js";
import type { KaijiBotConfig } from "../../../config/config.js";
import { formatErrorMessage } from "../../../infra/errors.js";
import type { ProviderRuntimeModel } from "../../../plugins/types.js";
import { buildCompactionSafeguard } from "../extensions.js";
import { log } from "../logger.js";
import type { NativeSessionRegistry } from "./native-session.js";

type BeforeCompactHandler = ExtensionHandler<BeforeCompactEvent, BeforeCompactResult>;

/**
 * The part of the context the safeguard reads, with the runner's own types: the
 * store its runtime state is keyed by, the registry it resolves credentials
 * with, and the model it summarizes with. It satisfies the engine's
 * `ExtensionContext`, which asks for less.
 */
export interface SafeguardContext {
  sessionManager: SessionStore;
  modelRegistry: NativeSessionRegistry;
  model: ProviderRuntimeModel | undefined;
}

/**
 * Runs an extension's `session_before_compact` handlers with pi's emit
 * semantics. The extension is instantiated once; its other registrations are
 * ignored.
 */
export function runBeforeCompactHandlers(
  factory: ExtensionFactory,
  context: SafeguardContext,
): BeforeCompactHook {
  const handlers: BeforeCompactHandler[] = [];
  // The engine's whole `ExtensionAPI`, with room for one event: a registration
  // for any other event is ignored.
  const api: ExtensionAPI = {
    on: (type: string, handler: unknown) => {
      if (type === "session_before_compact") {
        handlers.push(handler as BeforeCompactHandler);
      }
    },
  };
  factory(api);
  const ctx: ExtensionContext = context;
  return async (event) => {
    let result: BeforeCompactResult | undefined;
    for (const handler of handlers) {
      try {
        const handlerResult = await handler(event, ctx);
        if (handlerResult) {
          result = handlerResult;
          if (handlerResult.cancel) {
            return handlerResult;
          }
        }
      } catch (error) {
        log.warn(`Error in session_before_compact handler: ${formatErrorMessage(error)}`);
      }
    }
    return result;
  };
}

/**
 * The compaction safeguard as the in-house loop's compaction hook. Undefined
 * while `compaction.mode` is `default` and no compaction provider is
 * configured: the engine then summarizes with pi's own prompts.
 */
export function createNativeCompactionHook(params: {
  cfg: KaijiBotConfig | undefined;
  sessionManager: SessionStore;
  provider: string;
  modelId: string;
  model: ProviderRuntimeModel | undefined;
  modelRegistry: NativeSessionRegistry;
}): BeforeCompactHook | undefined {
  const factory = buildCompactionSafeguard({
    cfg: params.cfg,
    sessionManager: params.sessionManager,
    provider: params.provider,
    modelId: params.modelId,
    model: params.model,
  });
  if (!factory) {
    return undefined;
  }
  return runBeforeCompactHandlers(factory, {
    sessionManager: params.sessionManager,
    modelRegistry: params.modelRegistry,
    // pi's session hands its extension context the session's model; the
    // runner's model is that same one.
    model: params.model,
  });
}
