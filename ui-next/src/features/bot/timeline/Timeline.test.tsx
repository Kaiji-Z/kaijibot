// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TimelineEntry } from "../../../domain/timeline.ts";
import { buildTimeline, stripGatewayEnvelope } from "../../../domain/timeline.ts";
import { gatewayEventBus } from "../../../gateway/event-bus.ts";
import { toSanitizedMarkdownHtml } from "../../../gateway/markdown.ts";
import { i18n } from "../../../i18n/index.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores } from "../../../state/stores.ts";
import { Timeline } from "./Timeline.tsx";

// Spec 5.6: bubbles render markdown safely (raw HTML in a reply is escaped, not executed); the
// streamed reply has its own live bubble fed by chat deltas through the component's local
// buffer (§5.11 performance rule — the store never holds the delta text); 「加载更早」 only
// shows when there is more history.

const entry = (
  role: "user" | "assistant",
  text: string,
  over: Partial<TimelineEntry & { kind: "message" }> = {},
): TimelineEntry => ({
  kind: "message",
  role,
  text,
  at: 1,
  messageId: null,
  failed: false,
  ...over,
});

const base = {
  hasMore: false,
  loading: false,
  emptyText: "",
  topicDivided: false,
  onLoadEarlier: () => {},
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

// The real mirror (live capture 2026-12-20): a BLANK line between the fence and the bracket.
const ENVELOPED_BLANK_LINE = [
  "Sender (untrusted metadata):",
  "```json",
  "{",
  '  "label": "operator",',
  '  "id": "operator"',
  "}",
  "```",
  "",
  "[Sun 2026-12-20 04:25 GMT+8] 运行 shell 命令",
].join("\n");

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
});

describe("Timeline", () => {
  it("renders user and assistant bubbles in order, markdown included", () => {
    render(
      <Timeline
        entries={[entry("user", "帮我看一下 **gateway**"), entry("assistant", "慢在 `every turn`")]}
        sessionKey="agent:main:main"
        {...base}
      />,
    );
    const bubbles = screen.getAllByTestId(/-bubble$/);
    expect(bubbles).toHaveLength(2);
    expect(bubbles[0]?.getAttribute("data-role")).toBe("user");
    expect(bubbles[1]?.querySelector("code")?.textContent).toBe("every turn");
    expect(bubbles[0]?.querySelector("strong")?.textContent).toBe("gateway");
  });

  it("the live session.message envelope is stripped in the built timeline (T2.6)", () => {
    // buildTimeline is where the strip lives (Timeline renders entry.text as given). The
    // gateway's re-persisted mirror (envelope, blank line before the bracket, fresh id, seconds
    // later) collapses into the user's own row; a real resend without the envelope stays.
    const entries = buildTimeline({
      rows: [
        { role: "user", content: "运行 shell 命令", timestamp: 1, messageId: "u1" },
        {
          role: "user",
          content: ENVELOPED_BLANK_LINE,
          timestamp: 12_000,
          messageId: "u2",
        },
        { role: "user", content: "运行 shell 命令", timestamp: 60_000, messageId: "u3" },
      ],
      runs: [],
      finals: {},
    });
    const texts = entries.map((item) => (item.kind === "message" ? item.text : ""));
    expect(texts).toEqual(["运行 shell 命令", "运行 shell 命令"]);
    expect(stripGatewayEnvelope("plain")).toBe("plain");
    expect(stripGatewayEnvelope("[not-a-date] stays")).toBe("[not-a-date] stays");
  });

  it("assistant bubbles offer read-aloud; user bubbles do not (T2.5)", () => {
    render(
      <Timeline
        entries={[entry("user", "打个招呼"), entry("assistant", "你好呀")]}
        sessionKey="agent:main:main"
        {...base}
      />,
    );
    const buttons = screen.getAllByTestId("speak-button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.getAttribute("aria-label")).toBe("Read aloud");
    const userBubble = screen.getByTestId("user-bubble");
    expect(userBubble.querySelector("[data-testid='speak-button']")).toBeNull();
  });

  it("raw HTML in a reply is displayed, not rendered (the old UI's #13937 behavior)", () => {
    const html = toSanitizedMarkdownHtml("<img src=x onerror=alert(1)>hi <b>bold</b>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    // Every raw tag is escaped, even harmless ones — replies show literal markup.
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
    render(
      <Timeline
        entries={[entry("assistant", "<img src=x onerror=alert(1)>")]}
        sessionKey="agent:main:main"
        {...base}
      />,
    );
    expect(document.querySelector("img[src='x']")).toBeNull();
  });

  it("the streaming bubble is driven by local delta buffering; 加载更早 follows hasMore", async () => {
    const view = render(
      <Timeline
        entries={[entry("user", "hi")]}
        sessionKey="agent:main:main"
        hasMore
        loading={false}
        emptyText=""
        topicDivided={false}
        onLoadEarlier={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Load earlier" })).toBeDefined();
    expect(screen.queryByTestId("streaming-bubble")).toBeNull();
    // Deltas arrive through the bus; the bubble appears after the animation-frame flush, and a
    // final frame clears it again.
    act(() => {
      gatewayEventBus.emit(chatFrame("delta", "pong…") as never);
    });
    await waitFor(() => {
      expect(screen.getByTestId("streaming-bubble").textContent?.trim()).toBe("pong…");
    });
    act(() => {
      gatewayEventBus.emit(chatFrame("final", "pong… done") as never);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("streaming-bubble")).toBeNull();
    });
    view.rerender(
      <Timeline
        entries={[entry("user", "hi")]}
        sessionKey="agent:main:main"
        hasMore={false}
        loading={false}
        emptyText=""
        topicDivided={false}
        onLoadEarlier={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: "Load earlier" })).toBeNull();
  });

  it("a persisted save ahead of the stream shows once, in the live bubble", async () => {
    // Live 2026-12-21: the gateway's save of the streaming message (the longer row) rendered
    // beside the shorter live bubble for about a second. The bubble takes the row's text; the
    // row comes back as the reply once the stream is over — one copy either way.
    const running: TimelineEntry = {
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
    };
    const entries: TimelineEntry[] = [
      entry("user", "hi"),
      running,
      entry("assistant", "pong… and done", { at: 3 }),
    ];
    // The block reads the bots store (the spawn step's target avatar), like RunActivity's tests.
    const stores = createAppStores();
    stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
    render(
      <StoresProvider value={stores}>
        <Timeline entries={entries} sessionKey="agent:main:main" {...base} />
      </StoresProvider>,
    );
    act(() => {
      gatewayEventBus.emit(chatFrame("delta", "pong…") as never);
    });
    await waitFor(() => {
      expect(screen.getByTestId("streaming-bubble").textContent?.trim()).toBe("pong… and done");
    });
    expect(screen.queryByTestId("assistant-bubble")).toBeNull();
    act(() => {
      gatewayEventBus.emit(chatFrame("final", "pong… and done") as never);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("streaming-bubble")).toBeNull();
    });
    expect(screen.getByTestId("assistant-bubble").textContent?.trim()).toBe("pong… and done");
  });

  it("a pending reply shows that it is thinking and yields to the first text or to the empty text", () => {
    const view = render(
      <Timeline
        entries={[]}
        sessionKey="agent:main:main"
        {...base}
        emptyText="nothing yet"
        pending
      />,
    );
    expect(screen.getByTestId("timeline-typing").getAttribute("aria-label")).toBe("Thinking");
    expect(screen.queryByText("nothing yet")).toBeNull();
    view.rerender(
      <Timeline
        entries={[]}
        sessionKey="agent:main:main"
        {...base}
        emptyText="nothing yet"
        pending={false}
      />,
    );
    expect(screen.queryByTestId("timeline-typing")).toBeNull();
    expect(screen.getByText("nothing yet")).toBeDefined();
  });

  it("leaving the bottom offers a way back; the jump returns to the latest turn", () => {
    render(
      <Timeline
        entries={[entry("assistant", "a long reply")]}
        sessionKey="agent:main:main"
        {...base}
      />,
    );
    const viewport = screen.getByTestId("timeline-viewport");
    expect(screen.queryByTestId("scroll-to-bottom")).toBeNull();
    // jsdom lays nothing out: give the viewport a scroll offset by hand.
    Object.defineProperty(viewport, "scrollHeight", { value: 2000, configurable: true });
    Object.defineProperty(viewport, "clientHeight", { value: 800, configurable: true });
    // A gap nobody caused (the step bar shrinking the viewport) is not a scroll-away.
    viewport.scrollTop = 100;
    fireEvent.scroll(viewport);
    expect(screen.queryByTestId("scroll-to-bottom")).toBeNull();
    // The user's wheel is.
    fireEvent.wheel(viewport);
    fireEvent.scroll(viewport);
    const jump = screen.getByTestId("scroll-to-bottom");
    expect(jump.getAttribute("aria-label")).toBe("Back to the latest");
    fireEvent.click(jump);
    expect(viewport.scrollTop).toBe(2000);
    expect(screen.queryByTestId("scroll-to-bottom")).toBeNull();
  });
});
