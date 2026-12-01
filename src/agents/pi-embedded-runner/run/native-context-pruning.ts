/**
 * Context pruning on the in-house loop.
 *
 * The pruner is an extension written against the engine's `ExtensionAPI` and
 * `ExtensionContext` (`src/agent-engine/extensions.ts`;
 * `src/agents/pi-hooks/context-pruning/`), and it reads KaijiBot's runtime
 * state with the session store as its key. pi's session gave its agent a
 * `transformContext` that ran the extensions' `context` handlers
 * (pi-coding-agent 0.79.4 `dist/core/sdk.js`, `createAgentSession`;
 * `dist/core/extensions/runner.js`, `emitContext`): the messages are copied
 * before the first handler sees them, the handlers run one after another, what
 * one returns is what the next one is given, and a handler that throws is
 * logged and skipped. The in-house engine has no extension runner; this module
 * runs the pruner's `context` handler for the session's `transformContext` the
 * same way.
 */

import type {
  ContextEvent,
  ContextEventResult,
  ExtensionAPI,
  ExtensionContext,
  ExtensionFactory,
  ExtensionHandler,
} from "../../../agent-engine/extensions.js";
import type { AgentLoopConfig, AgentMessage, SessionStore } from "../../../agent-engine/types.js";
import type { KaijiBotConfig } from "../../../config/config.js";
import { formatErrorMessage } from "../../../infra/errors.js";
import type { ProviderRuntimeModel } from "../../../plugins/types.js";
import { buildContextPruning } from "../extensions.js";
import { log } from "../logger.js";
import type { NativeSessionRegistry } from "./native-session.js";

type ContextHandler = ExtensionHandler<ContextEvent, ContextEventResult>;

/**
 * The part of the context the pruner is given, with the runner's own types: the
 * store its runtime state is keyed by, the registry the engine's context asks
 * for, and the model it sizes the context window by. It satisfies the engine's
 * `ExtensionContext`, which asks for less.
 */
export interface ContextPruningContext {
  sessionManager: SessionStore;
  modelRegistry: NativeSessionRegistry;
  model: ProviderRuntimeModel | undefined;
}

/**
 * Runs an extension's `context` handlers with pi's `emitContext` semantics. The
 * extension is instantiated once; its other registrations are ignored.
 */
export function runContextHandlers(
  factory: ExtensionFactory,
  context: ContextPruningContext,
): NonNullable<AgentLoopConfig["transformContext"]> {
  const handlers: ContextHandler[] = [];
  // The engine's whole `ExtensionAPI`, with room for one event: a registration
  // for any other event is ignored.
  const api: ExtensionAPI = {
    on: (type: string, handler: unknown) => {
      if (type === "context") {
        handlers.push(handler as ContextHandler);
      }
    },
  };
  factory(api);
  const ctx: ExtensionContext = context;
  return async (messages) => {
    let currentMessages: AgentMessage[] = structuredClone(messages);
    for (const handler of handlers) {
      try {
        const result = await handler({ type: "context", messages: currentMessages }, ctx);
        if (result?.messages) {
          currentMessages = result.messages;
        }
      } catch (error) {
        log.warn(`Error in context handler: ${formatErrorMessage(error)}`);
      }
    }
    return currentMessages;
  };
}

/**
 * Cache-TTL context pruning as the in-house loop's `transformContext`.
 * Undefined while `contextPruning.mode` is not `cache-ttl` or the provider has
 * no prompt cache to protect: the model then sees the session as it is stored.
 */
export function createNativeContextPruning(params: {
  cfg: KaijiBotConfig | undefined;
  sessionManager: SessionStore;
  provider: string;
  modelId: string;
  model: ProviderRuntimeModel | undefined;
  modelRegistry: NativeSessionRegistry;
}): AgentLoopConfig["transformContext"] | undefined {
  const factory = buildContextPruning({
    cfg: params.cfg,
    sessionManager: params.sessionManager,
    provider: params.provider,
    modelId: params.modelId,
    model: params.model,
  });
  if (!factory) {
    return undefined;
  }
  return runContextHandlers(factory, {
    sessionManager: params.sessionManager,
    modelRegistry: params.modelRegistry,
    // pi's session hands its extension context the session's model; the
    // runner's model is that same one.
    model: params.model,
  });
}
