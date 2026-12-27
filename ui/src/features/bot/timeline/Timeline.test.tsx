// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTION_LOST_EVENT } from "../../../app/gateway-connection.ts";
import type { TimelineEntry } from "../../../domain/timeline.ts";
import { buildTimeline, stripGatewayEnvelope } from "../../../domain/timeline.ts";
import { gatewayEventBus } from "../../../gateway/event-bus.ts";
import { toSanitizedMarkdownHtml } from "../../../gateway/markdown.ts";
import { i18n } from "../../../i18n/index.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores } from "../../../state/stores.ts";
import { replyActions } from "./reply-actions.ts";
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

  it("a reply offers its own words to copy — the markdown as written; a user's message does not", async () => {
    // 复制 (2026-12-27): a reply had no copy of its own — only each code block did — and what
    // goes to the clipboard is what the model wrote, not the typeset page.
    const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    const before = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: write },
    });
    try {
      const reply = "慢在 **每一步**\n\n```sh\nkaijibot status\n```";
      render(
        <Timeline
          entries={[entry("user", "看看状态"), entry("assistant", reply)]}
          sessionKey="agent:main:main"
          {...base}
        />,
      );
      const button = screen.getByTestId("copy-button");
      expect(button.getAttribute("aria-label")).toBe("Copy reply");
      expect(
        screen.getByTestId("user-bubble").querySelector("[data-testid='copy-button']"),
      ).toBeNull();
      fireEvent.click(button);
      await waitFor(() => {
        expect(write).toHaveBeenCalledWith(reply);
      });
      // Copied: said on the button for a moment, then gone.
      await waitFor(() => {
        expect(button.getAttribute("data-copied")).toBe("true");
      });
      expect(button.textContent).toContain("Copied");
      expect(button.getAttribute("aria-label")).toBe("Copied");
    } finally {
      if (before) {
        Object.defineProperty(navigator, "clipboard", before);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    }
  });

  it("the switch off: a reply offers no copy button", () => {
    const before = replyActions.copy;
    replyActions.copy = false;
    try {
      render(
        <Timeline
          entries={[entry("user", "看看状态"), entry("assistant", "慢在 **每一步**")]}
          sessionKey="agent:main:main"
          {...base}
        />,
      );
      expect(screen.queryByTestId("copy-button")).toBeNull();
      expect(screen.getByTestId("speak-button")).toBeDefined();
    } finally {
      replyActions.copy = before;
    }
  });

  it("the reply's ⓘ keeps the metadata folded until it is clicked (operator 2026-12-25)", () => {
    render(
      <Timeline
        entries={[
          entry("assistant", "结论：9.9 更大。", {
            meta: {
              provider: "zai",
              model: "glm-5.4",
              thinkingLevel: "high",
              inputTokens: 400,
              outputTokens: 520,
              cacheReadTokens: 11200,
              contextTokens: 11600,
              contextWindow: 200_000,
              costUsd: 0.021,
            },
          }),
        ]}
        sessionKey="agent:main:main"
        {...base}
      />,
    );
    const bubble = screen.getByTestId("assistant-bubble");
    // The folded line names the model; nothing else shows.
    expect(bubble.textContent).toContain("zai/glm-5.4");
    expect(screen.queryByTestId("reply-meta-details")).toBeNull();
    fireEvent.click(screen.getByTestId("reply-meta-toggle"));
    const details = screen.getByTestId("reply-meta-details");
    expect(details.textContent).toContain("high");
    expect(details.textContent).toContain("11.6k");
    expect(details.textContent).toContain("200k");
    expect(details.textContent).toContain("6%");
    expect(details.textContent).toContain("$0.0210");
    // The details are a block of the page's own flow AFTER the footer, outside the line the ⓘ
    // sits on — they cover nothing, and the ⓘ stays where it was to be clicked shut.
    const footer = bubble.querySelector(".bubble__footer");
    if (!footer) {
      throw new Error("expected the reply's footer");
    }
    expect(footer.contains(details)).toBe(false);
    expect(details.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_PRECEDING).toBe(
      Node.DOCUMENT_POSITION_PRECEDING,
    );
    expect(screen.getByTestId("reply-meta-toggle").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByTestId("reply-meta-toggle"));
    expect(screen.queryByTestId("reply-meta-details")).toBeNull();
  });

  it("a reply whose metadata says nothing shows no metadata line", () => {
    render(
      <Timeline
        entries={[
          // A reply with words keeps its footer — that one is the read-aloud button's.
          entry("assistant", "旧回复", { meta: {} }),
        ]}
        sessionKey="agent:main:main"
        {...base}
      />,
    );
    const bubble = screen.getByTestId("assistant-bubble");
    expect(bubble.querySelector(".bubble__footer")).not.toBeNull();
    expect(bubble.querySelector(".bubble__meta")).toBeNull();
    expect(screen.queryByTestId("reply-meta-toggle")).toBeNull();
    cleanup();
    // With no words either, nothing is left to make a footer for.
    render(
      <Timeline
        entries={[entry("assistant", "", { meta: {} })]}
        sessionKey="agent:main:main"
        {...base}
      />,
    );
    expect(screen.getByTestId("assistant-bubble").querySelector(".bubble__footer")).toBeNull();
  });

  it("a reply that knows its spend but not its model shows the ⓘ without a model name", () => {
    render(
      <Timeline
        entries={[entry("assistant", "结论", { meta: { inputTokens: 700, outputTokens: 700 } })]}
        sessionKey="agent:main:main"
        {...base}
      />,
    );
    expect(screen.getByTestId("reply-meta-toggle")).toBeTruthy();
    expect(screen.getByTestId("assistant-bubble").querySelector(".bubble__meta-model")).toBeNull();
  });

  it("a reply whose rows carry no metadata shows no toggle", () => {
    render(
      <Timeline
        entries={[entry("assistant", "你好呀"), entry("user", "谢谢")]}
        sessionKey="agent:main:main"
        {...base}
      />,
    );
    expect(screen.queryByTestId("reply-meta-toggle")).toBeNull();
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

  it("a dropped connection ends the stream; the run's next frame opens it again", async () => {
    // Found 2026-12-27 (operator: after the screen locked, the reply stood still mid-sentence).
    // Only the stream's last frame ended the bubble, and with the socket gone none came: the
    // half-written reply stayed on screen for good, caret blinking, over the rows that the
    // re-pull brought back.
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
      entry("assistant", "pong… and", { at: 3 }),
    ];
    const stores = createAppStores();
    stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
    render(
      <StoresProvider value={stores}>
        <Timeline entries={entries} sessionKey="agent:main:main" {...base} />
      </StoresProvider>,
    );
    const lost = () =>
      act(() => {
        gatewayEventBus.emit({
          type: "event",
          event: CONNECTION_LOST_EVENT,
          payload: { error: null, errorCode: null },
        } as never);
      });

    act(() => {
      gatewayEventBus.emit(chatFrame("delta", "pong… and mor") as never);
    });
    await waitFor(() => {
      expect(screen.getByTestId("streaming-bubble").textContent?.trim()).toBe("pong… and mor");
    });
    expect(screen.queryByTestId("assistant-bubble")).toBeNull();

    lost();
    await waitFor(() => {
      expect(screen.queryByTestId("streaming-bubble")).toBeNull();
    });
    // What the gateway saved of the reply stands as its row, finished, with its footer.
    expect(screen.getByTestId("assistant-bubble").textContent?.trim()).toBe("pong… and");

    // Back on line, the run still going: every delta carries the run's whole text, so the
    // bubble reopens where the reply is now and nothing is written twice.
    act(() => {
      gatewayEventBus.emit(chatFrame("delta", "pong… and more") as never);
    });
    await waitFor(() => {
      expect(screen.getByTestId("streaming-bubble").textContent?.trim()).toBe("pong… and more");
    });
    expect(screen.queryByTestId("assistant-bubble")).toBeNull();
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

  it("「加载更早」 leaves the first row in view where it was, however the reader got there", () => {
    // Seen live 2026-12-23: the position was handed to the reader only by a wheel, a touch or a
    // key. Reached another way (a focus scroll), the rows that landed above pulled the reader to
    // the bottom. The click itself says 「I am reading here」.
    const ROW = 100;
    const turns = (from: number, to: number): TimelineEntry[] =>
      Array.from({ length: to - from + 1 }, (_, index) =>
        entry("user", `turn ${from + index}`, { at: from + index }),
      );
    const onLoadEarlier = vi.fn();
    const props = { ...base, hasMore: true, onLoadEarlier };
    const view = render(<Timeline entries={turns(5, 9)} sessionKey="agent:main:main" {...props} />);
    const viewport = screen.getByTestId("timeline-viewport");
    const timeline = screen.getByTestId("timeline");
    const rect = (top: number, height: number): DOMRect =>
      ({
        top,
        bottom: top + height,
        left: 0,
        right: 300,
        width: 300,
        height,
        x: 0,
        y: top,
      }) as DOMRect;
    Object.defineProperty(viewport, "scrollHeight", {
      get: () => timeline.children.length * ROW,
      configurable: true,
    });
    Object.defineProperty(viewport, "clientHeight", { value: ROW, configurable: true });
    viewport.getBoundingClientRect = () => rect(0, ROW);
    // jsdom lays nothing out: every row is ROW high, in the order it stands at the moment.
    const place = () => {
      for (const row of Array.from(timeline.children)) {
        row.getBoundingClientRect = () =>
          rect(
            ROW * Array.prototype.indexOf.call(timeline.children, row) - viewport.scrollTop,
            ROW,
          );
      }
    };
    const rowOf = (text: string): Element =>
      Array.from(timeline.children).find((row) => row.textContent?.trim() === text)!;
    place();
    // 「turn 7」 fills the top of the viewport (children: the button, then turn 5, 6, 7 …). No
    // wheel, no key brought the reader here.
    viewport.scrollTop = 3 * ROW - 10;
    fireEvent.scroll(viewport);

    fireEvent.click(screen.getByTestId("timeline-load-earlier"));
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);
    // Not at the end any more: the way back is offered.
    expect(screen.getByTestId("scroll-to-bottom")).toBeTruthy();

    view.rerender(<Timeline entries={turns(1, 9)} sessionKey="agent:main:main" {...props} />);
    place();
    // turn 7 is the eighth child now; it went on standing 10 px under the viewport's top edge.
    expect(viewport.scrollTop).toBe(7 * ROW - 10);
    expect(rowOf("turn 7").getBoundingClientRect().top).toBe(10);
    // The four rows that landed are above it, in order.
    expect(rowOf("turn 1").getBoundingClientRect().top).toBe(-590);
  });

  it("a reader who goes on scrolling while the pull is out keeps where they went", () => {
    const ROW = 100;
    const turns = (from: number, to: number): TimelineEntry[] =>
      Array.from({ length: to - from + 1 }, (_, index) =>
        entry("user", `turn ${from + index}`, { at: from + index }),
      );
    const props = { ...base, hasMore: true, onLoadEarlier: () => {} };
    const view = render(<Timeline entries={turns(5, 9)} sessionKey="agent:main:main" {...props} />);
    const viewport = screen.getByTestId("timeline-viewport");
    const timeline = screen.getByTestId("timeline");
    const rect = (top: number, height: number): DOMRect =>
      ({
        top,
        bottom: top + height,
        left: 0,
        right: 300,
        width: 300,
        height,
        x: 0,
        y: top,
      }) as DOMRect;
    Object.defineProperty(viewport, "scrollHeight", {
      get: () => timeline.children.length * ROW,
      configurable: true,
    });
    Object.defineProperty(viewport, "clientHeight", { value: ROW, configurable: true });
    viewport.getBoundingClientRect = () => rect(0, ROW);
    const place = () => {
      for (const row of Array.from(timeline.children)) {
        row.getBoundingClientRect = () =>
          rect(
            ROW * Array.prototype.indexOf.call(timeline.children, row) - viewport.scrollTop,
            ROW,
          );
      }
    };
    const rowOf = (text: string): Element =>
      Array.from(timeline.children).find((row) => row.textContent?.trim() === text)!;
    place();
    viewport.scrollTop = 3 * ROW - 10;
    fireEvent.click(screen.getByTestId("timeline-load-earlier"));
    // While the pull is out the reader moves on: 「turn 7」 is half scrolled past.
    viewport.scrollTop = 3 * ROW + 50;
    fireEvent.scroll(viewport);

    view.rerender(<Timeline entries={turns(1, 9)} sessionKey="agent:main:main" {...props} />);
    place();
    expect(viewport.scrollTop).toBe(7 * ROW + 50);
    expect(rowOf("turn 7").getBoundingClientRect().top).toBe(-50);
  });
});
