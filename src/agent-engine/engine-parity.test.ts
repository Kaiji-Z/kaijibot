import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  registerInternalHook,
  unregisterInternalHook,
  type InternalHookEvent,
} from "../hooks/internal-hooks.js";
import {
  asRecord,
  eventsOf,
  replyTexts,
  runOutcome,
  sessionEntries,
  sessionEntry,
  sessionEntryTypes,
  sessionMessages,
  toolNames,
  wireMessages,
  wireRoles,
} from "./test-helpers/artifacts.js";
import {
  CONTEXT_OVERFLOW_TEXT,
  expectEngineOwnHeader,
  expectBuiltInBashAbsent,
  expectEmptyFileSessionWorks,
  expectHeaderOnlySessionWorks,
  expectRefusedAfterThreeCompactionAttempts,
  expectSessionRecoversAfterRefusal,
  expectUnansweredPromptIsDropped,
  expectSingleCompactionEntry,
  expectStageTiming,
  expectTurnRefusedWithoutHistory,
  expectNoStageTiming,
  precheckBudget,
  turnLogs,
} from "./test-helpers/engine-differences.js";
import {
  PARITY_DEFAULT_ALLOWED_TOOLS,
  PARITY_MODEL_ID,
  PARITY_PROVIDER_ID,
  PARITY_SESSION_ID,
  PARITY_SESSION_KEY,
  disposeParityHarness,
  type ScenarioArtifacts,
  type ScenarioTurn,
  runScenario,
  warmUpParityHarness,
} from "./test-helpers/run-scenario.js";
import * as scenarios from "./test-helpers/scenarios.js";
import type { ScenarioSpec } from "./test-helpers/scenarios.js";

const TEST_TIMEOUT_MS = 180_000;

/**
 * Tool-call ids as they come back on the wire: replayed history is sanitized
 * to strict alphanumerics for provider compatibility, so `call_alpha` travels
 * as `callalpha` while the session file and events keep the original id (F4).
 */
const wireId = (id: string): string => id.replaceAll(/[^a-zA-Z0-9]/gu, "");

const ABORTED_BY_SIGNAL_TEXT =
  "Request timed out before a response was generated. Please try again, or increase `agents.defaults.timeoutSeconds` in your config.";
const IDLE_TIMEOUT_TEXT =
  "The model did not produce a response before the LLM idle timeout. Please try again, or increase `agents.defaults.llm.idleTimeoutSeconds` in your config (set to 0 to disable).";
const YIELD_CONTEXT_SUFFIX =
  "\n\n[Context: The previous turn ended intentionally via sessions_yield while waiting for a follow-up event.]";

/** Writes raw artifacts for inspection when KAIJIBOT_PARITY_DUMP is a directory. */
async function dumpArtifacts(name: string, artifacts: ScenarioArtifacts): Promise<void> {
  const dir = process.env.KAIJIBOT_PARITY_DUMP;
  if (!dir) {
    return;
  }
  await fs.writeFile(path.join(dir, `${name}.json`), JSON.stringify(artifacts, null, 2));
}

async function run(name: string, spec: ScenarioSpec) {
  const artifacts = await runScenario(spec);
  await dumpArtifacts(name, artifacts);
  return artifacts;
}

/** Whether any turn logged the overflow precheck. */
function hasPrecheckLog(artifacts: ScenarioArtifacts): boolean {
  return turnLogs(artifacts).some((line) => line.includes("[context-overflow-precheck]"));
}

/** The system prompt of the first request of a scenario (normalized). */
function systemPromptOf(artifacts: ScenarioArtifacts, requestIndex = 0): string {
  return wireMessages(artifacts.requests[requestIndex]?.body)[0]?.content ?? "";
}

/** The index of the first message entry whose text is `text`; -1 when there is none. */
function messageEntryIndex(artifacts: ScenarioArtifacts, text: string): number {
  return artifacts.sessionEntries.findIndex((candidate) => {
    if (candidate.type !== "message") {
      return false;
    }
    const content = asRecord(candidate.message).content;
    return (
      Array.isArray(content) &&
      content.some((block: unknown) => {
        const record = asRecord(block);
        return record.type === "text" && record.text === text;
      })
    );
  });
}

/** The entry id of the first message whose text is `text`. */
function messageEntryId(artifacts: ScenarioArtifacts, text: string): string | undefined {
  const id = artifacts.sessionEntries[messageEntryIndex(artifacts, text)]?.id;
  return typeof id === "string" ? id : undefined;
}

/**
 * The context entries the runner stores ahead of the prompt whose text is
 * `text`: everything from the previous message or compaction up to it. They
 * move with the prompt, so a compaction's cut lands on the first of them.
 */
function contextEntriesBeforePrompt(
  artifacts: ScenarioArtifacts,
  text: string,
): Array<Record<string, unknown>> {
  const end = messageEntryIndex(artifacts, text);
  let start = end;
  while (start > 0) {
    const previous = artifacts.sessionEntries[start - 1];
    if (!previous || previous.type === "message" || previous.type === "compaction") {
      break;
    }
    start -= 1;
  }
  return start < 0 ? [] : artifacts.sessionEntries.slice(start, end);
}

/** Asserts the first message is KaijiBot's system prompt (acceptance §8, P1). */
function expectKaijiBotSystemPrompt(artifacts: ScenarioArtifacts): void {
  const system = systemPromptOf(artifacts);
  expect(system.startsWith("You are a personal assistant operating inside KaijiBot.")).toBe(true);
  expect(system).toContain("You are KaijiBot, a proactive AI personal assistant");
  expect(system).toContain("## Safety");
  expect(system).toContain("## Skills (mandatory)");
  // Hermetic: the scenario allowlists one bundled skill, so nothing from the
  // machine running the test can leak into the request.
  expect(system.match(/<skill>/gu)).toHaveLength(1);
  expect(system).toContain("<name>weather</name>");
}

function expectCleanRun(artifacts: ScenarioArtifacts): void {
  expect(artifacts.turns[0]?.error).toBeNull();
  expect(runOutcome(artifacts).aborted).toBe(false);
}

function expectLifecycle(artifacts: ScenarioArtifacts, turnIndex = 0): void {
  expect(eventsOf(artifacts, turnIndex, "lifecycle").map((event) => event.phase)).toEqual([
    "start",
    "end",
  ]);
}

/** Lifecycle phases of a turn, e.g. `["start"]` when it never reached its end. */
function lifecyclePhases(artifacts: ScenarioArtifacts, turnIndex = 0): unknown[] {
  return eventsOf(artifacts, turnIndex, "lifecycle").map((event) => event.phase);
}

/** The `agentMeta` of a turn's run result. */
function agentMetaOf(artifacts: ScenarioArtifacts, turnIndex = 0) {
  return runOutcome(artifacts, turnIndex).agentMeta;
}

/** Every event stream name of every turn, in order. */
function turnEventStreams(artifacts: ScenarioArtifacts): string[] {
  return artifacts.turns.flatMap((turn) => turn.events.map((event) => event.stream));
}

function expectPromptErrorEntry(artifacts: ScenarioArtifacts): void {
  const entry = sessionEntry(artifacts, "kaijibot:prompt-error");
  expect(entry.data).toMatchObject({
    runId: expect.stringMatching(/^parity-\d+$/u),
    sessionId: PARITY_SESSION_ID,
    provider: PARITY_PROVIDER_ID,
    model: PARITY_MODEL_ID,
    api: "openai-completions",
  });
}

/** What an abort mid-stream leaves behind, whichever entry point aborted. */
function expectAbortedMidStreamSession(artifacts: ScenarioArtifacts): void {
  // The partial text reached the client as a partial, never as a reply.
  expect(replyTexts(artifacts)).toEqual([]);
  expect(artifacts.turns[0]?.partialReplyTexts).toEqual(["partial text"]);
  expect(artifacts.turns[0]?.error).toBeNull();
  expect(lifecyclePhases(artifacts)).toEqual(["start"]);
  // The aborted assistant message keeps the partial text.
  expect(sessionMessages(artifacts)).toEqual([
    { role: "user", content: "abort me" },
    { role: "assistant", content: "partial text", stopReason: "aborted" },
  ]);
  expectPromptErrorEntry(artifacts);
  expect(sessionEntries(artifacts, "kaijibot:bootstrap-context:full")).toHaveLength(0);
}

describe("engine parity", () => {
  beforeAll(async () => {
    await warmUpParityHarness();
  }, TEST_TIMEOUT_MS);

  it("S1: plain text turn", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s1", scenarios.plainText());

    // Wire: one chat.completions request, KaijiBot's system prompt first.
    expect(artifacts.requests).toHaveLength(1);
    const request = artifacts.requests[0];
    expect(request?.method).toBe("POST");
    expect(request?.path).toBe("/v1/chat/completions");
    expect(request?.bearer).toBe("Bearer test");
    expect(request?.response).toBe("sse");
    expect(request?.clientAborted).toBe(false);
    // The loop offers exactly the tools the config allows.
    expect(toolNames(request?.body)).toEqual([...PARITY_DEFAULT_ALLOWED_TOOLS]);
    expectKaijiBotSystemPrompt(artifacts);
    expect(wireMessages(request?.body)[1]).toEqual({ role: "user", content: "hello parity" });

    // Gateway-facing outcome and events.
    expect(replyTexts(artifacts)).toEqual(["Hello from fake"]);
    expectCleanRun(artifacts);
    expectLifecycle(artifacts);
    expect(eventsOf(artifacts, 0, "assistant")).toMatchObject([
      { text: "Hello from fake", delta: "Hello from fake" },
    ]);
    expect(runOutcome(artifacts).payloads).toEqual([
      { text: "Hello from fake", replyToTag: false, replyToCurrent: false, audioAsVoice: false },
    ]);
    expect(runOutcome(artifacts).agentMeta).toMatchObject({
      sessionId: PARITY_SESSION_ID,
      provider: PARITY_PROVIDER_ID,
      model: PARITY_MODEL_ID,
      usage: { input: 20, output: 7, total: 27 },
    });

    // Session file: JSONL v3 with the turn persisted in order.
    expect(artifacts.sessionFileExists).toBe(true);
    expect(artifacts.sessionEntries[0]).toMatchObject({
      type: "session",
      version: 3,
      id: PARITY_SESSION_ID,
      cwd: artifacts.paths.workspaceDir,
    });
    expect(sessionMessages(artifacts)).toEqual([
      { role: "user", content: "hello parity" },
      { role: "assistant", content: "Hello from fake", stopReason: "stop" },
    ]);
    expect(sessionEntryTypes(artifacts)).toEqual([
      "session",
      "model_change",
      "thinking_level_change",
      "custom",
      "message",
      "message",
      "custom",
    ]);
    expect(sessionEntries(artifacts, "model-snapshot")).toHaveLength(1);
    expect(sessionEntries(artifacts, "kaijibot:bootstrap-context:full")).toHaveLength(1);
  });

  it("S2: single tool call", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s2", scenarios.singleToolCall());
    const requests = artifacts.requests;

    // Wire: the tool result is fed back before the second request.
    expect(requests).toHaveLength(2);
    const first = wireMessages(requests[0]?.body);
    expect(wireRoles(requests[0]?.body)).toEqual(["system", "user"]);
    expect(first[1]?.content).toBe("Read alpha.txt and tell me the marker");
    expectKaijiBotSystemPrompt(artifacts);

    const second = wireMessages(requests[1]?.body);
    expect(second.slice(0, 2)).toEqual(first);
    expect(second[2]?.role).toBe("assistant");
    expect(second[2]?.content).toBe("");
    expect(second[2]?.tool_calls).toMatchObject([
      {
        id: wireId("call_alpha"),
        function: { name: "read", arguments: expect.any(String) },
      },
    ]);
    expect(JSON.parse(second[2]?.tool_calls?.[0]?.function.arguments ?? "{}")).toEqual({
      path: expect.stringMatching(/alpha\.txt$/u),
    });
    expect(second[3]).toMatchObject({ role: "tool", tool_call_id: wireId("call_alpha") });
    expect(second[3]?.content).toBe("PARITY-ALPHA-3c91\n");
    expect(second).toHaveLength(4);

    // Gateway-facing outcome and events.
    expect(replyTexts(artifacts)).toEqual(["The marker is PARITY-ALPHA-3c91"]);
    expectCleanRun(artifacts);
    expectLifecycle(artifacts);
    expect(eventsOf(artifacts, 0, "tool")).toMatchObject([
      { phase: "start", name: "read", toolCallId: "call_alpha" },
      { phase: "result", name: "read", toolCallId: "call_alpha" },
    ]);
    expect(runOutcome(artifacts).agentMeta).toMatchObject({
      usage: { input: 40, output: 14 },
      lastCallUsage: { input: 20, output: 7 },
    });

    // Session file keeps the original (unsanitized) tool-call id.
    expect(sessionMessages(artifacts)).toEqual([
      { role: "user", content: "Read alpha.txt and tell me the marker" },
      {
        role: "assistant",
        content: "",
        stopReason: "toolUse",
        toolCalls: [{ id: "call_alpha", name: "read", arguments: expect.any(Object) }],
      },
      { role: "toolResult", content: "PARITY-ALPHA-3c91\n" },
      { role: "assistant", content: "The marker is PARITY-ALPHA-3c91", stopReason: "stop" },
    ]);
    expect(sessionEntryTypes(artifacts)).toEqual([
      "session",
      "model_change",
      "thinking_level_change",
      "custom",
      "message",
      "message",
      "message",
      "message",
      "custom",
    ]);
  });

  it("S3: multi-step and parallel tool calls", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s3", scenarios.multiToolCalls());

    expect(artifacts.requests).toHaveLength(3);
    const second = wireMessages(artifacts.requests[1]?.body);
    expect(second[2]?.tool_calls?.map((call) => call.id)).toEqual([
      wireId("call_alpha"),
      wireId("call_beta"),
    ]);
    const secondToolResults = second.filter((message) => message.role === "tool");
    expect(secondToolResults.map((message) => message.tool_call_id)).toEqual([
      wireId("call_alpha"),
      wireId("call_beta"),
    ]);
    expect(secondToolResults[1]?.content).toBe("PARITY-BETA-8d27\n");

    const third = wireMessages(artifacts.requests[2]?.body);
    expect(third.slice(0, second.length)).toEqual(second);
    const thirdToolResults = third.filter((message) => message.role === "tool");
    expect(thirdToolResults.map((message) => message.tool_call_id)).toEqual([
      wireId("call_alpha"),
      wireId("call_beta"),
      wireId("call_gamma"),
    ]);
    expect(thirdToolResults[2]?.content).toBe("PARITY-GAMMA-e540\n");

    expect(replyTexts(artifacts)).toEqual(["Summary: alpha, beta, gamma"]);
    expectCleanRun(artifacts);
    expectLifecycle(artifacts);
    expect(eventsOf(artifacts, 0, "tool").map((event) => [event.phase, event.name])).toEqual([
      ["start", "read"],
      ["start", "read"],
      ["result", "read"],
      ["result", "read"],
      ["start", "read"],
      ["result", "read"],
    ]);
    expect(sessionMessages(artifacts).map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "toolResult",
      "assistant",
      "toolResult",
      "assistant",
    ]);
  });

  it("S4: mid-turn steer", { timeout: TEST_TIMEOUT_MS }, async () => {
    const { spec, state } = scenarios.steerMidTurn();
    const artifacts = await run("s4", spec);

    expect(state.queued).toBe(true);
    expect(artifacts.requests).toHaveLength(2);
    // The steer becomes a user message right after the pending tool results.
    const second = wireMessages(artifacts.requests[1]?.body);
    expect(wireRoles(artifacts.requests[1]?.body)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "user",
    ]);
    expect(second[4]).toEqual({ role: "user", content: "STEER-NOTE: also mention beta" });
    expect(replyTexts(artifacts)).toEqual(["Task done"]);
    expectCleanRun(artifacts);
    expectLifecycle(artifacts);
    expect(sessionMessages(artifacts).map((message) => [message.role, message.content])).toEqual([
      ["user", "Start the task"],
      ["assistant", ""],
      ["toolResult", "PARITY-ALPHA-3c91\n"],
      ["user", "STEER-NOTE: also mention beta"],
      ["assistant", "Task done"],
    ]);
  });

  it("S5a: abort by run abortSignal mid-stream", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s5a", scenarios.abortBySignalMidStream());

    expect(artifacts.requests).toHaveLength(1);
    expect(artifacts.requests[0]?.clientAborted).toBe(true);
    // The run-level signal is the timeout path: it reports a timeout payload.
    expect(runOutcome(artifacts).payloads).toEqual([
      { text: ABORTED_BY_SIGNAL_TEXT, isError: true },
    ]);
    expect(runOutcome(artifacts).aborted).toBe(true);
    expectAbortedMidStreamSession(artifacts);
  });

  it("S5b: abort by gateway mid-stream", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s5b", scenarios.abortByGatewayMidStream());

    expect(artifacts.requests).toHaveLength(1);
    expect(artifacts.requests[0]?.clientAborted).toBe(true);
    // A user abort produces no reply payload at all.
    expect(runOutcome(artifacts).payloads).toBeUndefined();
    expect(runOutcome(artifacts).aborted).toBe(true);
    expectAbortedMidStreamSession(artifacts);
  });

  it("S5c: abort by gateway during a tool call", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s5c", scenarios.abortDuringTool());
    const turn = artifacts.turns[0];

    expect(artifacts.requests).toHaveLength(1);
    expect(artifacts.requests[0]?.clientAborted).toBe(false);
    expect(toolNames(artifacts.requests[0]?.body)).toContain("exec");
    expect(runOutcome(artifacts).payloads).toBeUndefined();
    expect(runOutcome(artifacts)).toMatchObject({ aborted: true, stopReason: "toolUse" });
    expect(replyTexts(artifacts)).toEqual([]);
    // The abort interrupts the running command instead of waiting for it.
    expect(turn?.durationMs).toBeLessThan(10_000);
    expect(turn?.error).toBeNull();
    expect(eventsOf(artifacts, 0, "lifecycle").map((event) => event.phase)).toEqual(["start"]);
    expect(sessionMessages(artifacts)).toEqual([
      { role: "user", content: "run the long command" },
      {
        role: "assistant",
        content: "",
        stopReason: "toolUse",
        toolCalls: [{ id: "call_sleep", name: "exec", arguments: { command: "sleep 20" } }],
      },
      { role: "toolResult", content: "Command aborted by signal SIGTERM" },
      { role: "assistant", content: "", stopReason: "aborted" },
    ]);
    expectPromptErrorEntry(artifacts);
  });

  it("S6: idle timeout", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s6", scenarios.idleTimeout());
    const turn = artifacts.turns[0];

    expect(artifacts.requests).toHaveLength(1);
    expect(artifacts.requests[0]?.clientAborted).toBe(true);
    expect(runOutcome(artifacts).payloads).toEqual([{ text: IDLE_TIMEOUT_TEXT, isError: true }]);
    expect(runOutcome(artifacts).aborted).toBe(true);
    // Fired after the 1s idle timeout, long before the stream would have resumed.
    expect(turn?.durationMs).toBeGreaterThanOrEqual(1_000);
    expect(turn?.durationMs).toBeLessThan(6_000);
    expect(turn?.error).toBeNull();
    // The streamed partial reached the client but is not what gets persisted.
    expect(replyTexts(artifacts)).toEqual([]);
    expect(turn?.partialReplyTexts).toEqual(["first chunk"]);
    expect(sessionMessages(artifacts)).toEqual([
      { role: "user", content: "go quiet mid-stream" },
      { role: "assistant", content: "", stopReason: "aborted" },
    ]);
    const promptError = sessionEntry(artifacts, "kaijibot:prompt-error");
    expect(String(asRecord(promptError.data).error)).toContain("LLM idle timeout (1s)");
  });

  it("S7: model HTTP error", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s7", scenarios.modelHttpError());

    // One attempt plus three retries, each waiting about twice as long.
    expect(artifacts.requests).toHaveLength(4);
    expect(artifacts.requests.map((request) => request.response)).toEqual([
      "http_error",
      "http_error",
      "http_error",
      "http_error",
    ]);
    const gaps = artifacts.requests
      .slice(1)
      .map((request, index) => request.receivedAt - (artifacts.requests[index]?.receivedAt ?? 0));
    gaps.forEach((gap, index) => {
      const scale = 2 ** index;
      expect(gap).toBeGreaterThanOrEqual(1_900 * scale);
      expect(gap).toBeLessThanOrEqual(4_500 * scale);
    });

    // The last failure is reported as an error payload; nothing is a reply.
    // The text is the transport's, not the loop's: pi-ai formats a provider
    // error as `<status>: <body>` since 1.7.0 (before: the SDK's `500 <message>`).
    expect(runOutcome(artifacts).payloads).toEqual([
      {
        text: '500: {"message":"parity boom","type":"server_error"}',
        isError: true,
        audioAsVoice: false,
      },
    ]);
    expect(runOutcome(artifacts)).toMatchObject({ aborted: false, stopReason: "error" });
    expect(replyTexts(artifacts)).toEqual([]);
    expect(artifacts.turns[0]?.error).toBeNull();
    expect(eventsOf(artifacts, 0, "lifecycle").map((event) => event.phase)).toEqual([
      "start",
      "error",
      "start",
      "error",
      "start",
      "error",
      "start",
      "error",
    ]);
    // Every failed attempt leaves an error assistant message in the session.
    expect(sessionMessages(artifacts).map((message) => [message.role, message.stopReason])).toEqual(
      [
        ["user", undefined],
        ["assistant", "error"],
        ["assistant", "error"],
        ["assistant", "error"],
        ["assistant", "error"],
      ],
    );
  });

  it.each([
    ["s8a", "slash command", "/help please"],
    ["s8b", "unknown skill command", "/skill:no-such-skill do it"],
    ["s8c", "unknown template braces", "{{no_such_template}} hi"],
    ["s8d", "known skill command", "/skill:weather in Shanghai"],
  ])(
    "S8 (%s): implicit prompt handling — %s",
    { timeout: TEST_TIMEOUT_MS },
    async (name, _label, prompt) => {
      const artifacts = await run(name, scenarios.plainText(prompt));

      // Nothing is expanded in the embedded runner: `/`-prefixed commands,
      // `/skill:` and `{{template}}` all reach the model verbatim. Command
      // handling happens upstream of the engine (F8).
      expect(artifacts.requests).toHaveLength(1);
      expect(wireMessages(artifacts.requests[0]?.body)[1]).toEqual({
        role: "user",
        content: prompt,
      });
      expect(replyTexts(artifacts)).toEqual(["Hello from fake"]);
      expect(sessionMessages(artifacts)[0]).toEqual({ role: "user", content: prompt });
    },
  );

  it("S9: unknown tool call", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s9", scenarios.unknownToolCall());

    // The failed call is not replayed: the follow-up request is a clean
    // system + user pair, and the session keeps only the error result (F3).
    expect(artifacts.requests).toHaveLength(2);
    expect(wireRoles(artifacts.requests[1]?.body)).toEqual(["system", "user"]);
    expect(replyTexts(artifacts)).toEqual(["Recovered"]);
    expectCleanRun(artifacts);
    expectLifecycle(artifacts);
    expect(eventsOf(artifacts, 0, "tool")).toMatchObject([
      { phase: "start", name: "no_such_tool", toolCallId: "call_unknown" },
      { phase: "result", name: "no_such_tool", toolCallId: "call_unknown", isError: true },
    ]);
    expect(sessionMessages(artifacts)).toEqual([
      { role: "user", content: "do the thing" },
      { role: "toolResult", content: "Tool no_such_tool not found" },
      { role: "assistant", content: "Recovered", stopReason: "stop" },
    ]);
  });

  it("S10: end-of-turn threshold compaction", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s10", scenarios.endOfTurnCompaction());
    const requests = artifacts.requests;

    // Wire: the first turn is a plain exchange.
    expect(toolNames(requests[0]?.body)).toEqual([...PARITY_DEFAULT_ALLOWED_TOOLS]);

    // Turn 1 answers, then the engine summarizes the turn it just completed: the
    // reported context (20100) exceeds contextWindow - 16384. Nothing can be
    // cut from a single exchange, so the summary describes an empty conversation
    // and the whole history stays in the context.
    expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([2, 1, 1]);
    expect(toolNames(requests[1]?.body)).toEqual([]);
    expect(requests[1]?.body?.max_completion_tokens).toBe(4096);
    expect(systemPromptOf(artifacts, 1)).toMatch(/^You are a context summarization assistant\./u);
    expect(wireMessages(requests[1]?.body)[1]?.content).toContain(
      "<conversation>\n\n</conversation>",
    );
    expect(artifacts.turns.map((_, index) => replyTexts(artifacts, index))).toEqual([
      ["First answer"],
      ["Second answer"],
      ["Third answer"],
    ]);
    expect(artifacts.turns.map((turn) => turn.error)).toEqual([null, null, null]);
    expect(agentMetaOf(artifacts, 0)).toMatchObject({ promptTokens: 20_000 });
    // The engine's own compaction is not counted as an automatic one.
    expect(
      artifacts.turns.map((_, index) => agentMetaOf(artifacts, index)?.compactionCount),
    ).toEqual([undefined, undefined, undefined]);

    // The compaction entry sits between turn 1's reply and its bootstrap marker.
    expect(sessionEntryTypes(artifacts)).toEqual([
      "session",
      "model_change",
      "thinking_level_change",
      "custom",
      "message",
      "message",
      "compaction",
      "custom",
      "custom",
      "message",
      "message",
      "custom",
      "custom",
      "message",
      "message",
      "custom",
    ]);
    expectSingleCompactionEntry(artifacts, {
      summary: scenarios.SUMMARY_REPLY,
      tokensBefore: 20_100,
    });

    // Every later request carries the summary ahead of the untouched history.
    const summaryMessage =
      "The conversation history before this point was compacted into the following summary:\n\n" +
      `<summary>\n${scenarios.SUMMARY_REPLY}\n</summary>`;
    const prefix = [
      ["system", systemPromptOf(artifacts)],
      ["user", summaryMessage],
      ["user", "first question"],
      ["assistant", "First answer"],
    ];
    expect(
      wireMessages(requests[2]?.body).map((message) => [message.role, message.content]),
    ).toEqual([...prefix, ["user", "second question"]]);
    expect(
      wireMessages(requests[3]?.body).map((message) => [message.role, message.content]),
    ).toEqual([
      ...prefix,
      ["user", "second question"],
      ["assistant", "Second answer"],
      ["user", "third question"],
    ]);

    // The prompt that follows a compaction is not compacted again by the
    // overflow precheck, and no compaction event reaches the gateway (F13).
    expect(hasPrecheckLog(artifacts)).toBe(false);
    for (const index of artifacts.turns.keys()) {
      expectLifecycle(artifacts, index);
    }
    expect(turnEventStreams(artifacts)).not.toContain("compaction");
  });

  it(
    "S10b: a model window too small for the system prompt refuses every turn",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run("s10b", scenarios.contextOverflow());

      // The precheck runs on the configured reserve.
      const reserveTokens = 14_000;
      const promptBudget = precheckBudget(16_000, reserveTokens);

      // Both turns are refused before any model request, with the same
      // message; nothing is ever sent and nothing is persisted.
      expect(artifacts.requests).toHaveLength(0);
      for (const index of artifacts.turns.keys()) {
        expect(runOutcome(artifacts, index).payloads).toEqual([
          { text: CONTEXT_OVERFLOW_TEXT, isError: true },
        ]);
        expect(replyTexts(artifacts, index)).toEqual([]);
        expect(artifacts.turns[index]?.error).toBeNull();
        expect(artifacts.turns[index]?.logs).toEqual(
          expect.arrayContaining([
            expect.stringMatching(
              /low context window: parity\/parity-model ctx=16000 \(warn<32000\) source=modelsConfig/u,
            ),
            expect.stringMatching(
              new RegExp(
                `\\[context-overflow-precheck\\].*route=compact_only estimatedPromptTokens=\\d+ ` +
                  `promptBudgetBeforeReserve=${promptBudget} .*reserveTokens=${reserveTokens}`,
                "u",
              ),
            ),
            expect.stringMatching(
              /auto-compaction failed for parity\/parity-model: no real conversation messages/u,
            ),
          ]),
        );
      }
      expect(sessionMessages(artifacts)).toEqual([]);
      // The refusal leaves the engine's own header in place: a generated id
      // instead of the requested one, and the process cwd instead of the
      // workspace.
      expectEngineOwnHeader(artifacts);
    },
  );

  it("S10c: preemptive compaction", { timeout: TEST_TIMEOUT_MS }, async () => {
    const spec = scenarios.preemptiveCompaction();
    if (Array.isArray(spec.turns)) {
      // The loop keeps the configured reserve (budget 8000): the engine
      // compacts when the first turn ends and the runner on every attempt, so
      // four summaries are requested, not one.
      const [firstTurn, secondTurn] = spec.turns as [ScenarioTurn, ScenarioTurn];
      const summary = (): ReturnType<typeof scenarios.textScript> =>
        scenarios.textScript(scenarios.SUMMARY_REPLY);
      spec.turns = [
        { ...firstTurn, scripts: [...firstTurn.scripts, summary()] },
        { ...secondTurn, scripts: [summary(), summary(), summary()] },
      ];
    }
    const artifacts = await run("s10c", spec);

    expectRefusedAfterThreeCompactionAttempts(artifacts);
  });

  it(
    "S10d: a reserve that leaves no room for the system prompt refuses every turn",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run("s10d", scenarios.configuredReserveIgnored());

      // The configured reserve of 30000 reaches the precheck: 2000 tokens are
      // left for a prompt whose system prompt alone costs more, so every
      // turn is refused before any model request.
      expect(artifacts.requests).toHaveLength(0);
      for (const index of artifacts.turns.keys()) {
        expectTurnRefusedWithoutHistory(artifacts, index, {
          contextWindowTokens: 32_000,
          reserveTokens: 30_000,
        });
      }
      expectEngineOwnHeader(artifacts);
    },
  );

  it(
    "S10e: a refused turn on a fresh session leaves the session usable",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run("s10e", scenarios.overflowRefusalBricksSession());

      // The next turn is answered and the session is persisted.
      expectSessionRecoversAfterRefusal(artifacts);
    },
  );

  it("S11a: pre-existing header-only session file", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s11a", scenarios.headerOnlySessionFile());

    // The session becomes usable and keeps the header it was given.
    expectHeaderOnlySessionWorks(artifacts);
  });

  it(
    "S11b: pre-existing session file holding an unanswered user prompt",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run("s11b", scenarios.unansweredUserMessageSessionFile());

      expectUnansweredPromptIsDropped(artifacts);
    },
  );

  it("S11c: pre-existing empty session file", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s11c", scenarios.emptySessionFile());

    expectEmptyFileSessionWorks(artifacts);
  });

  it("S12: transient run leaves no session file", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s12", scenarios.transientRun());

    expect(replyTexts(artifacts)).toEqual(["Transient reply"]);
    expectCleanRun(artifacts);
    expect(artifacts.sessionFileExists).toBe(false);
    // A transient run reports a throwaway session id, never the real one.
    expect(runOutcome(artifacts).agentMeta.sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
    );
    expect(runOutcome(artifacts).agentMeta.sessionId).not.toBe(PARITY_SESSION_ID);
  });

  it("S13: sessions_yield ends the turn", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s13", scenarios.sessionsYield());

    expect(artifacts.requests).toHaveLength(1);
    expect(toolNames(artifacts.requests[0]?.body)).toContain("sessions_yield");
    // The turn ends without a reply; nothing is streamed afterwards.
    expect(runOutcome(artifacts).payloads).toBeUndefined();
    expect(runOutcome(artifacts)).toMatchObject({ aborted: false, stopReason: "end_turn" });
    expect(replyTexts(artifacts)).toEqual([]);
    expect(artifacts.turns[0]?.error).toBeNull();
    expectLifecycle(artifacts);
    expect(eventsOf(artifacts, 0, "tool")).toMatchObject([
      { phase: "start", name: "sessions_yield", toolCallId: "call_yield" },
      { phase: "result", name: "sessions_yield", toolCallId: "call_yield", isError: false },
    ]);
    expect(sessionMessages(artifacts)).toEqual([
      { role: "user", content: "wait for the subagent" },
      {
        role: "assistant",
        content: "",
        stopReason: "toolUse",
        toolCalls: [
          {
            id: "call_yield",
            name: "sessions_yield",
            arguments: { message: "waiting for subagent" },
          },
        ],
      },
      { role: "toolResult", content: scenarios.YIELD_RESULT_TEXT },
    ]);
    // A hidden context note is appended for the follow-up event's turn.
    const yieldNote = artifacts.sessionEntries.at(-1);
    expect(yieldNote).toMatchObject({
      type: "custom_message",
      customType: "kaijibot.sessions_yield",
      content: `waiting for subagent${YIELD_CONTEXT_SUFFIX}`,
      display: false,
    });
    expect(sessionEntries(artifacts, "kaijibot:bootstrap-context:full")).toHaveLength(0);
  });

  it("S14: missing API key", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s14", scenarios.missingApiKey());

    expect(artifacts.requests).toHaveLength(0);
    expect(artifacts.sessionFileExists).toBe(false);
    // The caller maps this exact wording to the user-facing hint
    // (buildMissingApiKeyFailureText in agent-runner-execution.ts).
    expect(artifacts.turns[0]?.error?.message).toMatch(
      /^No API key found for provider "parity"\. /u,
    );
  });

  it("S15: request prefix is stable across turns", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run("s15", scenarios.prefixStability());

    expect(artifacts.requests).toHaveLength(2);
    const first = wireMessages(artifacts.requests[0]?.body);
    const second = wireMessages(artifacts.requests[1]?.body);
    // Turn 2's request is turn 1's request plus the exchange and the new prompt.
    expect(second.slice(0, 3)).toEqual([...first, { role: "assistant", content: "First answer" }]);
    expect(second[3]).toEqual({ role: "user", content: "second question" });
    expect(replyTexts(artifacts, 0)).toEqual(["First answer"]);
    expect(replyTexts(artifacts, 1)).toEqual(["Second answer"]);
    expect(sessionEntryTypes(artifacts)).toEqual([
      "session",
      "model_change",
      "thinking_level_change",
      "custom",
      "message",
      "message",
      "custom",
      "custom",
      "message",
      "message",
      "custom",
    ]);
  });

  it(
    "S16: a tool outside the configured list is neither offered nor executed",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const { spec, state } = scenarios.builtInBashTool();
      const artifacts = await run("s16", spec);

      // The loop offers exactly the configured tools: `bash` is not among them.
      expectBuiltInBashAbsent(artifacts, state);
    },
  );

  it(
    "S17: the compaction safeguard summarizes instead of the engine",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run("s17", scenarios.safeguardCompaction());

      // Five answers, a turn that asks for two summaries when it ends, an answer.
      expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([1, 1, 1, 1, 1, 3, 1]);
      expect(replyTexts(artifacts, 5)).toEqual(["Sixth answer"]);
      const summaryRequests = artifacts.turns[5]?.requests.slice(1) ?? [];
      for (const request of summaryRequests) {
        expect(toolNames(request.body)).toEqual([]);
        expect(request.response).toBe("sse");
        expect(request.body.max_completion_tokens).toBe(4096);
      }
      const [historySummary, prefixSummary] = summaryRequests.map((request) =>
        wireMessages(request.body),
      );
      // The safeguard's instructions, where the engine would send its own prompt
      for (const messages of [historySummary, prefixSummary]) {
        expect(messages[0]?.content).toMatch(/^You are a context summarization assistant\./u);
        expect(messages[1]?.content).toContain(
          "Produce a compact, factual summary with these exact section headings:\n## Decisions\n## Open TODOs\n## Constraints/Rules\n## Pending user asks\n## Exact identifiers",
        );
        expect(messages[1]?.content).toContain(
          "Preserve all opaque identifiers exactly as written",
        );
      }
      // The cut point is the long reply. Of the history before it, the three
      // latest exchanges are kept verbatim and the first is summarized; the long
      // reply is the prefix of the turn that was split.
      expect(historySummary[1]?.content).toContain(
        "<conversation>\n[User]: first question\n\n[Assistant]: First answer\n</conversation>",
      );
      expect(historySummary[1]?.content).not.toContain("second question");
      expect(prefixSummary[1]?.content).toContain(
        "<conversation>\n[User]: fifth question\n</conversation>",
      );
      expect(prefixSummary[1]?.content).toContain(
        "This summary covers the prefix of a split turn.",
      );

      const compaction = sessionEntry(artifacts, "compaction");
      expect(compaction).toMatchObject({
        summary: [
          scenarios.SAFEGUARD_SUMMARY_REPLY,
          "",
          "**Turn Context (split turn):**",
          "",
          scenarios.SAFEGUARD_SUMMARY_REPLY,
          "",
          "## Recent turns preserved verbatim",
          "- User: second question",
          "- Assistant: Second answer",
          "- User: third question",
          "- Assistant: Third answer",
          "- User: fourth question",
          "- Assistant: Fourth answer",
        ].join("\n"),
        firstKeptEntryId: messageEntryId(artifacts, scenarios.SAFEGUARD_LONG_REPLY),
        tokensBefore: 32_100,
        fromHook: true,
        details: { readFiles: [], modifiedFiles: [] },
      });

      // The conversation continues from the summary: the preserved exchanges are
      // gone from the context, the long reply and what followed it stay.
      const lastRequest = wireMessages(artifacts.requests.at(-1)?.body);
      expect(lastRequest.map((message) => message.role)).toEqual([
        "system",
        "user",
        "assistant",
        "user",
        "assistant",
        "user",
      ]);
      expect(lastRequest[1]?.content).toContain(
        "The conversation history before this point was compacted into the following summary",
      );
      expect(lastRequest[1]?.content).toContain(`<summary>\n${compaction.summary}\n</summary>`);
      expect(lastRequest[2]?.content).toBe(scenarios.SAFEGUARD_LONG_REPLY);
      expect(lastRequest.slice(3).map((message) => [message.role, message.content])).toEqual([
        ["user", "sixth question"],
        ["assistant", "Sixth answer"],
        ["user", "seventh question"],
      ]);
      expect(replyTexts(artifacts, 6)).toEqual(["Seventh answer"]);
      // The engine's own compaction is not counted.
      expect(agentMetaOf(artifacts, 5).compactionCount).toBeUndefined();
    },
  );

  it("S18: write, edit and read a file", { timeout: TEST_TIMEOUT_MS }, async () => {
    const { spec, state } = scenarios.fileToolsRoundTrip();
    const artifacts = await run("s18", spec);
    const file = path.join(artifacts.paths.workspaceDir, "notes", "todo.txt");
    const written = `Successfully wrote ${scenarios.FILE_TOOLS_ORIGINAL.length} bytes to ${file}`;
    const replaced = `Successfully replaced 1 block(s) in ${file}.`;
    const prompt = "Create notes/todo.txt, fix its second line, then read it back";

    // Wire: the tools of the allowlist, in its order.
    expect(toolNames(artifacts.requests[0]?.body)).toEqual(["read", "edit", "write"]);
    expect(artifacts.requests).toHaveLength(4);
    // The request that produces the final answer carries the three tool results.
    const last = wireMessages(artifacts.requests[3]?.body);
    expect(last.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "assistant",
      "tool",
      "assistant",
      "tool",
    ]);
    expect(
      last.filter((message) => message.role === "tool").map((message) => message.content),
    ).toEqual([written, replaced, scenarios.FILE_TOOLS_EDITED]);

    // The tools did their work on disk.
    expect(state.fileContent).toBe(scenarios.FILE_TOOLS_EDITED);

    // Gateway-facing outcome and events.
    expect(replyTexts(artifacts)).toEqual([scenarios.FILE_TOOLS_REPLY]);
    expectCleanRun(artifacts);
    expectLifecycle(artifacts);
    expect(eventsOf(artifacts, 0, "tool")).toMatchObject([
      { phase: "start", name: "write", toolCallId: "call_write" },
      { phase: "result", name: "write", toolCallId: "call_write" },
      { phase: "start", name: "edit", toolCallId: "call_edit" },
      { phase: "result", name: "edit", toolCallId: "call_edit" },
      { phase: "start", name: "read", toolCallId: "call_read" },
      { phase: "result", name: "read", toolCallId: "call_read" },
    ]);

    // Session file keeps the three calls and what the tools answered.
    const toolUse = (id: string, name: "write" | "edit" | "read") => ({
      role: "assistant",
      content: "",
      stopReason: "toolUse",
      toolCalls: [{ id, name, arguments: expect.any(Object) }],
    });
    expect(sessionMessages(artifacts)).toEqual([
      { role: "user", content: prompt },
      toolUse("call_write", "write"),
      { role: "toolResult", content: written },
      toolUse("call_edit", "edit"),
      { role: "toolResult", content: replaced },
      toolUse("call_read", "read"),
      { role: "toolResult", content: scenarios.FILE_TOOLS_EDITED },
      { role: "assistant", content: scenarios.FILE_TOOLS_REPLY, stopReason: "stop" },
    ]);
  });

  it(
    "S19: compaction thresholds from the settings file",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      // Control: without the file the first turn's 12.1k stay under the 15.6k
      // the default 16k reserve draws, so the engine does not summarize that
      // turn. KaijiBot's overflow precheck does before the second one, whose
      // prompt it estimates at 18k.
      const control = await run("s19-control", scenarios.settingsFileCompactionControl());
      expect(control.turns.map((turn) => turn.requests.length)).toEqual([1, 2, 1]);
      expect(control.turns[1]?.logs).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /\[context-overflow-precheck\].*route=compact_only .*reserveTokens=16384 /u,
          ),
        ]),
      );
      expect(systemPromptOf(control, 1)).toMatch(/^You are a context summarization assistant\./u);

      const { spec, state } = scenarios.settingsFileCompaction();
      const artifacts = await run("s19", spec);
      const requests = artifacts.requests;
      // The engine's own summary made the precheck unnecessary.
      expect(hasPrecheckLog(artifacts)).toBe(false);

      // Wire: with the file's 20k reserve the 32k window leaves 12k, and the
      // 12.1k the first turn reports is over it. The engine summarizes the turn
      // it just completed; nothing can be cut from a single exchange, so the
      // summary describes an empty conversation and the whole history stays.
      expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([2, 1, 1]);
      expect(agentMetaOf(artifacts, 0)).toMatchObject({ promptTokens: 12_000 });
      expect(toolNames(requests[1]?.body)).toEqual([]);
      expect(systemPromptOf(artifacts, 1)).toMatch(/^You are a context summarization assistant\./u);
      expect(wireMessages(requests[1]?.body)[1]?.content).toContain(
        "<conversation>\n\n</conversation>",
      );
      expect(artifacts.turns.map((_, index) => replyTexts(artifacts, index))).toEqual([
        ["First answer"],
        ["Second answer"],
        ["Third answer"],
      ]);
      expect(artifacts.turns.map((turn) => turn.error)).toEqual([null, null, null]);
      expectSingleCompactionEntry(artifacts, {
        summary: scenarios.SUMMARY_REPLY,
        tokensBefore: 12_100,
      });

      // Every later request carries the summary ahead of the untouched history.
      const summaryMessage =
        "The conversation history before this point was compacted into the following summary:\n\n" +
        `<summary>\n${scenarios.SUMMARY_REPLY}\n</summary>`;
      const prefix = [
        ["system", systemPromptOf(artifacts)],
        ["user", summaryMessage],
        ["user", "first question"],
        ["assistant", "First answer"],
      ];
      expect(
        wireMessages(requests[2]?.body).map((message) => [message.role, message.content]),
      ).toEqual([...prefix, ["user", "second question"]]);
      expect(
        wireMessages(requests[3]?.body).map((message) => [message.role, message.content]),
      ).toEqual([
        ...prefix,
        ["user", "second question"],
        ["assistant", "Second answer"],
        ["user", "third question"],
      ]);
      for (const index of artifacts.turns.keys()) {
        expectLifecycle(artifacts, index);
      }
      expect(turnEventStreams(artifacts)).not.toContain("compaction");

      // The run read the file and left it as the scenario wrote it.
      expect(state.settingsFile === null ? null : JSON.parse(state.settingsFile)).toEqual({
        compaction: scenarios.SETTINGS_FILE_COMPACTION,
      });
    },
  );

  it("S20: stage timing on every entry", { timeout: TEST_TIMEOUT_MS }, async () => {
    // The switch changes what is persisted, not what travels: S2's turn with a
    // `timing` object on every assistant and tool-result entry.
    const timed = await run("s20", scenarios.stageTiming());
    expect(replyTexts(timed)).toEqual(["The marker is PARITY-ALPHA-3c91"]);
    expectCleanRun(timed);
    expectStageTiming(timed, ["user", "assistant", "toolResult", "assistant"]);

    // Off, the same turn persists no timing; either way nothing of it reaches
    // the provider.
    const untimed = await run("s20-off", scenarios.singleToolCall());
    expectNoStageTiming(untimed);
    expect(timed.requests).toHaveLength(untimed.requests.length);
    for (const [index, request] of timed.requests.entries()) {
      expect(JSON.stringify(request?.body)).not.toContain('"timing"');
      expect(wireRoles(request?.body)).toEqual(wireRoles(untimed.requests[index]?.body));
    }
  });

  it(
    "S21: the system prompt, the tools and the earlier messages repeat byte for byte",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run("s21", scenarios.promptCacheStability());

      expect(replyTexts(artifacts, 0)).toEqual(["The marker is PARITY-ALPHA-3c91"]);
      expect(replyTexts(artifacts, 1)).toEqual(["The marker is PARITY-BETA-8d27"]);
      expectCleanRun(artifacts);
      // Two requests per turn: the one that asks for the tool, the one that answers.
      expect(artifacts.requests).toHaveLength(4);
      const bodies = artifacts.requests.map((request) => request.body);
      const bytes = (value: unknown): string => JSON.stringify(value) ?? "undefined";
      const messagesOf = (body: Record<string, unknown> | undefined): unknown[] =>
        Array.isArray(body?.messages) ? body.messages : [];
      // The system prompt and the tool definitions are the same bytes in every request.
      for (const body of bodies.slice(1)) {
        expect(bytes(messagesOf(body)[0])).toBe(bytes(messagesOf(bodies[0])[0]));
        expect(bytes(body.tools)).toBe(bytes(bodies[0]?.tools));
      }
      // Every later request starts with the whole of the request before it, the
      // tool call and its result untouched.
      for (const index of [1, 2, 3]) {
        const earlier = messagesOf(bodies[index - 1]);
        expect(messagesOf(bodies[index]).slice(0, earlier.length)).toEqual(earlier);
      }
      expect(wireRoles(bodies[3])).toEqual([
        "system",
        "user",
        "assistant",
        "tool",
        "assistant",
        "user",
        "assistant",
        "tool",
      ]);
    },
  );

  it(
    "S22: a context budget compacts a turn the model's window would let through",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const told: InternalHookEvent[] = [];
      const listener = (event: InternalHookEvent): void => {
        told.push(event);
      };
      registerInternalHook("compaction:after", listener);
      let artifacts: ScenarioArtifacts;
      try {
        artifacts = await run("s22", scenarios.contextBudgetCompaction());
      } finally {
        unregisterInternalHook("compaction:after", listener);
      }

      // The first turn is a plain exchange; the second reports 45,000 tokens,
      // over the 30,000 budget, and is summarized when it ends; the third
      // continues from the summary.
      expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([1, 2, 1]);
      // The cut landed ahead of the second prompt, so the turn counts as split
      // and its prefix — the first exchange — is what the one summary request
      // describes; there was no history before it to summarize.
      expect(systemPromptOf(artifacts, 2)).toMatch(/^You are a context summarization assistant\./u);
      const summaryPrompt = String(wireMessages(artifacts.requests[2]?.body)[1]?.content);
      expect(summaryPrompt).toContain("[User]: first question");
      expect(summaryPrompt).not.toContain(scenarios.BUDGET_LONG_PROMPT);
      const compaction = sessionEntry(artifacts, "compaction");
      expect(
        String(compaction.summary).startsWith(
          `No prior history.\n\n---\n\n**Turn Context (split turn):**\n\n${scenarios.SUMMARY_REPLY}`,
        ),
      ).toBe(true);
      expect(compaction.tokensBefore).toBe(45_100);
      const kept = contextEntriesBeforePrompt(artifacts, scenarios.BUDGET_LONG_PROMPT);
      expect(kept.length).toBeGreaterThan(0);
      expect(compaction.firstKeptEntryId).toBe(kept[0]?.id);
      const third = wireMessages(artifacts.requests[3]?.body);
      expect(wireRoles(artifacts.requests[3]?.body)).toEqual([
        "system",
        "user",
        "user",
        "assistant",
        "user",
      ]);
      expect(third[1]?.content).toContain(`<summary>\n${String(compaction.summary)}\n</summary>`);
      expect(third[2]?.content).toContain(scenarios.BUDGET_LONG_PROMPT);
      expect(replyTexts(artifacts, 2)).toEqual(["Third answer"]);

      // The finished compaction told the hooks — once, for this session — and
      // nobody else: the gateway's event stream is as silent as before (F13).
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({
        type: "compaction",
        action: "after",
        sessionKey: PARITY_SESSION_KEY,
        context: expect.objectContaining({ sessionFile: artifacts.paths.sessionFile }),
      });
      expect(turnEventStreams(artifacts)).not.toContain("compaction");

      // Without the budget the same turns go through untouched.
      const control = await run("s22-control", scenarios.contextBudgetControl());
      expect(control.turns.map((turn) => turn.requests.length)).toEqual([1, 1, 1]);
      expect(sessionEntryTypes(control)).not.toContain("compaction");
    },
  );

  it(
    "S23: the checkpoint tool compacts the session between two steps, and the run goes on from the summary",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const told: InternalHookEvent[] = [];
      const listener = (event: InternalHookEvent): void => {
        told.push(event);
      };
      registerInternalHook("compaction:after", listener);
      let artifacts: ScenarioArtifacts;
      try {
        artifacts = await run("s23", scenarios.checkpointTool());
      } finally {
        unregisterInternalHook("compaction:after", listener);
      }

      // The tool is offered next to the allowed ones.
      expect(toolNames(artifacts.requests[0]?.body)).toEqual([
        ...PARITY_DEFAULT_ALLOWED_TOOLS,
        "checkpoint",
      ]);
      // The second turn: the tool-call reply, one summary request, the answer
      // written from the summary
      expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([1, 3]);
      const summaryRequest = artifacts.requests[2]?.body;
      expect(wireMessages(summaryRequest)[0]?.content).toMatch(
        /^You are a context summarization assistant\./u,
      );
      // The summary is asked for the tool's five sections and describes the
      // first exchange only (the turn counts as split, as in S22)
      const summaryPrompt = String(wireMessages(summaryRequest)[1]?.content);
      expect(summaryPrompt).toContain("[User]: first question");
      expect(summaryPrompt).toContain("Additional focus:");
      for (const heading of [
        "## Decisions",
        "## Open TODOs",
        "## Constraints/Rules",
        "## Pending user asks",
        "## Exact identifiers",
      ]) {
        expect(summaryPrompt).toContain(heading);
      }
      expect(summaryPrompt).not.toContain(scenarios.BUDGET_LONG_PROMPT);
      const compaction = sessionEntry(artifacts, "compaction");
      expect(
        String(compaction.summary).startsWith(
          `No prior history.\n\n---\n\n**Turn Context (split turn):**\n\n${scenarios.SUMMARY_REPLY}`,
        ),
      ).toBe(true);
      // Everything from the second prompt on stays; the summary replaced what
      // precedes the context entries the runner stored ahead of it
      const kept = contextEntriesBeforePrompt(artifacts, scenarios.BUDGET_LONG_PROMPT);
      expect(kept.length).toBeGreaterThan(0);
      expect(compaction.firstKeptEntryId).toBe(kept[0]?.id);

      // The next request starts from the summary; the checkpoint's own exchange
      // and the file read stay after it, and the answer comes from there.
      const final = wireMessages(artifacts.requests[3]?.body);
      expect(wireRoles(artifacts.requests[3]?.body)).toEqual([
        "system",
        "user",
        "user",
        "assistant",
        "tool",
        "tool",
      ]);
      expect(final[1]?.content).toContain(`<summary>\n${String(compaction.summary)}\n</summary>`);
      expect(replyTexts(artifacts, 1)).toEqual([scenarios.CHECKPOINT_REPLY]);

      // The finished compaction told the hooks — once, for this session — and
      // nobody else: the gateway's event stream is as silent as before (F13).
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({
        type: "compaction",
        action: "after",
        sessionKey: PARITY_SESSION_KEY,
        context: expect.objectContaining({ sessionFile: artifacts.paths.sessionFile }),
      });
      expect(turnEventStreams(artifacts)).not.toContain("compaction");

      // Without the switch the tool is not offered, and nothing is compacted.
      const control = await run("s23-control", scenarios.checkpointToolControl());
      expect(toolNames(control.requests[0]?.body)).toEqual([...PARITY_DEFAULT_ALLOWED_TOOLS]);
      expect(control.turns.map((turn) => turn.requests.length)).toEqual([1, 2]);
      expect(sessionEntryTypes(control)).not.toContain("compaction");
    },
  );

  it(
    "S24: a model that declares it always thinks is asked for its lowest effort at thinking off",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run("s24", scenarios.forcedThinkingClamp());

      expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([1, 1]);
      expect(replyTexts(artifacts, 0)).toEqual([scenarios.FORCED_THINKING_REPLY]);
      expect(replyTexts(artifacts, 1)).toEqual([scenarios.PLAIN_ZAI_REPLY]);

      // The declared model: thinking on at the lowest effort, never "disabled"
      const forced = artifacts.requests[0]?.body as Record<string, unknown>;
      expect(JSON.stringify(forced)).not.toContain('"disabled"');
      expect(forced.model).toBe("glm-test-forced");
      expect(forced.thinking).toEqual({ type: "enabled" });
      expect(forced.reasoning_effort).toBe("low");

      // The model without the declaration gets pi-ai's request for a
      // zai-format model at "off", as before
      const plain = artifacts.requests[1]?.body as Record<string, unknown>;
      expect(plain.model).toBe("glm-test-plain");
      expect(plain.thinking).toEqual({ type: "disabled" });
      expect(plain.reasoning_effort).toBeUndefined();
    },
  );

  it(
    "S25: a summary the model cut off is asked for again and never stored incomplete",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      // The guard on: the cut-off request is asked for again with the whole reserve
      const artifacts = await run("s25", scenarios.summaryTruncationGuard());

      // Second turn: the answer, the summary request that was cut off, the retry
      expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([1, 3, 1]);
      // pi's request: half the reserve for the prefix of a split turn
      expect(artifacts.requests[2]?.body).toMatchObject({ max_completion_tokens: 8_192 });
      // The retry: the same prompt, with the whole reserve to write in
      expect(artifacts.requests[3]?.body).toMatchObject({ max_completion_tokens: 16_384 });
      expect(wireMessages(artifacts.requests[3]?.body)[1]?.content).toBe(
        wireMessages(artifacts.requests[2]?.body)[1]?.content,
      );
      const compaction = sessionEntry(artifacts, "compaction");
      expect(
        String(compaction.summary).startsWith(
          `No prior history.\n\n---\n\n**Turn Context (split turn):**\n\n${scenarios.SUMMARY_REPLY}`,
        ),
      ).toBe(true);
      expect(String(compaction.summary)).not.toContain("PARITY-CUT-OFF");
      // The next request starts from the summary, and nothing was reported as failed
      const third = wireMessages(artifacts.requests[4]?.body);
      expect(third[1]?.content).toContain(`<summary>\n${String(compaction.summary)}\n</summary>`);
      expect(replyTexts(artifacts, 2)).toEqual(["Third answer"]);
      expect(turnLogs(artifacts)).not.toContain(expect.stringMatching(/hit the output cap/u));

      // Cut off again: the compaction fails, says why, and the history stays.
      // Still over the budget, the third prompt is preceded by another attempt,
      // cut off twice as well, and the turn is then answered from the history.
      const failed = await run("s25-cut-off-twice", scenarios.summaryTruncationGuardCutOffTwice());
      expect(failed.turns.map((turn) => turn.requests.length)).toEqual([1, 3, 3]);
      expect(sessionEntryTypes(failed)).not.toContain("compaction");
      const reported = turnLogs(failed).filter((line) =>
        line.includes("hit the output cap (16384 tokens)"),
      );
      expect(reported).toHaveLength(2);
      expect(reported[0]).toContain(
        "Auto-compaction failed: Turn prefix summarization hit the output cap (16384 tokens)",
      );
      const answer = failed.requests.at(-1)?.body;
      expect(systemPromptOf(failed, failed.requests.length - 1)).toMatch(
        /^You are a personal assistant/u,
      );
      expect(JSON.stringify(wireMessages(answer).map((message) => message?.content))).toContain(
        "first question",
      );
      expect(replyTexts(failed, 2)).toEqual(["Third answer"]);

      // With the guard off, the fragment is what gets stored: pi 0.79.4's loop
      const control = await run("s25-control", scenarios.summaryCutOffControl());
      expect(control.turns.map((turn) => turn.requests.length)).toEqual([1, 2, 1]);
      const fragment = sessionEntry(control, "compaction");
      expect(
        String(fragment.summary).startsWith(
          `No prior history.\n\n---\n\n**Turn Context (split turn):**\n\n${scenarios.CUT_OFF_SUMMARY_PREFIX}`,
        ),
      ).toBe(true);
    },
  );
});

// The log capture is process-wide (see ScenarioOptions.captureLogs); release it
// once every scenario has run.
afterAll(() => {
  disposeParityHarness();
});
