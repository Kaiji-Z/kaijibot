/**
 * The agent loop: from a prompt (or a continuation) through model turns and
 * tool calls to the messages the run added.
 *
 * A run is a sequence of turns. Each turn is one model response followed by
 * the execution of the tool calls it made. Steering messages queued during a
 * turn are injected before the next model request; follow-up messages only
 * when the loop would otherwise stop.
 *
 * Ported from pi-agent-core 0.79.4 (`dist/agent-loop.js`, MIT License,
 * Copyright Mario Zechner, https://github.com/earendil-works/pi).
 */

import type { AssistantMessage, Context } from "@earendil-works/pi-ai/compat";
import { executeToolCalls, type LoopEventEmitter } from "./tool-runtime.js";
import { piAiStreamFn } from "./transport.js";
import type {
  AgentContext,
  AgentLoopConfig,
  AgentMessage,
  AgentToolCall,
  StageTiming,
  StreamSource,
  TimedAssistantMessage,
  ToolResultMessage,
} from "./types.js";

function isToolCall(block: AssistantMessage["content"][number]): block is AgentToolCall {
  return block.type === "toolCall";
}

/**
 * Clocks one model call for `AgentLoopConfig.stageTiming`. `prepMs` runs from
 * the end of the previous step (the run's start for the first call) to the
 * request leaving; `ttftMs` and `durationMs` run from the request leaving.
 */
function createStageTimer(prepStartedAt: number): {
  requestStarted: () => void;
  firstContent: () => void;
  finish: () => StageTiming;
} {
  let requestStartedAt = 0;
  let firstContentAt: number | null = null;
  return {
    requestStarted: () => {
      requestStartedAt = Date.now();
    },
    firstContent: () => {
      firstContentAt ??= Date.now();
    },
    finish: () => ({
      prepMs: requestStartedAt - prepStartedAt,
      ttftMs: firstContentAt === null ? null : firstContentAt - requestStartedAt,
      durationMs: Date.now() - requestStartedAt,
    }),
  };
}

/**
 * Start an agent loop with new prompt messages. The prompts are added to the
 * context and events are emitted for them. Returns the messages the run added.
 */
export async function runAgentLoop(
  prompts: AgentMessage[],
  context: AgentContext,
  config: AgentLoopConfig,
  emit: LoopEventEmitter,
  signal: AbortSignal | undefined,
  streamSource: StreamSource | undefined,
): Promise<AgentMessage[]> {
  const newMessages = [...prompts];
  const currentContext: AgentContext = {
    ...context,
    messages: [...context.messages, ...prompts],
  };
  await emit({ type: "agent_start" });
  await emit({ type: "turn_start" });
  for (const prompt of prompts) {
    await emit({ type: "message_start", message: prompt });
    await emit({ type: "message_end", message: prompt });
  }
  await runLoop(currentContext, newMessages, config, signal, emit, streamSource);
  return newMessages;
}

/**
 * Continue an agent loop from the current context without adding a message.
 * Used for retries and after compaction: the context already ends in a user
 * message or tool results. The last message must convert to one of those, or
 * the provider rejects the request.
 */
export async function runAgentLoopContinue(
  context: AgentContext,
  config: AgentLoopConfig,
  emit: LoopEventEmitter,
  signal: AbortSignal | undefined,
  streamSource: StreamSource | undefined,
): Promise<AgentMessage[]> {
  const lastMessage = context.messages.at(-1);
  if (!lastMessage) {
    throw new Error("Cannot continue: no messages in context");
  }
  if (lastMessage.role === "assistant") {
    throw new Error("Cannot continue from message role: assistant");
  }
  const newMessages: AgentMessage[] = [];
  const currentContext: AgentContext = { ...context };
  await emit({ type: "agent_start" });
  await emit({ type: "turn_start" });
  await runLoop(currentContext, newMessages, config, signal, emit, streamSource);
  return newMessages;
}

/** Main loop logic shared by `runAgentLoop` and `runAgentLoopContinue`. */
async function runLoop(
  initialContext: AgentContext,
  newMessages: AgentMessage[],
  initialConfig: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: LoopEventEmitter,
  streamSource: StreamSource | undefined,
): Promise<void> {
  let currentContext = initialContext;
  let config = initialConfig;
  let firstTurn = true;
  let stepCount = 0;
  let softBudgetReminderSent = false;
  // Check for steering messages at start (the user may have typed while waiting)
  let pendingMessages = (await config.getSteeringMessages?.()) ?? [];
  // The outer loop continues when follow-up messages arrive after the agent would stop
  for (;;) {
    let hasMoreToolCalls = true;
    // The inner loop processes tool calls and steering messages
    while (hasMoreToolCalls || pendingMessages.length > 0) {
      // The clock of the next model call starts once the previous step is over.
      const prepStartedAt = Date.now();
      if (!firstTurn) {
        await emit({ type: "turn_start" });
      } else {
        firstTurn = false;
      }
      // Inject pending messages before the next assistant response
      if (pendingMessages.length > 0) {
        for (const message of pendingMessages) {
          await emit({ type: "message_start", message });
          await emit({ type: "message_end", message });
          currentContext.messages.push(message);
          newMessages.push(message);
        }
        pendingMessages = [];
      }
      stepCount += 1;
      const stepConfig: AgentLoopConfig =
        config.routineStepsLowEffort &&
        stepCount >= 2 &&
        config.reasoning !== undefined &&
        config.reasoning !== "low" &&
        config.reasoning !== "minimal"
          ? { ...config, reasoning: "low" }
          : config;
      const message = await streamAssistantResponse(
        currentContext,
        stepConfig,
        signal,
        emit,
        streamSource,
        prepStartedAt,
      );
      newMessages.push(message);
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        await emit({ type: "turn_end", message, toolResults: [] });
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }
      const toolCalls = message.content.filter(isToolCall);
      const toolResults: ToolResultMessage[] = [];
      hasMoreToolCalls = false;
      if (toolCalls.length > 0) {
        const executedToolBatch = await executeToolCalls(
          currentContext,
          message,
          config,
          signal,
          emit,
        );
        toolResults.push(...executedToolBatch.messages);
        hasMoreToolCalls = !executedToolBatch.terminate;
        for (const result of toolResults) {
          currentContext.messages.push(result);
          newMessages.push(result);
        }
      }
      await emit({ type: "turn_end", message, toolResults });
      if (hasMoreToolCalls && config.stepBudget && stepCount >= config.stepBudget.hard) {
        const stopMessage: AssistantMessage = {
          role: "assistant",
          content: [
            {
              type: "text",
              text: `Step budget reached (${stepCount}/${config.stepBudget.hard} steps). Stopping here; some requested work remains unfinished.`,
            },
          ],
          api: config.model.api,
          provider: config.model.provider,
          model: config.model.id,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        };
        await emit({ type: "turn_start" });
        await emit({ type: "message_start", message: stopMessage });
        await emit({ type: "message_end", message: stopMessage });
        currentContext.messages.push(stopMessage);
        newMessages.push(stopMessage);
        await emit({ type: "turn_end", message: stopMessage, toolResults: [] });
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }
      const nextTurnSnapshot = await config.prepareNextTurn?.({
        message,
        toolResults,
        context: currentContext,
        newMessages,
      });
      if (nextTurnSnapshot) {
        currentContext = nextTurnSnapshot.context ?? currentContext;
        config = {
          ...config,
          model: nextTurnSnapshot.model ?? config.model,
          reasoning:
            nextTurnSnapshot.thinkingLevel === undefined
              ? config.reasoning
              : nextTurnSnapshot.thinkingLevel === "off"
                ? undefined
                : nextTurnSnapshot.thinkingLevel,
        };
      }
      if (
        await config.shouldStopAfterTurn?.({
          message,
          toolResults,
          context: currentContext,
          newMessages,
        })
      ) {
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }
      pendingMessages = (await config.getSteeringMessages?.()) ?? [];
      if (
        hasMoreToolCalls &&
        config.stepBudget &&
        !softBudgetReminderSent &&
        stepCount >= config.stepBudget.soft
      ) {
        softBudgetReminderSent = true;
        pendingMessages = [
          ...pendingMessages,
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `[Step budget reminder: ${stepCount}/${config.stepBudget.hard} steps used. Wrap up now, avoid starting new sub-tasks, and summarize what is completed and what remains unfinished.]`,
              },
            ],
            timestamp: Date.now(),
          },
        ];
      }
    }
    // The agent would stop here; check for follow-up messages
    const followUpMessages = (await config.getFollowUpMessages?.()) ?? [];
    if (followUpMessages.length > 0) {
      pendingMessages = followUpMessages;
      continue;
    }
    break;
  }
  await emit({ type: "agent_end", messages: newMessages });
}

/**
 * Stream one assistant response: transform the context, convert it for the
 * model, call the stream function and emit the message events as they arrive.
 */
async function streamAssistantResponse(
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: LoopEventEmitter,
  streamSource: StreamSource | undefined,
  prepStartedAt: number,
): Promise<AssistantMessage> {
  let messages = context.messages;
  if (config.transformContext) {
    messages = await config.transformContext(messages, signal);
  }
  const llmMessages = await config.convertToLlm(messages);
  const llmContext: Context = {
    systemPrompt: context.systemPrompt,
    messages: llmMessages,
    tools: context.tools,
  };
  const streamFunction = streamSource ?? piAiStreamFn;
  // Resolve the API key per call (it may be a short-lived token)
  const resolvedApiKey =
    (config.getApiKey ? await config.getApiKey(config.model.provider) : undefined) || config.apiKey;
  // With stage timing on, the final message carries its timings; off, it is the
  // stream's own object, untouched.
  const timer = config.stageTiming ? createStageTimer(prepStartedAt) : undefined;
  timer?.requestStarted();
  const response = await streamFunction(config.model, llmContext, {
    ...config,
    apiKey: resolvedApiKey,
    signal,
  });
  const finalize = (message: AssistantMessage): AssistantMessage => {
    if (!timer) {
      return message;
    }
    const timed: TimedAssistantMessage = { ...message, timing: timer.finish() };
    return timed;
  };
  let partialMessage: AssistantMessage | null = null;
  let addedPartial = false;
  for await (const event of response) {
    if (event.type !== "start" && event.type !== "done" && event.type !== "error") {
      timer?.firstContent();
    }
    switch (event.type) {
      case "start":
        partialMessage = event.partial;
        context.messages.push(partialMessage);
        addedPartial = true;
        await emit({ type: "message_start", message: { ...partialMessage } });
        break;
      case "text_start":
      case "text_delta":
      case "text_end":
      case "thinking_start":
      case "thinking_delta":
      case "thinking_end":
      case "toolcall_start":
      case "toolcall_delta":
      case "toolcall_end":
        if (partialMessage) {
          partialMessage = event.partial;
          context.messages[context.messages.length - 1] = partialMessage;
          await emit({
            type: "message_update",
            assistantMessageEvent: event,
            message: { ...partialMessage },
          });
        }
        break;
      case "done":
      case "error": {
        const finalMessage = finalize(await response.result());
        if (addedPartial) {
          context.messages[context.messages.length - 1] = finalMessage;
        } else {
          context.messages.push(finalMessage);
        }
        if (!addedPartial) {
          await emit({ type: "message_start", message: { ...finalMessage } });
        }
        await emit({ type: "message_end", message: finalMessage });
        return finalMessage;
      }
      default:
        break;
    }
  }
  // The stream ended without a done/error event; the final message is whatever it resolved to
  const finalMessage = finalize(await response.result());
  if (addedPartial) {
    context.messages[context.messages.length - 1] = finalMessage;
  } else {
    context.messages.push(finalMessage);
    await emit({ type: "message_start", message: { ...finalMessage } });
  }
  await emit({ type: "message_end", message: finalMessage });
  return finalMessage;
}
