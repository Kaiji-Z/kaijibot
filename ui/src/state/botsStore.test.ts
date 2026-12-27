import { describe, expect, it } from "vitest";
import type { GatewayFrame } from "../gateway/frames.ts";
import errorDoc from "../test-fixtures/frames/error.json" with { type: "json" };
import pongDoc from "../test-fixtures/frames/pong.json" with { type: "json" };
import toolDoc from "../test-fixtures/frames/tool.json" with { type: "json" };
import {
  applyAgentList,
  applySessionSettled,
  applySessionSnapshot,
  applyBotsFrame,
  EMPTY_BOTS_STATE,
  botIdOfSessionKey,
  isInjectedFailure,
} from "./botsStore.ts";

// The three fixtures were recorded from the isolated gateway (T0.2); the replays here are the
// acceptance of spec T1.3 step 5: pong runs working→end, tool has the right steps, error leaves
// one failed run, and a replay with a seq gap converges to the same state as the full replay.

type FrameDoc = { frames: GatewayFrame[] };

function replay(frames: GatewayFrame[]) {
  let state = EMPTY_BOTS_STATE;
  for (const frame of frames) {
    state = applyBotsFrame(state, frame);
  }
  return state;
}

const PONG_RUN = "run-1797677650";
const TOOL_RUN = "run-1797677726";
const SESSION = "agent:main:main";

describe("fixture replay: pong", () => {
  const state = replay((pongDoc as FrameDoc).frames);

  it("the run goes from running to done", () => {
    const run = state.runs[PONG_RUN];
    expect(run).toBeTruthy();
    expect(run?.state).toBe("done");
    expect(run?.sessionKey).toBe(SESSION);
    expect(run?.botId).toBe("main");
    expect(run?.startedAt).toBe(1797677653127);
    expect(run?.endedAt).toBe(1797677656447);
  });

  it("the session row carries the snapshot the gateway sent last", () => {
    const row = state.rows[SESSION];
    expect(row?.status).toBe("done");
    expect(row?.updatedAt).toBe(1797677656447);
  });

  it("the final message is recorded for the session", () => {
    const final = state.finals[SESSION];
    expect(final?.text).toBe("pong");
    expect(final?.failed).toBe(false);
    expect(final?.runId).toBe(PONG_RUN);
  });
});

describe("fixture replay: tool", () => {
  const state = replay((toolDoc as FrameDoc).frames);

  it("the run is done and has one step per item of the tool call", () => {
    const run = state.runs[TOOL_RUN];
    expect(run?.state).toBe("done");
    const ids = run?.steps.map((step) => step.id) ?? [];
    expect(ids).toEqual([
      "tool:call_d1dac71946fb46a2a35d7052",
      "command:call_d1dac71946fb46a2a35d7052",
    ]);
  });

  it("the tool step ends done with the name and the title the item carried", () => {
    const step = state.runs[TOOL_RUN]?.steps[0];
    expect(step?.toolName).toBe("exec");
    expect(step?.title).toBe("exec print text, `echo hi`");
    expect(step?.target).toBe("print text, `echo hi`");
    expect(step?.status).toBe("done");
    expect(step?.startedAt).toBe(1797677746986);
  });

  it("the command step ends done too", () => {
    const step = state.runs[TOOL_RUN]?.steps[1];
    expect(step?.kind).toBe("command");
    expect(step?.status).toBe("done");
  });
});

describe("fixture replay: error", () => {
  const state = replay((errorDoc as FrameDoc).frames);

  it("the injected failure leaves one failed run, although no lifecycle ever arrived", () => {
    const runs = Object.values(state.runs);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.state).toBe("failed");
    expect(runs[0]?.sessionKey).toBe(SESSION);
    expect(state.finals[SESSION]?.failed).toBe(true);
  });
});

describe("botIdOfSessionKey", () => {
  it("agent keys carry their bot, other keys do not", () => {
    expect(botIdOfSessionKey("agent:main:main")).toBe("main");
    expect(botIdOfSessionKey("agent:writer:subagent:u1")).toBe("writer");
    expect(botIdOfSessionKey("room:r1:main")).toBeNull();
  });

  it("isInjectedFailure follows spec erratum R2 (provider kaijibot + the warning prefix)", () => {
    expect(
      isInjectedFailure({
        provider: "kaijibot",
        content: [{ type: "text", text: "⚠️ Agent failed before reply: boom" }],
      }),
    ).toBe(true);
    expect(
      isInjectedFailure({
        provider: "zai",
        content: [{ type: "text", text: "⚠️ Agent failed before reply: boom" }],
      }),
    ).toBe(false);
    expect(
      isInjectedFailure({ provider: "kaijibot", content: [{ type: "text", text: "pong" }] }),
    ).toBe(false);
  });
});

describe("seq-gap re-pull (spec 9.7)", () => {
  const frames = (toolDoc as FrameDoc).frames;

  it("a replay with dropped frames, then the same snapshot, lands in the same row and run state", () => {
    // Replay half, drop the stretch in the middle (a seq gap the client would detect).
    const half = Math.floor(frames.length / 2);
    const dropped = frames.filter((frame) => (frame.seq ?? 0) >= 26 && (frame.seq ?? 0) <= 36);
    let partial = EMPTY_BOTS_STATE;
    for (const frame of frames.slice(0, half).filter((frame) => !dropped.includes(frame))) {
      partial = applyBotsFrame(partial, frame);
    }
    expect(dropped.length).toBeGreaterThan(0);
    // The run may still look running here, because its end frame was dropped.
    const gapRun = partial.runs[TOOL_RUN];
    expect(gapRun?.state).toBe("running");

    // The re-pull: the same rows a fresh sessions.list would return (the last row of the fixture).
    const full = replay(frames);
    const row = full.rows[SESSION];
    const healed = applySessionSnapshot(partial, [row]);
    expect(healed.rows[SESSION]).toEqual(full.rows[SESSION]);
    // The half-played run whose session is no longer running is gone (its events are lost);
    // the state the UI shows comes from the row, exactly as in the full replay.
    expect(healed.runs[TOOL_RUN]).toBeUndefined();
    expect(healed.rows[SESSION]?.status).toBe(full.rows[SESSION]?.status);
    expect(healed.sessionsLoaded).toBe(true);
  });

  it("a finished run survives the re-pull", () => {
    const full = replay(frames);
    const row = full.rows[SESSION];
    if (!row) {
      throw new Error("the fixture lost the session row");
    }
    const healed = applySessionSnapshot(full, [row]);
    expect(healed.runs[TOOL_RUN]?.state).toBe("done");
  });
});

describe("applyAgentList", () => {
  it("records the bots and the default id", () => {
    const state = applyAgentList(EMPTY_BOTS_STATE, {
      bots: [
        { id: "main", name: "main", isDefault: true },
        { id: "writer", name: "writer" },
      ],
      defaultId: "main",
    });
    expect(state.bots.map((bot) => bot.id)).toEqual(["main", "writer"]);
    expect(state.defaultBotId).toBe("main");
    expect(state.agentsLoaded).toBe(true);
  });
});

// Recorded 2026-12-22 03:33 (evidence R37): a run stopped from the block. The `chat` frame
// carried the aborted row (its timestamp is where the call began, `durationMs` how long it
// lasted); no lifecycle end followed, and the session row stayed `running`.
describe("a stopped run and the row it left behind", () => {
  const SESSION = "agent:main:main";
  const chat = (state: string, message: Record<string, unknown>): GatewayFrame => ({
    type: "event",
    event: "chat",
    payload: { runId: "r-stop", sessionKey: SESSION, state, message },
  });

  it("the aborted row ends the run where its call ended, not where it began", () => {
    let state = applyBotsFrame(EMPTY_BOTS_STATE, {
      type: "event",
      event: "agent",
      payload: {
        runId: "r-stop",
        sessionKey: SESSION,
        stream: "lifecycle",
        data: { phase: "start", startedAt: 1000 },
        ts: 1000,
      },
    });
    state = applyBotsFrame(
      state,
      chat("aborted", { role: "assistant", content: "", timestamp: 7100, durationMs: 177 }),
    );
    expect(state.runs["r-stop"]).toMatchObject({ state: "aborted", endedAt: 7277 });
  });

  it("a session the page saw end gets that ending back as a run — once, however often it is told", () => {
    const withRow = applySessionSnapshot(EMPTY_BOTS_STATE, [
      { key: SESSION, kind: "direct", updatedAt: 7300, status: "running", startedAt: 1000 },
    ]);
    const settled = applySessionSettled(withRow, SESSION, 7277);
    expect(settled.runs[`settled:${SESSION}`]).toMatchObject({
      sessionKey: SESSION,
      botId: "main",
      startedAt: 1000,
      endedAt: 7277,
      state: "aborted",
    });
    expect(applySessionSettled(settled, SESSION, 7277)).toBe(settled);
    // The ending outlives a re-pull: a finished run stays.
    const pulled = applySessionSnapshot(settled, [
      { key: SESSION, kind: "direct", updatedAt: 7300, status: "running", startedAt: 1000 },
    ]);
    expect(pulled.runs[`settled:${SESSION}`]).toBeDefined();
  });

  it("a stop the page watched is one ending: the run it saw end stands, with no settled one beside it", () => {
    // A stop on the live page (browser 2026-12-27): the abort frame ended the run the page had
    // watched, the session row still said `running` and the transcript's tail was the aborted
    // row — the two signals the settled ending was made for, on a page that saw no run (after a
    // reload). Both stood as runs of the turn, and the turn wore two 「已停止」 blocks.
    let state = applySessionSnapshot(EMPTY_BOTS_STATE, [
      { key: SESSION, kind: "direct", updatedAt: 7300, status: "running", startedAt: 1000 },
    ]);
    state = applyBotsFrame(state, {
      type: "event",
      event: "agent",
      payload: {
        runId: "r-stop",
        sessionKey: SESSION,
        stream: "lifecycle",
        data: { phase: "start", startedAt: 1000 },
        ts: 1000,
      },
    });
    state = applyBotsFrame(
      state,
      chat("aborted", { role: "assistant", content: "", timestamp: 7100, durationMs: 177 }),
    );
    expect(state.runs["r-stop"]).toMatchObject({ state: "aborted", endedAt: 7277 });
    expect(applySessionSettled(state, SESSION, 7277)).toBe(state);
    expect(Object.keys(state.runs)).toEqual(["r-stop"]);
  });

  it("a settled ending steps aside when the page's own run of that turn ends after it", () => {
    // The other order: the aborted row reached the page before the abort frame did, and the
    // settled ending was put in first — while the run the page watched still stood as running.
    let state = applySessionSnapshot(EMPTY_BOTS_STATE, [
      { key: SESSION, kind: "direct", updatedAt: 7300, status: "running", startedAt: 1000 },
    ]);
    state = applyBotsFrame(
      state,
      chat("delta", { role: "assistant", content: "说了一", timestamp: 1000 }),
    );
    state = applySessionSettled(state, SESSION, 7277);
    expect(Object.keys(state.runs)).toEqual(["r-stop", `settled:${SESSION}`]);
    state = applyBotsFrame(
      state,
      chat("aborted", { role: "assistant", content: "", timestamp: 7100, durationMs: 177 }),
    );
    expect(Object.keys(state.runs)).toEqual(["r-stop"]);
    expect(state.runs["r-stop"]).toMatchObject({ state: "aborted", endedAt: 7277 });
  });
});

// The frames below were captured live on the isolated gateway (2026-12-22, after
// `sessions.subscribe`): the sessions methods send `sessions.changed` with the row's fields
// flat beside `sessionKey` and no `key` — the chat pipeline nests the row under `session`.
describe("sessions.changed, the sessions methods' flat shape", () => {
  const PROBE = "agent:writer:dashboard:f201bc78";
  const change = (payload: Record<string, unknown>): GatewayFrame => ({
    type: "event",
    event: "sessions.changed",
    payload,
  });

  it("a created session lands as a row", () => {
    const state = applyBotsFrame(
      EMPTY_BOTS_STATE,
      change({
        sessionKey: PROBE,
        reason: "create",
        ts: 1797945299070,
        updatedAt: 1797945299013,
        sessionId: "3ab6b984",
        kind: "direct",
        label: "probe created",
        displayName: "probe created",
        modelProvider: "zai",
        model: "glm-5.3-flash",
      }),
    );
    expect(state.rows[PROBE]).toEqual({
      key: PROBE,
      updatedAt: 1797945299013,
      sessionId: "3ab6b984",
      kind: "direct",
      label: "probe created",
      displayName: "probe created",
      modelProvider: "zai",
      model: "glm-5.3-flash",
    });
  });

  it("a patch reaches the row: the thinking level, the model, the label", () => {
    let state = applySessionSnapshot(EMPTY_BOTS_STATE, [
      {
        key: PROBE,
        kind: "direct",
        updatedAt: 1,
        label: "probe created",
        modelProvider: "zai",
        model: "glm-5.3-flash",
      },
    ]);
    state = applyBotsFrame(
      state,
      change({
        sessionKey: PROBE,
        reason: "patch",
        ts: 1797945299795,
        updatedAt: 1797945299771,
        sessionId: "3ab6b984",
        kind: "direct",
        label: "probe created",
        displayName: "probe created",
        thinkingLevel: "high",
        modelProvider: "zai",
        model: "glm-5.1",
      }),
    );
    expect(state.rows[PROBE]).toMatchObject({ thinkingLevel: "high", model: "glm-5.1" });
    // The envelope stays out of the row.
    expect(state.rows[PROBE]).not.toHaveProperty("reason");
    expect(state.rows[PROBE]).not.toHaveProperty("ts");
    expect(state.rows[PROBE]).not.toHaveProperty("sessionKey");
  });

  it("a field the patch cleared is gone from the row, and so is a run's timing after a reset", () => {
    let state = applySessionSnapshot(EMPTY_BOTS_STATE, [
      {
        key: PROBE,
        kind: "direct",
        updatedAt: 1,
        label: "probe label",
        thinkingLevel: "high",
        status: "done",
        startedAt: 10,
        endedAt: 20,
        runtimeMs: 10,
        lastMessagePreview: "kept: the list adds it, the frame does not state it",
      },
    ]);
    state = applyBotsFrame(
      state,
      change({
        sessionKey: PROBE,
        reason: "reset",
        ts: 1797945302746,
        updatedAt: 1797945302711,
        sessionId: "1a13b398",
        kind: "direct",
        systemSent: false,
        modelProvider: "zai",
        model: "glm-5.3-flash",
      }),
    );
    expect(state.rows[PROBE]).not.toHaveProperty("label");
    expect(state.rows[PROBE]).not.toHaveProperty("thinkingLevel");
    expect(state.rows[PROBE]).not.toHaveProperty("status");
    expect(state.rows[PROBE]).not.toHaveProperty("startedAt");
    // A field the frame never states is left as the list gave it.
    expect(state.rows[PROBE]?.lastMessagePreview).toMatch(/^kept/);
    expect(state.rows[PROBE]?.sessionId).toBe("1a13b398");
  });

  it("a deleted session leaves the rows; a frame with no row behind it adds none", () => {
    const withRow = applySessionSnapshot(EMPTY_BOTS_STATE, [
      { key: PROBE, kind: "direct", updatedAt: 1 },
    ]);
    const gone = applyBotsFrame(
      withRow,
      change({ sessionKey: PROBE, reason: "delete", ts: 1797945304000 }),
    );
    expect(gone.rows[PROBE]).toBeUndefined();
    const unknown = applyBotsFrame(
      EMPTY_BOTS_STATE,
      change({ sessionKey: "agent:writer:dashboard:nope", reason: "delete", ts: 1 }),
    );
    expect(unknown).toBe(EMPTY_BOTS_STATE);
    const rowless = applyBotsFrame(
      EMPTY_BOTS_STATE,
      change({ sessionKey: "agent:writer:dashboard:nope", reason: "patch", ts: 1 }),
    );
    expect(rowless.rows).toEqual({});
  });

  it("the chat pipeline's nested shape still lands, envelope and all", () => {
    const state = applyBotsFrame(
      EMPTY_BOTS_STATE,
      change({
        sessionKey: SESSION,
        phase: "start",
        runId: "run-1",
        ts: 5,
        session: { key: SESSION, kind: "direct", updatedAt: 5, status: "running" },
      }),
    );
    expect(state.rows[SESSION]).toEqual({
      key: SESSION,
      kind: "direct",
      updatedAt: 5,
      status: "running",
    });
    expect(state.runs["run-1"]).toMatchObject({ sessionKey: SESSION, state: "running" });
  });
});

describe("a chat frame that failed", () => {
  const failWith = (extra: Record<string, unknown>) =>
    applyBotsFrame(EMPTY_BOTS_STATE, {
      type: "event",
      event: "chat",
      payload: { runId: "run-refused", sessionKey: SESSION, state: "error", ...extra },
    });

  it("names the reason the gateway sends with no message of its own", () => {
    // A slash command runs no agent turn; when it is refused the reason comes in `errorMessage`
    // and nothing else comes (2026-12-27).
    const state = failWith({ errorMessage: "Unknown command: /foo" });
    expect(state.runs["run-refused"]?.state).toBe("failed");
    expect(state.runs["run-refused"]?.errorText).toBe("Unknown command: /foo");
  });

  it("fails the run all the same when neither a message nor a reason comes", () => {
    // A frame may carry no reason at all (the activity board seeds one): the run is failed and
    // the page says so without naming why. It used to throw on the missing field (2026-12-27).
    const state = failWith({});
    expect(state.runs["run-refused"]?.state).toBe("failed");
    expect(state.runs["run-refused"]?.errorText).toBeUndefined();
  });
});
