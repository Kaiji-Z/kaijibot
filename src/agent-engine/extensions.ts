/**
 * The extension seam: the events KaijiBot's bundled hooks register on, and the
 * session context they read.
 *
 * The hooks in `src/agents/pi-hooks/` were written against pi-coding-agent's
 * `ExtensionAPI`, which offers about forty events, and its `ExtensionContext`,
 * which describes a whole pi session (UI, mode, shutdown, ...). The hooks use
 * two events and three context members. This module is that slice, under the
 * same names: a hook imports it from the engine, pi's session still loads the
 * hook because pi's API satisfies this one (`type-compat.ts`), and the
 * in-house loop, which has no extension runner, provides exactly this much
 * (`src/agents/pi-embedded-runner/run/native-compaction-hook.ts`).
 *
 * Ported from pi-coding-agent 0.79.4 `dist/core/extensions/types.d.ts`, MIT
 * License, Copyright Mario Zechner, https://github.com/earendil-works/pi.
 */

import type { Api, Model } from "@earendil-works/pi-ai";
import type { Static, TSchema } from "typebox";
import type { BeforeCompactEvent, BeforeCompactResult } from "./session-compaction.js";
import type {
  AgentMessage,
  AgentToolResult,
  AgentToolUpdateCallback,
  ToolExecutionMode,
} from "./types.js";

/**
 * The part of a session a hook may read. pi's `ExtensionContext` has more;
 * hooks name only these three, so this is what the in-house loop has to
 * provide.
 */
export interface ExtensionContext {
  /** The session store. Hooks key their per-session state by this object. */
  sessionManager: object;
  /**
   * Where a hook resolves request credentials. The compaction safeguard reads
   * `getApiKeyAndHeaders` off it and cancels when the registry has none.
   */
  modelRegistry: object;
  /** The session's model, when it has one. */
  model: Model<Api> | undefined;
}

/** A handler for one event. It may return a decision for the session. */
export type ExtensionHandler<E, R = undefined> = (
  event: E,
  ctx: ExtensionContext,
) => Promise<R | void> | R | void;

/**
 * The messages a session is about to work with, before they reach a hook.
 * A `context` handler may replace them.
 */
export interface ContextEvent {
  type: "context";
  messages: AgentMessage[];
}

/** A `context` handler's decision: other messages, or none. */
export interface ContextEventResult {
  messages?: AgentMessage[];
}

/**
 * What an extension registers handlers on. pi's `ExtensionAPI` has an `on`
 * for every event it emits; an API with these two satisfies the type.
 */
export interface ExtensionAPI {
  /**
   * Before an automatic compaction summarizes. The handler may cancel the
   * compaction or supply its result.
   */
  on(
    event: "session_before_compact",
    handler: ExtensionHandler<BeforeCompactEvent, BeforeCompactResult>,
  ): void;
  /** Before a provider request. The handler may replace the messages. */
  on(event: "context", handler: ExtensionHandler<ContextEvent, ContextEventResult>): void;
}

/** A module that registers handlers: what pi's resource loader and the in-house loop both take. */
export type ExtensionFactory = (api: ExtensionAPI) => void | Promise<void>;

/**
 * A tool the runner hands a session, adapted from an SDK tool
 * (`src/agents/pi-tool-definition-adapter.ts`). pi's `ToolDefinition` adds
 * terminal rendering members (`renderShell`, `renderCall`, `renderResult`),
 * which nothing outside a terminal uses; pi's session accepts this type.
 *
 * Ported from pi-coding-agent 0.79.4 `dist/core/extensions/types.d.ts`.
 */
export interface ToolDefinition<TParameters extends TSchema = TSchema, TDetails = unknown> {
  /** Tool name (used in LLM tool calls) */
  name: string;
  /** Human-readable label for UI */
  label: string;
  /** Description for LLM */
  description: string;
  /** Optional one-line snippet for the Available tools section in the default system prompt. */
  promptSnippet?: string;
  /** Optional guideline bullets appended to the default system prompt Guidelines section when this tool is active. */
  promptGuidelines?: string[];
  /** Parameter schema (TypeBox) */
  parameters: TParameters;
  /** Optional compatibility shim to prepare raw tool call arguments before schema validation. */
  prepareArguments?: (args: unknown) => Static<TParameters>;
  /** Per-tool execution mode override. */
  executionMode?: ToolExecutionMode;
  /** Execute the tool. The last argument is the session's context. */
  execute: (
    toolCallId: string,
    params: Static<TParameters>,
    signal: AbortSignal | undefined,
    onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
    ctx: ExtensionContext,
  ) => Promise<AgentToolResult<TDetails>>;
}
