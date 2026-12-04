/**
 * Tool execution for the agent loop: validate the call, run the before/after
 * hooks, execute (in parallel unless a tool asks to run alone), and turn the
 * outcome into the events and the tool-result message the model sees next.
 *
 * Ported from pi-agent-core 0.79.4 (`dist/agent-loop.js`, MIT License,
 * Copyright Mario Zechner, https://github.com/earendil-works/pi).
 */

import { validateToolArguments, type JsonValue } from "@earendil-works/pi-ai/compat";
import type {
  AgentContext,
  AgentEvent,
  AgentLoopConfig,
  AssistantMessage,
  AgentTool,
  AgentToolCall,
  AgentToolResult,
  TimedToolResultMessage,
  ToolResultMessage,
} from "./types.js";

/** Emits one loop event and settles once every listener has handled it. */
export type LoopEventEmitter = (event: AgentEvent) => Promise<void>;

type ToolCallPreparation =
  | { kind: "immediate"; result: AgentToolResult<unknown>; isError: boolean }
  | { kind: "prepared"; toolCall: AgentToolCall; tool: AgentTool; args: unknown };

interface ExecutedToolCall {
  result: AgentToolResult<unknown>;
  isError: boolean;
}

/** A tool call with its final outcome. */
export interface FinalizedToolCall {
  toolCall: AgentToolCall;
  result: AgentToolResult<unknown>;
  isError: boolean;
  /** Wall-clock duration of the call; present only with stage timing on. */
  durationMs?: number;
}

/**
 * Adds the call's wall-clock duration since `startedAt` when stage timing is
 * on; off, the same object comes back untouched.
 */
function withStageDuration(
  finalized: FinalizedToolCall,
  startedAt: number,
  config: AgentLoopConfig,
): FinalizedToolCall {
  return config.stageTiming ? { ...finalized, durationMs: Date.now() - startedAt } : finalized;
}

/** The tool-result messages of one assistant message, and whether they ended the run. */
export interface ToolBatch {
  messages: ToolResultMessage[];
  terminate: boolean;
}

function createErrorToolResult(message: string): AgentToolResult<unknown> {
  return {
    content: [{ type: "text", text: message }],
    details: {},
  };
}

function shouldTerminateToolBatch(finalizedCalls: FinalizedToolCall[]): boolean {
  return (
    finalizedCalls.length > 0 &&
    finalizedCalls.every((finalized) => finalized.result.terminate === true)
  );
}

function prepareToolCallArguments(tool: AgentTool, toolCall: AgentToolCall): AgentToolCall {
  if (!tool.prepareArguments) {
    return toolCall;
  }
  // `prepareArguments` must return an object that matches the tool's schema.
  const preparedArguments = tool.prepareArguments(toolCall.arguments) as AgentToolCall["arguments"];
  if (preparedArguments === toolCall.arguments) {
    return toolCall;
  }
  return {
    ...toolCall,
    arguments: preparedArguments,
  };
}

async function prepareToolCall(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  toolCall: AgentToolCall,
  config: AgentLoopConfig,
  signal?: AbortSignal,
): Promise<ToolCallPreparation> {
  const tool = currentContext.tools?.find((candidate) => candidate.name === toolCall.name);
  if (!tool) {
    return {
      kind: "immediate",
      result: createErrorToolResult(`Tool ${toolCall.name} not found`),
      isError: true,
    };
  }
  try {
    const preparedToolCall = prepareToolCallArguments(tool, toolCall);
    const validatedArgs: unknown = validateToolArguments(tool, preparedToolCall);
    if (config.beforeToolCall) {
      const beforeResult = await config.beforeToolCall(
        {
          assistantMessage,
          toolCall,
          args: validatedArgs,
          context: currentContext,
        },
        signal,
      );
      if (signal?.aborted) {
        return {
          kind: "immediate",
          result: createErrorToolResult("Operation aborted"),
          isError: true,
        };
      }
      if (beforeResult?.block) {
        return {
          kind: "immediate",
          result: createErrorToolResult(beforeResult.reason || "Tool execution was blocked"),
          isError: true,
        };
      }
    }
    if (signal?.aborted) {
      return {
        kind: "immediate",
        result: createErrorToolResult("Operation aborted"),
        isError: true,
      };
    }
    return { kind: "prepared", toolCall, tool, args: validatedArgs };
  } catch (error) {
    return {
      kind: "immediate",
      result: createErrorToolResult(error instanceof Error ? error.message : String(error)),
      isError: true,
    };
  }
}

async function executePreparedToolCall(
  prepared: Extract<ToolCallPreparation, { kind: "prepared" }>,
  signal: AbortSignal | undefined,
  emit: LoopEventEmitter,
): Promise<ExecutedToolCall> {
  const updateEvents: Array<Promise<void>> = [];
  let acceptingUpdates = true;
  try {
    const result = await prepared.tool.execute(
      prepared.toolCall.id,
      prepared.args,
      signal,
      (partialResult) => {
        if (!acceptingUpdates) {
          return;
        }
        updateEvents.push(
          emit({
            type: "tool_execution_update",
            toolCallId: prepared.toolCall.id,
            toolName: prepared.toolCall.name,
            args: prepared.toolCall.arguments,
            partialResult,
          }),
        );
      },
    );
    acceptingUpdates = false;
    await Promise.all(updateEvents);
    return { result, isError: false };
  } catch (error) {
    acceptingUpdates = false;
    await Promise.all(updateEvents);
    return {
      result: createErrorToolResult(error instanceof Error ? error.message : String(error)),
      isError: true,
    };
  } finally {
    acceptingUpdates = false;
  }
}

async function finalizeExecutedToolCall(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  prepared: Extract<ToolCallPreparation, { kind: "prepared" }>,
  executed: ExecutedToolCall,
  config: AgentLoopConfig,
  signal?: AbortSignal,
): Promise<FinalizedToolCall> {
  let result = executed.result;
  let isError = executed.isError;
  if (config.afterToolCall) {
    try {
      const afterResult = await config.afterToolCall(
        {
          assistantMessage,
          toolCall: prepared.toolCall,
          args: prepared.args,
          result,
          isError,
          context: currentContext,
        },
        signal,
      );
      if (afterResult) {
        result = {
          content: afterResult.content ?? result.content,
          details: afterResult.details ?? result.details,
          terminate: afterResult.terminate ?? result.terminate,
        };
        isError = afterResult.isError ?? isError;
      }
    } catch (error) {
      result = createErrorToolResult(error instanceof Error ? error.message : String(error));
      isError = true;
    }
  }
  return {
    toolCall: prepared.toolCall,
    result,
    isError,
  };
}

async function emitToolExecutionEnd(
  finalized: FinalizedToolCall,
  emit: LoopEventEmitter,
): Promise<void> {
  await emit({
    type: "tool_execution_end",
    toolCallId: finalized.toolCall.id,
    toolName: finalized.toolCall.name,
    result: finalized.result,
    isError: finalized.isError,
  });
}

function createToolResultMessage(finalized: FinalizedToolCall): TimedToolResultMessage {
  const { durationMs } = finalized;
  return {
    role: "toolResult",
    toolCallId: finalized.toolCall.id,
    toolName: finalized.toolCall.name,
    content: finalized.result.content,
    // pi-ai 1.7 types the details as JSON; a tool may still attach anything, as before
    details: finalized.result.details as JsonValue | undefined,
    isError: finalized.isError,
    timestamp: Date.now(),
    ...(durationMs === undefined ? {} : { timing: { durationMs } }),
  };
}

async function emitToolResultMessage(
  toolResultMessage: ToolResultMessage,
  emit: LoopEventEmitter,
): Promise<void> {
  await emit({ type: "message_start", message: toolResultMessage });
  await emit({ type: "message_end", message: toolResultMessage });
}

async function executeToolCallsSequential(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  toolCalls: AgentToolCall[],
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: LoopEventEmitter,
): Promise<ToolBatch> {
  const finalizedCalls: FinalizedToolCall[] = [];
  const messages: ToolResultMessage[] = [];
  for (const toolCall of toolCalls) {
    const startedAt = Date.now();
    await emit({
      type: "tool_execution_start",
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      args: toolCall.arguments,
    });
    const preparation = await prepareToolCall(
      currentContext,
      assistantMessage,
      toolCall,
      config,
      signal,
    );
    let finalized: FinalizedToolCall;
    if (preparation.kind === "immediate") {
      finalized = {
        toolCall,
        result: preparation.result,
        isError: preparation.isError,
      };
    } else {
      const executed = await executePreparedToolCall(preparation, signal, emit);
      finalized = await finalizeExecutedToolCall(
        currentContext,
        assistantMessage,
        preparation,
        executed,
        config,
        signal,
      );
    }
    finalized = withStageDuration(finalized, startedAt, config);
    await emitToolExecutionEnd(finalized, emit);
    const toolResultMessage = createToolResultMessage(finalized);
    await emitToolResultMessage(toolResultMessage, emit);
    finalizedCalls.push(finalized);
    messages.push(toolResultMessage);
    if (signal?.aborted) {
      break;
    }
  }
  return { messages, terminate: shouldTerminateToolBatch(finalizedCalls) };
}

async function executeToolCallsParallel(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  toolCalls: AgentToolCall[],
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: LoopEventEmitter,
): Promise<ToolBatch> {
  const finalizedCalls: Array<FinalizedToolCall | (() => Promise<FinalizedToolCall>)> = [];
  for (const toolCall of toolCalls) {
    await emit({
      type: "tool_execution_start",
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      args: toolCall.arguments,
    });
    const preparation = await prepareToolCall(
      currentContext,
      assistantMessage,
      toolCall,
      config,
      signal,
    );
    if (preparation.kind === "immediate") {
      const finalized: FinalizedToolCall = withStageDuration(
        {
          toolCall,
          result: preparation.result,
          isError: preparation.isError,
        },
        Date.now(),
        config,
      );
      await emitToolExecutionEnd(finalized, emit);
      finalizedCalls.push(finalized);
      if (signal?.aborted) {
        break;
      }
      continue;
    }
    finalizedCalls.push(async () => {
      const startedAt = Date.now();
      const executed = await executePreparedToolCall(preparation, signal, emit);
      const finalized = await finalizeExecutedToolCall(
        currentContext,
        assistantMessage,
        preparation,
        executed,
        config,
        signal,
      );
      await emitToolExecutionEnd(finalized, emit);
      return withStageDuration(finalized, startedAt, config);
    });
    if (signal?.aborted) {
      break;
    }
  }
  const orderedFinalizedCalls = await Promise.all(
    finalizedCalls.map((entry) => (typeof entry === "function" ? entry() : Promise.resolve(entry))),
  );
  const messages: ToolResultMessage[] = [];
  for (const finalized of orderedFinalizedCalls) {
    const toolResultMessage = createToolResultMessage(finalized);
    await emitToolResultMessage(toolResultMessage, emit);
    messages.push(toolResultMessage);
  }
  return { messages, terminate: shouldTerminateToolBatch(orderedFinalizedCalls) };
}

/**
 * Execute the tool calls of an assistant message. Calls are prepared in order;
 * they run one at a time when the config says so or when any of them targets a
 * tool that must not run alongside others, and concurrently otherwise.
 */
export async function executeToolCalls(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: LoopEventEmitter,
): Promise<ToolBatch> {
  const toolCalls = assistantMessage.content.filter(
    (block): block is AgentToolCall => block.type === "toolCall",
  );
  const hasSequentialToolCall = toolCalls.some(
    (toolCall) =>
      currentContext.tools?.find((tool) => tool.name === toolCall.name)?.executionMode ===
      "sequential",
  );
  if (config.toolExecution === "sequential" || hasSequentialToolCall) {
    return executeToolCallsSequential(
      currentContext,
      assistantMessage,
      toolCalls,
      config,
      signal,
      emit,
    );
  }
  return executeToolCallsParallel(
    currentContext,
    assistantMessage,
    toolCalls,
    config,
    signal,
    emit,
  );
}
