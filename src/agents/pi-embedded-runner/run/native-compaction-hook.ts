/**
 * The compaction safeguard on the in-house loop.
 *
 * The safeguard is an extension written against pi's `ExtensionAPI` and
 * `ExtensionContext` (`src/agents/pi-hooks/compaction-safeguard.ts`), and it
 * reads KaijiBot's runtime state with the session store as its key. The
 * in-house engine has no extension runner; it hands an automatic compaction to
 * a hook (`beforeCompact` on `EngineSession`). This module runs the
 * extension's `session_before_compact` handler for that hook the way pi's
 * extension runner does (pi-coding-agent 0.79.4
 * `dist/core/extensions/runner.js`, `emit`): handlers run one after another, a
 * cancel ends the compaction at once, the last compaction returned wins, and a
 * handler that throws is logged and skipped.
 */

import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionFactory,
  SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";
import type {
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

type BeforeCompactHandler = (
  event: SessionBeforeCompactEvent,
  ctx: ExtensionContext,
) => ReturnType<BeforeCompactHook>;

/**
 * The part of pi's `ExtensionContext` the safeguard reads: the store its
 * runtime state is keyed by, the registry it resolves credentials with, and
 * the model it summarizes with. The rest of the context describes a pi session
 * (UI, mode, shutdown) and has no counterpart on the in-house loop.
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
  // A stand-in for pi's `ExtensionAPI` that keeps only the compaction handler;
  // `on` is a set of overloads there, which is why the cast goes through
  // `unknown`.
  const api = {
    on: (type: string, handler: unknown): void => {
      if (type === "session_before_compact") {
        handlers.push(handler as BeforeCompactHandler);
      }
    },
  } as unknown as ExtensionAPI;
  factory(api);
  const ctx = context as unknown as ExtensionContext;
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
