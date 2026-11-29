import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  type RecordOf,
} from "./test-helpers/artifacts.js";
import { comparableArtifacts } from "./test-helpers/cross-engine.js";
import {
  CONTEXT_OVERFLOW_TEXT,
  defaultToolNames,
  expectEngineOwnHeader,
  expectNativeBuiltInBashAbsent,
  expectNativeEmptyFileSessionWorks,
  expectNativeHeaderOnlySessionWorks,
  expectNativeRefusedAfterThreeCompactionAttempts,
  expectNativeSessionRecoversAfterRefusal,
  expectNativeUnansweredPromptIsDropped,
  expectSingleCompactionEntry,
  expectTurnRefusedWithoutHistory,
  precheckBudget,
  precheckReserveTokens,
  turnLogs,
} from "./test-helpers/engine-differences.js";
import { parityEngines } from "./test-helpers/engines.js";
import { normalizeValue } from "./test-helpers/normalize.js";
import {
  PARITY_DEFAULT_ALLOWED_TOOLS,
  PARITY_MODEL_ID,
  PARITY_PROVIDER_ID,
  PARITY_SESSION_ID,
  disposeParityHarness,
  type EngineKind,
  type ScenarioArtifacts,
  type ScenarioTurn,
  runScenario,
  warmUpParityHarness,
} from "./test-helpers/run-scenario.js";
import * as scenarios from "./test-helpers/scenarios.js";
import type { ScenarioSpec } from "./test-helpers/scenarios.js";

const TEST_TIMEOUT_MS = 180_000;

/**
 * Engines under test (`KAIJIBOT_PARITY_ENGINES`, both when unset). Every
 * scenario runs on each and asserts the same artifacts, except where the
 * in-house loop deliberately differs (see `test-helpers/engine-differences.ts`).
 */
const ENGINES: EngineKind[] = parityEngines();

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
  await fs.writeFile(
    path.join(dir, `${name}.${artifacts.engine}.json`),
    JSON.stringify(artifacts, null, 2),
  );
}

async function run(engine: EngineKind, name: string, spec: ScenarioSpec) {
  const artifacts = await runScenario({ engine, ...spec });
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

/** The entry of the first message whose text is `text`. */
function messageEntryId(artifacts: ScenarioArtifacts, text: string): string | undefined {
  const entry = artifacts.sessionEntries.find((candidate) => {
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
  return typeof entry?.id === "string" ? entry.id : undefined;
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
    runId: expect.stringMatching(/^parity-(pi|native)-\d+$/u),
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

/** Current behavior of F2 on pi: every turn rejects with EEXIST and nothing persists. */
function expectSessionPersistFailure(artifacts: ScenarioArtifacts): void {
  for (const [index, turn] of artifacts.turns.entries()) {
    expect(turn.error?.name, `turn ${index + 1} error`).toBe("Error");
    expect(turn.error?.message, `turn ${index + 1} error`).toMatch(
      /^EEXIST: file already exists, open /u,
    );
    expect(turn.result, `turn ${index + 1} result`).toBeUndefined();
    expect(lifecyclePhases(artifacts, index), `turn ${index + 1} lifecycle`).toEqual(["start"]);
  }
  expect(artifacts.sessionFileExists).toBe(true);
  expect(artifacts.sessionJsonl).toBe("");
}

describe.each(ENGINES)("engine parity — %s", (engine) => {
  beforeAll(async () => {
    await warmUpParityHarness();
  }, TEST_TIMEOUT_MS);

  it("S1: plain text turn", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run(engine, "s1", scenarios.plainText());

    // Wire: one chat.completions request, KaijiBot's system prompt first.
    expect(artifacts.requests).toHaveLength(1);
    const request = artifacts.requests[0];
    expect(request?.method).toBe("POST");
    expect(request?.path).toBe("/v1/chat/completions");
    expect(request?.bearer).toBe("Bearer test");
    expect(request?.response).toBe("sse");
    expect(request?.clientAborted).toBe(false);
    // pi offers its default built-ins next to the allowlisted tool (F1); the
    // native loop offers exactly what the config allows.
    expect(toolNames(request?.body)).toEqual(defaultToolNames(engine));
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
    const artifacts = await run(engine, "s2", scenarios.singleToolCall());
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
    const artifacts = await run(engine, "s3", scenarios.multiToolCalls());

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
    const artifacts = await run(engine, "s4", spec);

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
    const artifacts = await run(engine, "s5a", scenarios.abortBySignalMidStream());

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
    const artifacts = await run(engine, "s5b", scenarios.abortByGatewayMidStream());

    expect(artifacts.requests).toHaveLength(1);
    expect(artifacts.requests[0]?.clientAborted).toBe(true);
    // A user abort produces no reply payload at all.
    expect(runOutcome(artifacts).payloads).toBeUndefined();
    expect(runOutcome(artifacts).aborted).toBe(true);
    expectAbortedMidStreamSession(artifacts);
  });

  it("S5c: abort by gateway during a tool call", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run(engine, "s5c", scenarios.abortDuringTool());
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
    const artifacts = await run(engine, "s6", scenarios.idleTimeout());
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
    const artifacts = await run(engine, "s7", scenarios.modelHttpError());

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
    expect(runOutcome(artifacts).payloads).toEqual([
      { text: "500 parity boom", isError: true, audioAsVoice: false },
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
      const artifacts = await run(engine, name, scenarios.plainText(prompt));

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
    const artifacts = await run(engine, "s9", scenarios.unknownToolCall());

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
    const artifacts = await run(engine, "s10", scenarios.endOfTurnCompaction());
    const requests = artifacts.requests;

    // Wire: the first turn is a plain exchange.
    expect(toolNames(requests[0]?.body)).toEqual(defaultToolNames(engine));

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
      const artifacts = await run(engine, "s10b", scenarios.contextOverflow());

      // pi runs the precheck on its default reserve: the configured 14000 is
      // lost to the settings reload (F14). The native loop keeps it.
      const reserveTokens = precheckReserveTokens(engine, 14_000);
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

  it(
    "S10c: preemptive compaction (characterizes F10 and F14)",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const spec = scenarios.preemptiveCompaction();
      if (engine === "native" && Array.isArray(spec.turns)) {
        // The native loop keeps the configured reserve (budget 8000): the engine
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
      const artifacts = await run(engine, "s10c", spec);

      if (engine === "native") {
        expectNativeRefusedAfterThreeCompactionAttempts(artifacts);
        return;
      }

      // The estimated prompt overflows the budget, so the second prompt is held
      // back and a summary is requested — but for an empty conversation, so
      // nothing is removed from the context.
      expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([1, 2]);
      expect(toolNames(artifacts.requests[1]?.body)).toEqual([]);
      const summaryRequest = wireMessages(artifacts.requests[1]?.body)[1]?.content ?? "";
      expect(summaryRequest).toContain("<conversation>\n\n</conversation>");
      const retried = wireMessages(artifacts.requests[2]?.body);
      expect(retried.map((message) => [message.role, message.content])).toEqual([
        ["system", systemPromptOf(artifacts)],
        ["user", expect.stringContaining("compacted into the following summary")],
        ["user", "first question"],
        ["assistant", scenarios.LONG_REPLY],
        ["user", "second question"],
      ]);
      const compaction = sessionEntry(artifacts, "compaction");
      expect(compaction.firstKeptEntryId).toBe(artifacts.sessionEntries[1]?.id);
      expect(agentMetaOf(artifacts, 1)).toMatchObject({ compactionCount: 1 });
      expect(replyTexts(artifacts, 1)).toEqual(["Second answer"]);

      // F14: the config asked for a 24k reserve, the engine ran on pi's default.
      const logs = artifacts.turns[1]?.logs ?? [];
      expect(logs).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /\[context-overflow-precheck\].*route=compact_only estimatedPromptTokens=\d+ promptBudgetBeforeReserve=15616 overflowTokens=\d+ toolResultReducibleChars=0 reserveTokens=16384/u,
          ),
          expect.stringMatching(
            /context overflow detected \(attempt 1\/3\); attempting auto-compaction/u,
          ),
        ]),
      );

      // F15: the attempt the precheck refused made no model call, so the run
      // total falls back to the last assistant usage in the history and counts
      // the previous turn again.
      expect(agentMetaOf(artifacts, 1).usage).toMatchObject({
        input: 11_020,
        output: 1_007,
        total: 27,
      });
    },
  );

  it(
    "S10d: the configured compaction reserve never reaches the engine (characterizes F14)",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run(engine, "s10d", scenarios.configuredReserveIgnored());

      if (engine === "native") {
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
        return;
      }

      // With a 30k reserve on a 32k window a 5100-token context crosses both
      // thresholds (pi's and the precheck's). Nothing is compacted: both run on
      // pi's default reserve of 16384.
      expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([1, 1]);
      for (const request of artifacts.requests) {
        expect(toolNames(request.body)).toEqual(defaultToolNames(engine));
      }
      expect(artifacts.turns.map((_, index) => replyTexts(artifacts, index))).toEqual([
        ["First answer"],
        ["Second answer"],
      ]);
      expect(sessionEntries(artifacts, "compaction")).toHaveLength(0);
      expect(sessionMessages(artifacts)).toEqual([
        { role: "user", content: "first question" },
        { role: "assistant", content: "First answer", stopReason: "stop" },
        { role: "user", content: "second question" },
        { role: "assistant", content: "Second answer", stopReason: "stop" },
      ]);
      expect(turnLogs(artifacts)).not.toContain(expect.stringMatching(/compact/u));
      expect(turnEventStreams(artifacts)).not.toContain("compaction");
    },
  );

  it(
    "S10e: overflow refusal on a fresh session, then the session cannot be persisted (characterizes F2)",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run(engine, "s10e", scenarios.overflowRefusalBricksSession());

      if (engine === "native") {
        // F2 does not exist on the native loop: the next turn is answered and
        // the session is persisted.
        expectNativeSessionRecoversAfterRefusal(artifacts);
        return;
      }

      // pi runs the precheck on its default reserve (F14).
      const reserveTokens = precheckReserveTokens(engine, 20_000);
      const promptBudget = precheckBudget(32_000, reserveTokens);

      // Turn 1: a fresh session has nothing to compact, so the oversized
      // prompt is refused before any model request.
      expect(artifacts.turns[0]?.requests).toHaveLength(0);
      expect(runOutcome(artifacts).payloads).toEqual([
        { text: CONTEXT_OVERFLOW_TEXT, isError: true },
      ]);
      expect(artifacts.turns[0]?.error).toBeNull();
      expect(artifacts.turns[0]?.logs).toEqual(
        expect.arrayContaining([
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

      // Turn 2: a normal prompt is answered, but the run rejects with EEXIST and
      // the session file ends up empty — the session stays unusable until it is
      // reset elsewhere.
      const next = artifacts.turns[1];
      expect(next?.requests).toHaveLength(1);
      expect(
        wireMessages(next?.requests[0]?.body).map((message) => [message.role, message.content]),
      ).toEqual([
        ["system", systemPromptOf(artifacts)],
        ["user", "next question"],
      ]);
      expect(replyTexts(artifacts, 1)).toEqual(["unreachable"]);
      expect(next?.error?.name).toBe("Error");
      expect(next?.error?.message).toMatch(/^EEXIST: file already exists, open /u);
      expect(next?.result).toBeUndefined();
      expect(lifecyclePhases(artifacts, 1)).toEqual(["start"]);
      expect(artifacts.sessionFileExists).toBe(true);
      expect(artifacts.sessionJsonl).toBe("");
      expect(next?.logs).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/failed to persist prompt error entry: Error: EEXIST/u),
        ]),
      );
    },
  );

  it(
    "S11a: pre-existing header-only session file (characterizes F2)",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run(engine, "s11a", scenarios.headerOnlySessionFile());

      if (engine === "native") {
        // F2 does not exist on the native loop: the session becomes usable and
        // keeps the header it was given.
        expectNativeHeaderOnlySessionWorks(artifacts);
        return;
      }

      // Current behavior: each turn replies, then rejects with EEXIST and the
      // file is left empty, so nothing is ever persisted in this session.
      expect(artifacts.requests).toHaveLength(2);
      expect(replyTexts(artifacts, 0)).toEqual(["First reply"]);
      expect(replyTexts(artifacts, 1)).toEqual(["Second reply"]);
      expect(wireRoles(artifacts.requests[1]?.body)).toEqual(["system", "user"]);
      expectSessionPersistFailure(artifacts);
    },
  );

  it(
    "S11b: pre-existing session file holding an unanswered user prompt (characterizes F2)",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run(engine, "s11b", scenarios.unansweredUserMessageSessionFile());

      if (engine === "native") {
        expectNativeUnansweredPromptIsDropped(artifacts);
        return;
      }

      // Current behavior: the turn is not persisted and the earlier prompt is lost.
      expect(replyTexts(artifacts)).toEqual(["Retried"]);
      expectSessionPersistFailure(artifacts);
    },
  );

  it(
    "S11c: pre-existing empty session file (characterizes F2)",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run(engine, "s11c", scenarios.emptySessionFile());

      if (engine === "native") {
        expectNativeEmptyFileSessionWorks(artifacts);
        return;
      }

      expect(replyTexts(artifacts)).toEqual(["Continued"]);
      expectSessionPersistFailure(artifacts);
    },
  );

  it("S12: transient run leaves no session file", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run(engine, "s12", scenarios.transientRun());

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
    const artifacts = await run(engine, "s13", scenarios.sessionsYield());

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
    const artifacts = await run(engine, "s14", scenarios.missingApiKey());

    expect(artifacts.requests).toHaveLength(0);
    expect(artifacts.sessionFileExists).toBe(false);
    // The caller maps this exact wording to the user-facing hint
    // (buildMissingApiKeyFailureText in agent-runner-execution.ts).
    expect(artifacts.turns[0]?.error?.message).toMatch(
      /^No API key found for provider "parity"\. /u,
    );
  });

  it("S15: request prefix is stable across turns", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run(engine, "s15", scenarios.prefixStability());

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
    "S16: pi's built-in bash tool is exposed and executes (characterizes F1)",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const { spec, state } = scenarios.builtInBashTool();
      const artifacts = await run(engine, "s16", spec);

      if (engine === "native") {
        // The native loop offers exactly the configured tools: `bash` is not
        // among them.
        expectNativeBuiltInBashAbsent(artifacts, state);
        return;
      }

      // No KaijiBot config enables bash, yet it is offered and really runs.
      expect(toolNames(artifacts.requests[0]?.body)).toContain("bash");
      expect(state.bashFileContent).toBe("parity-bash\n");
      expect(replyTexts(artifacts)).toEqual(["Marker written"]);
      expectCleanRun(artifacts);
      // Being outside KaijiBot's tool list, the call is never replayed or
      // persisted as an assistant tool call (F3).
      expect(artifacts.requests).toHaveLength(2);
      expect(wireRoles(artifacts.requests[1]?.body)).toEqual(["system", "user"]);
      expect(sessionMessages(artifacts)).toEqual([
        { role: "user", content: "write the marker with bash" },
        { role: "toolResult", content: "(no output)" },
        { role: "assistant", content: "Marker written", stopReason: "stop" },
      ]);
    },
  );

  it(
    "S17: the compaction safeguard summarizes instead of the engine",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run(engine, "s17", scenarios.safeguardCompaction());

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
      // The engine's own compaction is not counted, on either engine (F13).
      expect(agentMetaOf(artifacts, 5).compactionCount).toBeUndefined();
    },
  );

  it("S18: write, edit and read a file", { timeout: TEST_TIMEOUT_MS }, async () => {
    const { spec, state } = scenarios.fileToolsRoundTrip();
    const artifacts = await run(engine, "s18", spec);
    const file = path.join(artifacts.paths.workspaceDir, "notes", "todo.txt");
    const written = `Successfully wrote ${scenarios.FILE_TOOLS_ORIGINAL.length} bytes to ${file}`;
    const replaced = `Successfully replaced 1 block(s) in ${file}.`;
    const prompt = "Create notes/todo.txt, fix its second line, then read it back";

    // Wire: KaijiBot's ported tools replace pi's built-ins of the same names,
    // so only pi's `bash` is left next to them (F1).
    expect(toolNames(artifacts.requests[0]?.body)).toEqual(
      engine === "pi" ? ["read", "bash", "edit", "write"] : ["read", "edit", "write"],
    );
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
      const control = await run(engine, "s19-control", scenarios.settingsFileCompactionControl());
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
      const artifacts = await run(engine, "s19", spec);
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
});

/**
 * Request payloads with the flag off (`agents.defaults.nativeLoop: false`).
 * This is the regression gate for every later milestone: the unflagged engine
 * must keep sending exactly these payloads. A change that alters them has to
 * update this snapshot deliberately.
 */
function flagOffRequestBaseline(artifacts: ScenarioArtifacts): RecordOf {
  const systemPrompt = normalizeValue(systemPromptOf(artifacts), artifacts.paths);
  const requests = artifacts.requests.map((request) => {
    const body = normalizeValue(request.body, artifacts.paths) as RecordOf;
    const messages = Array.isArray(body.messages) ? body.messages : [];
    return {
      ...body,
      // The system prompt is snapshotted once; it is identical in every request.
      messages: messages.map((message) =>
        message?.role === "system" && message?.content === systemPrompt
          ? { ...message, content: "<SYSTEM PROMPT>" }
          : message,
      ),
    };
  });
  return { systemPrompt, requests };
}

if (ENGINES.includes("pi")) {
  describe("engine parity — flag-off request baseline", () => {
    beforeAll(async () => {
      await warmUpParityHarness();
    }, TEST_TIMEOUT_MS);

    it(
      "keeps the unflagged engine's request payloads byte-stable",
      { timeout: TEST_TIMEOUT_MS },
      async () => {
        const specs: Array<[string, () => ScenarioSpec]> = [
          ["s1", scenarios.plainText],
          ["s2", scenarios.singleToolCall],
          ["s3", scenarios.multiToolCalls],
          ["s15", scenarios.prefixStability],
        ];
        const snapshot: RecordOf = {};
        for (const [name, build] of specs) {
          const artifacts = await runScenario({ engine: "pi", ...build() });
          expect(artifacts.turns.every((turn) => turn.error === null)).toBe(true);
          snapshot[name] = flagOffRequestBaseline(artifacts);
        }
        expect(snapshot).toMatchSnapshot();
      },
    );
  });
}

/**
 * pi's default built-ins that KaijiBot's tool list does not replace (F1). They
 * are the only tools that may differ between the engines' requests.
 */
const PI_EXTRA_BUILT_IN_TOOLS = ["bash", "edit", "write"];

/** Scenarios with no intentional engine difference, and the tools each allows. */
const STABLE_SCENARIOS: Array<[string, () => ScenarioSpec, string[]]> = [
  ["s1", () => scenarios.plainText(), [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s2", scenarios.singleToolCall, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s3", scenarios.multiToolCalls, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s4", () => scenarios.steerMidTurn().spec, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s5a", scenarios.abortBySignalMidStream, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s5b", scenarios.abortByGatewayMidStream, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s5c", scenarios.abortDuringTool, [...PARITY_DEFAULT_ALLOWED_TOOLS, "exec"]],
  ["s6", scenarios.idleTimeout, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s7", scenarios.modelHttpError, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s8a", () => scenarios.plainText("/help please"), [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  [
    "s8b",
    () => scenarios.plainText("/skill:no-such-skill do it"),
    [...PARITY_DEFAULT_ALLOWED_TOOLS],
  ],
  ["s8c", () => scenarios.plainText("{{no_such_template}} hi"), [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  [
    "s8d",
    () => scenarios.plainText("/skill:weather in Shanghai"),
    [...PARITY_DEFAULT_ALLOWED_TOOLS],
  ],
  ["s9", scenarios.unknownToolCall, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s10", scenarios.endOfTurnCompaction, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s12", scenarios.transientRun, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s13", scenarios.sessionsYield, [...PARITY_DEFAULT_ALLOWED_TOOLS, "sessions_yield"]],
  ["s14", scenarios.missingApiKey, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s15", scenarios.prefixStability, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s17", scenarios.safeguardCompaction, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  [
    "s18",
    () => scenarios.fileToolsRoundTrip().spec,
    [...PARITY_DEFAULT_ALLOWED_TOOLS, "edit", "write"],
  ],
  ["s19", () => scenarios.settingsFileCompaction().spec, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
  ["s19 control", scenarios.settingsFileCompactionControl, [...PARITY_DEFAULT_ALLOWED_TOOLS]],
];

/**
 * The two engines on the scenarios that have no intentional difference: the
 * same requests, replies, events, run results and session content. The blocks
 * above assert the pi expectations for both engines; this adds a direct
 * comparison, so anything the explicit expectations do not cover is caught too.
 * Compaction is covered three times: by the engine's own summary (S10), by the
 * compaction safeguard (S17) and with the thresholds of the settings file
 * (S19); the file tools by S18.
 *
 * It lives in this file on purpose. vitest runs test files in parallel workers,
 * and two workers running real turns at once slowed every scenario from under a
 * second to about twenty (measured 2026-11-29), besides paying the warm-up
 * twice. Scenarios with a deliberate difference (the S10b–e family, S11, S16)
 * are asserted per engine instead; see `test-helpers/engine-differences.ts`.
 */
if (ENGINES.includes("pi") && ENGINES.includes("native")) {
  describe("engine parity — cross-engine", () => {
    it.each(STABLE_SCENARIOS)(
      "%s: both engines produce the same artifacts",
      { timeout: TEST_TIMEOUT_MS },
      async (_name, build, allowedToolNames) => {
        const pi = await runScenario({ engine: "pi", ...build() });
        const native = await runScenario({ engine: "native", ...build() });

        // The tools are the one wire-level difference: pi adds the default
        // built-ins KaijiBot's list does not replace, the native loop offers
        // exactly what is allowed.
        const allowed = new Set(allowedToolNames);
        const firstPiRequest = pi.requests[0];
        if (firstPiRequest) {
          expect(toolNames(native.requests[0]?.body), "native tool names").toEqual(
            allowedToolNames,
          );
          expect(
            toolNames(firstPiRequest.body).filter((tool) => !allowed.has(tool)),
            "tools pi adds beyond the allowlist",
          ).toEqual(PI_EXTRA_BUILT_IN_TOOLS.filter((tool) => !allowed.has(tool)));
        }

        const options = { allowedToolNames };
        const expected = comparableArtifacts(pi, options);
        const actual = comparableArtifacts(native, options);
        expect(actual.requests, "requests").toEqual(expected.requests);
        expect(actual.turns, "events, replies and run results").toEqual(expected.turns);
        expect(actual.session, "session file").toEqual(expected.session);
      },
    );
  });
}

// The log capture is process-wide (see ScenarioOptions.captureLogs); release it
// once every engine has run.
afterAll(() => {
  disposeParityHarness();
});
