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
 * 2. The configured compaction reserve (F14). pi's resource loader reloads the
 *    settings right after KaijiBot applied `agents.defaults.compaction` to them,
 *    so the precheck and pi's own compaction always run on pi's default 16384.
 *    The native loop loads no pi resources and the configured value survives,
 *    so the same scenario can compact on one engine and not on the other.
 * 3. Session files without an assistant message (F2). pi creates the file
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
 * The reserve the overflow precheck ran on (difference 2): pi's default, or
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
 * The entry the engine writes when S10c's first turn ends on the native loop:
 * the question was the prefix of a split turn, so it was summarized into the
 * turn-context section of a summary that has no prior history.
 */
const S10C_SPLIT_TURN_SUMMARY = `No prior history.\n\n---\n\n**Turn Context (split turn):**\n\n${SUMMARY_REPLY}`;

/**
 * S10c on the native loop: the configured reserve of 24000 reaches both the
 * engine's own check and the precheck (difference 2), which leaves 8000 of a
 * 32000 window. The first reply reports 12000 tokens, so the engine compacts
 * when its turn ends: the question is summarized as the prefix of a split turn
 * and the long reply is kept whole, because a single message cannot be cut. The
 * next prompt is still over the budget. The runner compacts three more times
 * without removing anything, then refuses the turn.
 */
export function expectNativeRefusedAfterThreeCompactionAttempts(
  artifacts: ScenarioArtifacts,
): void {
  const reserveTokens = precheckReserveTokens("native", 24_000);
  const summaryRequests = artifacts.turns[1]?.requests ?? [];

  expect(artifacts.turns.map((turn) => turn.requests.length)).toEqual([2, 3]);

  // The engine's own compaction asks for one summary: of the turn's prefix.
  const engineSummary = artifacts.turns[0]?.requests[1];
  expect(engineSummary?.response).toBe("sse");
  expect(toolNames(engineSummary?.body)).toEqual([]);
  expect(wireMessages(engineSummary?.body)[0]?.content).toMatch(
    /^You are a context summarization assistant\./u,
  );
  const engineSummaryPrompt = wireMessages(engineSummary?.body)[1]?.content ?? "";
  expect(engineSummaryPrompt).toContain("<conversation>\n[User]: first question\n</conversation>");
  expect(engineSummaryPrompt).toContain("This is the PREFIX of a turn that was too large to keep.");

  // Every precheck attempt asks for a summary; each one describes an empty
  // conversation and carries the summary written before it.
  for (const request of summaryRequests) {
    expect(toolNames(request.body)).toEqual([]);
    expect(request.response).toBe("sse");
    expect(wireMessages(request.body)[0]?.content).toMatch(
      /^You are a context summarization assistant\./u,
    );
    expect(wireMessages(request.body)[1]?.content).toContain("<conversation>\n\n</conversation>");
  }
  expect(wireMessages(summaryRequests[0]?.body)[1]?.content).toContain(
    `<previous-summary>\n${S10C_SPLIT_TURN_SUMMARY}\n</previous-summary>`,
  );
  for (const request of summaryRequests.slice(1)) {
    expect(wireMessages(request.body)[1]?.content).toContain(
      `<previous-summary>\n${SUMMARY_REPLY}\n</previous-summary>`,
    );
  }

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

  // Four compaction entries — the engine's, then three by the precheck — all of
  // which keep the long reply; the prompt itself was never appended.
  const longReplyEntry = artifacts.sessionEntries[5];
  expect(longReplyEntry?.type).toBe("message");
  const compactions = sessionEntries(artifacts, "compaction");
  expect(compactions).toHaveLength(4);
  expect(compactions[0]).toMatchObject({
    type: "compaction",
    summary: S10C_SPLIT_TURN_SUMMARY,
    firstKeptEntryId: longReplyEntry?.id,
    tokensBefore: 12_000,
    fromHook: false,
    details: { readFiles: [], modifiedFiles: [] },
  });
  for (const compaction of compactions.slice(1)) {
    expect(compaction).toMatchObject({
      type: "compaction",
      summary: SUMMARY_REPLY,
      firstKeptEntryId: longReplyEntry?.id,
      tokensBefore: 12_000,
      fromHook: false,
    });
  }
  expect(sessionMessages(artifacts).map((message) => message.role)).toEqual(["user", "assistant"]);
  expect(turnLogs(artifacts)).not.toContain(expect.stringMatching(/EEXIST/u));

  // The refused turn made no model call of its own and reports no usage at all
  // (the same turn on pi counts the previous turn's usage again, F15).
  expect(
    asRecord(asRecord(asRecord(artifacts.turns[1]?.result).meta).agentMeta).usage,
  ).toBeUndefined();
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
