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
import { normalizeValue } from "./test-helpers/normalize.js";
import {
  PARITY_MODEL_ID,
  PARITY_PROVIDER_ID,
  PARITY_SESSION_ID,
  disposeParityHarness,
  type EngineKind,
  type ScenarioArtifacts,
  runScenario,
  warmUpParityHarness,
} from "./test-helpers/run-scenario.js";
import * as scenarios from "./test-helpers/scenarios.js";
import type { ScenarioSpec } from "./test-helpers/scenarios.js";

const TEST_TIMEOUT_MS = 180_000;

/**
 * Engines under test. M0 runs the pi engine only and freezes its behavior as
 * the baseline; the in-house loop joins the list in M1 so every scenario runs
 * on both and the artifacts are compared.
 */
const ENGINES: EngineKind[] = (process.env.KAIJIBOT_PARITY_ENGINES ?? "pi")
  .split(",")
  .filter((value): value is EngineKind => value === "pi" || value === "native");

/**
 * Tool names the engine must expose in a default scenario: the three KaijiBot
 * file-tool wrappers plus pi's own `bash`. The runner hands pi an undefined
 * built-in tool list, so pi activates its default set and only `read`, `edit`
 * and `write` are overridden by name (findings list, F1).
 */
const DEFAULT_TOOL_NAMES = ["read", "bash", "edit", "write"];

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
const CONTEXT_OVERFLOW_TEXT =
  "Context overflow: prompt too large for the model. Try /reset (or /new) to start a fresh session, or use a larger-context model.";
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

/** The system prompt of the first request of a scenario (normalized). */
function systemPromptOf(artifacts: ScenarioArtifacts, requestIndex = 0): string {
  return wireMessages(artifacts.requests[requestIndex]?.body)[0]?.content ?? "";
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

/** Current behavior of F2: every turn rejects with EEXIST and nothing persists. */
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
    expect(toolNames(request?.body)).toEqual(DEFAULT_TOOL_NAMES);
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

  it("S10: pi's end-of-turn threshold compaction", { timeout: TEST_TIMEOUT_MS }, async () => {
    const artifacts = await run(engine, "s10", scenarios.endOfTurnCompaction());
    const requests = artifacts.requests;

    // Turn 1 answers, then pi summarizes the turn it just completed: the
    // reported context (20100) exceeds contextWindow - 16384. Nothing can be
    // cut from a single exchange, so the summary describes an empty
    // conversation and the whole history stays in the context.
    expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([2, 1, 1]);
    expect(toolNames(requests[0]?.body)).toEqual(DEFAULT_TOOL_NAMES);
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
    // pi's own compaction is not counted as an automatic one.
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
    const compaction = sessionEntry(artifacts, "compaction");
    expect(compaction).toMatchObject({
      type: "compaction",
      summary: scenarios.SUMMARY_REPLY,
      // Nothing was cut: the first kept entry is the one right after the header.
      firstKeptEntryId: artifacts.sessionEntries[1]?.id,
      tokensBefore: 20_100,
      fromHook: false,
      details: { readFiles: [], modifiedFiles: [] },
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
    expect(artifacts.logs).not.toContain(expect.stringContaining("context-overflow-precheck"));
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
              /\[context-overflow-precheck\].*route=compact_only estimatedPromptTokens=\d+ promptBudgetBeforeReserve=1 .*reserveTokens=16384/u,
            ),
            expect.stringMatching(
              /auto-compaction failed for parity\/parity-model: no real conversation messages/u,
            ),
          ]),
        );
      }
      expect(sessionMessages(artifacts)).toEqual([]);
      expect(sessionEntryTypes(artifacts)).toEqual([
        "session",
        "model_change",
        "thinking_level_change",
        "custom",
      ]);
      expect(artifacts.sessionEntries[0]).toMatchObject({
        type: "session",
        version: 3,
        // The refusal leaves pi's own header in place: a generated id instead
        // of the requested one, and the process cwd instead of the workspace.
        id: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
        ),
        cwd: process.cwd(),
      });
    },
  );

  it(
    "S10c: preemptive compaction (characterizes F10 and F14)",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run(engine, "s10c", scenarios.preemptiveCompaction());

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
    },
  );

  it(
    "S10d: the configured compaction reserve never reaches the engine (characterizes F14)",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run(engine, "s10d", scenarios.configuredReserveIgnored());

      // With a 30k reserve on a 32k window a 5100-token context crosses both
      // thresholds (pi's and the precheck's). Nothing is compacted: both run on
      // pi's default reserve of 16384.
      expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([1, 1]);
      for (const request of artifacts.requests) {
        expect(toolNames(request.body)).toEqual(DEFAULT_TOOL_NAMES);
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
      expect(artifacts.logs).not.toContain(expect.stringMatching(/compact/u));
      expect(turnEventStreams(artifacts)).not.toContain("compaction");
    },
  );

  it(
    "S10e: overflow refusal on a fresh session, then the session cannot be persisted (characterizes F2)",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const artifacts = await run(engine, "s10e", scenarios.overflowRefusalBricksSession());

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
            /\[context-overflow-precheck\].*route=compact_only estimatedPromptTokens=\d+ promptBudgetBeforeReserve=15616 .*reserveTokens=16384/u,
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

// The log capture is process-wide (see ScenarioOptions.captureLogs); release it
// once every engine has run.
afterAll(() => {
  disposeParityHarness();
});
