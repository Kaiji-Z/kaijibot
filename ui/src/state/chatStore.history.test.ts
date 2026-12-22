import { describe, expect, it } from "vitest";
import type { ChatMessageRow } from "../rpc/chat.ts";
import {
  applyChatHistory,
  applySessionMessage,
  EMPTY_CHAT_STATE,
  keepHistory,
  MAX_KEPT_HISTORIES,
  openChatSession,
} from "./chatStore.ts";

// Spec §14.4: a conversation's rows are remembered when the page leaves it, so that coming
// back shows them before the gateway answers; a bounded number of conversations is kept.

const MAIN = "agent:main:main";
const WRITER = "agent:writer:main";

const row = (text: string): ChatMessageRow => ({
  role: "assistant",
  content: text,
  timestamp: 1,
  messageId: `m-${text}`,
});

const words = (state: { rows: ChatMessageRow[] }): string[] =>
  state.rows.map((entry) => String(entry.content));

describe("kept histories (spec §14.4)", () => {
  it("a pull is remembered for its conversation", () => {
    const state = applyChatHistory(EMPTY_CHAT_STATE, MAIN, [row("one")]);
    expect(state.kept[MAIN]).toEqual([row("one")]);
    expect(state.keptOrder).toEqual([MAIN]);
  });

  it("leaving a conversation keeps it as it stood, live rows included; the one opened shows its own kept copy at once", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, MAIN, [row("pulled")]);
    state = applySessionMessage(state, {
      sessionKey: MAIN,
      messageId: "u1",
      message: { role: "user", content: "typed since", timestamp: 2 },
    });
    state = openChatSession(state, WRITER);
    expect(words({ rows: state.kept[MAIN] ?? [] })).toEqual(["pulled", "typed since"]);
    expect(state.rows).toEqual([]);
    expect(state.loading).toBe(true);
    state = applyChatHistory(state, WRITER, [row("writer's")]);
    state = openChatSession(state, MAIN);
    expect(state.sessionKey).toBe(MAIN);
    expect(words(state)).toEqual(["pulled", "typed since"]);
    // What the gateway has now is still on its way over it.
    expect(state.loading).toBe(true);
    expect(state.hasMore).toBe(false);
  });

  it("opening the same conversation again keeps the store's own rows", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, MAIN, [row("one")]);
    state = applySessionMessage(state, {
      sessionKey: MAIN,
      messageId: "u1",
      message: { role: "user", content: "later", timestamp: 2 },
    });
    state = openChatSession(state, MAIN);
    expect(words(state)).toEqual(["one", "later"]);
  });

  it("a conversation that shows nothing is forgotten", () => {
    let state = applyChatHistory(EMPTY_CHAT_STATE, MAIN, [row("one")]);
    state = openChatSession(state, WRITER);
    state = keepHistory(state, MAIN, []);
    expect(state.kept[MAIN]).toBeUndefined();
    expect(state.keptOrder).toEqual([]);
  });

  it(`no more than ${MAX_KEPT_HISTORIES} conversations are remembered, the one left longest ago going first`, () => {
    let state = EMPTY_CHAT_STATE;
    for (let index = 0; index < MAX_KEPT_HISTORIES + 2; index += 1) {
      state = applyChatHistory(state, `agent:${index}:main`, [row(String(index))]);
    }
    expect(state.keptOrder).toHaveLength(MAX_KEPT_HISTORIES);
    expect(state.kept["agent:0:main"]).toBeUndefined();
    expect(state.kept["agent:1:main"]).toBeUndefined();
    expect(state.keptOrder.at(-1)).toBe(`agent:${MAX_KEPT_HISTORIES + 1}:main`);
  });
});
