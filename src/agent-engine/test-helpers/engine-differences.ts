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
  PARITY_SESSION_ID,
  type ScenarioArtifacts,
  type ScenarioTurnArtifacts,
} from "./run-scenario.js";
import { SUMMARY_REPLY } from "./scenarios.js";

/**
 * Expectations of the scenarios whose outcome depends on the loop itself:
 * what a refused turn leaves behind, what the configured compaction reserve
 * does, and what a session file the runner did not write itself does to the
 * next turn. The other scenarios assert their artifacts in
 * `engine-parity.test.ts` directly.
 */

export const CONTEXT_OVERFLOW_TEXT =
  "Context overflow: prompt too large for the model. Try /reset (or /new) to start a fresh session, or use a larger-context model.";

export const PREEMPTIVE_OVERFLOW_ERROR_TEXT =
  "Context overflow: prompt too large for the model (precheck).";

const OVERFLOW_HEADLINE = "Context overflow: prompt too large for the model.";

/**
 * The events of a turn the runner refused before the loop started — registered
 * difference, 2026-12-28: pi's loop left such a turn without any event. The
 * runner says the turn is on before the first recovery attempt (so clients show
 * it working and a stop key), reports each precheck compaction, and ends the
 * run the loop never took (`loopNeverRan`; the reply itself stays the overflow
 * payload). `attempts` compactions ran, each reporting whether it compacted.
 */
function refusedTurnEvents(attempts: number, compacted: boolean): ScenarioTurnArtifacts["events"] {
  const events: ScenarioTurnArtifacts["events"] = [
    { stream: "lifecycle", data: { phase: "start" } },
  ];
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    events.push(
      { stream: "compaction", data: { phase: "start" } },
      {
        stream: "compaction",
        data: { phase: "end", willRetry: compacted, completed: compacted },
      },
    );
  }
  events.push({
    stream: "lifecycle",
    data: { phase: "error", error: OVERFLOW_HEADLINE, loopNeverRan: true },
  });
  return events;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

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
 * compact: the user gets the overflow message and nothing is persisted. The
 * runner still announces the turn and ends it (registered difference, see
 * `refusedTurnEvents`).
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
  expect(artifacts.turns[turnIndex]?.events).toEqual(refusedTurnEvents(1, false));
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
 * The entry the engine writes when S10c's first turn ends: the question was
 * the prefix of a split turn, so it was summarized into the turn-context
 * section of a summary that has no prior history.
 */
const S10C_SPLIT_TURN_SUMMARY = `No prior history.\n\n---\n\n**Turn Context (split turn):**\n\n${SUMMARY_REPLY}`;

/**
 * S10c: the configured reserve of 24000 reaches both the engine's own check
 * and the precheck, which leaves 8000 of a 32000 window. The first reply
 * reports 12000 tokens, so the engine compacts when its turn ends: the
 * question is summarized as the prefix of a split turn and the long reply is
 * kept whole, because a single message cannot be cut. The next prompt is still
 * over the budget. The runner compacts three more times without removing
 * anything, then refuses the turn.
 */
export function expectRefusedAfterThreeCompactionAttempts(artifacts: ScenarioArtifacts): void {
  const reserveTokens = 24_000;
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
  expect(artifacts.turns[1]?.events).toEqual(refusedTurnEvents(3, true));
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

  // The refused turn made no model call of its own and reports no usage at all.
  expect(
    asRecord(asRecord(asRecord(artifacts.turns[1]?.result).meta).agentMeta).usage,
  ).toBeUndefined();
}

/** A turn answered normally and persisted. */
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

/** S10e: the session is usable again after a refused turn. */
export function expectSessionRecoversAfterRefusal(artifacts: ScenarioArtifacts): void {
  expectTurnRefusedWithoutHistory(artifacts, 0, {
    contextWindowTokens: 32_000,
    reserveTokens: 20_000,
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

/** S11a: a header-only session (what `/new` leaves) works. */
export function expectHeaderOnlySessionWorks(artifacts: ScenarioArtifacts): void {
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
 * S11b: the turn is answered and persisted, and the earlier prompt that never
 * got a reply is dropped when the file is reset (`prepareSessionManagerForRun`
 * keeps only the header).
 */
export function expectUnansweredPromptIsDropped(artifacts: ScenarioArtifacts): void {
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
 * S11c: the turn is answered and persisted. An empty file has no header to
 * adopt, so the session gets a generated id instead of the requested one (the
 * runner only renames sessions whose file did not exist).
 */
export function expectEmptyFileSessionWorks(artifacts: ScenarioArtifacts): void {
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
 * S16: `bash` is neither offered nor executed. The call fails with "not
 * found", the file is never written, and the follow-up request is a clean
 * `system, user` pair.
 */
export function expectBuiltInBashAbsent(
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

/**
 * S20 with `agents.defaults.loop.stageTiming` on: every persisted assistant
 * entry carries `timing: { prepMs, ttftMs, durationMs }` and every tool-result
 * entry `timing: { durationMs }`, each a finite non-negative number (`ttftMs`
 * may be null when a stream ended before its first event). pi's loop wrote no
 * timings. `roles` is the full sequence of message entries, user ones included.
 */
export function expectStageTiming(artifacts: ScenarioArtifacts, roles: string[]): void {
  const messages = artifacts.sessionEntries
    .filter((entry) => entry.type === "message")
    .map((entry) => asRecord(entry.message));
  expect(messages.map((message) => message.role)).toEqual(roles);
  for (const message of messages) {
    if (message.role === "user") {
      expect(message).not.toHaveProperty("timing");
      continue;
    }
    const keys = message.role === "assistant" ? ["durationMs", "prepMs", "ttftMs"] : ["durationMs"];
    const timing = asRecord(message.timing);
    expect(Object.keys(timing).toSorted()).toEqual(keys);
    for (const key of keys) {
      const value = timing[key];
      if (key === "ttftMs" && value === null) {
        continue;
      }
      expect(Number.isFinite(value)).toBe(true);
      expect(value as number).toBeGreaterThanOrEqual(0);
    }
  }
}

/** The same entries with the switch off: no `timing` on any message. */
export function expectNoStageTiming(artifacts: ScenarioArtifacts): void {
  for (const entry of artifacts.sessionEntries) {
    if (entry.type === "message") {
      expect(asRecord(entry.message)).not.toHaveProperty("timing");
    }
  }
}
