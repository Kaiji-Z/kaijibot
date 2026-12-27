// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, render, screen } from "@testing-library/react";
import { useMemo } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { retryTextOf } from "../../../domain/work-block.ts";
import type { GatewayFrame } from "../../../gateway/frames.ts";
import { i18n } from "../../../i18n/index.ts";
import type { ChatMessageRow } from "../../../rpc/chat.ts";
import { applyChatHistory, openChatSession, timelineOf } from "../../../state/chatStore.ts";
import { newTopicStarted } from "../../../state/new-topic.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../../state/stores.ts";
import { Timeline } from "./Timeline.tsx";

// A slash command sent from the page, through the REAL stores and the REAL timeline. Its frames
// were recorded on 2026-12-27 from a throwaway gateway (src/gateway/server-methods/chat.ts: a
// command runs no agent turn, so no lifecycle comes for it — the answer is its own row, then
// a `chat` final that names a run the page never saw start; when it fails, a `chat` error with
// the reason in `errorMessage` and no message at all).
//
// Found 2026-12-27 (operator: 「发不出斜杠命令，发出后没有回复」, and `/new` 「卡住显示」): a
// command that failed said nothing on screen — the error named a run that did not exist, and
// the page showed only the user's own words; and after `/new` the answer from before the
// divider came back under it, because the reply a final stands in for has no row once the rows
// are cleared.

const SESSION = "agent:main:main";
const T0 = Date.UTC(2026, 11, 26, 16, 0, 0);

const HELP = [
  "ℹ️ Help",
  "",
  "Session",
  "  /new  |  /reset  |  /compact [instructions]  |  /stop",
  "",
  "Options",
  "  /think <level>  |  /model <id>  |  /fast status|on|off",
].join("\n");
const HELP_RUN = "ui-1798307296359-help";
const FAIL_RUN = "ui-1798307200291-status";
const REFUSED =
  "MissingAgentModelConfigError: No agent model is configured. Set `agents.defaults.model.primary` in kaijibot.json or run `kaijibot onboard` to choose a provider/model. (context: resolveConfiguredModelRef)";

const REMARK = "我先看一下**配置文件**，再告诉你结论。";
const REPLY = "看完了。\n\n**结论**：配置没问题。";
const STREAM = `${REMARK}${REPLY}`;
const NEEDLE = "配置没问题";

const frame = (event: string, payload: unknown): GatewayFrame => ({
  type: "event",
  event,
  payload,
});
/** `chat` as the gateway sends it for a command: no deltas, a final or an error. */
const chat = (runId: string, state: "final" | "error", extra: Record<string, unknown>) =>
  frame("chat", { runId, sessionKey: SESSION, seq: 1, state, ...extra });
const agent = (
  runId: string,
  seq: number,
  stream: string,
  data: Record<string, unknown>,
  at: number,
): GatewayFrame => frame("agent", { runId, seq, stream, sessionKey: SESSION, ts: at, data });
const row = (message: ChatMessageRow): GatewayFrame =>
  frame("session.message", { sessionKey: SESSION, message, messageId: message.messageId });
const changed = (what: "new" | "message"): GatewayFrame =>
  frame("sessions.changed", {
    sessionKey: SESSION,
    ...(what === "new" ? { reason: "new" } : { phase: "message" }),
  });

const text = (role: "user" | "assistant", value: string, at: number, messageId: string) =>
  row({ role, content: value, timestamp: at, messageId });

/** The `/help` exchange as it came off the wire. */
const HELP_FRAMES: GatewayFrame[] = [
  text("user", "/help", T0 + 100, "u1"),
  changed("message"),
  text("assistant", HELP, T0 + 150, "a1"),
  changed("message"),
  chat(HELP_RUN, "final", { message: { role: "assistant", content: HELP, timestamp: T0 + 150 } }),
];

/** The same expression BotPage feeds the timeline (features/bot/BotPage.tsx: `entries`). */
function Harness({ stores, sessionKey }: { stores: AppStores; sessionKey: string }) {
  const chatState = stores.chat();
  const runs = stores.bots((state) => state.runs);
  const retryText = retryTextOf(chatState.rows);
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
      // 重试, as BotPage offers it: the last user message, verbatim.
      retry={retryText ? { text: retryText } : null}
      onRetry={() => {}}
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
async function settle() {
  await act(async () => {
    for (let index = 0; index < 2; index += 1) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
  });
}
async function play(stores: AppStores, ...frames: GatewayFrame[]) {
  await act(async () => {
    for (const item of frames) {
      stores.dispatch(item);
    }
  });
  await settle();
}

/** Where the words are on screen: the live bubble, a block's reply, a message. */
const onScreen = (needle: string) =>
  (["streaming-bubble", "activity-final", "assistant-bubble"] as const)
    .flatMap((id) => screen.queryAllByTestId(id))
    .filter((element) => (element.textContent ?? "").includes(needle));

beforeEach(async () => {
  await i18n.setLocale("zh-CN");
});

afterEach(() => cleanup());

describe("a slash command through the real stores and timeline", () => {
  it("a command's answer is on screen once: its row, then its final — no run of its own", async () => {
    const stores = mount();
    await play(stores, ...HELP_FRAMES);
    expect(screen.getAllByTestId("user-bubble").map((item) => item.textContent?.trim())).toEqual([
      "/help",
    ]);
    expect(screen.getAllByTestId("assistant-bubble")).toHaveLength(1);
    expect(onScreen("Help")).toHaveLength(1);
    expect(screen.queryByTestId("activity-block")).toBeNull();
  });

  it("a command that fails says so, in the gateway's words, and offers to try again", async () => {
    const stores = mount();
    await play(
      stores,
      text("user", "/status", T0 + 100, "u1"),
      changed("message"),
      chat(FAIL_RUN, "error", { errorMessage: REFUSED }),
    );
    // The user's words stand, and right under them the failure — not silence.
    expect(screen.getByTestId("user-bubble").textContent?.trim()).toBe("/status");
    const card = screen.getByTestId("run-error-card");
    expect(card.textContent).toContain("出错了");
    expect(card.textContent).toContain("No agent model is configured");
    // 重试 re-sends the message verbatim: the bot said nothing after it.
    const retry = screen.getByTestId("run-retry");
    expect(retry.textContent?.trim()).toBe("重试");
  });

  it("/new: the answer from before the divider does not come back under it", async () => {
    const stores = mount();
    await play(stores, ...HELP_FRAMES);
    expect(onScreen("Help")).toHaveLength(1);

    // The gateway reset the session; the page divides the conversation (BotPage `onNewTopic`).
    act(() => {
      stores.dispatch(changed("new"));
      newTopicStarted(stores, SESSION);
    });
    await settle();
    expect(screen.getByTestId("topic-divider")).toBeDefined();
    expect(onScreen("Help")).toHaveLength(0);
    expect(screen.queryByTestId("assistant-bubble")).toBeNull();
    expect(screen.queryByTestId("activity-block")).toBeNull();

    // The page pulls what the gateway holds now — a new transcript, empty.
    act(() => {
      stores.chat.setState((state) => applyChatHistory(state, SESSION, [], 50));
    });
    expect(onScreen("Help")).toHaveLength(0);

    // What is said next stands alone.
    await play(
      stores,
      text("user", "新的一句话", T0 + 60_000, "u2"),
      text("assistant", "新的回答。", T0 + 61_000, "a2"),
    );
    expect(screen.getAllByTestId("user-bubble").map((item) => item.textContent?.trim())).toEqual([
      "新的一句话",
    ]);
    expect(screen.getAllByTestId("assistant-bubble")).toHaveLength(1);
    expect(onScreen("Help")).toHaveLength(0);
  });

  it("/new: a turn that did work before it leaves no block under the divider, nor above what follows", async () => {
    const WORK = "r-work";
    const delta = (value: string) =>
      frame("chat", {
        runId: WORK,
        sessionKey: SESSION,
        state: "delta",
        message: { role: "assistant", content: [{ type: "text", text: value }] },
      });
    const stores = mount([
      { role: "user", content: "配置有没有问题？", timestamp: T0 - 5000, messageId: "u0" },
    ]);
    await play(stores, agent(WORK, 1, "lifecycle", { phase: "start", startedAt: T0 }, T0));
    await play(stores, delta(STREAM.slice(0, 40)));
    await play(
      stores,
      row({
        role: "assistant",
        content: [
          { type: "text", text: REMARK },
          { type: "toolCall", id: "call_1", name: "read", arguments: { path: "kaijibot.json" } },
        ],
        stopReason: "toolUse",
        timestamp: T0 + 400,
        messageId: "a0",
      }),
      agent(WORK, 90, "tool", { phase: "start", name: "read", toolCallId: "call_1" }, T0 + 450),
    );
    await play(
      stores,
      row({
        role: "toolResult",
        content: [{ type: "text", text: "{ ok: true }" }],
        timestamp: T0 + 500,
        toolCallId: "call_1",
        toolName: "read",
        messageId: "t1",
      }),
      agent(WORK, 91, "tool", { phase: "end", name: "read", toolCallId: "call_1" }, T0 + 550),
    );
    await play(stores, delta(STREAM));
    await play(
      stores,
      agent(WORK, 92, "lifecycle", { phase: "end", startedAt: T0, endedAt: T0 + 2500 }, T0 + 2500),
    );
    await play(
      stores,
      chat(WORK, "final", {
        message: { role: "assistant", content: STREAM, timestamp: T0 + 3000 },
      }),
    );
    await play(
      stores,
      row({
        role: "assistant",
        content: [{ type: "text", text: REPLY }],
        stopReason: "stop",
        timestamp: T0 + 3000,
        messageId: "a2",
      }),
    );
    // Before: the block with the call, and the reply under it.
    expect(screen.getAllByTestId("activity-block")).toHaveLength(1);
    expect(onScreen(NEEDLE)).toHaveLength(1);

    act(() => {
      stores.dispatch(changed("new"));
      newTopicStarted(stores, SESSION);
    });
    await settle();
    expect(screen.getByTestId("topic-divider")).toBeDefined();
    expect(screen.queryByTestId("activity-block")).toBeNull();
    expect(onScreen(NEEDLE)).toHaveLength(0);

    act(() => {
      stores.chat.setState((state) => applyChatHistory(state, SESSION, [], 50));
    });
    await play(
      stores,
      text("user", "下一个问题", T0 + 120_000, "u9"),
      text("assistant", "下一个回答。", T0 + 121_000, "a9"),
    );
    expect(screen.queryByTestId("activity-block")).toBeNull();
    expect(
      screen.getAllByTestId("assistant-bubble").map((item) => item.textContent?.trim()),
    ).toEqual(["下一个回答。"]);
    expect(screen.getAllByTestId("user-bubble").map((item) => item.textContent?.trim())).toEqual([
      "下一个问题",
    ]);
  });
});
