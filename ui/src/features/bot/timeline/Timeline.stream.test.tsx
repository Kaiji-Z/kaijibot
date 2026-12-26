// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, render, screen } from "@testing-library/react";
import { useMemo } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GatewayFrame } from "../../../gateway/frames.ts";
import { i18n } from "../../../i18n/index.ts";
import type { ChatMessageRow } from "../../../rpc/chat.ts";
import { applyChatHistory, openChatSession, timelineOf } from "../../../state/chatStore.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../../state/stores.ts";
import { Timeline } from "./Timeline.tsx";

// A run's frames through the REAL stores and the REAL timeline, the way the gateway sends them
// (src/gateway/server-chat.ts): each delta carries the run's whole text so far, and that text is
// ONE for the run — what the model said before a tool call and the reply after it, glued with
// nothing between (its test: "preserves pre-tool assistant text when later segments stream as
// non-prefix snapshots"). The transcript keeps the reply as its own row, a moment later.
//
// Found 2026-12-26: the reply stood twice — under the block and as its row's message — and its
// bubble opened with the words the block already shows, whenever the model spoke before a
// tool call.

const SESSION = "agent:main:main";
const RUN = "r1";
const T0 = Date.UTC(2026, 11, 26, 12, 0, 0);

const REMARK = "我先看一下**配置文件**，再告诉你结论。";
const REPLY = '看完了。\n\n**结论**：配置没问题。\n\n```json\n{"port": 18789}\n```';
const STREAM = `${REMARK}${REPLY}`;
const NEEDLE = "配置没问题";

const frame = (event: string, payload: unknown): GatewayFrame => ({
  type: "event",
  event,
  payload,
});
const chat = (state: string, text: string, at = T0 + 900): GatewayFrame =>
  frame("chat", {
    runId: RUN,
    sessionKey: SESSION,
    state,
    message: { role: "assistant", content: [{ type: "text", text }], timestamp: at },
  });
const agent = (
  seq: number,
  stream: string,
  data: Record<string, unknown>,
  at: number,
): GatewayFrame => frame("agent", { runId: RUN, seq, stream, sessionKey: SESSION, ts: at, data });
const row = (message: ChatMessageRow): GatewayFrame =>
  frame("session.message", { sessionKey: SESSION, message, messageId: message.messageId });

const userRow: ChatMessageRow = {
  role: "user",
  content: "配置有没有问题？",
  timestamp: T0 - 5000,
  messageId: "u1",
};
const saidRow: ChatMessageRow = {
  role: "assistant",
  content: [
    { type: "text", text: REMARK },
    { type: "toolCall", id: "call_1", name: "read", arguments: { path: "kaijibot.json" } },
  ],
  stopReason: "toolUse",
  timestamp: T0 + 400,
  durationMs: 2122,
  messageId: "a0",
};
const resultRow: ChatMessageRow = {
  role: "toolResult",
  content: [{ type: "text", text: "{ ok: true }" }],
  timestamp: T0 + 500,
  toolCallId: "call_1",
  toolName: "read",
  messageId: "t1",
};
const replyRow: ChatMessageRow = {
  role: "assistant",
  content: [{ type: "text", text: REPLY }],
  stopReason: "stop",
  timestamp: T0 + 3000,
  durationMs: 1330,
  messageId: "a2",
};

const START = agent(1, "lifecycle", { phase: "start", startedAt: T0 }, T0);
const TOOL_START = agent(
  90,
  "tool",
  { phase: "start", name: "read", toolCallId: "call_1" },
  T0 + 450,
);
const TOOL_END = agent(91, "tool", { phase: "end", name: "read", toolCallId: "call_1" }, T0 + 550);
const END = agent(92, "lifecycle", { phase: "end", startedAt: T0, endedAt: T0 + 2500 }, T0 + 2500);

/** The same expression BotPage feeds the timeline (features/bot/BotPage.tsx: `entries`). */
function Harness({ stores, sessionKey }: { stores: AppStores; sessionKey: string }) {
  const chatState = stores.chat();
  const runs = stores.bots((state) => state.runs);
  const entries = useMemo(
    () =>
      timelineOf(
        chatState,
        Object.values(runs).filter((entry) => entry.sessionKey === sessionKey),
        { sessionRunning: false, replyMeta: false },
      ),
    [chatState, runs, sessionKey],
  );
  return (
    <Timeline
      entries={entries}
      sessionKey={sessionKey}
      hasMore={chatState.hasMore}
      loading={chatState.loading}
      emptyText=""
      topicDivided={chatState.topicDivided}
      onLoadEarlier={() => {}}
    />
  );
}

function mount(history: ChatMessageRow[] = []) {
  const stores = createAppStores();
  stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
  stores.chat.setState((state) =>
    applyChatHistory(openChatSession(state, SESSION), SESSION, history, 50),
  );
  render(
    <StoresProvider value={stores}>
      <Harness stores={stores} sessionKey={SESSION} />
    </StoresProvider>,
  );
  return stores;
}

/** The stream lands in a local buffer flushed once per animation frame: let two frames pass. */
async function play(stores: AppStores, ...frames: GatewayFrame[]) {
  await act(async () => {
    for (const item of frames) {
      stores.dispatch(item);
    }
    for (let index = 0; index < 2; index += 1) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
  });
}

/** Where the reply's words are on screen: the live bubble, a block's reply, a message. */
const onScreen = (needle: string) =>
  (["streaming-bubble", "activity-final", "assistant-bubble"] as const)
    .flatMap((id) => screen.queryAllByTestId(id))
    .filter((element) => (element.textContent ?? "").includes(needle));

beforeEach(async () => {
  await i18n.setLocale("zh-CN");
});

afterEach(() => cleanup());

describe("a reply through the real stores and timeline", () => {
  it("a run that spoke before its tool call: the reply is on screen once, all the way through", async () => {
    const stores = mount();
    await play(stores, row(userRow), START);
    // The words before the tool call stream, in markdown.
    await play(
      stores,
      chat("delta", REMARK.slice(0, 7), T0 + 100),
      chat("delta", REMARK, T0 + 200),
    );
    expect(screen.getByTestId("streaming-bubble").innerHTML).toContain("<strong>配置文件</strong>");

    // Their row lands and the tool runs: the block says them now, the bubble steps aside.
    await play(stores, row(saidRow), TOOL_START);
    expect(screen.queryByTestId("streaming-bubble")).toBeNull();
    expect(screen.getByTestId("run-text").innerHTML).toContain("<strong>配置文件</strong>");
    expect(screen.getByTestId("run-text").textContent).not.toContain("**");
    await play(stores, row(resultRow), TOOL_END);

    // The reply streams. The gateway's text opens with the words the block already shows:
    // the bubble carries the reply alone.
    await play(stores, chat("delta", `${REMARK}${REPLY.slice(0, 12)}`, T0 + 800));
    const bubble = screen.getByTestId("streaming-bubble");
    expect(bubble.textContent).toContain("结论");
    expect(bubble.textContent).not.toContain("我先看一下");
    await play(stores, chat("delta", STREAM, T0 + 1000));
    expect(onScreen(NEEDLE)).toHaveLength(1);

    // The run ends, the final comes, the row lands — in that order: the gateway broadcasts the
    // lifecycle event first and emits the final right after it (server-chat.ts,
    // `finalizeLifecycleEvent`). One reply at each step: never under the block AND as a message,
    // and never opening with the remark.
    await play(stores, END);
    expect(screen.getByTestId("streaming-bubble").textContent).not.toContain("我先看一下");
    expect(screen.queryByTestId("activity-final")).toBeNull();
    expect(onScreen(NEEDLE)).toHaveLength(1);
    await play(stores, chat("final", STREAM, T0 + 1100));
    expect(screen.queryByTestId("streaming-bubble")).toBeNull();
    expect(screen.getByTestId("activity-final").textContent).not.toContain("我先看一下");
    expect(onScreen(NEEDLE)).toHaveLength(1);
    await play(stores, row(replyRow));
    expect(screen.queryByTestId("activity-final")).toBeNull();
    expect(onScreen(NEEDLE)).toHaveLength(1);
    expect(screen.getAllByTestId("assistant-bubble")).toHaveLength(1);
    // The conversation holds what the gateway persisted — no streamed frame became a row.
    expect(stores.chat.getState().rows.map((item) => item.messageId)).toEqual([
      "u1",
      "a0",
      "t1",
      "a2",
    ]);
  });

  it("a plain answer is on screen once from its final on, with no block over it", async () => {
    const stores = mount();
    await play(stores, row(userRow), START);
    await play(stores, chat("delta", REPLY, T0 + 800));
    // The run ended; the final has not come yet: the bubble still stands for the reply, and the
    // block a running turn had is gone (a turn that only answered leaves none).
    await play(stores, END);
    expect(screen.getByTestId("streaming-bubble").textContent).toContain(NEEDLE);
    expect(screen.queryByTestId("activity-block")).toBeNull();
    // The final came, the row has not: the reply is a message already, where the bubble stood.
    await play(stores, chat("final", REPLY, T0 + 900));
    expect(screen.queryByTestId("streaming-bubble")).toBeNull();
    expect(screen.queryByTestId("activity-block")).toBeNull();
    expect(onScreen(NEEDLE)).toHaveLength(1);
    // The row lands: the same reply, once, in the same place.
    await play(stores, row(replyRow));
    expect(screen.queryByTestId("activity-block")).toBeNull();
    expect(onScreen(NEEDLE)).toHaveLength(1);
    expect(screen.getAllByTestId("assistant-bubble")).toHaveLength(1);
  });

  it("a run joined mid-stream has a block for its final to land on", async () => {
    // The page opened while the reply was streaming: no lifecycle `start` will come.
    const stores = mount([userRow]);
    await play(stores, chat("delta", REPLY.slice(0, 5), T0 + 100));
    await play(stores, END);
    expect(screen.getByTestId("streaming-bubble").textContent).toContain("看完了");
    await play(stores, chat("final", REPLY, T0 + 900));
    expect(screen.queryByTestId("streaming-bubble")).toBeNull();
    expect(screen.queryByTestId("activity-block")).toBeNull();
    expect(onScreen(NEEDLE)).toHaveLength(1);
    await play(stores, row(replyRow));
    expect(onScreen(NEEDLE)).toHaveLength(1);
    expect(screen.getAllByTestId("assistant-bubble")).toHaveLength(1);
  });
});
