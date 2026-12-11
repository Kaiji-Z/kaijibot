/**
 * The stateful agent behind a session: it owns the transcript, runs the loop,
 * emits lifecycle events to its subscribers and holds the steering and
 * follow-up queues.
 *
 * Ported from pi-agent-core 0.79.4 (`dist/agent.js`, MIT License, Copyright
 * Mario Zechner, https://github.com/earendil-works/pi).
 */

import type {
  Api,
  AssistantMessage,
  Message,
  Model,
  SimpleStreamOptions,
  ThinkingBudgets,
  Transport,
  Usage,
} from "@earendil-works/pi-ai/compat";
import { runAgentLoop, runAgentLoopContinue } from "./loop.js";
import { createUserMessage } from "./session-messages.js";
import { ThinkingEscalator } from "./thinking-levels/escalation.js";
import { modelTransportAsStreamFn, piAiStreamFn, type ModelTransport } from "./transport.js";
import type {
  AgentContext,
  AgentEvent,
  AgentEventListener,
  AgentLoopConfig,
  AgentLoopTurnUpdate,
  AgentMessage,
  AgentState,
  AgentTool,
  LoopAgent,
  QueueMode,
  StreamFn,
  ThinkingLevel,
  ToolExecutionMode,
} from "./types.js";

function defaultConvertToLlm(messages: AgentMessage[]): Message[] {
  return messages.filter((message): message is Message => {
    const role = (message as Message).role;
    return role === "user" || role === "assistant" || role === "toolResult";
  });
}

const EMPTY_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** Stands in until a model is selected; a request with it fails at the transport. */
const DEFAULT_MODEL: Model<Api> = {
  id: "unknown",
  name: "unknown",
  api: "unknown",
  provider: "unknown",
  baseUrl: "",
  reasoning: false,
  input: [],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 0,
  maxTokens: 0,
};

type AgentStateInitial = Partial<
  Pick<AgentState, "systemPrompt" | "model" | "thinkingLevel" | "tools" | "messages">
>;

/** The agent state as the agent itself mutates it; `AgentState` is the read-mostly view of it. */
interface AgentStateData {
  systemPrompt: string;
  model: Model<Api>;
  thinkingLevel: ThinkingLevel;
  tools: AgentTool[];
  messages: AgentMessage[];
  isStreaming: boolean;
  streamingMessage: AgentMessage | undefined;
  pendingToolCalls: ReadonlySet<string>;
  errorMessage: string | undefined;
}

/**
 * Creates the state and its public view. Assigning `tools` or `messages`
 * through the view copies the top-level array, so a caller cannot mutate the
 * agent's arrays behind its back.
 */
function createAgentState(initial: AgentStateInitial | undefined): {
  data: AgentStateData;
  view: AgentState;
} {
  const data: AgentStateData = {
    systemPrompt: initial?.systemPrompt ?? "",
    model: initial?.model ?? DEFAULT_MODEL,
    thinkingLevel: initial?.thinkingLevel ?? "off",
    tools: initial?.tools?.slice() ?? [],
    messages: initial?.messages?.slice() ?? [],
    isStreaming: false,
    streamingMessage: undefined,
    pendingToolCalls: new Set<string>(),
    errorMessage: undefined,
  };
  const view: AgentState = {
    get systemPrompt() {
      return data.systemPrompt;
    },
    set systemPrompt(value: string) {
      data.systemPrompt = value;
    },
    get model() {
      return data.model;
    },
    set model(value: Model<Api>) {
      data.model = value;
    },
    get thinkingLevel() {
      return data.thinkingLevel;
    },
    set thinkingLevel(value: ThinkingLevel) {
      data.thinkingLevel = value;
    },
    get tools() {
      return data.tools;
    },
    set tools(nextTools: AgentTool[]) {
      data.tools = nextTools.slice();
    },
    get messages() {
      return data.messages;
    },
    set messages(nextMessages: AgentMessage[]) {
      data.messages = nextMessages.slice();
    },
    get isStreaming() {
      return data.isStreaming;
    },
    get streamingMessage() {
      return data.streamingMessage;
    },
    get pendingToolCalls() {
      return data.pendingToolCalls;
    },
    get errorMessage() {
      return data.errorMessage;
    },
  };
  return { data, view };
}

/**
 * Queued messages for the loop to pick up at its next drain point. "all"
 * releases every queued message there; "one-at-a-time" only the oldest.
 */
class PendingMessageQueue {
  private queue: AgentMessage[] = [];
  private mode: QueueMode;

  constructor(mode: QueueMode) {
    this.mode = mode;
  }

  enqueue(message: AgentMessage): void {
    this.queue.push(message);
  }

  hasItems(): boolean {
    return this.queue.length > 0;
  }

  drain(): AgentMessage[] {
    if (this.mode === "all") {
      const drained = this.queue;
      this.queue = [];
      return drained;
    }
    const first = this.queue.shift();
    return first ? [first] : [];
  }

  clear(): void {
    this.queue = [];
  }

  setMode(mode: QueueMode): void {
    this.mode = mode;
  }

  getMode(): QueueMode {
    return this.mode;
  }
}

interface ActiveRun {
  promise: Promise<void>;
  resolve: () => void;
  abortController: AbortController;
}

/** Options for constructing an {@link EngineAgent}. */
export interface EngineAgentOptions {
  initialState?: AgentStateInitial;
  convertToLlm?: AgentLoopConfig["convertToLlm"];
  transformContext?: AgentLoopConfig["transformContext"];
  /** Replaces the default model stream outright. */
  streamFn?: StreamFn;
  /** Where requests go when no `streamFn` is given; pi-ai's `streamSimple` by default. */
  modelTransport?: ModelTransport;
  getApiKey?: AgentLoopConfig["getApiKey"];
  onPayload?: SimpleStreamOptions["onPayload"];
  onResponse?: SimpleStreamOptions["onResponse"];
  beforeToolCall?: AgentLoopConfig["beforeToolCall"];
  afterToolCall?: AgentLoopConfig["afterToolCall"];
  prepareNextTurn?: (
    signal?: AbortSignal,
  ) => Promise<AgentLoopTurnUpdate | undefined> | AgentLoopTurnUpdate | undefined;
  steeringMode?: QueueMode;
  followUpMode?: QueueMode;
  sessionId?: string;
  thinkingBudgets?: ThinkingBudgets;
  /** Wire protocol preference forwarded to the stream function. */
  transport?: Transport;
  maxRetryDelayMs?: number;
  toolExecution?: ToolExecutionMode;
  /** Record per-stage timings on the messages the loop emits (`AgentLoopConfig.stageTiming`). */
  stageTiming?: boolean;
  /** Optional per-turn step budget (`AgentLoopConfig.stepBudget`). */
  stepBudget?: AgentLoopConfig["stepBudget"];
  /** Lower reasoning effort to `low` on routine tool-followup steps (`AgentLoopConfig.routineStepsLowEffort`). */
  routineStepsLowEffort?: boolean;
  /**
   * Auto-thinking escalation (docs/auto-thinking-levels.md M4): observes tool
   * failures per turn and raises the thinking tier through the loop's
   * prepareNextTurn snapshot. Undefined (the default) disables escalation —
   * loop behavior is then byte-identical to before.
   */
  thinkingEscalator?: ThinkingEscalator;
}

export class EngineAgent implements LoopAgent {
  private readonly stateData: AgentStateData;
  private readonly stateView: AgentState;
  private readonly listeners = new Set<AgentEventListener>();
  private readonly steeringQueue: PendingMessageQueue;
  private readonly followUpQueue: PendingMessageQueue;
  private activeRun: ActiveRun | undefined;

  convertToLlm: AgentLoopConfig["convertToLlm"];
  transformContext?: AgentLoopConfig["transformContext"];
  /** The function the loop calls for every model request. The runner rewraps it per turn. */
  streamFn: StreamFn;
  getApiKey: AgentLoopConfig["getApiKey"];
  onPayload: SimpleStreamOptions["onPayload"];
  onResponse: SimpleStreamOptions["onResponse"];
  beforeToolCall: AgentLoopConfig["beforeToolCall"];
  afterToolCall: AgentLoopConfig["afterToolCall"];
  prepareNextTurn: EngineAgentOptions["prepareNextTurn"];
  /** Session identifier forwarded to providers for cache-aware backends. */
  sessionId: string | undefined;
  /** Optional per-level thinking token budgets forwarded to the stream function. */
  thinkingBudgets: ThinkingBudgets | undefined;
  /** Wire protocol preference forwarded to the stream function. */
  readonly transport: Transport;
  /** Optional cap for provider-requested retry delays. */
  maxRetryDelayMs: number | undefined;
  /** Tool execution strategy for assistant messages that contain multiple tool calls. */
  toolExecution: ToolExecutionMode;
  /** Whether the loop records per-stage timings on the messages it emits. */
  stageTiming: boolean;
  /** Optional per-turn step budget. */
  stepBudget: AgentLoopConfig["stepBudget"];
  /** Whether routine tool-followup steps lower reasoning effort to `low`. */
  routineStepsLowEffort: boolean;
  /** Auto-thinking escalation (undefined = disabled). */
  readonly thinkingEscalator: ThinkingEscalator | undefined;

  constructor(options: EngineAgentOptions = {}) {
    const state = createAgentState(options.initialState);
    this.stateData = state.data;
    this.stateView = state.view;
    this.convertToLlm = options.convertToLlm ?? defaultConvertToLlm;
    this.transformContext = options.transformContext;
    this.streamFn =
      options.streamFn ??
      (options.modelTransport ? modelTransportAsStreamFn(options.modelTransport) : piAiStreamFn);
    this.getApiKey = options.getApiKey;
    this.onPayload = options.onPayload;
    this.onResponse = options.onResponse;
    this.beforeToolCall = options.beforeToolCall;
    this.afterToolCall = options.afterToolCall;
    this.prepareNextTurn = options.prepareNextTurn;
    this.steeringQueue = new PendingMessageQueue(options.steeringMode ?? "one-at-a-time");
    this.followUpQueue = new PendingMessageQueue(options.followUpMode ?? "one-at-a-time");
    this.sessionId = options.sessionId;
    this.thinkingBudgets = options.thinkingBudgets;
    this.transport = options.transport ?? "auto";
    this.maxRetryDelayMs = options.maxRetryDelayMs;
    this.toolExecution = options.toolExecution ?? "parallel";
    this.stageTiming = options.stageTiming ?? false;
    this.stepBudget = options.stepBudget;
    this.routineStepsLowEffort = options.routineStepsLowEffort ?? false;
    this.thinkingEscalator = options.thinkingEscalator;
  }

  /**
   * Subscribe to agent lifecycle events.
   *
   * Listener promises are awaited in subscription order and are included in
   * the current run's settlement. Listeners also receive the active abort
   * signal for the current run.
   *
   * `agent_end` is the final emitted event for a run, but the agent does not
   * become idle until all awaited listeners for that event have settled.
   */
  subscribe(listener: AgentEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Current agent state. Assigning `state.tools` or `state.messages` copies the provided top-level array. */
  get state(): AgentState {
    return this.stateView;
  }

  /** Controls how queued steering messages are drained. */
  set steeringMode(mode: QueueMode) {
    this.steeringQueue.setMode(mode);
  }

  get steeringMode(): QueueMode {
    return this.steeringQueue.getMode();
  }

  /** Controls how queued follow-up messages are drained. */
  set followUpMode(mode: QueueMode) {
    this.followUpQueue.setMode(mode);
  }

  get followUpMode(): QueueMode {
    return this.followUpQueue.getMode();
  }

  /** Queue a message to be injected after the current assistant turn finishes. */
  steer(message: AgentMessage): void {
    this.steeringQueue.enqueue(message);
  }

  /** Queue a message to run only after the agent would otherwise stop. */
  followUp(message: AgentMessage): void {
    this.followUpQueue.enqueue(message);
  }

  /** Remove all queued steering messages. */
  clearSteeringQueue(): void {
    this.steeringQueue.clear();
  }

  /** Remove all queued follow-up messages. */
  clearFollowUpQueue(): void {
    this.followUpQueue.clear();
  }

  /** Remove all queued steering and follow-up messages. */
  clearAllQueues(): void {
    this.clearSteeringQueue();
    this.clearFollowUpQueue();
  }

  /** Returns true when either queue still contains pending messages. */
  hasQueuedMessages(): boolean {
    return this.steeringQueue.hasItems() || this.followUpQueue.hasItems();
  }

  /** Active abort signal for the current run, if any. */
  get signal(): AbortSignal | undefined {
    return this.activeRun?.abortController.signal;
  }

  /** Abort the current run, if one is active. */
  abort(): void {
    this.activeRun?.abortController.abort();
  }

  /**
   * Resolve when the current run and all awaited event listeners have finished.
   * This resolves after `agent_end` listeners settle.
   */
  waitForIdle(): Promise<void> {
    return this.activeRun?.promise ?? Promise.resolve();
  }

  /** Clear transcript state, runtime state, and queued messages. */
  reset(): void {
    this.stateData.messages = [];
    this.stateData.isStreaming = false;
    this.stateData.streamingMessage = undefined;
    this.stateData.pendingToolCalls = new Set<string>();
    this.stateData.errorMessage = undefined;
    this.clearSteeringQueue();
    this.clearFollowUpQueue();
  }

  /** Start a run from one message or a batch of messages. */
  async prompt(input: string | AgentMessage | AgentMessage[]): Promise<void> {
    if (this.activeRun) {
      throw new Error(
        "Agent is already processing a prompt. Use steer() or followUp() to queue messages, or wait for completion.",
      );
    }
    const message = typeof input === "string" ? createUserMessage(input) : input;
    const messages = Array.isArray(message) ? message : [message];
    await this.runPromptMessages(messages);
  }

  /**
   * Continue from the current transcript. The last message must be a user or
   * tool-result message; if it is an assistant message, queued messages are
   * run instead.
   */
  async continue(): Promise<void> {
    if (this.activeRun) {
      throw new Error("Agent is already processing. Wait for completion before continuing.");
    }
    const lastMessage = this.stateData.messages.at(-1);
    if (!lastMessage) {
      throw new Error("No messages to continue from");
    }
    if (lastMessage.role === "assistant") {
      const queuedSteering = this.steeringQueue.drain();
      if (queuedSteering.length > 0) {
        await this.runPromptMessages(queuedSteering, { skipInitialSteeringPoll: true });
        return;
      }
      const queuedFollowUps = this.followUpQueue.drain();
      if (queuedFollowUps.length > 0) {
        await this.runPromptMessages(queuedFollowUps);
        return;
      }
      throw new Error("Cannot continue from message role: assistant");
    }
    await this.runContinuation();
  }

  private async runPromptMessages(
    messages: AgentMessage[],
    options: { skipInitialSteeringPoll?: boolean } = {},
  ): Promise<void> {
    await this.runWithLifecycle(async (signal) => {
      await runAgentLoop(
        messages,
        this.createContextSnapshot(),
        this.createLoopConfig(options),
        (event) => this.processEvents(event),
        signal,
        this.streamFn,
      );
    });
  }

  private async runContinuation(): Promise<void> {
    await this.runWithLifecycle(async (signal) => {
      await runAgentLoopContinue(
        this.createContextSnapshot(),
        this.createLoopConfig(),
        (event) => this.processEvents(event),
        signal,
        this.streamFn,
      );
    });
  }

  /** A copy of the transcript and tool list the loop works on for one run. */
  private createContextSnapshot(): AgentContext {
    return {
      systemPrompt: this.stateData.systemPrompt,
      messages: this.stateData.messages.slice(),
      tools: this.stateData.tools.slice(),
    };
  }

  private createLoopConfig(options: { skipInitialSteeringPoll?: boolean } = {}): AgentLoopConfig {
    let skipInitialSteeringPoll = options.skipInitialSteeringPoll === true;
    return {
      model: this.stateData.model,
      reasoning: this.stateData.thinkingLevel === "off" ? undefined : this.stateData.thinkingLevel,
      sessionId: this.sessionId,
      onPayload: this.onPayload,
      onResponse: this.onResponse,
      transport: this.transport,
      thinkingBudgets: this.thinkingBudgets,
      maxRetryDelayMs: this.maxRetryDelayMs,
      toolExecution: this.toolExecution,
      stageTiming: this.stageTiming,
      stepBudget: this.stepBudget,
      routineStepsLowEffort: this.routineStepsLowEffort,
      beforeToolCall: this.beforeToolCall,
      afterToolCall: this.afterToolCall,
      prepareNextTurn:
        this.prepareNextTurn || this.thinkingEscalator
          ? async () => {
              const checkpointSnapshot = this.prepareNextTurn
                ? await this.prepareNextTurn(this.signal)
                : undefined;
              const escalation = this.thinkingEscalator?.nextTurnSnapshot(
                this.stateData.thinkingLevel,
              );
              if (escalation === undefined) {
                return checkpointSnapshot;
              }
              return {
                ...checkpointSnapshot,
                thinkingLevel: escalation.thinkingLevel as ThinkingLevel,
              };
            }
          : undefined,
      convertToLlm: this.convertToLlm,
      transformContext: this.transformContext,
      getApiKey: this.getApiKey,
      getSteeringMessages: async () => {
        if (skipInitialSteeringPoll) {
          skipInitialSteeringPoll = false;
          return [];
        }
        return this.steeringQueue.drain();
      },
      getFollowUpMessages: async () => this.followUpQueue.drain(),
    };
  }

  private async runWithLifecycle(executor: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.activeRun) {
      throw new Error("Agent is already processing.");
    }
    const abortController = new AbortController();
    let resolvePromise = (): void => {};
    const promise = new Promise<void>((resolve) => {
      resolvePromise = resolve;
    });
    this.activeRun = { promise, resolve: resolvePromise, abortController };
    this.stateData.isStreaming = true;
    this.stateData.streamingMessage = undefined;
    this.stateData.errorMessage = undefined;
    try {
      await executor(abortController.signal);
    } catch (error) {
      await this.handleRunFailure(error, abortController.signal.aborted);
    } finally {
      this.finishRun();
    }
  }

  /** A loop that throws ends the run with an error (or aborted) assistant message. */
  private async handleRunFailure(error: unknown, aborted: boolean): Promise<void> {
    const failureMessage: AssistantMessage = {
      role: "assistant",
      content: [{ type: "text", text: "" }],
      api: this.stateData.model.api,
      provider: this.stateData.model.provider,
      model: this.stateData.model.id,
      usage: EMPTY_USAGE,
      stopReason: aborted ? "aborted" : "error",
      errorMessage: error instanceof Error ? error.message : String(error),
      timestamp: Date.now(),
    };
    await this.processEvents({ type: "message_start", message: failureMessage });
    await this.processEvents({ type: "message_end", message: failureMessage });
    await this.processEvents({ type: "turn_end", message: failureMessage, toolResults: [] });
    await this.processEvents({ type: "agent_end", messages: [failureMessage] });
  }

  private finishRun(): void {
    this.stateData.isStreaming = false;
    this.stateData.streamingMessage = undefined;
    this.stateData.pendingToolCalls = new Set<string>();
    this.activeRun?.resolve();
    this.activeRun = undefined;
  }

  /**
   * Fold a loop event into the state, then await the listeners.
   *
   * `agent_end` only means no further loop events will be emitted. The run is
   * considered idle later, after all awaited listeners for `agent_end` finish
   * and `finishRun()` clears runtime-owned state.
   */
  private async processEvents(event: AgentEvent): Promise<void> {
    switch (event.type) {
      case "message_start":
        this.stateData.streamingMessage = event.message;
        break;
      case "message_update":
        this.stateData.streamingMessage = event.message;
        break;
      case "message_end":
        this.stateData.streamingMessage = undefined;
        this.stateData.messages.push(event.message);
        break;
      case "tool_execution_start": {
        const pendingToolCalls = new Set(this.stateData.pendingToolCalls);
        pendingToolCalls.add(event.toolCallId);
        this.stateData.pendingToolCalls = pendingToolCalls;
        break;
      }
      case "tool_execution_end": {
        const pendingToolCalls = new Set(this.stateData.pendingToolCalls);
        pendingToolCalls.delete(event.toolCallId);
        this.stateData.pendingToolCalls = pendingToolCalls;
        break;
      }
      case "turn_end":
        if (event.message.role === "assistant" && event.message.errorMessage) {
          this.stateData.errorMessage = event.message.errorMessage;
        }
        this.thinkingEscalator?.observeToolResults(event.toolResults);
        break;
      case "agent_end":
        this.stateData.streamingMessage = undefined;
        break;
      default:
        break;
    }
    const signal = this.activeRun?.abortController.signal;
    if (!signal) {
      throw new Error("Agent listener invoked outside active run");
    }
    for (const listener of this.listeners) {
      await listener(event, signal);
    }
  }
}
