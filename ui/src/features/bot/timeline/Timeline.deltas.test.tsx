// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useMemo } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTION_LOST_EVENT } from "../../../app/gateway-connection.ts";
import type { GatewayFrame } from "../../../gateway/frames.ts";
import { i18n } from "../../../i18n/index.ts";
import type { ChatMessageRow } from "../../../rpc/chat.ts";
import { applyChatHistory, openChatSession, timelineOf } from "../../../state/chatStore.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../../state/stores.ts";
import { Timeline } from "./Timeline.tsx";

// A reply through frames as a client that declared `chat-deltas` gets them (2026-12-27): each
// delta carries the words not shown before and where they start. The common case is a plain
// append; the case the offset is for is a dropped frame (the gateway skips a slow socket's
// frames under `dropIfSlow`) and a connection that came back mid-reply: the next frame is ahead
// of what is shown, and the page asks the gateway for the words so far instead of showing a
// reply with a hole in it.

const SESSION = "agent:main:main";
const RUN = "r1";
const T0 = Date.UTC(2026, 11, 27, 12, 0, 0);
const REPLY = "你好呀，世界！**周末**愉快。";

const frame = (event: string, payload: unknown): GatewayFrame => ({
  type: "event",
  event,
  payload,
});
/** A delta as a `chat-deltas` client gets it: the words and their offset. */
const piece = (seq: number, from: number, text: string): GatewayFrame =>
  frame("chat", { runId: RUN, sessionKey: SESSION, seq, state: "delta", delta: { from, text } });
const final = (text: string): GatewayFrame =>
  frame("chat", {
    runId: RUN,
    sessionKey: SESSION,
    seq: 99,
    state: "final",
    message: { role: "assistant", content: [{ type: "text", text }], timestamp: T0 + 900 },
  });
const START = frame("agent", {
  runId: RUN,
  seq: 1,
  stream: "lifecycle",
  sessionKey: SESSION,
  ts: T0,
  data: { phase: "start", startedAt: T0 },
});
const END = frame("agent", {
  runId: RUN,
  seq: 98,
  stream: "lifecycle",
  sessionKey: SESSION,
  ts: T0 + 800,
  data: { phase: "end", startedAt: T0, endedAt: T0 + 800 },
});
const userRow: ChatMessageRow = {
  role: "user",
  content: "周末去哪儿？",
  timestamp: T0 - 5000,
  messageId: "u1",
};

/** The same expression BotPage feeds the timeline (features/bot/BotPage.tsx: `entries`). */
function Harness({
  stores,
  sessionKey,
  onStreamGap,
}: {
  stores: AppStores;
  sessionKey: string;
  onStreamGap?: (runId: string) => Promise<string | null>;
}) {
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
      onStreamGap={onStreamGap}
    />
  );
}

function mount(onStreamGap?: (runId: string) => Promise<string | null>) {
  const stores = createAppStores();
  stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
  stores.chat.setState((state) =>
    applyChatHistory(openChatSession(state, SESSION), SESSION, [userRow], 50),
  );
  render(
    <StoresProvider value={stores}>
      <Harness stores={stores} sessionKey={SESSION} onStreamGap={onStreamGap} />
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

const bubble = () => screen.queryByTestId("streaming-bubble");
/** The bubble's words: the caret at its end is not one of them. */
const shown = () => bubble()?.textContent?.trim() ?? null;
/** Where the reply's words are on screen: the live bubble, a block's reply, a message. */
const onScreen = (needle: string) =>
  (["streaming-bubble", "activity-final", "assistant-bubble"] as const)
    .flatMap((id) => screen.queryAllByTestId(id))
    .filter((element) => (element.textContent ?? "").includes(needle));

beforeEach(async () => {
  await i18n.setLocale("zh-CN");
});

afterEach(() => cleanup());

describe("a reply through incremental deltas", () => {
  it("streams piece by piece, and is on screen once at the end", async () => {
    const onStreamGap = vi.fn(async () => null);
    const stores = mount(onStreamGap);
    await play(stores, START);
    await play(stores, piece(10, 0, "你好"));
    expect(shown()).toBe("你好");
    await play(stores, piece(11, 2, "呀，"), piece(12, 4, "世界！"));
    expect(shown()).toBe("你好呀，世界！");
    await play(stores, piece(13, 7, "**周末**"), piece(14, 13, "愉快。"));
    expect(bubble()?.innerHTML).toContain("<strong>周末</strong>");

    await play(stores, END, final(REPLY));
    expect(bubble()).toBeNull();
    expect(onScreen("周末")).toHaveLength(1);
    expect(onScreen("你好呀，世界！")).toHaveLength(1);
    expect(onStreamGap).not.toHaveBeenCalled();
  });

  it("a frame was dropped: the words are asked for once, and the reply is whole", async () => {
    let answer: ((text: string | null) => void) | undefined;
    const onStreamGap = vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve)));
    const stores = mount(onStreamGap);
    await play(stores, START);
    await play(stores, piece(10, 0, "你好"));
    expect(shown()).toBe("你好");

    // piece(11, 2, "呀，") never arrived (a slow socket's frame was skipped).
    await play(stores, piece(12, 4, "世界！"));
    // Nothing is glued over the hole, and the gateway is asked for its words.
    expect(shown()).toBe("你好");
    await waitFor(() => expect(onStreamGap).toHaveBeenCalledTimes(1));
    expect(onStreamGap).toHaveBeenCalledWith(RUN);

    // More frames come while the ask is out: each is a gap too, and asks nothing more.
    await play(stores, piece(13, 7, "**周末**"));
    expect(onStreamGap).toHaveBeenCalledTimes(1);
    expect(shown()).toBe("你好");

    // The gateway answers with what it has shown: everything up to the last frame it sent.
    await act(async () => {
      answer?.("你好呀，世界！**周末**");
    });
    await waitFor(() => expect(bubble()?.innerHTML).toContain("<strong>周末</strong>"));

    // The stream goes on from there, joined.
    await play(stores, piece(14, 13, "愉快。"));
    expect(shown()).toBe("你好呀，世界！周末愉快。");

    await play(stores, END, final(REPLY));
    expect(onScreen("你好呀，世界！")).toHaveLength(1);
  });

  it("words asked for arrive after the reply ended: they are not written", async () => {
    let answer: ((text: string | null) => void) | undefined;
    const onStreamGap = vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve)));
    const stores = mount(onStreamGap);
    await play(stores, START, piece(10, 0, "你好"));
    await play(stores, piece(12, 4, "世界！"));
    await waitFor(() => expect(onStreamGap).toHaveBeenCalledTimes(1));

    await play(stores, END, final(REPLY));
    expect(bubble()).toBeNull();
    await act(async () => {
      answer?.("你好呀，世界！");
    });
    await play(stores);
    // The reply stands as its final, once; the late words opened no second copy.
    expect(bubble()).toBeNull();
    expect(onScreen("世界")).toHaveLength(1);
  });

  it("the connection came back mid-reply: the next frame is ahead, and the words come back", async () => {
    const onStreamGap = vi.fn(async () => "你好呀，世界！");
    const stores = mount(onStreamGap);
    await play(stores, START, piece(10, 0, "你好"));
    expect(shown()).toBe("你好");

    // The socket that carried the stream is gone: the bubble goes with it.
    await play(
      stores,
      frame(CONNECTION_LOST_EVENT, { error: null, errorCode: null }) as GatewayFrame,
    );
    expect(bubble()).toBeNull();

    // Back on a new socket: the run goes on, its frames name offsets the page is behind.
    await play(stores, piece(13, 7, "**周末**"));
    await waitFor(() => expect(onStreamGap).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(shown()).toBe("你好呀，世界！"));

    await play(stores, piece(14, 13, "愉快。"), END, final(REPLY));
    expect(onScreen("周末")).toHaveLength(1);
  });

  // The first frame of the NEXT run can be dropped too (a slow socket skips it like any
  // other): its second frame is then ahead of nothing, while the words on screen are still
  // the previous run's. They must not stand in for the new reply while its words are asked
  // for (review of 2026-12-27).
  it("a gap frame of another run does not keep the previous run's words on screen", async () => {
    let answer: ((text: string | null) => void) | undefined;
    const onStreamGap = vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve)));
    const stores = mount(onStreamGap);
    await play(stores, START, piece(10, 0, "你好"));
    expect(shown()).toBe("你好");

    // run r2's first frame (offset 0) never arrived; this one starts at offset 4.
    await play(
      stores,
      frame("chat", {
        runId: "r2",
        sessionKey: SESSION,
        seq: 20,
        state: "delta",
        delta: { from: 4, text: "的回答" },
      }),
    );
    await waitFor(() => expect(onStreamGap).toHaveBeenCalledTimes(1));
    expect(onStreamGap).toHaveBeenCalledWith("r2");
    // Not the previous reply's words, under the new run's name.
    expect(shown() ?? "").not.toContain("你好");

    await act(async () => {
      answer?.("第二轮的回答");
    });
    await waitFor(() => expect(shown()).toBe("第二轮的回答"));
  });
});
