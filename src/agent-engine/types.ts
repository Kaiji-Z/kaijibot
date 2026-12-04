/**
 * Types of KaijiBot's agent loop.
 *
 * Three kinds of types live here:
 *
 * 1. The loop's own vocabulary (tools, state, events, stream function). Every
 *    one is structurally identical to its counterpart in pi-agent-core, which
 *    the loop was ported from, so the runner uses these names unchanged.
 * 2. The seams the runner drives a loop through (`LoopAgent`, `LoopSession`,
 *    `SessionStore`). They name only what the runner uses; the engine's
 *    `EngineAgent` and `EngineSession` satisfy them.
 * 3. The transcript message, `AgentMessage`: an LLM message or one of the
 *    session-level messages below — the same union pi-agent-core had.
 *
 * Message types come from `@earendil-works/pi-ai/compat`, which stays: it is the
 * transport layer, not the loop. Nothing in this file comes from the
 * loop-layer packages pi-agent-core and pi-coding-agent.
 */

import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  ImageContent,
  Message,
  Model,
  SimpleStreamOptions,
  TextContent,
  Tool,
  ToolResultMessage,
  Transport,
  UserMessage,
  streamSimple,
} from "@earendil-works/pi-ai/compat";
import type { Static, TSchema } from "typebox";
import type {
  BashExecutionMessage,
  BranchSummaryMessage,
  CompactionSummaryMessage,
  CustomMessage,
} from "./session-messages.js";

// ── Messages ─────────────────────────────────────────────────────────────────

/**
 * Session-level messages that are not LLM messages: bash executions, notes an
 * extension injects, and compaction and branch summaries. pi-agent-core names
 * the same table `CustomAgentMessages` and pi-coding-agent fills it with these
 * four; the engine declares the same ones, so the transcript type below is the
 * union pi's loop had.
 */
export interface CustomAgentMessages {
  bashExecution: BashExecutionMessage;
  custom: CustomMessage;
  branchSummary: BranchSummaryMessage;
  compactionSummary: CompactionSummaryMessage;
}

/** A transcript message: an LLM message or one of the session-level ones above. */
export type AgentMessage = Message | CustomAgentMessages[keyof CustomAgentMessages];

// ── Loop vocabulary ─────────────────────────────────────────────────────────

/**
 * Stream function used by the agent loop.
 *
 * Contract:
 * - Must not throw or return a rejected promise for request/model/runtime failures.
 * - Must return an AssistantMessageEventStream.
 * - Failures must be encoded in the returned stream via protocol events and a
 *   final AssistantMessage with stopReason "error" or "aborted" and errorMessage.
 */
export type StreamFn = (
  ...args: Parameters<typeof streamSimple>
) => ReturnType<typeof streamSimple> | Promise<ReturnType<typeof streamSimple>>;

/** A model response in progress: assistant events as they arrive, then the final message. */
export interface ModelStream {
  [Symbol.asyncIterator](): AsyncIterator<AssistantMessageEvent>;
  result(): Promise<AssistantMessage>;
}

/**
 * What the loop needs from whatever answers its model requests. pi's `StreamFn`
 * satisfies it (a class is assignable to the interface), and so does any
 * `ModelTransport`; the loop is written against this, not against pi's class.
 */
export type StreamSource = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => ModelStream | Promise<ModelStream>;

/**
 * Configuration for how tool calls from a single assistant message are executed.
 *
 * - "sequential": each tool call is prepared, executed, and finalized before the next one starts.
 * - "parallel": tool calls are prepared sequentially, then allowed tools execute concurrently.
 *   `tool_execution_end` is emitted in tool completion order after each tool is finalized,
 *   while tool-result message artifacts are emitted later in assistant source order.
 */
export type ToolExecutionMode = "sequential" | "parallel";

/**
 * Controls how many queued user messages are injected when the agent loop reaches a queue drain point.
 *
 * - "all": drain and inject every queued message at that point.
 * - "one-at-a-time": drain and inject only the oldest queued message, leaving the rest queued for later drain points.
 */
export type QueueMode = "all" | "one-at-a-time";

/** A single tool call content block emitted by an assistant message. */
export type AgentToolCall = Extract<AssistantMessage["content"][number], { type: "toolCall" }>;

/** Thinking/reasoning level for models that support it. */
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

/**
 * Result returned from `beforeToolCall`.
 *
 * Returning `{ block: true }` prevents the tool from executing. The loop emits an error tool result instead.
 * `reason` becomes the text shown in that error result. If omitted, a default blocked message is used.
 */
export interface BeforeToolCallResult {
  block?: boolean;
  reason?: string;
}

/**
 * Partial override returned from `afterToolCall`.
 *
 * Merge semantics are field-by-field; omitted fields keep the original executed
 * tool result values. There is no deep merge for `content` or `details`.
 */
export interface AfterToolCallResult {
  content?: (TextContent | ImageContent)[];
  details?: unknown;
  isError?: boolean;
  /**
   * Hint that the agent should stop after the current tool batch.
   * Early termination only happens when every finalized tool result in the batch sets this to true.
   */
  terminate?: boolean;
}

/** Final or partial result produced by a tool. */
export interface AgentToolResult<T> {
  /** Text or image content returned to the model. */
  content: (TextContent | ImageContent)[];
  /** Arbitrary structured details for logs or UI rendering. */
  details: T;
  /**
   * Hint that the agent should stop after the current tool batch.
   * Early termination only happens when every finalized tool result in the batch sets this to true.
   */
  terminate?: boolean;
}

/**
 * Callback used by tools to stream partial execution updates.
 *
 * The callback is scoped to the current `execute()` invocation. Calls made after
 * the tool promise settles are ignored.
 */
export type AgentToolUpdateCallback<T = unknown> = (partialResult: AgentToolResult<T>) => void;

/** Tool definition used by the agent runtime. */
export interface AgentTool<
  TParameters extends TSchema = TSchema,
  TDetails = unknown,
> extends Tool<TParameters> {
  /** Human-readable label for UI display. */
  label: string;
  /**
   * Optional compatibility shim for raw tool-call arguments before schema validation.
   * Must return an object that matches `TParameters`.
   */
  prepareArguments?: (args: unknown) => Static<TParameters>;
  /** Execute the tool call. Throw on failure instead of encoding errors in `content`. */
  execute: (
    toolCallId: string,
    params: Static<TParameters>,
    signal?: AbortSignal,
    onUpdate?: AgentToolUpdateCallback<TDetails>,
  ) => Promise<AgentToolResult<TDetails>>;
  /**
   * Per-tool execution mode override: "sequential" runs one at a time with
   * other tool calls, "parallel" concurrently. If omitted, the default
   * execution mode applies.
   */
  executionMode?: ToolExecutionMode;
}

/** Context snapshot passed into the low-level agent loop. */
export interface AgentContext {
  /** System prompt included with the request. */
  systemPrompt: string;
  /** Transcript visible to the model. */
  messages: AgentMessage[];
  /** Tools available for this run. */
  tools?: AgentTool[];
}

/**
 * Public agent state.
 *
 * `tools` and `messages` use accessor properties so implementations can copy
 * assigned arrays before storing them.
 */
export interface AgentState {
  /** System prompt sent with each model request. */
  systemPrompt: string;
  /** Active model used for future turns. */
  model: Model<Api>;
  /** Requested reasoning level for future turns. */
  thinkingLevel: ThinkingLevel;
  /** Available tools. Assigning a new array copies the top-level array. */
  set tools(tools: AgentTool[]);
  get tools(): AgentTool[];
  /** Conversation transcript. Assigning a new array copies the top-level array. */
  set messages(messages: AgentMessage[]);
  get messages(): AgentMessage[];
  /**
   * True while the agent is processing a prompt or continuation.
   * This remains true until awaited `agent_end` listeners settle.
   */
  readonly isStreaming: boolean;
  /** Partial assistant message for the current streamed response, if any. */
  readonly streamingMessage?: AgentMessage;
  /** Tool call ids currently executing. */
  readonly pendingToolCalls: ReadonlySet<string>;
  /** Error message from the most recent failed or aborted assistant turn, if any. */
  readonly errorMessage?: string;
}

/** Context passed to `beforeToolCall`. */
export interface BeforeToolCallContext {
  /** The assistant message that requested the tool call. */
  assistantMessage: AssistantMessage;
  /** The raw tool call block from `assistantMessage.content`. */
  toolCall: AgentToolCall;
  /** Validated tool arguments for the target tool schema. */
  args: unknown;
  /** Current agent context at the time the tool call is prepared. */
  context: AgentContext;
}

/** Context passed to `afterToolCall`. */
export interface AfterToolCallContext {
  assistantMessage: AssistantMessage;
  toolCall: AgentToolCall;
  /** Validated tool arguments for the target tool schema. */
  args: unknown;
  /** The executed tool result before any `afterToolCall` overrides are applied. */
  result: AgentToolResult<unknown>;
  /** Whether the executed tool result is currently treated as an error. */
  isError: boolean;
  /** Current agent context at the time the tool call is finalized. */
  context: AgentContext;
}

/** Context passed to `shouldStopAfterTurn`. */
export interface ShouldStopAfterTurnContext {
  /** The assistant message that completed the turn. */
  message: AssistantMessage;
  /** Tool result messages passed to the preceding `turn_end` event. */
  toolResults: ToolResultMessage[];
  /** Current agent context after the turn's assistant message and tool results have been appended. */
  context: AgentContext;
  /**
   * Messages that this loop invocation will return if it exits at this point.
   * Prompt runs include the initial prompt messages; continuation runs do not
   * include pre-existing context messages.
   */
  newMessages: AgentMessage[];
}

/**
 * Replacement runtime state used by the agent loop before starting another
 * provider request. The loop appends to `context.messages` itself (its
 * `message_end` events reach the agent's state separately), so a caller hands it
 * its own array, never the agent's.
 */
export interface AgentLoopTurnUpdate {
  context?: AgentContext;
  model?: Model<Api>;
  thinkingLevel?: ThinkingLevel;
}

export interface PrepareNextTurnContext extends ShouldStopAfterTurnContext {}

/**
 * Wall-clock timings of one model call, recorded when `AgentLoopConfig.stageTiming`
 * is on.
 */
export interface StageTiming {
  /** From the end of the previous step (the run's start for the first call) to the request leaving. */
  prepMs: number;
  /** From the request leaving to the first streamed content; null when none arrived. */
  ttftMs: number | null;
  /** From the request leaving to the stream's final result. */
  durationMs: number;
}

/** Wall-clock duration of one tool call, recorded when `AgentLoopConfig.stageTiming` is on. */
export interface ToolStageTiming {
  /** From the call's preparation to its finalized result. */
  durationMs: number;
}

/** A tool-result message that may carry its stage timing. */
export type TimedToolResultMessage = ToolResultMessage & { timing?: ToolStageTiming };

/** An assistant message that carries its stage timing. */
export type TimedAssistantMessage = AssistantMessage & { timing: StageTiming };

export interface StepBudget {
  /** Step count at which a wrap-up reminder is injected before the next model call. */
  soft: number;
  /** Step count at which the loop stops and reports unfinished work. */
  hard: number;
}

export interface AgentLoopConfig extends SimpleStreamOptions {
  model: Model<Api>;
  /** Optional per-turn model-call budget (`agents.defaults.loop.stepBudget`). */
  stepBudget?: StepBudget;
  /** Lower reasoning effort to `low` on routine tool-followup steps (step >= 2). */
  routineStepsLowEffort?: boolean;
  /**
   * Converts AgentMessage[] to LLM-compatible Message[] before each LLM call.
   *
   * Each AgentMessage must be converted to a UserMessage, AssistantMessage, or
   * ToolResultMessage that the LLM can understand. AgentMessages that cannot be
   * converted (e.g. UI-only notifications, status messages) should be filtered out.
   *
   * Contract: must not throw or reject. Return a safe fallback value instead.
   */
  convertToLlm: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;
  /**
   * Optional transform applied to the context before `convertToLlm`, for work
   * at the AgentMessage level (pruning old messages, injecting context).
   *
   * Contract: must not throw or reject. Return the original messages or another
   * safe fallback value instead.
   */
  transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
  /**
   * Resolves an API key dynamically for each LLM call, for short-lived tokens
   * that may expire during long-running tool execution phases.
   *
   * Contract: must not throw or reject. Return undefined when no key is available.
   */
  getApiKey?: (provider: string) => Promise<string | undefined> | string | undefined;
  /**
   * Called after each turn fully completes and `turn_end` has been emitted.
   *
   * If it returns true, the loop emits `agent_end` and exits before polling
   * steering or follow-up queues, without starting another LLM call. The
   * current assistant response and any tool executions finish normally.
   *
   * Contract: must not throw or reject.
   */
  shouldStopAfterTurn?: (context: ShouldStopAfterTurnContext) => boolean | Promise<boolean>;
  /**
   * Called after `turn_end` and before the loop decides whether another provider request starts.
   * Return replacement context/model/thinking state to affect the next turn in
   * this run; return undefined to keep the current context/config.
   */
  prepareNextTurn?: (
    context: PrepareNextTurnContext,
  ) => AgentLoopTurnUpdate | undefined | Promise<AgentLoopTurnUpdate | undefined>;
  /**
   * Returns steering messages to inject into the conversation mid-run.
   *
   * Called after the current assistant turn finishes executing its tool calls,
   * unless `shouldStopAfterTurn` exits first. If messages are returned, they
   * are added to the context before the next LLM call; tool calls from the
   * current assistant message are not skipped.
   *
   * Contract: must not throw or reject. Return [] when no steering messages are available.
   */
  getSteeringMessages?: () => Promise<AgentMessage[]>;
  /**
   * Returns follow-up messages to process after the agent would otherwise stop.
   *
   * Called when the agent has no more tool calls and no steering messages. If
   * messages are returned, they're added to the context and the agent
   * continues with another turn.
   *
   * Contract: must not throw or reject. Return [] when no follow-up messages are available.
   */
  getFollowUpMessages?: () => Promise<AgentMessage[]>;
  /** Tool execution mode. Default: "parallel". */
  toolExecution?: ToolExecutionMode;
  /**
   * Record wall-clock timings on the messages the loop emits: `timing` on each
   * final assistant message (`prepMs`, `ttftMs`, `durationMs`) and on each tool
   * result (`durationMs`). Off by default; nothing of it is sent to the
   * provider.
   */
  stageTiming?: boolean;
  /**
   * Called before a tool is executed, after arguments have been validated.
   * Return `{ block: true }` to prevent execution; the loop emits an error tool
   * result instead. The hook receives the agent abort signal and is
   * responsible for honoring it.
   */
  beforeToolCall?: (
    context: BeforeToolCallContext,
    signal?: AbortSignal,
  ) => Promise<BeforeToolCallResult | undefined>;
  /**
   * Called after a tool finishes executing, before `tool_execution_end` and
   * tool-result message events are emitted. Return an `AfterToolCallResult` to
   * override parts of the executed tool result; omitted fields keep their
   * original values. The hook receives the agent abort signal and is
   * responsible for honoring it.
   */
  afterToolCall?: (
    context: AfterToolCallContext,
    signal?: AbortSignal,
  ) => Promise<AfterToolCallResult | undefined>;
}

/**
 * Events emitted by the Agent for UI updates.
 *
 * `agent_end` is the last event emitted for a run, but awaited `Agent.subscribe()`
 * listeners for that event are still part of run settlement. The agent becomes
 * idle only after those listeners finish.
 */
export type AgentEvent =
  | { type: "agent_start" }
  | { type: "agent_end"; messages: AgentMessage[] }
  | { type: "turn_start" }
  | { type: "turn_end"; message: AgentMessage; toolResults: ToolResultMessage[] }
  | { type: "message_start"; message: AgentMessage }
  | {
      type: "message_update";
      message: AgentMessage;
      assistantMessageEvent: AssistantMessageEvent;
    }
  | { type: "message_end"; message: AgentMessage }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: unknown }
  | {
      type: "tool_execution_update";
      toolCallId: string;
      toolName: string;
      args: unknown;
      partialResult: unknown;
    }
  | {
      type: "tool_execution_end";
      toolCallId: string;
      toolName: string;
      result: unknown;
      isError: boolean;
    };

export type AgentEventListener = (event: AgentEvent, signal: AbortSignal) => Promise<void> | void;

export type { AssistantMessage, Message, ToolResultMessage, UserMessage };

// ── Session store vocabulary ────────────────────────────────────────────────

export interface SessionHeader {
  type: "session";
  version?: number;
  id: string;
  timestamp: string;
  cwd: string;
  parentSession?: string;
}

export interface NewSessionOptions {
  id?: string;
  parentSession?: string;
}

export interface SessionEntryBase {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
}

export interface SessionMessageEntry extends SessionEntryBase {
  type: "message";
  message: AgentMessage;
}

export interface ThinkingLevelChangeEntry extends SessionEntryBase {
  type: "thinking_level_change";
  thinkingLevel: string;
}

export interface ModelChangeEntry extends SessionEntryBase {
  type: "model_change";
  provider: string;
  modelId: string;
}

export interface CompactionEntry<T = unknown> extends SessionEntryBase {
  type: "compaction";
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  /** Engine-specific data (e.g. version markers for structured compaction). */
  details?: T;
  /** True if generated by a plugin, undefined/false if the engine generated it. */
  fromHook?: boolean;
}

export interface BranchSummaryEntry<T = unknown> extends SessionEntryBase {
  type: "branch_summary";
  fromId: string;
  summary: string;
  /** Engine-specific data (not sent to LLM). */
  details?: T;
  fromHook?: boolean;
}

/**
 * Custom entry for storing engine-specific data in the session. Does NOT
 * participate in LLM context; for injecting content into context use
 * `CustomMessageEntry`.
 */
export interface CustomEntry<T = unknown> extends SessionEntryBase {
  type: "custom";
  customType: string;
  data?: T;
}

/** Label entry for user-defined bookmarks/markers on entries. */
export interface LabelEntry extends SessionEntryBase {
  type: "label";
  targetId: string;
  label: string | undefined;
}

/** Session metadata entry (e.g., user-defined display name). */
export interface SessionInfoEntry extends SessionEntryBase {
  type: "session_info";
  name?: string;
}

/**
 * Custom message entry for injecting messages into LLM context. The content is
 * converted to a user message in `buildSessionContext()`.
 */
export interface CustomMessageEntry<T = unknown> extends SessionEntryBase {
  type: "custom_message";
  customType: string;
  content: string | (TextContent | ImageContent)[];
  details?: T;
  display: boolean;
}

export type SessionEntry =
  | SessionMessageEntry
  | ThinkingLevelChangeEntry
  | ModelChangeEntry
  | CompactionEntry
  | BranchSummaryEntry
  | CustomEntry
  | CustomMessageEntry
  | LabelEntry
  | SessionInfoEntry;

/** Raw file entry (includes the header). */
export type FileEntry = SessionHeader | SessionEntry;

/** Tree node for `getTree()` — a defensive copy of the session structure. */
export interface SessionTreeNode {
  entry: SessionEntry;
  children: SessionTreeNode[];
  label?: string;
  labelTimestamp?: string;
}

export interface SessionContext {
  messages: AgentMessage[];
  thinkingLevel: string;
  model: { provider: string; modelId: string } | null;
}

/** A message a session store accepts: an LLM message or a custom message. */
export type StorableMessage = Message | Extract<AgentMessage, { role: "custom" }>;

// ── Seams ───────────────────────────────────────────────────────────────────

/**
 * The slice of a loop agent the runner drives directly: it rewraps the stream
 * function, rewrites the transcript and installs context guards. pi's `Agent`
 * and the in-house `EngineAgent` both satisfy it.
 */
export interface LoopAgent {
  readonly state: AgentState;
  streamFn: StreamFn;
  /** Preferred transport forwarded to the stream function. */
  readonly transport: Transport;
  transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
  convertToLlm: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;
  beforeToolCall?: AgentLoopConfig["beforeToolCall"];
  afterToolCall?: AgentLoopConfig["afterToolCall"];
  /** Queue a message to be injected after the current assistant turn finishes. */
  steer(message: AgentMessage): void;
  /** Abort the current run, if one is active. */
  abort(): void;
  /** Resolve when the current run and all awaited event listeners have finished. */
  waitForIdle(): Promise<void>;
  subscribe(listener: AgentEventListener): () => void;
}

/** Result of a compaction; the store adds id/parentId when saving it. */
export interface CompactionResult<T = unknown> {
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  /** Engine-specific data (e.g. version markers for structured compaction). */
  details?: T;
}

/**
 * Why a session compacted. The first three are pi's; `"checkpoint"` is
 * KaijiBot's own: the `checkpoint` tool asked for it between two steps of a
 * run (`agents.defaults.loop.checkpointTool`).
 */
export type CompactionReason = "manual" | "threshold" | "overflow" | "checkpoint";

/**
 * Events a loop session forwards to its subscribers: the agent events plus the
 * session-level ones (queue state, model settings, compaction and auto-retry
 * progress). An engine emits only the events it implements.
 */
export type LoopSessionEvent =
  | Exclude<AgentEvent, { type: "agent_end" }>
  | { type: "agent_end"; messages: AgentMessage[]; willRetry: boolean }
  | { type: "queue_update"; steering: readonly string[]; followUp: readonly string[] }
  | { type: "compaction_start"; reason: CompactionReason }
  | { type: "session_info_changed"; name: string | undefined }
  | { type: "thinking_level_changed"; level: ThinkingLevel }
  | {
      type: "compaction_end";
      reason: CompactionReason;
      result: CompactionResult | undefined;
      aborted: boolean;
      willRetry: boolean;
      errorMessage?: string;
    }
  | {
      type: "auto_retry_start";
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      errorMessage: string;
    }
  | { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string };

export type LoopSessionEventListener = (event: LoopSessionEvent) => void;

export interface LoopPromptOptions {
  /** Image attachments. */
  images?: ImageContent[];
  /** While streaming, how to queue the message: "steer" (interrupt) or "followUp" (wait). */
  streamingBehavior?: "steer" | "followUp";
}

/** The message part of a custom message; the session adds `role` and `timestamp`. */
export interface CustomMessageInput {
  customType: string;
  content: string | (TextContent | ImageContent)[];
  display: boolean;
  details?: unknown;
}

export interface SendCustomMessageOptions {
  /** If true and not streaming, triggers a new LLM turn. */
  triggerTurn?: boolean;
  /** Delivery mode: "steer", "followUp", or "nextTurn". */
  deliverAs?: "steer" | "followUp" | "nextTurn";
}

/**
 * The slice of a live agent session the runner uses. pi's `AgentSession` and
 * the in-house `EngineSession` both satisfy it.
 */
export interface LoopSession {
  readonly agent: LoopAgent;
  readonly sessionManager: SessionStore;
  readonly sessionId: string;
  /** Path of the session file once the store persists to one. */
  readonly sessionFile: string | undefined;
  /** All messages including custom types. */
  readonly messages: AgentMessage[];
  /** Whether the agent is currently streaming a response. */
  readonly isStreaming: boolean;
  /** Whether compaction is currently running. */
  readonly isCompacting: boolean;
  subscribe(listener: LoopSessionEventListener): () => void;
  /**
   * Send a prompt. While streaming the message is queued per `streamingBehavior`
   * (an error when it is omitted). Throws before any model request when the
   * session has no model or no credentials for it.
   */
  prompt(text: string, options?: LoopPromptOptions): Promise<void>;
  /** Queue a steering message while the agent is running. */
  steer(text: string): Promise<void>;
  /** Append a custom message to the session, queue it, or start a turn with it. */
  sendCustomMessage(message: CustomMessageInput, options?: SendCustomMessageOptions): Promise<void>;
  /** Abort the current operation and wait for the agent to become idle. */
  abort(): Promise<void>;
  abortCompaction(): void;
  /**
   * Summarize the session on request and continue from the summary. Rejects
   * when there is nothing to summarize or the compaction was cancelled.
   */
  compact(customInstructions?: string): Promise<CompactionResult>;
  dispose(): void;
  /**
   * Pin the system prompt every later prompt starts from. The in-house
   * session has it; pi's is pinned by writing its private fields instead.
   */
  setBaseSystemPrompt?(prompt: string): void;
}

/**
 * The public contract of a session store: an append-only tree of entries in a
 * JSONL file. pi's `SessionManager` and the in-house one both satisfy it, so
 * transcript readers and writers can take either.
 */
export interface SessionStore {
  setSessionFile(sessionFile: string): void;
  newSession(options?: NewSessionOptions): string | undefined;
  isPersisted(): boolean;
  getCwd(): string;
  getSessionDir(): string;
  getSessionId(): string;
  getSessionFile(): string | undefined;
  appendMessage(message: StorableMessage): string;
  appendThinkingLevelChange(thinkingLevel: string): string;
  appendModelChange(provider: string, modelId: string): string;
  appendCompaction<T = unknown>(
    summary: string,
    firstKeptEntryId: string,
    tokensBefore: number,
    details?: T,
    fromHook?: boolean,
  ): string;
  appendCustomEntry(customType: string, data?: unknown): string;
  appendSessionInfo(name: string): string;
  getSessionName(): string | undefined;
  appendCustomMessageEntry<T = unknown>(
    customType: string,
    content: string | (TextContent | ImageContent)[],
    display: boolean,
    details?: T,
  ): string;
  getLeafId(): string | null;
  getLeafEntry(): SessionEntry | undefined;
  getEntry(id: string): SessionEntry | undefined;
  getChildren(parentId: string): SessionEntry[];
  getLabel(id: string): string | undefined;
  appendLabelChange(targetId: string, label: string | undefined): string;
  getBranch(fromId?: string): SessionEntry[];
  buildSessionContext(): SessionContext;
  getHeader(): SessionHeader | null;
  getEntries(): SessionEntry[];
  getTree(): SessionTreeNode[];
  branch(branchFromId: string): void;
  resetLeaf(): void;
  branchWithSummary(
    branchFromId: string | null,
    summary: string,
    details?: unknown,
    fromHook?: boolean,
  ): string;
  createBranchedSession(leafId: string): string | undefined;
}
