import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  diffSystemText,
  readCacheTrace,
  requestsBySession,
  stabilityOfAttempt,
  summarizeCache,
  type TraceRequest,
} from "./cache-stability.js";
import type { AttemptRow } from "./report.js";

const KEY = "agent:main:ev-x-t-k1";

function request(
  over: Partial<TraceRequest> & { seq: number; fingerprints: string[] },
): TraceRequest {
  return {
    runId: `run-${String(over.seq)}`,
    sessionKey: KEY,
    systemDigest: "same",
    system: "You are KaijiBot.\n\nStable.",
    ...over,
  };
}

/** An attempt of `calls` model requests per turn, all in one session. */
function attempt(taskId: string, calls: number[]): AttemptRow {
  return {
    runId: "ev-x",
    taskId,
    category: "chat",
    attempt: 1,
    ok: true,
    reasons: [],
    error: null,
    retries: 0,
    wallMs: 1000,
    load1: 1,
    turns: calls.map((count) => ({
      modelCalls: count,
      calls: Array.from({ length: count }, (_, call) => ({
        uncached: 100 * (call + 1),
        cached: 900,
        output: 10,
      })),
      toolCalls: 0,
      toolErrors: 0,
      uncachedInputTokens: 100,
      cachedInputTokens: 900,
      outputTokens: 10,
      reasoningTokens: 0,
      costUsd: 0,
      toolChars: {},
      toolsUsed: [],
      finalText: "ok",
      firstCallUncachedTokens: 100,
      prepMs: [],
      requestMs: [],
      userAt: 1000,
      firstRequestAt: 1900,
    })),
    sessionKeys: calls.map(() => KEY),
    finalTexts: ["ok"],
    modelCalls: calls.length,
    toolCalls: 0,
    toolErrors: 0,
    uncachedInputTokens: 100,
    cachedInputTokens: 900,
    outputTokens: 10,
    reasoningTokens: 0,
    costUsd: 0,
    toolChars: {},
    toolsUsed: [],
    firstCallUncachedTokens: 100,
    secondTurnFirstCallUncachedTokens: null,
    requests: [],
    timeline: {
      sentAt: 500,
      runStartAt: 800,
      runDoneAt: 2000,
      firstRequestAt: 1900,
      firstPrepMs: 50,
    },
  };
}

describe("readCacheTrace", () => {
  it("keeps the stream events of a trace file, in sequence order", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cache-trace-"));
    const file = path.join(dir, "trace.jsonl");
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          stage: "stream:context",
          seq: 2,
          sessionKey: KEY,
          systemDigest: "b",
          system: "B",
          messageFingerprints: ["m3", "m4"],
        }),
        "not json",
        JSON.stringify({ stage: "cache:state", seq: 3 }),
        JSON.stringify({
          stage: "stream:context",
          seq: 1,
          sessionKey: KEY,
          systemDigest: "a",
          messageFingerprints: ["m1"],
        }),
      ].join("\n"),
    );
    const requests = readCacheTrace(file);
    expect(requests.map((entry) => entry.seq)).toEqual([1, 2]);
    expect(requests[1]).toMatchObject({
      sessionKey: KEY,
      systemDigest: "b",
      system: "B",
      fingerprints: ["m3", "m4"],
    });
    expect(requests[0]?.system).toBeNull();
    expect(readCacheTrace(path.join(dir, "missing.jsonl"))).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("diffSystemText", () => {
  it("names the block between the common head and the common tail", () => {
    const diff = diffSystemText(
      "Head\n## A\nold line\n## B\ntail\n",
      "Head\n## A\nnew line\n## B\ntail\n",
    );
    expect(diff).toEqual({ removed: ["old line"], added: ["new line"], headings: [] });
  });

  it("reports an inserted block as added only, with its heading", () => {
    const diff = diffSystemText("Head\nTail\n", "Head\n## Handshake\nhello\nTail\n");
    expect(diff).toEqual({
      removed: [],
      added: ["## Handshake", "hello"],
      headings: ["## Handshake"],
    });
  });
});

describe("stabilityOfAttempt", () => {
  it("sees an unchanged prompt and an intact history across a turn boundary", () => {
    const trace = [
      request({ seq: 1, fingerprints: ["u1"] }),
      request({ seq: 2, fingerprints: ["u1", "a1", "u2"] }),
    ];
    const row = attempt("t", [1, 1]);
    const stability = stabilityOfAttempt(row, requestsBySession(trace));
    expect(stability.aligned).toBe(true);
    expect(stability.requests).toHaveLength(1);
    expect(stability.requests[0]).toMatchObject({
      fromTurn: 0,
      toTurn: 1,
      toCall: 0,
      turnBoundary: true,
      sameSession: true,
      systemChanged: false,
      historyChanged: false,
      sharedMessages: 1,
      previousMessages: 1,
      newMessages: 2,
      systemDiff: null,
      uncached: 100,
      cached: 900,
    });
  });

  it("names the changed lines when the system prompt changed between turns", () => {
    const trace = [
      request({ seq: 1, fingerprints: ["u1"], systemDigest: "a", system: "Head\nTail\n" }),
      request({
        seq: 2,
        fingerprints: ["u1", "a1", "u2"],
        systemDigest: "b",
        system: "Head\n## Handshake\nhi\nTail\n",
      }),
    ];
    const stability = stabilityOfAttempt(attempt("t", [1, 1]), requestsBySession(trace));
    expect(stability.requests[0]).toMatchObject({
      systemChanged: true,
      historyChanged: false,
      systemDiff: { added: ["## Handshake", "hi"], headings: ["## Handshake"] },
    });
  });

  it("sees an earlier message rewritten inside a turn", () => {
    const trace = [
      request({ seq: 1, fingerprints: ["u1"] }),
      request({ seq: 2, fingerprints: ["u1", "a1", "r1"] }),
      request({ seq: 3, fingerprints: ["u1", "a1", "r1-rewritten", "a2", "r2"] }),
    ];
    const stability = stabilityOfAttempt(attempt("t", [3]), requestsBySession(trace));
    expect(stability.requests.map((entry) => entry.historyChanged)).toEqual([false, true]);
    expect(stability.requests[1]).toMatchObject({
      turnBoundary: false,
      sharedMessages: 2,
      previousMessages: 3,
      newMessages: 3,
      toCall: 2,
      uncached: 300,
    });
  });

  it("counts a turn in another session as a boundary with nothing shared", () => {
    const trace = [
      request({ seq: 1, fingerprints: ["u1"] }),
      request({
        seq: 2,
        sessionKey: `${KEY}-s1`,
        fingerprints: ["u9"],
      }),
    ];
    const row = attempt("t", [1, 1]);
    row.sessionKeys = [KEY, `${KEY}-s1`];
    const stability = stabilityOfAttempt(row, requestsBySession(trace));
    expect(stability.requests[0]).toMatchObject({
      turnBoundary: true,
      sameSession: false,
      historyChanged: false,
      sharedMessages: 0,
      newMessages: 1,
    });
  });

  it("refuses to guess when the trace and the transcript disagree", () => {
    const three = [
      request({ seq: 1, fingerprints: ["u1"] }),
      request({ seq: 2, fingerprints: ["u1", "a1"] }),
      request({ seq: 3, fingerprints: ["u1", "a1", "a2"] }),
    ];
    // The transcript knows two requests, the trace three (a retry).
    expect(stabilityOfAttempt(attempt("t", [2]), requestsBySession(three))).toEqual({
      aligned: false,
      requests: [],
    });
    // The transcript knows three, the trace two (a request that was not sent).
    expect(
      stabilityOfAttempt(attempt("t", [3]), requestsBySession(three.slice(0, 2))).aligned,
    ).toBe(false);
    // No trace at all.
    expect(stabilityOfAttempt(attempt("t", [2]), new Map()).aligned).toBe(false);
  });
});

describe("summarizeCache", () => {
  const boundary = (over: Partial<AttemptRow["requests"][number]> = {}) => ({
    fromTurn: 0,
    toTurn: 1,
    toCall: 0,
    turnBoundary: true,
    sameSession: true,
    systemChanged: false,
    historyChanged: false,
    sharedMessages: 1,
    previousMessages: 1,
    newMessages: 2,
    systemDiff: null,
    uncached: 100,
    cached: 900,
    ...over,
  });

  it("counts turn boundaries by what changed, with the later request's usage", () => {
    const rows = [
      { ...attempt("a", [1, 1]), requests: [boundary({ uncached: 20, cached: 9980 })] },
      {
        ...attempt("b", [1, 1]),
        requests: [
          boundary({
            systemChanged: true,
            uncached: 9000,
            cached: 0,
            systemDiff: {
              removed: [],
              added: ["## Handshake", "hi"],
              headings: ["## Handshake"],
            },
          }),
        ],
      },
      {
        ...attempt("c", [1, 1]),
        requests: [
          boundary({
            historyChanged: true,
            sharedMessages: 0,
            uncached: 6000,
            cached: 3000,
          }),
        ],
      },
    ];
    const summary = summarizeCache(rows);
    expect(summary.measuredAttempts).toBe(3);
    expect(summary.unalignedAttempts).toBe(0);
    expect(summary.turnBoundaries.unchanged).toEqual({
      count: 1,
      medianUncached: 20,
      medianCached: 9980,
    });
    expect(summary.turnBoundaries.systemChanged).toEqual({
      count: 1,
      medianUncached: 9000,
      medianCached: 0,
    });
    expect(summary.turnBoundaries.historyChanged).toEqual({
      count: 1,
      medianUncached: 6000,
      medianCached: 3000,
    });
    expect(summary.systemDiffs).toEqual([
      { key: "## Handshake", count: 1, sample: "## Handshake" },
    ]);
    expect(summary.boundaries.map((entry) => entry.taskId)).toEqual(["a", "b", "c"]);
  });

  it("separates changes inside a turn and does not count a single request as a mismatch", () => {
    const within = { ...boundary(), turnBoundary: false, historyChanged: true, sharedMessages: 0 };
    const summary = summarizeCache([
      attempt("single", [1]),
      { ...attempt("multi", [2]), requests: [within] },
      attempt("unmatched", [2]),
    ]);
    expect(summary.unalignedAttempts).toBe(1);
    expect(summary.withinTurn).toEqual({ changed: 1, unchanged: 0 });
    expect(summary.withinTurnChanges).toEqual([{ taskId: "multi", attempt: 1, request: within }]);
    expect(summary.boundaries).toEqual([]);
  });
});
