// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineEntry } from "../../../domain/timeline.ts";
import type { WorkBlock, WorkPart } from "../../../domain/types.ts";
import { gatewayEventBus } from "../../../gateway/event-bus.ts";
import { i18n } from "../../../i18n/index.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores } from "../../../state/stores.ts";
import { Timeline } from "./Timeline.tsx";

// Spec §14.5 on the timeline: a turn's work is a block between the user's message and the
// reply, its stop reaching the page; a message just sent is on the list at once, marked as not
// yet the gateway's; and a text the block already carries is not streamed a second time.

const base = {
  hasMore: false,
  loading: false,
  emptyText: "",
  topicDivided: false,
  onLoadEarlier: () => {},
};

const user = (
  text: string,
  over: Partial<TimelineEntry & { kind: "message" }> = {},
): TimelineEntry => ({
  kind: "message",
  role: "user",
  text,
  at: 1,
  messageId: null,
  failed: false,
  ...over,
});

const reply = (
  text: string,
  over: Partial<TimelineEntry & { kind: "message" }> = {},
): TimelineEntry => ({
  kind: "message",
  role: "assistant",
  text,
  at: 90,
  messageId: null,
  failed: false,
  ...over,
});

const blockEntry = (parts: WorkPart[], over: Partial<WorkBlock> = {}): TimelineEntry => ({
  kind: "activity",
  runId: "r1",
  run: {
    runId: "r1",
    sessionKey: "agent:main:main",
    startedAt: 2,
    state: "running",
    steps: [],
    children: [],
  },
  final: null,
  block: { state: "running", queued: false, parts, thinkingMs: 0, ...over },
});

const read: WorkPart = {
  kind: "tool",
  callId: "call_1",
  name: "read",
  args: { path: "AGENTS.md" },
  argsText: "path=AGENTS.md",
  startedAt: 10,
  status: "running",
};

const chatFrame = (state: string, text: string) => ({
  type: "event" as const,
  event: "chat",
  payload: {
    runId: "r1",
    sessionKey: "agent:main:main",
    state,
    message: { role: "assistant", content: [{ type: "text", text }] },
  },
});

function renderTimeline(
  entries: TimelineEntry[],
  extra: { onStop?: () => void; emptyText?: string } = {},
) {
  // The block reads the bots store, like RunActivity's own tests.
  const stores = createAppStores();
  stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
  return render(
    <StoresProvider value={stores}>
      <Timeline entries={entries} sessionKey="agent:main:main" {...base} {...extra} />
    </StoresProvider>,
  );
}

/** The stream lands in a local buffer flushed once per animation frame: let two frames pass. */
async function frames(n = 2) {
  await act(async () => {
    for (let index = 0; index < n; index += 1) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
  });
}

// What is on the timeline, in order (the scroll anchor at its end carries no test id).
const timelineTestids = () =>
  Array.from(screen.getByTestId("timeline").children)
    .map((child) => child.getAttribute("data-testid"))
    .filter((id): id is string => id !== null);

beforeEach(async () => {
  await i18n.setLocale("zh-CN");
});

afterEach(() => {
  cleanup();
});

describe("the timeline with a turn's work (spec §14.5)", () => {
  it("the block sits between the message and the reply; its stop reaches the page", () => {
    const onStop = vi.fn();
    renderTimeline([user("读一下 AGENTS.md"), blockEntry([read]), reply("第一行是 # AGENTS.md")], {
      onStop,
    });
    expect(timelineTestids()).toEqual(["user-bubble", "activity-block", "assistant-bubble"]);
    fireEvent.click(screen.getByTestId("block-stop"));
    fireEvent.click(screen.getByTestId("block-stop-yes"));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("a message just sent is on the list at once, marked as not yet the gateway's", () => {
    renderTimeline(
      [
        user("你好", { pending: true }),
        blockEntry([], { queued: true, startedAt: Date.now() - 1000 }),
      ],
      { emptyText: "还没有对话" },
    );
    expect(screen.queryByText("还没有对话")).toBeNull();
    expect(screen.getByTestId("user-bubble").getAttribute("data-pending")).toBe("true");
    expect(screen.getByTestId("activity-toggle").textContent).toContain("已发送 · 等待开始");
  });

  it("a sent message that is the gateway's carries no mark", () => {
    renderTimeline([user("你好")]);
    expect(screen.getByTestId("user-bubble").getAttribute("data-pending")).toBeNull();
  });

  it("a turn that left no work says how long it took on its reply; under a second says nothing", () => {
    const { unmount } = renderTimeline([user("你好"), reply("你好呀", { durationMs: 5200 })]);
    expect(screen.queryByTestId("activity-block")).toBeNull();
    expect(screen.getByTestId("bubble-time").textContent).toBe("5 秒");
    unmount();
    renderTimeline([user("你好"), reply("你好呀", { durationMs: 900 })]);
    expect(screen.queryByTestId("bubble-time")).toBeNull();
  });

  it("a text the block already carries is not streamed a second time; the reply after it still streams", async () => {
    const said: WorkPart = { kind: "text", text: "我先看一下 AGENTS.md。", live: true };
    renderTimeline([user("读一下 AGENTS.md"), blockEntry([said])]);
    expect(screen.queryByTestId("streaming-bubble")).toBeNull();

    // The gateway saved the words as a row (the block's copy) while the stream still holds them.
    act(() => {
      gatewayEventBus.emit(chatFrame("delta", "我先看一下 AGENTS.md。") as never);
    });
    await frames();
    expect(screen.queryByTestId("streaming-bubble")).toBeNull();
    expect(screen.getAllByText("我先看一下 AGENTS.md。")).toHaveLength(1);
    expect(screen.getByTestId("run-text")).toBeDefined();

    act(() => {
      gatewayEventBus.emit(chatFrame("delta", "第一行是 # AGENTS.md") as never);
    });
    await waitFor(() => {
      expect(screen.getByTestId("streaming-bubble").textContent?.trim()).toBe(
        "第一行是 # AGENTS.md",
      );
    });
    act(() => {
      gatewayEventBus.emit(chatFrame("final", "第一行是 # AGENTS.md") as never);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("streaming-bubble")).toBeNull();
    });
  });
});
