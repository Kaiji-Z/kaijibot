import { expect } from "vitest";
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
} from "./artifacts.js";
import {
  PARITY_DEFAULT_ALLOWED_TOOLS,
  PARITY_SESSION_ID,
  type EngineKind,
  type ScenarioArtifacts,
} from "./run-scenario.js";
import { SUMMARY_REPLY } from "./scenarios.js";

/**
 * Where the in-house loop (milestone 1) deliberately differs from pi, as
 * expectations. Every other scenario asserts the same artifacts for both
 * engines; the cross-engine block of `engine-parity.test.ts` compares the two
 * runs directly.
 *
 * The differences and their causes:
 *
 * 1. Tools. pi activates its own default built-ins next to whatever the runner
 *    passes, so `bash`, `edit` and `write` are offered and `bash` is pi's own
 *    (findings list, F1). The native loop runs exactly the tools it is given.
 * 2. pi's end-of-turn threshold compaction. pi summarizes a turn as soon as its
 *    reported context crosses `contextWindow - reserveTokens`. The native loop
 *    has no engine-level compaction yet (milestone 2); only KaijiBot's overflow
 *    precheck compacts.
 * 3. The configured compaction reserve (F14). pi's resource loader reloads the
 *    settings right after KaijiBot applied `agents.defaults.compaction` to them,
 *    so the precheck always runs on pi's default 16384. The native loop loads no
 *    pi resources and the configured value survives.
 * 4. Session files without an assistant message (F2). pi creates the file
 *    exclusively and fails with `EEXIST` once the runner emptied it; such a
 *    session can never be written. The native store replaces the empty file.
 */

export const CONTEXT_OVERFLOW_TEXT =
  "Context overflow: prompt too large for the model. Try /reset (or /new) to start a fresh session, or use a larger-context model.";

export const PREEMPTIVE_OVERFLOW_ERROR_TEXT =
  "Context overflow: prompt too large for the model (precheck).";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Tools a default scenario offers on the wire (difference 1). */
export function defaultToolNames(engine: EngineKind): string[] {
  return engine === "pi" ? ["read", "bash", "edit", "write"] : [...PARITY_DEFAULT_ALLOWED_TOOLS];
}

/**
 * The reserve the overflow precheck ran on (difference 3): pi's default, or
 * the configured one on the native loop.
 */
export function precheckReserveTokens(engine: EngineKind, configuredReserveTokens: number): number {
  return engine === "pi" ? 16_384 : configuredReserveTokens;
}

/** What is left for the prompt once the reserve is taken from the window. */
export function precheckBudget(contextWindowTokens: number, reserveTokens: number): number {
  return Math.max(1, contextWindowTokens - reserveTokens);
}

/** Lifecycle phases of a turn, e.g. `["start"]` when it never reached its end. */
function lifecyclePhases(artifacts: ScenarioArtifacts, turnIndex = 0): unknown[] {
  return eventsOf(artifacts, turnIndex, "lifecycle").map((event) => event.phase);
}

/** Every log line of every turn (the scenario-wide `logs` is cumulative). */
export function turnLogs(artifacts: ScenarioArtifacts): string[] {
  return artifacts.turns.flatMap((turn) => turn.logs);
}

function expectPrecheckLog(
  artifacts: ScenarioArtifacts,
  turnIndex: number,
  params: { contextWindowTokens: number; reserveTokens: number; attempt: number },
): void {
  expect(artifacts.turns[turnIndex]?.logs).toEqual(
    expect.arrayContaining([
      expect.stringMatching(
        new RegExp(
          `\\[context-overflow-precheck\\].*route=compact_only estimatedPromptTokens=\\d+ ` +
            `promptBudgetBeforeReserve=${precheckBudget(params.contextWindowTokens, params.reserveTokens)} ` +
            `overflowTokens=\\d+ toolResultReducibleChars=0 reserveTokens=${params.reserveTokens} `,
          "u",
        ),
      ),
      expect.stringContaining(
        `context overflow detected (attempt ${params.attempt}/3); attempting auto-compaction`,
      ),
    ]),
  );
}

/** Log lines of one turn, for messages the precheck prints once per attempt. */
function countTurnLogs(artifacts: ScenarioArtifacts, turnIndex: number, fragment: string): number {
  return (artifacts.turns[turnIndex]?.logs ?? []).filter((line) => line.includes(fragment)).length;
}

/** The session header entry (`type: "session"`). */
function sessionHeader(artifacts: ScenarioArtifacts): Record<string, unknown> {
  const header = artifacts.sessionEntries[0];
  expect(header?.type).toBe("session");
  return asRecord(header);
}

/**
 * A turn the precheck refused before any model request, with nothing to
 * compact: the user gets the overflow message and nothing is persisted.
 */
export function expectTurnRefusedWithoutHistory(
  artifacts: ScenarioArtifacts,
  turnIndex: number,
  params: { contextWindowTokens: number; reserveTokens: number },
): void {
  expect(artifacts.turns[turnIndex]?.requests).toHaveLength(0);
  expect(runOutcome(artifacts, turnIndex).payloads).toEqual([
    { text: CONTEXT_OVERFLOW_TEXT, isError: true },
  ]);
  expect(replyTexts(artifacts, turnIndex)).toEqual([]);
  expect(artifacts.turns[turnIndex]?.error).toBeNull();
  expect(artifacts.turns[turnIndex]?.events).toEqual([]);
  expect(asRecord(asRecord(artifacts.turns[turnIndex]?.result).meta).error).toMatchObject({
    kind: "context_overflow",
    message: PREEMPTIVE_OVERFLOW_ERROR_TEXT,
  });
  expectPrecheckLog(artifacts, turnIndex, { ...params, attempt: 1 });
  expect(artifacts.turns[turnIndex]?.logs).toEqual(
    expect.arrayContaining([
      expect.stringMatching(
        /auto-compaction failed for parity\/parity-model: no real conversation messages/u,
      ),
    ]),
  );
}

/**
 * A session that was refused before any model request keeps the header the
 * store wrote when it opened the file: a generated id and the process cwd.
 */
export function expectEngineOwnHeader(artifacts: ScenarioArtifacts): void {
  expect(sessionEntryTypes(artifacts)).toEqual([
    "session",
    "model_change",
    "thinking_level_change",
    "custom",
  ]);
  expect(sessionHeader(artifacts)).toMatchObject({
    type: "session",
    version: 3,
    id: expect.stringMatching(UUID_PATTERN),
    cwd: process.cwd(),
  });
  expect(sessionMessages(artifacts)).toEqual([]);
}

/**
 * S10 on the native loop: turn 0 is not summarized when it ends (difference
 * 2). Turn 1 starts from the usage the model reported, KaijiBot's precheck
 * holds the prompt back, and the runner compacts once: nothing can be cut from
 * a single exchange, so the summary describes an empty conversation and the
 * retried request carries it ahead of the untouched history.
 */
export function expectNativePrecheckCompactionInsteadOfEndOfTurn(
  artifacts: ScenarioArtifacts,
): void {
  const reserveTokens = precheckReserveTokens("native", 20_000);
  const requests = artifacts.requests;

  expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([1, 2, 1]);
  expect(toolNames(requests[0]?.body)).toEqual(defaultToolNames("native"));
  expect(toolNames(requests[1]?.body)).toEqual([]);
  expect(requests[1]?.body?.max_completion_tokens).toBe(4096);
  expect(
    artifacts.turns.map((_, index) => runOutcome(artifacts, index).agentMeta.compactionCount),
  ).toEqual([undefined, 1, undefined]);
  // F15 (runner behavior, the same on pi in S10c): the attempt the precheck
  // refused made no model call, so the run total falls back to the last
  // assistant usage in the history and counts the previous turn again.
  expect(runOutcome(artifacts, 1).agentMeta.usage).toMatchObject({
    input: 20_020,
    output: 107,
    total: 27,
  });
  expectPrecheckLog(artifacts, 1, { contextWindowTokens: 32_000, reserveTokens, attempt: 1 });

  // The compaction entry sits ahead of turn 1's prompt, after the turn's snapshots.
  expect(sessionEntryTypes(artifacts)).toEqual([
    "session",
    "model_change",
    "thinking_level_change",
    "custom",
    "message",
    "message",
    "custom",
    "custom",
    "custom",
    "compaction",
    "custom",
    "message",
    "message",
    "custom",
    "custom",
    "message",
    "message",
    "custom",
  ]);
  expect(turnLogs(artifacts)).not.toContain(expect.stringMatching(/EEXIST/u));
}

/**
 * S10c on the native loop: the configured reserve of 24000 reaches the precheck
 * (difference 3), which leaves 8000 of a 32000 window. The context cannot be
 * cut below that, so the runner compacts three times and then refuses the turn.
 */
export function expectNativeRefusedAfterThreeCompactionAttempts(
  artifacts: ScenarioArtifacts,
): void {
  const reserveTokens = precheckReserveTokens("native", 24_000);
  const summaryRequests = artifacts.turns[1]?.requests ?? [];

  expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([1, 3]);
  // Every attempt asks for a summary; each one describes an empty conversation.
  for (const request of summaryRequests) {
    expect(toolNames(request.body)).toEqual([]);
    expect(request.response).toBe("sse");
    expect(wireMessages(request.body)[0]?.content).toMatch(
      /^You are a context summarization assistant\./u,
    );
    expect(wireMessages(request.body)[1]?.content).toContain("<conversation>\n\n</conversation>");
  }
  expect(wireMessages(summaryRequests[1]?.body)[1]?.content).toContain("<previous-summary>");
  expect(wireMessages(summaryRequests[2]?.body)[1]?.content).toContain("<previous-summary>");

  expect(replyTexts(artifacts, 1)).toEqual([]);
  expect(artifacts.turns[1]?.error).toBeNull();
  expect(artifacts.turns[1]?.events).toEqual([]);
  expect(runOutcome(artifacts, 1).payloads).toEqual([
    { text: CONTEXT_OVERFLOW_TEXT, isError: true },
  ]);
  expect(asRecord(asRecord(artifacts.turns[1]?.result).meta).error).toMatchObject({
    kind: "context_overflow",
    message: PREEMPTIVE_OVERFLOW_ERROR_TEXT,
  });
  for (const attempt of [1, 2, 3]) {
    expectPrecheckLog(artifacts, 1, { contextWindowTokens: 32_000, reserveTokens, attempt });
  }
  expect(countTurnLogs(artifacts, 1, "attempting auto-compaction")).toBe(3);

  // Three compaction entries, none of which cut anything; the prompt itself was
  // never appended.
  const compactions = sessionEntries(artifacts, "compaction");
  expect(compactions).toHaveLength(3);
  for (const compaction of compactions) {
    expect(compaction).toMatchObject({
      type: "compaction",
      summary: SUMMARY_REPLY,
      firstKeptEntryId: artifacts.sessionEntries[1]?.id,
      tokensBefore: 12_000,
      fromHook: false,
    });
  }
  expect(sessionMessages(artifacts).map((message) => message.role)).toEqual(["user", "assistant"]);
  expect(turnLogs(artifacts)).not.toContain(expect.stringMatching(/EEXIST/u));
}

/** A turn answered normally and persisted (no F2 on the native loop). */
function expectTurnPersisted(
  artifacts: ScenarioArtifacts,
  turnIndex: number,
  prompt: string,
  reply: string,
): void {
  expect(replyTexts(artifacts, turnIndex)).toEqual([reply]);
  expect(artifacts.turns[turnIndex]?.error).toBeNull();
  expect(artifacts.turns[turnIndex]?.result).toBeDefined();
  expect(lifecyclePhases(artifacts, turnIndex)).toEqual(["start", "end"]);
  expect(artifacts.turns[turnIndex]?.requests).toHaveLength(1);
  expect(wireMessages(artifacts.turns[turnIndex]?.requests[0]?.body).at(-1)).toEqual({
    role: "user",
    content: prompt,
  });
}

function expectNoPersistFailure(artifacts: ScenarioArtifacts): void {
  expect(artifacts.sessionFileExists).toBe(true);
  expect(artifacts.sessionJsonl).not.toBe("");
  expect(turnLogs(artifacts)).not.toContain(expect.stringMatching(/EEXIST/u));
}

/** S10e on the native loop: the session is usable again after a refused turn. */
export function expectNativeSessionRecoversAfterRefusal(artifacts: ScenarioArtifacts): void {
  expectTurnRefusedWithoutHistory(artifacts, 0, {
    contextWindowTokens: 32_000,
    reserveTokens: precheckReserveTokens("native", 20_000),
  });
  expectTurnPersisted(artifacts, 1, "next question", "unreachable");
  expect(sessionEntryTypes(artifacts)).toEqual([
    "session",
    "model_change",
    "thinking_level_change",
    "custom",
    "message",
    "message",
    "custom",
  ]);
  expect(sessionMessages(artifacts)).toEqual([
    { role: "user", content: "next question" },
    { role: "assistant", content: "unreachable", stopReason: "stop" },
  ]);
  expect(sessionEntries(artifacts, "kaijibot:bootstrap-context:full")).toHaveLength(1);
  expectNoPersistFailure(artifacts);
}

/** S11a on the native loop: a header-only session (what `/new` leaves) works. */
export function expectNativeHeaderOnlySessionWorks(artifacts: ScenarioArtifacts): void {
  expect(artifacts.requests).toHaveLength(2);
  expect(replyTexts(artifacts, 0)).toEqual(["First reply"]);
  expect(replyTexts(artifacts, 1)).toEqual(["Second reply"]);
  // The second turn sees the first one; the header-only file had no history.
  expect(wireRoles(artifacts.requests[0]?.body)).toEqual(["system", "user"]);
  expect(wireRoles(artifacts.requests[1]?.body)).toEqual(["system", "user", "assistant", "user"]);
  for (const index of artifacts.turns.keys()) {
    expect(artifacts.turns[index]?.error).toBeNull();
    expect(artifacts.turns[index]?.result).toBeDefined();
    expect(lifecyclePhases(artifacts, index)).toEqual(["start", "end"]);
  }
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
  expect(sessionMessages(artifacts)).toEqual([
    { role: "user", content: "first message after /new" },
    { role: "assistant", content: "First reply", stopReason: "stop" },
    { role: "user", content: "second message" },
    { role: "assistant", content: "Second reply", stopReason: "stop" },
  ]);
  // The pre-existing header is kept as written.
  expect(sessionHeader(artifacts)).toMatchObject({
    id: PARITY_SESSION_ID,
    timestamp: "2026-11-28T00:00:00.000Z",
    cwd: process.cwd(),
  });
  expectNoPersistFailure(artifacts);
}

/**
 * S11b on the native loop: the turn is answered and persisted, and the earlier
 * prompt that never got a reply is dropped when the file is reset
 * (`prepareSessionManagerForRun` keeps only the header).
 */
export function expectNativeUnansweredPromptIsDropped(artifacts: ScenarioArtifacts): void {
  expect(artifacts.requests).toHaveLength(1);
  expect(wireRoles(artifacts.requests[0]?.body)).toEqual(["system", "user"]);
  expectTurnPersisted(artifacts, 0, "try again", "Retried");
  expect(sessionEntryTypes(artifacts)).toEqual([
    "session",
    "model_change",
    "thinking_level_change",
    "custom",
    "message",
    "message",
    "custom",
  ]);
  expect(sessionMessages(artifacts)).toEqual([
    { role: "user", content: "try again" },
    { role: "assistant", content: "Retried", stopReason: "stop" },
  ]);
  expect(artifacts.sessionJsonl).not.toContain("UNANSWERED-PREVIOUS-PROMPT");
  expectNoPersistFailure(artifacts);
}

/**
 * S11c on the native loop: the turn is answered and persisted. An empty file
 * has no header to adopt, so the session gets a generated id instead of the
 * requested one (the runner only renames sessions whose file did not exist).
 */
export function expectNativeEmptyFileSessionWorks(artifacts: ScenarioArtifacts): void {
  expect(artifacts.requests).toHaveLength(1);
  expectTurnPersisted(artifacts, 0, "continue after empty file", "Continued");
  expect(sessionEntryTypes(artifacts)).toEqual([
    "session",
    "model_change",
    "thinking_level_change",
    "custom",
    "message",
    "message",
    "custom",
  ]);
  expect(sessionMessages(artifacts)).toEqual([
    { role: "user", content: "continue after empty file" },
    { role: "assistant", content: "Continued", stopReason: "stop" },
  ]);
  expect(sessionHeader(artifacts)).toMatchObject({
    id: expect.stringMatching(UUID_PATTERN),
    cwd: process.cwd(),
  });
  expect(sessionHeader(artifacts).id).not.toBe(PARITY_SESSION_ID);
  expect(runOutcome(artifacts).agentMeta.sessionId).toBe(sessionHeader(artifacts).id);
  expectNoPersistFailure(artifacts);
}

/**
 * S16 on the native loop: `bash` is neither offered nor executed (difference
 * 1). The call fails with "not found", the file is never written, and the
 * follow-up request is a clean `system, user` pair (F3 for unknown tools).
 */
export function expectNativeBuiltInBashAbsent(
  artifacts: ScenarioArtifacts,
  state: { bashFileContent: string | null },
): void {
  expect(toolNames(artifacts.requests[0]?.body)).not.toContain("bash");
  expect(state.bashFileContent).toBeNull();
  expect(replyTexts(artifacts)).toEqual(["Marker written"]);
  expect(artifacts.turns[0]?.error).toBeNull();
  expect(lifecyclePhases(artifacts)).toEqual(["start", "end"]);
  expect(artifacts.requests).toHaveLength(2);
  expect(wireRoles(artifacts.requests[1]?.body)).toEqual(["system", "user"]);
  expect(eventsOf(artifacts, 0, "tool")).toMatchObject([
    { phase: "start", toolCallId: "call_bash" },
    { phase: "result", toolCallId: "call_bash", isError: true },
  ]);
  expect(sessionMessages(artifacts)).toEqual([
    { role: "user", content: "write the marker with bash" },
    { role: "toolResult", content: "Tool bash not found" },
    { role: "assistant", content: "Marker written", stopReason: "stop" },
  ]);
}

/** The one compaction entry of a scenario that compacted once. */
export function expectSingleCompactionEntry(
  artifacts: ScenarioArtifacts,
  params: { summary: string; tokensBefore: number },
): void {
  expect(sessionEntry(artifacts, "compaction")).toMatchObject({
    type: "compaction",
    summary: params.summary,
    // Nothing was cut: the first kept entry is the one right after the header.
    firstKeptEntryId: artifacts.sessionEntries[1]?.id,
    tokensBefore: params.tokensBefore,
    fromHook: false,
    details: { readFiles: [], modifiedFiles: [] },
  });
}
