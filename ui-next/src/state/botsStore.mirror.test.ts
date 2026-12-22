import { describe, expect, it } from "vitest";
import type { GatewayFrame } from "../gateway/frames.ts";
import { applyBotsFrame, EMPTY_BOTS_STATE, type BotsState } from "./botsStore.ts";

// The gateway sends a run's tool events to the connection that started it and mirrors each of
// them to every session subscriber as `session.tool` (recorded in frames/tool.json; evidence
// R38). A page opened — or reloaded — mid-run has the mirror alone: its run's steps take their
// arguments from it as well, and a connection that sees both copies gets one event.

const SESSION = "agent:main:main";

const start: GatewayFrame = {
  type: "event",
  event: "agent",
  payload: {
    runId: "r1",
    stream: "lifecycle",
    data: { phase: "start", startedAt: 10 },
    sessionKey: SESSION,
    seq: 1,
    ts: 10,
  },
};

const item: GatewayFrame = {
  type: "event",
  event: "agent",
  payload: {
    runId: "r1",
    stream: "item",
    data: {
      itemId: "tool:call_1",
      phase: "start",
      kind: "tool",
      title: "read a.md",
      status: "running",
      name: "read",
      startedAt: 11,
    },
    sessionKey: SESSION,
    seq: 3,
    ts: 11,
  },
};

const toolPayload = {
  runId: "r1",
  stream: "tool",
  data: { phase: "start", name: "read", toolCallId: "call_1", args: { path: "a.md" } },
  sessionKey: SESSION,
  seq: 2,
  ts: 11,
};

const own: GatewayFrame = { type: "event", event: "agent", payload: toolPayload };
/** The mirror carries the session row beside the event. */
const mirror: GatewayFrame = {
  type: "event",
  event: "session.tool",
  payload: { ...toolPayload, session: { key: SESSION, status: "running" } },
};

function replay(...frames: GatewayFrame[]): BotsState {
  return frames.reduce((state, frame) => applyBotsFrame(state, frame), EMPTY_BOTS_STATE);
}

const argsOf = (state: BotsState): unknown => state.runs.r1?.steps[0]?.argsSummary;

describe("the session.tool mirror feeds the run (evidence R38, proposal 8)", () => {
  it("a tool event that arrives only as the mirror gives the step its arguments", () => {
    const viaMirror = replay(start, item, mirror);
    const viaOwn = replay(start, item, own);
    expect(argsOf(viaMirror)).toBeTruthy();
    expect(viaMirror.runs).toEqual(viaOwn.runs);
    expect(viaMirror.rows[SESSION]?.status).toBe("running");
  });

  it("a connection that sees both copies — its own and the mirror — gets one event", () => {
    const once = replay(start, item, own);
    const twice = replay(start, item, own, mirror);
    expect(twice.runs).toEqual(once.runs);
    expect(twice.toolEdges).toEqual(["r1#2"]);
    // The mirror can be first; the own frame after it adds nothing.
    const reversed = replay(start, item, mirror, own);
    expect(reversed.runs).toEqual(replay(start, item, mirror).runs);
    expect(reversed.toolEdges).toEqual(["r1#2"]);
  });

  it("an event without a seq has no identity to remember and is taken every time", () => {
    const loose: GatewayFrame = {
      type: "event",
      event: "session.tool",
      payload: { ...toolPayload, seq: undefined, session: { key: SESSION } },
    };
    const state = replay(start, item, loose, loose);
    expect(argsOf(state)).toBeTruthy();
    expect(state.toolEdges).toEqual([]);
  });
});
