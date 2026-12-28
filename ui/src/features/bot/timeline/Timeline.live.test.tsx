// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useMemo } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GatewayFrame } from "../../../gateway/frames.ts";
import { i18n } from "../../../i18n/index.ts";
import type { ChatMessageRow } from "../../../rpc/chat.ts";
import { applyChatHistory, openChatSession, timelineOf } from "../../../state/chatStore.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../../state/stores.ts";
import { Timeline } from "./Timeline.tsx";

// 读屏播报 (chat-parity C8, 2026-12-28): the reply as it streams is a live log region, so a
// screen reader reads it as it comes. The region is the streaming bubble and nothing else: the
// typing dots keep their own `status`, and once the reply is stored the log is gone — the row
// that takes its place is plain, so nothing is announced twice.
//
// Measured in the lab the same day with the accessibility tree forced on: the attributes cost
// the page nothing (main-thread busy time within noise of the run without them, no frame longer
// than 16.8 ms). What a real screen reader makes of a region that changes every frame was not
// measured — there is none in the lab.

const SESSION = "agent:main:main";
const RUN = "r1";
const T0 = Date.UTC(2026, 11, 27, 12, 0, 0);

const frame = (event: string, payload: unknown): GatewayFrame => ({
  type: "event",
  event,
  payload,
});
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

function Harness({
  stores,
  sessionKey,
  pending,
}: {
  stores: AppStores;
  sessionKey: string;
  pending: boolean;
}) {
  const chatState = stores.chat();
  const runs = stores.bots((state) => state.runs);
  const entries = useMemo(
    () =>
      timelineOf(
        chatState,
        Object.values(runs).filter((entry) => entry.sessionKey === sessionKey),
        { sessionRunning: pending, replyMeta: false },
      ),
    [chatState, runs, sessionKey, pending],
  );
  return (
    <Timeline
      entries={entries}
      sessionKey={sessionKey}
      hasMore={chatState.hasMore}
      loading={chatState.loading}
      emptyText=""
      topicDivided={chatState.topicDivided}
      pending={pending}
      onLoadEarlier={() => {}}
    />
  );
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

let stores: AppStores;
const page = (pending: boolean) => (
  <StoresProvider value={stores}>
    <Harness stores={stores} sessionKey={SESSION} pending={pending} />
  </StoresProvider>
);

beforeEach(async () => {
  await i18n.setLocale("en");
  stores = createAppStores();
  stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
  stores.chat.setState((state) =>
    applyChatHistory(openChatSession(state, SESSION), SESSION, [userRow], 50),
  );
});

afterEach(() => {
  cleanup();
});

describe("Timeline 读屏播报", () => {
  it("while a reply streams, its bubble is a polite log region; the dots and the stored row are not", async () => {
    const view = render(page(true));
    // No words yet: the dots say the bot is thinking, as a status and not a log.
    expect(screen.queryByRole("log")).toBeNull();
    expect(screen.getByTestId("timeline-typing").getAttribute("role")).toBe("status");

    view.rerender(page(false));
    await play(stores, START, piece(2, 0, "你好呀"));
    const log = screen.getByRole("log");
    expect(log).toBe(screen.getByTestId("streaming-bubble"));
    expect(log.getAttribute("aria-live")).toBe("polite");
    expect(screen.queryByTestId("timeline-typing")).toBeNull();

    await play(stores, piece(3, 3, "，世界！"), END, final("你好呀，世界！"));
    await waitFor(() => expect(screen.queryByTestId("streaming-bubble")).toBeNull());
    expect(screen.queryByRole("log")).toBeNull();
    // A moment later the transcript's own row lands, the way the gateway sends it.
    await play(
      stores,
      frame("session.message", {
        sessionKey: SESSION,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "你好呀，世界！" }],
          stopReason: "stop",
          timestamp: T0 + 900,
          messageId: "a1",
        },
        messageId: "a1",
      }),
    );
    expect(screen.getByTestId("assistant-bubble").textContent).toContain("世界");
    expect(screen.queryByRole("log")).toBeNull();
  });
});
