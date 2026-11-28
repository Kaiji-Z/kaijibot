/**
 * The agent session: one agent loop bound to one session store.
 *
 * Everything the model and the tools produce is persisted as it happens, and
 * forwarded to the session's subscribers. The session also owns the queues the
 * gateway uses while a turn runs (steering and follow-up messages) and the
 * automatic retry of transient model failures.
 *
 * This is the slice of pi's `AgentSession` the runner uses (ported from
 * pi-coding-agent 0.79.4 `dist/core/agent-session.js` and `dist/core/sdk.js`,
 * MIT License, Copyright Mario Zechner,
 * https://github.com/earendil-works/pi). Left out on purpose: extension
 * commands, prompt templates and `/skill:` expansion (the runner sends
 * prompts verbatim, findings list F8), and manual compaction (the runner
 * compacts through the store, `src/agents/pi-embedded-runner/compact.ts`).
 */

import { clampThinkingLevel } from "@earendil-works/pi-ai";
import type {
  Api,
  AssistantMessage,
  ImageContent,
  Model,
  TextContent,
  ThinkingBudgets,
  Transport,
} from "@earendil-works/pi-ai";
import { EngineAgent } from "./agent.js";
import {
  DEFAULT_COMPACTION_SETTINGS,
  compact,
  prepareCompaction,
  resolveCompactionTrigger,
  type CompactionSettings,
} from "./compaction.js";
import { convertToLlm } from "./session-messages.js";
import { DEFAULT_RETRY_SETTINGS, isRetryableError, type RetrySettings } from "./session-retry.js";
import type { ModelTransport } from "./transport.js";
import type {
  AgentEvent,
  AgentLoopConfig,
  AgentMessage,
  AgentTool,
  CompactionReason,
  CustomMessageInput,
  LoopPromptOptions,
  LoopSession,
  LoopSessionEvent,
  LoopSessionEventListener,
  QueueMode,
  SendCustomMessageOptions,
  SessionStore,
  StorableMessage,
  StreamFn,
  ThinkingLevel,
} from "./types.js";

export { DEFAULT_RETRY_SETTINGS, type RetrySettings } from "./session-retry.js";

/** Credentials for a summary request, as far as the caller could resolve them. */
export interface CompactionAuth {
  apiKey?: string;
  headers?: Record<string, string>;
}

export interface EngineSessionOptions {
  model: Model<Api>;
  thinkingLevel: ThinkingLevel;
  /** Every tool the model may call; pi's built-in tools are not added. */
  tools: AgentTool[];
  sessionManager: SessionStore;
  modelTransport?: ModelTransport;
  streamFn?: StreamFn;
  /** Replaces the conversion of session messages to model messages (e.g. to filter images). */
  convertToLlm?: AgentLoopConfig["convertToLlm"];
  /** Auto-retry of transient model failures. */
  retry?: Partial<RetrySettings>;
  /** Read whenever a run ends; the defaults are pi's. */
  compactionSettings?: () => CompactionSettings;
  /** Credentials for the summary request; without it the stream function resolves them. */
  compactionAuth?: (model: Model<Api>) => Promise<CompactionAuth>;
  steeringMode?: QueueMode;
  followUpMode?: QueueMode;
  /** Wire protocol preference forwarded to the stream function. */
  transport?: Transport;
  /** Per-level thinking token budgets forwarded to the stream function. */
  thinkingBudgets?: ThinkingBudgets;
  /** Cap for provider-requested retry delays. */
  maxRetryDelayMs?: number;
}

function isStorableMessage(message: AgentMessage): message is StorableMessage {
  const role = message.role;
  return role === "user" || role === "assistant" || role === "toolResult" || role === "custom";
}

function getUserMessageText(message: AgentMessage): string {
  if (message.role !== "user") {
    return "";
  }
  if (typeof message.content === "string") {
    return message.content;
  }
  return message.content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("");
}

/** Resolves after `ms`, or rejects as soon as `signal` aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timeout);
      reject(new Error("Aborted"));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class EngineSession implements LoopSession {
  readonly agent: EngineAgent;
  readonly sessionManager: SessionStore;

  private readonly eventListeners: LoopSessionEventListener[] = [];
  private unsubscribeAgent: (() => void) | undefined;
  /** Pending steering messages, for display; removed when delivered. */
  private readonly steeringMessages: string[] = [];
  private readonly followUpMessages: string[] = [];
  /** Messages queued to be included with the next user prompt as context. */
  private readonly pendingNextTurnMessages: AgentMessage[] = [];
  private baseSystemPrompt = "";
  private lastAssistantMessage: AssistantMessage | undefined;
  private retryAbortController: AbortController | undefined;
  private retryAttempt = 0;
  private readonly retrySettings: RetrySettings;
  private readonly compactionSettingsSource: () => CompactionSettings;
  private readonly compactionAuth: ((model: Model<Api>) => Promise<CompactionAuth>) | undefined;
  private autoCompactionAbortController: AbortController | undefined;
  private overflowRecoveryAttempted = false;

  /**
   * Prefer {@link createEngineSession}, which also records the model on a new
   * store and restores the transcript of an existing one.
   */
  constructor(options: EngineSessionOptions) {
    this.sessionManager = options.sessionManager;
    this.retrySettings = { ...DEFAULT_RETRY_SETTINGS, ...options.retry };
    this.compactionSettingsSource =
      options.compactionSettings ?? (() => DEFAULT_COMPACTION_SETTINGS);
    this.compactionAuth = options.compactionAuth;
    this.agent = new EngineAgent({
      initialState: {
        systemPrompt: "",
        model: options.model,
        thinkingLevel: options.thinkingLevel,
        tools: options.tools,
      },
      convertToLlm: options.convertToLlm ?? convertToLlm,
      streamFn: options.streamFn,
      modelTransport: options.modelTransport,
      steeringMode: options.steeringMode,
      followUpMode: options.followUpMode,
      sessionId: options.sessionManager.getSessionId(),
      transport: options.transport,
      thinkingBudgets: options.thinkingBudgets,
      maxRetryDelayMs: options.maxRetryDelayMs,
    });
    // Persistence and forwarding ride on the agent's events, in every run.
    this.unsubscribeAgent = this.agent.subscribe(this.handleAgentEvent);
  }

  subscribe(listener: LoopSessionEventListener): () => void {
    this.eventListeners.push(listener);
    return () => {
      const index = this.eventListeners.indexOf(listener);
      if (index !== -1) {
        this.eventListeners.splice(index, 1);
      }
    };
  }

  /** The system prompt every prompt starts from; the runner pins its own here. */
  setBaseSystemPrompt(prompt: string): void {
    this.baseSystemPrompt = prompt;
    this.agent.state.systemPrompt = prompt;
  }

  get isStreaming(): boolean {
    return this.agent.state.isStreaming;
  }

  /** True while a compaction summarizes the session. */
  get isCompacting(): boolean {
    return this.autoCompactionAbortController !== undefined;
  }

  /** All messages including custom types. */
  get messages(): AgentMessage[] {
    return this.agent.state.messages;
  }

  get sessionId(): string {
    return this.sessionManager.getSessionId();
  }

  /** Path of the session file once the store persists to one. */
  get sessionFile(): string | undefined {
    return this.sessionManager.getSessionFile();
  }

  /** Send a prompt; while streaming, queue it per `options.streamingBehavior`. */
  async prompt(text: string, options: LoopPromptOptions = {}): Promise<void> {
    if (this.isStreaming) {
      if (!options.streamingBehavior) {
        throw new Error(
          "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
        );
      }
      if (options.streamingBehavior === "followUp") {
        await this.queueFollowUp(text, options.images);
      } else {
        await this.queueSteer(text, options.images);
      }
      return;
    }
    // A reply that was aborted, or that failed for a reason the retry skipped,
    // may still have left the context too large for the next prompt.
    const lastAssistant = this.findLastAssistantMessage();
    if (lastAssistant && (await this.checkCompaction(lastAssistant, false))) {
      await this.agent.continue();
      while (await this.handlePostAgentRun()) {
        await this.agent.continue();
      }
    }
    const messages: AgentMessage[] = [];
    const userContent: (TextContent | ImageContent)[] = [{ type: "text", text }];
    if (options.images) {
      userContent.push(...options.images);
    }
    messages.push({ role: "user", content: userContent, timestamp: Date.now() });
    // Inject pending "nextTurn" messages as context alongside the user message
    for (const message of this.pendingNextTurnMessages) {
      messages.push(message);
    }
    this.pendingNextTurnMessages.length = 0;
    // Start from the base prompt (the previous turn may have modified it)
    this.agent.state.systemPrompt = this.baseSystemPrompt;
    await this.runAgentPrompt(messages);
  }

  /** Queue a steering message while the agent is running. */
  async steer(text: string): Promise<void> {
    await this.queueSteer(text);
  }

  private async queueSteer(text: string, images?: ImageContent[]): Promise<void> {
    this.steeringMessages.push(text);
    this.emitQueueUpdate();
    const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
    if (images) {
      content.push(...images);
    }
    this.agent.steer({ role: "user", content, timestamp: Date.now() });
  }

  private async queueFollowUp(text: string, images?: ImageContent[]): Promise<void> {
    this.followUpMessages.push(text);
    this.emitQueueUpdate();
    const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
    if (images) {
      content.push(...images);
    }
    this.agent.followUp({ role: "user", content, timestamp: Date.now() });
  }

  /**
   * Send a custom message to the session. Creates a custom_message entry.
   *
   * - Streaming: queues the message; the loop picks it up at a drain point.
   * - Not streaming + `triggerTurn`: appends to the session and starts a turn.
   * - Not streaming without `triggerTurn`: appends to the session, no turn.
   */
  async sendCustomMessage(
    message: CustomMessageInput,
    options?: SendCustomMessageOptions,
  ): Promise<void> {
    const appMessage: AgentMessage = {
      role: "custom",
      customType: message.customType,
      content: message.content,
      display: message.display,
      details: message.details,
      timestamp: Date.now(),
    };
    if (options?.deliverAs === "nextTurn") {
      this.pendingNextTurnMessages.push(appMessage);
      return;
    }
    if (this.isStreaming) {
      if (options?.deliverAs === "followUp") {
        this.agent.followUp(appMessage);
      } else {
        this.agent.steer(appMessage);
      }
      return;
    }
    if (options?.triggerTurn) {
      await this.runAgentPrompt([appMessage]);
      return;
    }
    this.agent.state.messages = [...this.agent.state.messages, appMessage];
    this.sessionManager.appendCustomMessageEntry(
      message.customType,
      message.content,
      message.display,
      message.details,
    );
    this.emit({ type: "message_start", message: appMessage });
    this.emit({ type: "message_end", message: appMessage });
  }

  /** Abort the current operation and wait for the agent to become idle. */
  async abort(): Promise<void> {
    this.abortRetry();
    this.agent.abort();
    await this.agent.waitForIdle();
  }

  /** Cancel an in-progress retry. */
  abortRetry(): void {
    this.retryAbortController?.abort();
  }

  /** Cancel an in-progress compaction; the aborted compaction appends nothing. */
  abortCompaction(): void {
    this.autoCompactionAbortController?.abort();
  }

  /** Remove all listeners and disconnect from the agent. */
  dispose(): void {
    try {
      this.abortRetry();
      this.abortCompaction();
      this.agent.abort();
    } catch {
      // Dispose must succeed even if an abort hook throws.
    }
    this.unsubscribeAgent?.();
    this.unsubscribeAgent = undefined;
    this.eventListeners.length = 0;
  }

  private emit(event: LoopSessionEvent): void {
    for (const listener of this.eventListeners) {
      listener(event);
    }
  }

  private emitQueueUpdate(): void {
    this.emit({
      type: "queue_update",
      steering: [...this.steeringMessages],
      followUp: [...this.followUpMessages],
    });
  }

  private async runAgentPrompt(messages: AgentMessage[]): Promise<void> {
    await this.agent.prompt(messages);
    while (await this.handlePostAgentRun()) {
      await this.agent.continue();
    }
  }

  private async handlePostAgentRun(): Promise<boolean> {
    const message = this.lastAssistantMessage;
    this.lastAssistantMessage = undefined;
    if (!message) {
      return false;
    }
    if (
      isRetryableError(message, this.agent.state.model.contextWindow) &&
      (await this.prepareRetry(message))
    ) {
      return true;
    }
    if (message.stopReason === "error" && this.retryAttempt > 0) {
      this.emit({
        type: "auto_retry_end",
        success: false,
        attempt: this.retryAttempt,
        finalError: message.errorMessage,
      });
      this.retryAttempt = 0;
    }
    // A compaction may leave queued messages for a continuation, and an
    // overflow recovery always asks for one.
    if (await this.checkCompaction(message)) {
      return true;
    }
    // The agent loop drains both queues before emitting agent_end; anything
    // queued by an agent_end listener needs a continuation.
    return this.agent.hasQueuedMessages();
  }

  /** The last assistant message in the context. */
  private findLastAssistantMessage(): AssistantMessage | undefined {
    const messages = this.agent.state.messages;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.role === "assistant") {
        return message;
      }
    }
    return undefined;
  }

  /**
   * Compact when the context a reply used is too large for the model's window
   * (`resolveCompactionTrigger` decides which case applies).
   *
   * Overflow: the error reply leaves the context, the session is compacted and
   * the turn runs again, once. Threshold: the session is compacted and the
   * next prompt continues from the summary.
   *
   * @param skipAbortedCheck When false, an aborted reply is checked too (before
   * a prompt); at the end of a run an aborted reply is left alone.
   */
  private async checkCompaction(
    message: AssistantMessage,
    skipAbortedCheck = true,
  ): Promise<boolean> {
    const trigger = resolveCompactionTrigger({
      message,
      messages: this.agent.state.messages,
      branch: this.sessionManager.getBranch(),
      model: this.agent.state.model,
      settings: this.compactionSettingsSource(),
      skipAbortedCheck,
      overflowRecoveryAttempted: this.overflowRecoveryAttempted,
    });
    switch (trigger.kind) {
      case "none":
        return false;
      case "threshold":
        return await this.runAutoCompaction("threshold", false);
      case "overflow":
        if (trigger.alreadyAttempted) {
          this.emit({
            type: "compaction_end",
            reason: "overflow",
            result: undefined,
            aborted: false,
            willRetry: false,
            errorMessage:
              "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.",
          });
          return false;
        }
        this.overflowRecoveryAttempted = true;
        // The error reply stays in the session for the history, not in the
        // context for the retry.
        const messages = this.agent.state.messages;
        if (messages.length > 0 && messages.at(-1)?.role === "assistant") {
          this.agent.state.messages = messages.slice(0, -1);
        }
        return await this.runAutoCompaction("overflow", true);
    }
  }

  /**
   * Summarize the session and continue from the summary. Returns whether the
   * turn should run again: after an overflow recovery, or when messages were
   * queued while the compaction ran.
   */
  private async runAutoCompaction(
    reason: Exclude<CompactionReason, "manual">,
    willRetry: boolean,
  ): Promise<boolean> {
    this.emit({ type: "compaction_start", reason });
    this.autoCompactionAbortController = new AbortController();
    const signal = this.autoCompactionAbortController.signal;
    try {
      const model = this.agent.state.model;
      const { apiKey, headers } = (await this.compactionAuth?.(model)) ?? {};
      const pathEntries = this.sessionManager.getBranch();
      const preparation = prepareCompaction(pathEntries, this.compactionSettingsSource());
      if (!preparation) {
        this.emit({
          type: "compaction_end",
          reason,
          result: undefined,
          aborted: false,
          willRetry: false,
        });
        return false;
      }
      const result = await compact(preparation, {
        model,
        reserveTokens: preparation.settings.reserveTokens,
        apiKey,
        headers,
        signal,
        thinkingLevel: this.agent.state.thinkingLevel,
        streamFn: this.agent.streamFn,
      });
      if (signal.aborted) {
        this.emit({
          type: "compaction_end",
          reason,
          result: undefined,
          aborted: true,
          willRetry: false,
        });
        return false;
      }
      this.sessionManager.appendCompaction(
        result.summary,
        result.firstKeptEntryId,
        result.tokensBefore,
        result.details,
        false,
      );
      this.agent.state.messages = this.sessionManager.buildSessionContext().messages;
      this.emit({ type: "compaction_end", reason, result, aborted: false, willRetry });
      if (willRetry) {
        // The context is rebuilt without the error reply
        const messages = this.agent.state.messages;
        const lastMessage = messages.at(-1);
        if (lastMessage?.role === "assistant" && lastMessage.stopReason === "error") {
          this.agent.state.messages = messages.slice(0, -1);
        }
        return true;
      }
      // Compaction can finish while follow-up or steering messages are waiting
      return this.agent.hasQueuedMessages();
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "compaction failed";
      this.emit({
        type: "compaction_end",
        reason,
        result: undefined,
        aborted: false,
        willRetry: false,
        errorMessage:
          reason === "overflow"
            ? `Context overflow recovery failed: ${errorMessage}`
            : `Auto-compaction failed: ${errorMessage}`,
      });
      return false;
    } finally {
      this.autoCompactionAbortController = undefined;
    }
  }

  /** Whether the agent's last reply makes the next run a retry. */
  private willRetryAfterAgentEnd(event: Extract<AgentEvent, { type: "agent_end" }>): boolean {
    if (!this.retrySettings.enabled || this.retryAttempt >= this.retrySettings.maxRetries) {
      return false;
    }
    for (let index = event.messages.length - 1; index >= 0; index -= 1) {
      const message = event.messages[index];
      if (message?.role === "assistant") {
        return isRetryableError(message, this.agent.state.model.contextWindow);
      }
    }
    return false;
  }

  /** Prepare a retryable error for continuation with exponential backoff. */
  private async prepareRetry(message: AssistantMessage): Promise<boolean> {
    if (!this.retrySettings.enabled) {
      return false;
    }
    this.retryAttempt += 1;
    if (this.retryAttempt > this.retrySettings.maxRetries) {
      // Preserve the completed attempt count for the final failure report
      this.retryAttempt -= 1;
      return false;
    }
    const delayMs = this.retrySettings.baseDelayMs * 2 ** (this.retryAttempt - 1);
    this.emit({
      type: "auto_retry_start",
      attempt: this.retryAttempt,
      maxAttempts: this.retrySettings.maxRetries,
      delayMs,
      errorMessage: message.errorMessage || "Unknown error",
    });
    // Remove the error message from the agent state (the session keeps it)
    const messages = this.agent.state.messages;
    if (messages.length > 0 && messages.at(-1)?.role === "assistant") {
      this.agent.state.messages = messages.slice(0, -1);
    }
    this.retryAbortController = new AbortController();
    try {
      await sleep(delayMs, this.retryAbortController.signal);
    } catch {
      const attempt = this.retryAttempt;
      this.retryAttempt = 0;
      this.emit({
        type: "auto_retry_end",
        success: false,
        attempt,
        finalError: "Retry cancelled",
      });
      return false;
    } finally {
      this.retryAbortController = undefined;
    }
    return true;
  }

  private readonly handleAgentEvent = async (event: AgentEvent): Promise<void> => {
    // A delivered queued message leaves the queue before listeners hear of it,
    // so they see the updated queue state.
    if (event.type === "message_start" && event.message.role === "user") {
      this.overflowRecoveryAttempted = false;
      const messageText = getUserMessageText(event.message);
      if (messageText) {
        const steeringIndex = this.steeringMessages.indexOf(messageText);
        if (steeringIndex !== -1) {
          this.steeringMessages.splice(steeringIndex, 1);
          this.emitQueueUpdate();
        } else {
          const followUpIndex = this.followUpMessages.indexOf(messageText);
          if (followUpIndex !== -1) {
            this.followUpMessages.splice(followUpIndex, 1);
            this.emitQueueUpdate();
          }
        }
      }
    }
    this.emit(
      event.type === "agent_end"
        ? { ...event, willRetry: this.willRetryAfterAgentEnd(event) }
        : event,
    );
    if (event.type !== "message_end") {
      return;
    }
    const message = event.message;
    if (isStorableMessage(message)) {
      if (message.role === "custom") {
        this.sessionManager.appendCustomMessageEntry(
          message.customType,
          message.content,
          message.display,
          message.details,
        );
      } else {
        this.sessionManager.appendMessage(message);
      }
    }
    if (message.role === "assistant") {
      this.lastAssistantMessage = message;
      if (message.stopReason !== "error") {
        this.overflowRecoveryAttempted = false;
      }
      // A good response ends a retry sequence
      if (message.stopReason !== "error" && this.retryAttempt > 0) {
        this.emit({ type: "auto_retry_end", success: true, attempt: this.retryAttempt });
        this.retryAttempt = 0;
      }
    }
  };
}

/**
 * Create a session on a store, the way pi's `createAgentSession` did: the
 * thinking level is clamped to what the model supports; a store with history
 * restores the transcript into the agent, a new one gets the model and thinking
 * level recorded.
 *
 * There is no auth preflight, as in pi: a missing key surfaces from the stream
 * function as the first turn's error reply.
 */
export function createEngineSession(options: EngineSessionOptions): EngineSession {
  const existing = options.sessionManager.buildSessionContext();
  const hasExistingSession = existing.messages.length > 0;
  const hasThinkingEntry = options.sessionManager
    .getBranch()
    .some((entry) => entry.type === "thinking_level_change");
  const thinkingLevel = clampThinkingLevel(options.model, options.thinkingLevel);
  const session = new EngineSession({ ...options, thinkingLevel });
  if (hasExistingSession) {
    session.agent.state.messages = existing.messages;
    if (!hasThinkingEntry) {
      options.sessionManager.appendThinkingLevelChange(thinkingLevel);
    }
  } else {
    // Record the initial model and thinking level so a resume can restore them
    options.sessionManager.appendModelChange(options.model.provider, options.model.id);
    options.sessionManager.appendThinkingLevelChange(thinkingLevel);
  }
  return session;
}
