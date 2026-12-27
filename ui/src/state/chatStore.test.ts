import { describe, expect, it } from "vitest";
import type { RunView } from "../domain/types.ts";
import type { GatewayFrame } from "../gateway/frames.ts";
import {
  applyChatFrame,
  applyChatHistory,
  applySendFailed,
  applySending,
  applySent,
  applySessionMessage,
  EMPTY_CHAT_STATE,
  timelineOf,
} from "./chatStore.ts";

// The chat fold (spec 5.6): streamed text is the full-so-far text (the old UI replaces, too),
// `final` clears the stream, `session.message` dedupes by messageId and replaces the streamed
// text, and frames of other sessions are ignored.

const chatFrame = (
  state: string,
  text: string,
  over: Record<string, unknown> = {},
): GatewayFrame => ({
  type: "event",
  event: "chat",
  payload: {
    state,
    sessionKey: "agent:main:main",
    runId: "r1",
    message: { role: "assistant", content: [{ type: "text", text }], timestamp: 500 },
    ...over,
  },
});

describe("applyChatFrame", () => {
  it("deltas only mark the streaming run (§5.11: text buffers in the Timeline, not here); final clears and stores", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", []);
    state = applyChatFrame(state, chatFrame("delta", "po"));
    expect(state.streaming).toEqual({ runId: "r1", text: "" });
    // 300 further deltas leave the store untouched (same object reference).
    const stable = state;
    for (let i = 0; i < 300; i += 1) {
      state = applyChatFrame(state, chatFrame("delta", `pong-${i}`));
    }
    expect(state).toBe(stable);
    state = applyChatFrame(state, chatFrame("final", "pong"));
    expect(state.streaming).toEqual({ runId: null, text: "" });
    // Keyed by RUN: a run's block carries its own final (keyed by session, every block of the
    // session showed the latest reply — one answer rendered twice, 2026-12-21).
    expect(state.finals["agent:main:main"]).toBeUndefined();
    expect(state.finals.r1?.text).toBe("pong");
    expect(state.finals.r1?.runId).toBe("r1");
    expect(state.finals.r1?.sessionKey).toBe("agent:main:main");
  });

  it("the next run's final is kept beside the first one's — neither overwrites the other", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", []);
    state = applyChatFrame(state, chatFrame("final", "第一回"));
    state = applyChatFrame(state, chatFrame("final", "第二回", { runId: "r2" }));
    expect(Object.keys(state.finals)).toEqual(["r1", "r2"]);
    expect(state.finals.r1?.text).toBe("第一回");
    expect(state.finals.r2?.text).toBe("第二回");
  });

  it("frames of other sessions change nothing", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", []);
    state = applyChatFrame(
      state,
      chatFrame("delta", "别处的", { sessionKey: "agent:writer:main" }),
    );
    expect(state.streaming.text).toBe("");
  });
});

// A stop mid-stream (browser 2026-12-27): the gateway answers `chat.abort` with an `aborted`
// frame that carries the partial text, then persists the partial as rows a moment later.
describe("a stopped run keeps its words", () => {
  it("a stopped run keeps the words it had written: the aborted frame's text is its reply until its row lands", () => {
    // The gateway's abort frame carries the partial text. The stream buffer went with it (the
    // bubble cleared) and the store kept no final, so until the persisted row reached the page
    // the half-written reply was nowhere — and it stayed nowhere when no row came (2026-12-27).
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", [
      { role: "user", content: "在吗", timestamp: 100, messageId: "u1" },
    ]);
    state = applyChatFrame(state, chatFrame("delta", "说了一半"));
    state = applyChatFrame(state, chatFrame("aborted", "说了一半"));
    expect(state.streaming).toEqual({ runId: null, text: "" });
    expect(state.finals.r1?.text).toBe("说了一半");
    // The row the gateway persisted for the partial takes over; the reply still shows once.
    state = applySessionMessage(
      state,
      {
        type: "event",
        event: "session.message",
        payload: {
          sessionKey: "agent:main:main",
          messageId: "a1",
          runId: "r1",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "说了一半" }],
            timestamp: 400,
          },
        },
      }.payload as never,
    );
    const stopped: RunView = {
      runId: "r1",
      sessionKey: "agent:main:main",
      startedAt: 200,
      endedAt: 400,
      state: "aborted",
      steps: [],
      children: [],
    };
    const entries = timelineOf(state, [stopped]);
    expect(
      entries
        .filter((entry) => entry.kind === "message")
        .map((entry) => (entry.kind === "message" ? entry.text : "")),
    ).toEqual(["在吗", "说了一半"]);
    const block = entries.find((entry) => entry.kind === "activity");
    expect(block?.kind === "activity" ? block.final : undefined).toBeNull();
  });
});

describe("applySessionMessage", () => {
  it("a `session.message` mirror lands by messageId; a repeated mirror replaces, not duplicates", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", []);
    const mirror = (messageId: string, text: string): GatewayFrame => ({
      type: "event",
      event: "session.message",
      payload: {
        sessionKey: "agent:main:main",
        messageId,
        messageSeq: 5,
        message: { role: "assistant", content: [{ type: "text", text }], timestamp: 500 },
      },
    });
    state = applySessionMessage(state, mirror("m1", "pong").payload as never);
    state = applySessionMessage(state, mirror("m1", "pong（定稿）").payload as never);
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]?.messageId).toBe("m1");
  });

  it("a mirror keeps the id of the run that wrote it; one without an id gets none", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", []);
    const mirror = (runId?: string): GatewayFrame => ({
      type: "event",
      event: "session.message",
      payload: {
        sessionKey: "agent:main:main",
        messageId: `m-${runId ?? "none"}`,
        ...(runId ? { runId } : {}),
        message: { role: "assistant", content: "pong", timestamp: 500 },
      },
    });
    state = applySessionMessage(state, mirror("r1").payload as never);
    state = applySessionMessage(state, mirror().payload as never);
    expect(state.rows.map((r) => r.runId)).toEqual(["r1", undefined]);
  });

  it("the history rows are replaced as a whole by the pull", () => {
    const state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", [
      { role: "user", content: "在吗", timestamp: 100, messageId: "u1" },
      { role: "assistant", content: "在", timestamp: 200, messageId: "a1" },
    ]);
    expect(state.rows).toHaveLength(2);
    expect(state.hasMore).toBe(false);
    const full = applyChatHistory(
      EMPTY_CHAT_STATE,
      "agent:main:main",
      Array.from({ length: 50 }, (_, i) => ({
        role: "user",
        content: String(i),
        timestamp: i,
        messageId: `m${i}`,
      })),
    );
    expect(full.hasMore).toBe(true);
  });
});

describe("timelineOf", () => {
  it("history rows and the live stream build the entries; the streamed bubble is not yet a row", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", [
      { role: "user", content: "hi", timestamp: 1, messageId: "u1" },
    ]);
    const before = timelineOf(state);
    expect(before).toHaveLength(1);
    state = applyChatFrame(state, chatFrame("delta", "pong…"));
    const during = timelineOf(state);
    expect(during).toHaveLength(1); // the stream renders separately from the entries
    expect(state.streaming).toEqual({ runId: "r1", text: "" });
  });
});

// Spec §14.5: a turn's work is read off the rows, live the same as after a reload — so the rows
// a tool returns have to be kept — and a message just sent is on screen before the gateway
// echoes it, exactly once.

describe("a turn's work and a message just sent", () => {
  const mirror = (message: Record<string, unknown>): GatewayFrame => ({
    type: "event",
    event: "session.message",
    payload: {
      sessionKey: "agent:main:main",
      messageId: message.messageId,
      messageSeq: 1,
      message,
    },
  });
  const sent = {
    localId: "l1",
    text: "读一下",
    at: 5000,
    runId: null,
    echoed: false,
    steer: false,
  };
  const run: RunView = {
    runId: "r1",
    sessionKey: "agent:main:main",
    startedAt: 5500,
    endedAt: 6000,
    state: "done",
    steps: [],
    children: [],
  };

  it("a tool result row is kept: the block is read off the rows", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", [
      { role: "user", content: "读一下 AGENTS.md", timestamp: 1000, messageId: "u1" },
    ]);
    state = applySessionMessage(
      state,
      mirror({
        role: "assistant",
        content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "AGENTS.md" } }],
        stopReason: "toolUse",
        timestamp: 1100,
        durationMs: 2000,
        messageId: "a1",
      }).payload as never,
    );
    state = applySessionMessage(
      state,
      mirror({
        role: "toolResult",
        content: [{ type: "text", text: "# AGENTS.md" }],
        timestamp: 3150,
        toolCallId: "c1",
        toolName: "read",
        isError: false,
        messageId: "t1",
      }).payload as never,
    );
    expect(state.rows.map((row) => row.messageId)).toEqual(["u1", "a1", "t1"]);
    const entries = timelineOf(state);
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "activity"]);
    const block = entries[1];
    expect(block?.kind === "activity" && block.block?.parts[1]).toMatchObject({
      kind: "tool",
      status: "done",
      result: "# AGENTS.md",
      endedAt: 3150,
    });
  });

  it("a message just sent is on the list at once; the gateway's echo and its run take over", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", []);
    state = applySending(state, sent);
    expect(timelineOf(state).map((entry) => entry.kind)).toEqual(["message", "activity"]);
    expect(timelineOf(state)[1]).toMatchObject({ block: { queued: true } });
    state = applySent(state, "l1", "r1");
    expect(state.pendingTurn).toMatchObject({ runId: "r1" });
    state = applySessionMessage(
      state,
      mirror({ role: "user", content: "读一下", timestamp: 5400, messageId: "u9" })
        .payload as never,
    );
    expect(state.pendingTurn).toMatchObject({ runId: "r1", echoed: true });
    // The echo stands for the optimistic bubble: one copy, then the run's own block — open
    // while it works (a turn that only answered leaves no block once it is over, spec §14.5).
    expect(timelineOf(state).filter((entry) => entry.kind === "message")).toHaveLength(1);
    const started: RunView = { ...run, state: "running", endedAt: undefined };
    expect(timelineOf(state, [started]).map((entry) => entry.kind)).toEqual([
      "message",
      "activity",
    ]);
    expect(timelineOf(state, [started])[1]).toMatchObject({
      block: { state: "running", queued: false },
    });
    state = applyChatFrame(state, chatFrame("final", "读到了", { runId: "r1" }));
    expect(state.pendingTurn).toBeNull();
    // The turn is over and only answered: no block. The final is the reply — a message, where
    // the streamed bubble stood — until the gateway's row of it lands (it used to stand under a
    // 「处理 · N 秒」 line; 2026-12-26).
    const answered = timelineOf(state, [run]);
    expect(answered.map((entry) => entry.kind)).toEqual(["message", "message"]);
    expect(answered[1]).toMatchObject({ role: "assistant", text: "读到了" });
  });

  // Queued events stand in front of the WHOLE stored turn — envelope, per-turn context, stamp —
  // so the echo is read off what sits behind them (review 2026-12-25: the optimistic bubble
  // and the gateway's own row both stayed on the list, the row showing the raw envelope).
  it("the echo of a turn that has queued events in front of it is still the echo", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", []);
    state = applySending(state, sent);
    state = applySent(state, "l1", "r1");
    state = applySessionMessage(
      state,
      mirror({
        role: "user",
        timestamp: 5400,
        messageId: "u9",
        content: [
          "System: [2026-12-25 11:00:00 GMT+8] exec finished: pnpm build",
          "",
          "Sender (untrusted metadata):",
          "```json",
          '{"label":"operator","id":"operator"}',
          "```",
          "",
          "## Current Mode: Hybrid",
          "Execute the task first, then offer a brief relevant insight (1-2 sentences)",
          "",
          "[Thu 2026-12-24 20:22 GMT+8] 读一下",
        ].join("\n"),
      }).payload as never,
    );
    expect(state.pendingTurn).toMatchObject({ runId: "r1", echoed: true });
    const messages = timelineOf(state).filter((entry) => entry.kind === "message");
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: "user", text: "读一下" });
  });

  // The row the engine stores after a stop opens with the reply path's abort note, ahead of the
  // envelope (temporary gateway, 2026-12-27): it is still the echo of the message just sent.
  it("the echo of a turn that opens with the abort note is still the echo", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", []);
    state = applySending(state, sent);
    state = applySent(state, "l1", "r1");
    state = applySessionMessage(
      state,
      mirror({
        role: "user",
        timestamp: 5400,
        messageId: "u9",
        content: [
          "Note: The previous agent run was aborted by the user. Resume carefully or ask for clarification.",
          "",
          "Sender (untrusted metadata):",
          "```json",
          '{"label":"operator","id":"operator"}',
          "```",
          "",
          "[Thu 2026-12-24 20:22 GMT+8] 读一下",
        ].join("\n"),
      }).payload as never,
    );
    expect(state.pendingTurn).toMatchObject({ runId: "r1", echoed: true });
    const messages = timelineOf(state).filter((entry) => entry.kind === "message");
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: "user", text: "读一下" });
  });

  // Live 2026-12-22 (evidence R37): a message whose words had been sent 54 s earlier showed
  // nothing for 4.5 s — the echo was told by "same words within 60 s", so the earlier turn
  // counted. The echo is known by arrival now: the same words right after the send.
  it("sending the same words again a minute later is a new message, on the list at once", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", [
      { role: "user", content: "继续", timestamp: 4000, messageId: "u1" },
      { role: "assistant", content: "好。", timestamp: 5000, messageId: "a1" },
    ]);
    state = applySending(state, { ...sent, text: "继续", at: 60_000, runId: "r7" });
    expect(timelineOf(state).map((entry) => entry.kind)).toEqual([
      "message",
      "message",
      "message",
      "activity",
    ]);
    expect(timelineOf(state).slice(-2)).toEqual([
      expect.objectContaining({ kind: "message", role: "user", text: "继续", pending: true }),
      expect.objectContaining({
        kind: "activity",
        runId: "r7",
        block: expect.objectContaining({ queued: true }),
      }),
    ]);
    // The gateway's row lands — stamped on the gateway's clock, which may be behind — and the
    // optimistic bubble steps aside; the queued block stays until the run is on the list.
    state = applySessionMessage(
      state,
      mirror({ role: "user", content: "继续", timestamp: 58_200, messageId: "u9" })
        .payload as never,
    );
    expect(state.pendingTurn).toMatchObject({ runId: "r7", echoed: true });
    expect(timelineOf(state).map((entry) => entry.kind)).toEqual([
      "message",
      "message",
      "message",
      "activity",
    ]);
    // The earlier turn's 「继续」 and this one's — the optimistic bubble added no third.
    expect(
      timelineOf(state).filter((entry) => entry.kind === "message" && entry.text === "继续"),
    ).toHaveLength(2);
  });

  it("a send that failed leaves nothing on the list; another send's answer does not settle it", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", []);
    state = applySending(state, sent);
    expect(applySent(state, "l2", "r2")).toBe(state);
    expect(applySendFailed(state, "l2")).toBe(state);
    state = applySendFailed(state, "l1");
    expect(state.pendingTurn).toBeNull();
    expect(timelineOf(state)).toEqual([]);
  });

  it("pulling the history again drops a send still in flight", () => {
    const sending = applySending(applyChatHistory(EMPTY_CHAT_STATE, "agent:main:main", []), sent);
    const reloaded = applyChatHistory(sending, "agent:main:main", []);
    expect(reloaded.pendingTurn).toBeNull();
  });
});
