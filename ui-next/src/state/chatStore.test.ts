import { describe, expect, it } from "vitest";
import type { GatewayFrame } from "../gateway/frames.ts";
import {
  applyChatFrame,
  applyChatHistory,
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
