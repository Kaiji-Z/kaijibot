// @vitest-environment-options {"url": "http://127.0.0.1:5174/activity?view=wall"}
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasSelectorColumn } from "../../app/breakpoints.ts";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { appRouter } from "../../app/router.ts";
import { useLayout } from "../../app/useLayout.ts";
import type { GatewayFrame } from "../../gateway/frames.ts";
import { i18n } from "../../i18n/index.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores } from "../../state/stores.ts";
import { installFakeLayoutMedia } from "../../test-fixtures/fake-match-media.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { ActivityNav } from "./ActivityNav.tsx";
import { ActivityPage } from "./ActivityPage.tsx";

// T5.1 acceptance: the page folds the rolling buffer — the wall shows one row per edge with
// verb/object/duration/outcome, filters narrow by bot and kind, the timeline lays one bar per
// run per bot lane (failed in the danger color), 暂停滚动 freezes the clock, and a bar click
// opens the run's bot page. Frames go through the real stores dispatcher, like the app does.
//
// R38 (spec §14.3, §14.7): the page is rendered the way the shell shows it — from 960 px its
// selector column stands beside it and carries the view switch and the filters (the same test
// ids), all of them in the address; on the phone the page's header carries them itself. The
// assertions are the ones they were.
//
// 2026-12-22 (operator: 动态 like a kanban): the board — one card per conversation in the
// column of where it stands — and the page reads what happened before the connection into the
// buffer. Since 2026-12-30 (operator, .goal/SPEC-needs-you-activity.md D1) the plain address is
// the diary on every screen size and the board, the wall and the timeline are views: that
// decision supersedes the 2026-12-22 one, and the board tests open `?view=board`; their
// assertions are the ones they were.

const WALL_URL = "/activity?view=wall";
const BOARD_URL = "/activity?view=board";

// Runs are drawn against a 1-hour window ending at `now`, so fixture times sit ~1 min ago.
const T0 = Date.now() - 60_000;

const MAIN = "agent:main:main";
const WRITER = "agent:writer:main";

// The page asks the connection for its state (and the board's history read goes through it), so
// every test has a connection; its socket stays unopened unless a test opens it.
let sockets: InstalledFakeWebSocket | null = null;

const ev = (event: string, payload: Record<string, unknown>): GatewayFrame =>
  ({
    type: "event",
    event,
    payload,
  }) as GatewayFrame;

/** The page as the shell lays it out: the selector column where the layout has one. */
function ActivityFixture() {
  const layout = useLayout();
  return (
    <>
      {hasSelectorColumn(layout) ? <ActivityNav /> : null}
      <ActivityPage />
    </>
  );
}

function seed() {
  const stores = createAppStores();
  stores.bots.getState().agentList({
    bots: [
      { id: "main", name: "main" },
      { id: "writer", name: "writer" },
    ],
    defaultId: "main",
  });
  return stores;
}

function replayMainRun(stores: ReturnType<typeof createAppStores>) {
  stores.dispatch(
    ev("agent", {
      runId: "r1",
      stream: "lifecycle",
      sessionKey: "agent:main:main",
      ts: T0,
      data: { phase: "start", startedAt: T0 },
    }),
  );
  stores.dispatch(
    ev("agent", {
      runId: "r1",
      stream: "tool",
      sessionKey: "agent:main:main",
      ts: T0 + 100,
      data: { phase: "start", name: "exec", toolCallId: "c1", args: { command: "echo hi" } },
    }),
  );
  stores.dispatch(
    ev("agent", {
      runId: "r1",
      stream: "tool",
      sessionKey: "agent:main:main",
      ts: T0 + 2100,
      data: { phase: "result", name: "exec", toolCallId: "c1", isError: false },
    }),
  );
  stores.dispatch(
    ev("chat", {
      runId: "r1",
      sessionKey: "agent:main:main",
      state: "final",
      ts: T0 + 3000,
      message: { role: "assistant", content: [{ type: "text", text: "输出是 hi" }] },
    }),
  );
}

function renderPage(stores: ReturnType<typeof createAppStores>) {
  return render(
    <StoresProvider value={stores}>
      <ActivityFixture />
    </StoresProvider>,
  );
}

const address = () => decodeURIComponent(window.location.pathname + window.location.search);

/** The gateway's handshake on the page's socket, answered the way a gateway does. */
async function handshake(socket: ReturnType<InstalledFakeWebSocket["last"]>) {
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  await waitFor(() => {
    expect(
      socket.sentFrames().some((frame) => (frame as { method?: string }).method === "connect"),
    ).toBe(true);
  });
  const connect = socket
    .sentFrames()
    .find((frame) => (frame as { method?: string }).method === "connect")!;
  socket.receive({
    type: "res",
    id: (connect as { id: string }).id,
    ok: true,
    payload: {
      type: "hello-ok",
      protocol: 3,
      server: { version: "t" },
      features: { methods: [], events: [] },
    },
  });
  await act(async () => {});
}

beforeEach(async () => {
  // A Storage the page's 「你不在的这段时间」 can keep the moment it was last seen in (D3).
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  if (sockets) {
    getGatewayConnection().stop();
    sockets.restore();
    sockets = null;
  }
  if ("localStorage" in globalThis) {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.history.replaceState(null, "", WALL_URL);
});

describe("ActivityPage — the event wall", () => {
  it("shows one row per edge with verb, object, duration and outcome", () => {
    const stores = seed();
    replayMainRun(stores);
    renderPage(stores);
    const rows = screen.getAllByTestId("activity-row");
    expect(rows).toHaveLength(2); // the lifecycle start is not a wall row
    expect(rows[0]!.getAttribute("data-category")).toBe("tool");
    expect(rows[0]!.textContent).toContain("echo hi");
    expect(rows[0]!.textContent).toContain("2s");
    expect(rows[0]!.textContent).toContain("Done");
    expect(rows[1]!.getAttribute("data-category")).toBe("message");
    expect(screen.getByTestId("activity-since").textContent).toMatch(/Connected since \d\d:\d\d/);
  });

  it("filters narrow by bot and by kind", () => {
    const stores = seed();
    replayMainRun(stores);
    stores.dispatch(
      ev("agent", {
        runId: "r2",
        stream: "lifecycle",
        sessionKey: "agent:writer:main",
        ts: T0 + 10,
        data: { phase: "start", startedAt: T0 + 10 },
      }),
    );
    stores.dispatch(
      ev("agent", {
        runId: "r2",
        stream: "tool",
        sessionKey: "agent:writer:main",
        ts: T0 + 20,
        data: { phase: "start", name: "read", toolCallId: "c2", args: { path: "README.md" } },
      }),
    );
    stores.dispatch(
      ev("agent", {
        runId: "r2",
        stream: "tool",
        sessionKey: "agent:writer:main",
        ts: T0 + 30,
        data: { phase: "result", toolCallId: "c2", isError: false },
      }),
    );
    renderPage(stores);
    expect(screen.getAllByTestId("activity-row")).toHaveLength(3);
    fireEvent.change(screen.getByTestId("activity-filter-bot"), { target: { value: "writer" } });
    const writerOnly = screen.getAllByTestId("activity-row");
    expect(writerOnly).toHaveLength(1);
    expect(writerOnly[0]!.textContent).toContain("README.md");
    fireEvent.change(screen.getByTestId("activity-filter-bot"), { target: { value: "*" } });
    fireEvent.click(screen.getByTestId("activity-filter-cat-message"));
    const messages = screen.getAllByTestId("activity-row");
    expect(messages).toHaveLength(1);
    expect(messages[0]!.getAttribute("data-category")).toBe("message");
  });
});

describe("ActivityPage — the timeline", () => {
  it("lays one bar per run on the bot lane; failed is danger; a click opens the bot page", () => {
    const stores = seed();
    stores.dispatch(
      ev("agent", {
        runId: "r1",
        stream: "lifecycle",
        sessionKey: "agent:main:main",
        ts: T0,
        data: { phase: "start", startedAt: T0 },
      }),
    );
    stores.dispatch(
      ev("agent", {
        runId: "r1",
        stream: "lifecycle",
        sessionKey: "agent:main:main",
        ts: T0 + 2000,
        data: { phase: "end", endedAt: T0 + 2000 },
      }),
    );
    stores.dispatch(
      ev("agent", {
        runId: "r2",
        stream: "lifecycle",
        sessionKey: "agent:writer:main",
        ts: T0 + 5000,
        data: { phase: "start", startedAt: T0 + 5000 },
      }),
    );
    stores.dispatch(
      ev("agent", {
        runId: "r2",
        stream: "lifecycle",
        sessionKey: "agent:writer:main",
        ts: T0 + 7000,
        data: { phase: "error", errorMessage: "boom" },
      }),
    );
    renderPage(stores);
    fireEvent.click(screen.getByTestId("activity-view-timeline"));
    // R38: the view switch writes its address through the same navigate, so the spy that
    // watches the bar's click goes on only after the switch was thrown.
    const navigate = vi.spyOn(appRouter, "navigate").mockImplementation(() => {});
    const lanes = screen.getAllByTestId("activity-lane");
    expect(lanes).toHaveLength(2);
    const bars = screen.getAllByTestId("activity-bar");
    expect(bars).toHaveLength(2);
    expect(bars[0]!.getAttribute("data-state")).toBe("done");
    expect(bars[1]!.getAttribute("data-state")).toBe("failed");
    expect(bars[1]!.className).toContain("is-failed");
    fireEvent.click(bars[1]!);
    expect(navigate).toHaveBeenCalledWith("bot", { id: "writer", session: "agent:writer:main" });
  });

  it("a subagent run draws nested inside its parent's bar", () => {
    const stores = seed();
    stores.dispatch(
      ev("agent", {
        runId: "p1",
        stream: "lifecycle",
        sessionKey: "agent:main:main",
        ts: T0,
        data: { phase: "start", startedAt: T0 },
      }),
    );
    stores.dispatch(
      ev("agent", {
        runId: "c1",
        stream: "lifecycle",
        sessionKey: "agent:main:subagent:abc",
        ts: T0 + 1000,
        data: { phase: "start", startedAt: T0 + 1000 },
      }),
    );
    renderPage(stores);
    fireEvent.click(screen.getByTestId("activity-view-timeline"));
    expect(screen.getAllByTestId("activity-bar")).toHaveLength(1); // only the parent
    expect(screen.getByTestId("activity-bar-sub")).toBeDefined();
  });

  it("暂停滚动 freezes the timeline clock; resuming lets it tick again", () => {
    vi.useFakeTimers({ now: T0 + 9000 });
    const stores = seed();
    stores.dispatch(
      ev("agent", {
        runId: "r1",
        stream: "lifecycle",
        sessionKey: "agent:main:main",
        ts: T0,
        data: { phase: "start", startedAt: T0 },
      }),
    );
    renderPage(stores);
    fireEvent.click(screen.getByTestId("activity-view-timeline"));
    const timelineNow = () => screen.getByTestId("activity-timeline").getAttribute("data-now");
    expect(timelineNow()).toBe(String(T0 + 9000));
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(Number(timelineNow())).toBeGreaterThan(T0 + 9000);
    fireEvent.click(screen.getByTestId("activity-pause"));
    expect(screen.getByTestId("activity-pause").getAttribute("aria-pressed")).toBe("true");
    const frozen = timelineNow();
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(timelineNow()).toBe(frozen);
    fireEvent.click(screen.getByTestId("activity-pause"));
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(Number(timelineNow())).toBeGreaterThan(Number(frozen));
  });
});

/** main's conversation finished a turn; writer's failed one; both rows are in. The runs are
 *  complete on the wire — a start edge, the work, an end edge — as the gateway sends them. */
function seedBoard(stores: ReturnType<typeof createAppStores>) {
  stores.bots.getState().sessionSnapshot([
    {
      key: MAIN,
      kind: "direct",
      updatedAt: T0 + 3000,
      sessionId: "s1",
      totalTokens: 120,
      lastMessagePreview: "输出是 hi",
    },
    { key: WRITER, kind: "direct", updatedAt: T0 + 7000, sessionId: "s2", totalTokens: 30 },
  ]);
  stores.dispatch(
    ev("agent", {
      runId: "r1",
      stream: "lifecycle",
      sessionKey: MAIN,
      ts: T0 - 100,
      data: { phase: "start", startedAt: T0 - 100 },
    }),
  );
  replayMainRun(stores);
  stores.dispatch(
    ev("agent", {
      runId: "r1",
      stream: "lifecycle",
      sessionKey: MAIN,
      ts: T0 + 3000,
      data: { phase: "end", endedAt: T0 + 3000 },
    }),
  );
  stores.dispatch(
    ev("agent", {
      runId: "r2",
      stream: "lifecycle",
      sessionKey: WRITER,
      ts: T0 + 5000,
      data: { phase: "start", startedAt: T0 + 5000 },
    }),
  );
  stores.dispatch(
    ev("chat", {
      runId: "r2",
      sessionKey: WRITER,
      state: "error",
      ts: T0 + 7000,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "出错了" }],
        timestamp: T0 + 5000,
        durationMs: 2000,
        errorMessage: "429",
      },
    }),
  );
}

const cardOf = (key: string) =>
  screen.getAllByTestId("activity-card").find((card) => card.getAttribute("data-session") === key);

describe("ActivityPage — the board", () => {
  // D1 (.goal/SPEC-needs-you-activity.md §3): the plain address is the diary, on every layout.
  it("the plain address is the diary (D1); the board is reached by its own address", () => {
    window.history.replaceState(null, "", "/activity");
    const stores = seed();
    seedBoard(stores);
    renderPage(stores);
    expect(screen.getByTestId("activity-diary")).toBeTruthy();
    expect(screen.queryByTestId("activity-board")).toBeNull();
    expect(screen.getByTestId("activity-view-diary").getAttribute("aria-pressed")).toBe("true");
    // The kinds narrow the wall alone: they are not offered on the diary either.
    expect(screen.queryByTestId("activity-filter-cat-tool")).toBeNull();
    expect(address()).toBe("/activity");
    fireEvent.click(screen.getByTestId("activity-view-board"));
    expect(address()).toBe("/activity?view=board");
    expect(screen.getByTestId("activity-board")).toBeTruthy();
    expect(screen.queryByTestId("activity-diary")).toBeNull();
  });

  it("the board's address is the board: one card per conversation in the column of where it stands", () => {
    window.history.replaceState(null, "", BOARD_URL);
    const stores = seed();
    seedBoard(stores);
    renderPage(stores);
    expect(screen.getByTestId("activity-board").getAttribute("data-loaded")).toBe("true");
    expect(screen.queryByTestId("activity-wall")).toBeNull();
    // Nothing to pause on the board: no wall scroll, no timeline clock.
    expect(screen.queryByTestId("activity-pause")).toBeNull();
    // This file's room has the selector column: the view is a pressed row there.
    expect(screen.getByTestId("activity-view-board").getAttribute("aria-pressed")).toBe("true");
    expect(
      screen.getAllByTestId("activity-column").map((column) => column.getAttribute("data-column")),
    ).toEqual(["running", "waiting", "error", "done"]);
    const counts = Object.fromEntries(
      screen
        .getAllByTestId("activity-column")
        .map((column) => [
          column.getAttribute("data-column"),
          within(column).getByTestId("activity-col-count").textContent,
        ]),
    );
    expect(counts).toEqual({ running: "0", waiting: "0", error: "1", done: "1" });

    // main replied: done, named by what it said last, with what it did last and when.
    expect(cardOf(MAIN)?.getAttribute("data-column")).toBe("done");
    expect(cardOf(MAIN)?.textContent).toContain("输出是 hi");
    expect(cardOf(MAIN)?.textContent).toContain("Replied");
    expect(cardOf(MAIN)?.textContent).toContain("main");
    // writer's turn failed.
    expect(cardOf(WRITER)?.getAttribute("data-column")).toBe("error");
    // The kinds narrow the wall alone.
    expect(screen.queryByTestId("activity-filter-cat-tool")).toBeNull();

    fireEvent.change(screen.getByTestId("activity-filter-bot"), { target: { value: "writer" } });
    expect(cardOf(MAIN)).toBeUndefined();
    expect(cardOf(WRITER)).toBeTruthy();

    // A card is the way into its conversation.
    const navigate = vi.spyOn(appRouter, "navigate").mockImplementation(() => {});
    fireEvent.click(cardOf(WRITER)!);
    expect(navigate).toHaveBeenCalledWith("bot", { id: "writer", session: WRITER });
    // The view switch navigates too: the spy has said its piece.
    navigate.mockRestore();

    // The view switch leads to the wall, with the bot filter kept.
    fireEvent.click(screen.getByTestId("activity-view-wall"));
    expect(screen.getByTestId("activity-wall")).toBeTruthy();
    expect(screen.queryByTestId("activity-board")).toBeNull();
    expect(screen.getAllByTestId("activity-row")).toHaveLength(1);
    expect(address()).toBe("/activity?view=wall&bot=writer");
  });

  it("an open question moves its conversation to 「等你」", () => {
    window.history.replaceState(null, "", BOARD_URL);
    const stores = seed();
    seedBoard(stores);
    stores.attention.setState({
      loaded: true,
      items: [
        {
          id: "q1",
          kind: "question",
          status: "open",
          createdAt: T0 + 3000,
          updatedAt: T0 + 3000,
          agentId: "main",
          sessionKey: MAIN,
          detail: {},
        },
      ],
    });
    renderPage(stores);
    expect(cardOf(MAIN)?.getAttribute("data-column")).toBe("waiting");
    expect(cardOf(MAIN)?.textContent).toContain("Waiting for your answer");
  });

  it("a conversation with nothing to show has no card; one used today that the page never saw has", () => {
    window.history.replaceState(null, "", BOARD_URL);
    const stores = seed();
    stores.bots.getState().sessionSnapshot([
      { key: "agent:writer:dashboard:new", kind: "direct", updatedAt: Date.now(), sessionId: "s3" },
      {
        key: WRITER,
        kind: "direct",
        updatedAt: Date.now() - 3_600_000,
        sessionId: "s2",
        totalTokens: 900,
        lastMessagePreview: "好的",
      },
    ]);
    renderPage(stores);
    const cards = screen.getAllByTestId("activity-card");
    expect(cards).toHaveLength(1);
    expect(cards[0]!.getAttribute("data-session")).toBe(WRITER);
    expect(cards[0]!.getAttribute("data-column")).toBe("done");
  });

  it("the header says when the buffer holds what happened before the connection", () => {
    const stores = seed();
    stores.activity.backfill([
      {
        receivedAt: T0 - 60_000,
        frame: ev("chat", {
          runId: "hist:agent:main:main:0",
          sessionKey: MAIN,
          state: "final",
          ts: T0 - 60_000,
          message: { role: "assistant", content: [{ type: "text", text: "更早的回复" }] },
        }),
      },
    ]);
    renderPage(stores);
    expect(screen.getByTestId("activity-history").textContent).toBe(
      "Includes what happened before the connection",
    );
    expect(
      screen
        .getAllByTestId("activity-row")
        .map((row) => row.textContent)
        .join(" "),
    ).toContain("更早的回复");
  });
});

describe("ActivityPage — the diary (D2)", () => {
  // One card per thing that happened: a stamp (替你做了 / 在等你 / 出错了), the result line,
  // why when the buffer has the words, what it touched and when; a tap opens the details.
  it("one card per run, newest first: the stamp, the reply's first line, what it touched", () => {
    window.history.replaceState(null, "", "/activity");
    const stores = seed();
    seedBoard(stores);
    renderPage(stores);
    const cards = screen.getAllByTestId("diary-card");
    expect(cards.map((card) => card.getAttribute("data-stamp"))).toEqual(["failed", "done"]);
    const done = cards.find((card) => card.getAttribute("data-stamp") === "done")!;
    expect(done.getAttribute("data-run-id")).toBe("r1");
    expect(done.textContent).toContain("Did it for you");
    expect(done.textContent).toContain("输出是 hi");
    expect(done.textContent).toContain("echo hi");
    expect(done.textContent).toContain("main");
    const failed = cards.find((card) => card.getAttribute("data-stamp") === "failed")!;
    expect(failed.textContent).toContain("Failed");
    expect(failed.textContent).toContain("出错了");
    expect(screen.queryByTestId("activity-pause")).toBeNull();
  });

  it("what a card touched names three things and counts the rest; a question touches nothing", () => {
    window.history.replaceState(null, "", "/activity");
    const stores = seed();
    const tools = ["a.md", "b.md", "c.md", "d.md"].flatMap((path, index) => [
      ev("agent", {
        runId: "r5",
        stream: "tool",
        sessionKey: MAIN,
        ts: T0 + index * 200,
        data: { phase: "start", name: "read", toolCallId: `c${index}`, args: { path } },
      }),
      ev("agent", {
        runId: "r5",
        stream: "tool",
        sessionKey: MAIN,
        ts: T0 + index * 200 + 100,
        data: { phase: "result", name: "read", toolCallId: `c${index}`, isError: false },
      }),
    ]);
    stores.dispatch(
      ev("agent", {
        runId: "r5",
        stream: "lifecycle",
        sessionKey: MAIN,
        ts: T0,
        data: { phase: "start", startedAt: T0 },
      }),
    );
    for (const frame of tools) {
      stores.dispatch(frame);
    }
    stores.dispatch(
      ev("chat", {
        runId: "r5",
        sessionKey: MAIN,
        state: "final",
        ts: T0 + 2000,
        message: { role: "assistant", content: [{ type: "text", text: "读完了" }] },
      }),
    );
    renderPage(stores);
    const card = screen.getByTestId("diary-card");
    expect(card.textContent).toContain("Touched a.md · b.md · c.md and 1 more");
  });

  it("a run waiting on a question wears 在等你 and points at 需要你", () => {
    window.history.replaceState(null, "", "/activity");
    const stores = seed();
    stores.dispatch(
      ev("agent", {
        runId: "q1",
        stream: "lifecycle",
        sessionKey: MAIN,
        ts: T0,
        data: { phase: "start", startedAt: T0 },
      }),
    );
    stores.dispatch(
      ev("agent", {
        runId: "q1",
        stream: "tool",
        sessionKey: MAIN,
        ts: T0 + 100,
        data: {
          phase: "start",
          name: "ask_user",
          toolCallId: "c9",
          args: { question: "周报发到哪？", options: ["发到飞书", "发邮件"] },
        },
      }),
    );
    renderPage(stores);
    const card = screen.getByTestId("diary-card");
    expect(card.getAttribute("data-stamp")).toBe("waiting");
    expect(card.textContent).toContain("Waiting for you");
    expect(card.textContent).toContain("周报发到哪？");
    expect(card.textContent).toContain("No tool calls");
    expect(screen.getByTestId("diary-waiting-link").getAttribute("href")).toBe("/inbox");
  });
});

describe("ActivityPage — the history before the connection", () => {
  it("is read once the connection is up and the sessions are in, once per page; a later visit reads nothing more", async () => {
    const stores = seed();
    // The page connected ten seconds ago; the session list is already in.
    const connectedAt = Date.now() - 10_000;
    stores.activity.markConnected(connectedAt);
    stores.bots.getState().sessionSnapshot([
      { key: MAIN, kind: "direct", updatedAt: connectedAt, sessionId: "s1" },
      // Idle for a week: not read. No transcript to read: not read either.
      { key: WRITER, kind: "direct", updatedAt: connectedAt - 7 * 86_400_000, sessionId: "s2" },
      { key: "agent:main:dashboard:new", kind: "direct", updatedAt: connectedAt },
    ]);
    renderPage(stores);
    expect(screen.queryByTestId("activity-history")).toBeNull();

    const socket = sockets!.last();
    const histories: Array<Record<string, unknown>> = [];
    const asked = connectedAt - 120_000;
    socket.onSend = (raw) => {
      const frame = JSON.parse(raw) as {
        type?: string;
        id?: string;
        method?: string;
        params?: Record<string, unknown>;
      };
      if (frame.type !== "req") {
        return;
      }
      const answer = (payload: unknown) =>
        socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload });
      if (frame.method === "chat.history") {
        histories.push(frame.params ?? {});
        answer({
          messages: [
            { role: "user", content: "读一下", timestamp: asked },
            {
              role: "assistant",
              content: [{ type: "text", text: "更早的回复" }],
              stopReason: "stop",
              timestamp: asked + 1000,
              durationMs: 1000,
            },
          ],
        });
        return;
      }
      answer({});
    };
    // Before the hello nothing is asked (a request would be refused as not connected).
    expect(histories).toEqual([]);
    await handshake(socket);
    await waitFor(() => {
      expect(screen.getByTestId("activity-history")).toBeTruthy();
    });
    // Only the conversation touched in the wall's day, its tail, once.
    expect(histories).toEqual([{ sessionKey: MAIN, limit: 60, maxChars: 20_000 }]);
    expect(
      screen
        .getAllByTestId("activity-row")
        .map((row) => row.textContent)
        .join(" "),
    ).toContain("更早的回复");

    // Leaving the tab and coming back reads nothing more.
    cleanup();
    renderPage(stores);
    await act(async () => {});
    expect(histories).toHaveLength(1);
  });

  /** Answers every chat.history with a refusal, and remembers the asks. */
  function refuseHistory(
    socket: ReturnType<InstalledFakeWebSocket["last"]>,
    refuseUntil: number,
  ): Array<Record<string, unknown>> {
    const histories: Array<Record<string, unknown>> = [];
    const connectedAt = Date.now() - 10_000;
    socket.onSend = (raw) => {
      const frame = JSON.parse(raw) as {
        type?: string;
        id?: string;
        method?: string;
        params?: Record<string, unknown>;
      };
      if (frame.type !== "req" || frame.method !== "chat.history") {
        return;
      }
      histories.push(frame.params ?? {});
      if (histories.length <= refuseUntil) {
        socket.receive({
          type: "res",
          id: frame.id ?? "",
          ok: false,
          error: { code: "UNAVAILABLE", message: "not ready" },
        });
        return;
      }
      socket.receive({
        type: "res",
        id: frame.id ?? "",
        ok: true,
        payload: {
          messages: [
            { role: "user", content: "读一下", timestamp: connectedAt - 120_000 },
            {
              role: "assistant",
              content: [{ type: "text", text: "更早的回复" }],
              stopReason: "stop",
              timestamp: connectedAt - 119_000,
              durationMs: 1000,
            },
          ],
        },
      });
    };
    return histories;
  }

  /** The page's retry waits are seconds long: those timers are held instead of run (their
   *  lengths kept) and the test fires each one inside an act, so the read it starts settles
   *  there; every other timer (the clock's tick, the connection's) stays real. */
  const RETRY_WAITS: ReadonlySet<number> = new Set([3_000, 10_000, 30_000]);
  function holdRetryWaits(): Array<{ ms: number; fire: () => void }> {
    const held: Array<{ ms: number; fire: () => void }> = [];
    const realSetTimeout = window.setTimeout;
    vi.spyOn(window, "setTimeout").mockImplementation(((handler: () => void, ms?: number) => {
      if (ms !== undefined && RETRY_WAITS.has(ms)) {
        held.push({ ms, fire: handler });
        return 0;
      }
      return realSetTimeout(handler, ms);
    }) as typeof window.setTimeout);
    return held;
  }

  it("a read that every conversation refused is asked again, later, until one comes back", async () => {
    // Nothing else re-ran the read while the connection stayed up, so one burst of refusals
    // right after the hello meant the history chip never appeared (review 2026-12-23).
    const stores = seed();
    const connectedAt = Date.now() - 10_000;
    stores.activity.markConnected(connectedAt);
    stores.bots
      .getState()
      .sessionSnapshot([{ key: MAIN, kind: "direct", updatedAt: connectedAt, sessionId: "s1" }]);
    renderPage(stores);
    // Refused twice, answered the third time.
    const histories = refuseHistory(sockets!.last(), 2);
    const held = holdRetryWaits();
    await handshake(sockets!.last());

    // The first read is refused: no history chip yet, and a wait before asking again.
    await waitFor(() => {
      expect(histories).toHaveLength(1);
      expect(held).toHaveLength(1);
    });
    expect(screen.queryByTestId("activity-history")).toBeNull();
    await act(async () => {
      held[0]!.fire();
    });
    await waitFor(() => {
      expect(histories).toHaveLength(2);
      expect(held).toHaveLength(2);
    });
    await act(async () => {
      held[1]!.fire();
    });
    await waitFor(() => {
      expect(screen.getByTestId("activity-history")).toBeTruthy();
    });
    expect(held.map((entry) => entry.ms)).toEqual([3_000, 10_000]);
    expect(histories).toHaveLength(3);
    // Answered once: nothing more is asked.
    await act(async () => {});
    expect(histories).toHaveLength(3);
    expect(held).toHaveLength(2);
  });

  it("a read refused every time is asked a few times, then no more", async () => {
    const stores = seed();
    const connectedAt = Date.now() - 10_000;
    stores.activity.markConnected(connectedAt);
    stores.bots
      .getState()
      .sessionSnapshot([{ key: MAIN, kind: "direct", updatedAt: connectedAt, sessionId: "s1" }]);
    renderPage(stores);
    const histories = refuseHistory(sockets!.last(), Number.MAX_SAFE_INTEGER);
    const held = holdRetryWaits();
    await handshake(sockets!.last());
    await waitFor(() => {
      expect(histories).toHaveLength(1);
      expect(held).toHaveLength(1);
    });
    for (const index of [0, 1, 2]) {
      await act(async () => {
        held[index]!.fire();
      });
      await waitFor(() => {
        expect(histories).toHaveLength(index + 2);
      });
    }
    // Three retries after the first read, their waits growing, and then it is left alone.
    expect(held.map((entry) => entry.ms)).toEqual([3_000, 10_000, 30_000]);
    await act(async () => {});
    expect(histories).toHaveLength(4);
    expect(held).toHaveLength(3);
    expect(screen.queryByTestId("activity-history")).toBeNull();
    // Left alone, the page says the records could not be read and offers to try again (D3);
    // the tap reads once more right away.
    expect(screen.getByTestId("activity-read-failed").textContent).toContain("could not be read");
    fireEvent.click(screen.getByTestId("activity-retry"));
    await waitFor(() => {
      expect(histories).toHaveLength(5);
    });
  });

  // D4 (.goal/SPEC-needs-you-activity.md §3): what happened across a reconnect used to be lost
  // (the read was once per page) or doubled (the read had only an upper bound). Now the page
  // reads the gap — since the buffer's last moment until the new hello — once per edge.
  function gapRig() {
    const stores = seed();
    const connectedAt = Date.now() - 10_000;
    // The diary is where the cards are read (this file's address opens the wall).
    window.history.replaceState(null, "", "/activity");
    stores.activity.markConnected(connectedAt);
    stores.bots
      .getState()
      .sessionSnapshot([{ key: MAIN, kind: "direct", updatedAt: connectedAt, sessionId: "s1" }]);
    renderPage(stores);
    const socket = sockets!.last();
    const histories: Array<Record<string, unknown>> = [];
    const answers: Array<unknown[] | "refuse" | "hold"> = [];
    /** Reads answered later by the test (`answers.push("hold")`): their request ids. */
    const held: string[] = [];
    socket.onSend = (raw) => {
      const frame = JSON.parse(raw) as {
        type?: string;
        id?: string;
        method?: string;
        params?: Record<string, unknown>;
      };
      if (frame.type !== "req") {
        return;
      }
      const answer = (payload: unknown) =>
        socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload });
      if (frame.method !== "chat.history") {
        answer({});
        return;
      }
      histories.push(frame.params ?? {});
      const next = answers.shift();
      if (next === "refuse") {
        socket.receive({
          type: "res",
          id: frame.id ?? "",
          ok: false,
          error: { code: "UNAVAILABLE", message: "not ready" },
        });
        return;
      }
      if (next === "hold") {
        held.push(frame.id ?? "");
        return;
      }
      answer({ messages: next ?? [] });
    };
    return { stores, socket, histories, answers, held, connectedAt };
  }

  it("after a reconnect the gap is read once: a turn that ended while away is a card once, an open live run is closed under its own id with its words", async () => {
    const { stores, socket, histories, answers, connectedAt } = gapRig();
    const asked = connectedAt - 120_000;
    answers.push([
      { role: "user", content: "读一下", timestamp: asked },
      {
        role: "assistant",
        content: [{ type: "text", text: "更早的回复" }],
        stopReason: "stop",
        timestamp: asked + 1000,
        durationMs: 1000,
      },
    ]);
    await handshake(socket);
    await waitFor(() => {
      expect(screen.getByTestId("activity-history")).toBeTruthy();
    });
    expect(
      screen.getAllByTestId("diary-card").map((card) => card.getAttribute("data-run-id")),
    ).toEqual([`hist:${MAIN}:${asked}`]);
    // A run the page saw open live, then the gateway went away.
    const liveAt = Date.now() - 5000;
    stores.dispatch(
      ev("agent", {
        runId: "live1",
        stream: "lifecycle",
        sessionKey: MAIN,
        ts: liveAt,
        data: { phase: "start", startedAt: liveAt },
      }),
    );
    // While away: that run's reply landed, and another turn came and went.
    answers.push([
      { role: "user", content: "看下 README", timestamp: liveAt + 100 },
      {
        role: "assistant",
        content: [{ type: "text", text: "README 讲安装" }],
        stopReason: "stop",
        timestamp: liveAt + 2000,
        durationMs: 1900,
      },
      { role: "user", content: "顺便总结", timestamp: liveAt + 3000 },
      {
        role: "assistant",
        content: [{ type: "text", text: "总结好了" }],
        stopReason: "stop",
        timestamp: liveAt + 4000,
        durationMs: 1000,
      },
    ]);
    // The gateway is back: a new hello moves the anchor, and the page reads the gap.
    act(() => {
      stores.activity.markConnected(liveAt + 10_000);
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("diary-card")).toHaveLength(3);
    });
    expect(histories).toHaveLength(2);
    const cards = screen.getAllByTestId("diary-card");
    expect(
      cards
        .map((card) => `${card.getAttribute("data-run-id")}=${card.getAttribute("data-stamp")}`)
        .toSorted((a, b) => (a ?? "").localeCompare(b ?? "")),
    ).toEqual([`hist:${MAIN}:${asked}=done`, `hist:${MAIN}:${liveAt + 3000}=done`, "live1=done"]);
    // The live run says its words now, and its tool edges are not doubled.
    const live = cards.find((card) => card.getAttribute("data-run-id") === "live1")!;
    expect(live.textContent).toContain("README 讲安装");
    expect(live.textContent).toContain("You said: 看下 README");
    expect(screen.queryByTestId("activity-gap")).toBeNull();
  });

  it("a hello that comes while the first read is out is not lost: once that read lands, the gap is read", async () => {
    const { stores, socket, histories, answers, held, connectedAt } = gapRig();
    const asked = connectedAt - 120_000;
    answers.push("hold");
    await handshake(socket);
    await waitFor(() => {
      expect(histories).toHaveLength(1);
    });
    // The gateway came back before the first read was answered; its cut is still the first hello.
    const backAt = connectedAt + 30_000;
    const whileAway = backAt - 5000;
    answers.push([
      { role: "user", content: "离开时问的", timestamp: whileAway },
      {
        role: "assistant",
        content: [{ type: "text", text: "离开时答的" }],
        stopReason: "stop",
        timestamp: whileAway + 1000,
        durationMs: 1000,
      },
    ]);
    act(() => {
      stores.activity.markConnected(backAt);
    });
    socket.receive({
      type: "res",
      id: held[0],
      ok: true,
      payload: {
        messages: [
          { role: "user", content: "读一下", timestamp: asked },
          {
            role: "assistant",
            content: [{ type: "text", text: "更早的回复" }],
            stopReason: "stop",
            timestamp: asked + 1000,
            durationMs: 1000,
          },
        ],
      },
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("diary-card")).toHaveLength(2);
    });
    expect(histories).toHaveLength(2);
    expect(
      screen
        .getAllByTestId("diary-card")
        .map((card) => card.getAttribute("data-run-id"))
        .toSorted((a, b) => (a ?? "").localeCompare(b ?? "")),
    ).toEqual([`hist:${MAIN}:${asked}`, `hist:${MAIN}:${whileAway}`]);
  });

  it("a refused gap read is the banner 「hh:mm–hh:mm 的记录没读到 · 重试」, and the retry reads the same gap again", async () => {
    const { stores, socket, histories, answers, connectedAt } = gapRig();
    const asked = connectedAt - 120_000;
    answers.push([
      { role: "user", content: "读一下", timestamp: asked },
      {
        role: "assistant",
        content: [{ type: "text", text: "更早的回复" }],
        stopReason: "stop",
        timestamp: asked + 1000,
        durationMs: 1000,
      },
    ]);
    await handshake(socket);
    await waitFor(() => {
      expect(screen.getByTestId("activity-history")).toBeTruthy();
    });
    // The banner names the gap: since the last moment the page has — the reply it read, at the
    // moment it ended (a backfilled assistant row sits at timestamp + durationMs) — until the
    // hello that brought it back.
    const covered = asked + 1000 + 1000;
    const backAt = connectedAt + 20_000;
    answers.push("refuse");
    act(() => {
      stores.activity.markConnected(backAt);
    });
    await waitFor(() => {
      expect(screen.getByTestId("activity-gap")).toBeTruthy();
    });
    // (The page reads in English here; the Chinese says 「hh:mm–hh:mm 的记录没读到」.)
    expect(screen.getByTestId("activity-gap").textContent).toContain(
      `Records from ${twoDigit(new Date(covered).getHours())}:${twoDigit(new Date(covered).getMinutes())} to ${twoDigit(new Date(backAt).getHours())}:${twoDigit(new Date(backAt).getMinutes())} were not read`,
    );
    expect(screen.queryByTestId("activity-read-failed")).toBeNull();
    answers.push([]);
    fireEvent.click(screen.getByTestId("activity-gap-retry"));
    await waitFor(() => {
      expect(histories).toHaveLength(3);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("activity-gap")).toBeNull();
    });
  });

  // The gap starts where the buffer's coverage ends, and a backfilled assistant row sits at its
  // END (timestamp + durationMs, backfill.ts), not at its start. The test above reads that moment
  // off the real clock, and in the second of each minute where a reply's start and end fall in
  // different minutes it expected 14:45 against the page's 14:46 (2027-01-02). The clock is fixed
  // on that boundary here, so it is met on every run.
  it("the gap starts at the reply's end, across the minute boundary between its start and its end", async () => {
    // 14:00:08 → connected 13:59:58 → asked 13:57:58 → the reply starts at 13:57:59 and ends at 13:58:00.
    vi.useFakeTimers({ now: new Date(2027, 0, 2, 14, 0, 8, 0).getTime(), toFake: ["Date"] });
    const { stores, socket, answers, connectedAt } = gapRig();
    const asked = connectedAt - 120_000;
    answers.push([
      { role: "user", content: "读一下", timestamp: asked },
      {
        role: "assistant",
        content: [{ type: "text", text: "更早的回复" }],
        stopReason: "stop",
        timestamp: asked + 1000,
        durationMs: 1000,
      },
    ]);
    await handshake(socket);
    await waitFor(() => {
      expect(screen.getByTestId("activity-history")).toBeTruthy();
    });
    const started = asked + 1000;
    const ended = asked + 1000 + 1000;
    // The fixture really straddles a minute: otherwise this test proves nothing.
    expect(new Date(started).getMinutes()).not.toBe(new Date(ended).getMinutes());
    const backAt = connectedAt + 20_000;
    answers.push("refuse");
    act(() => {
      stores.activity.markConnected(backAt);
    });
    await waitFor(() => {
      expect(screen.getByTestId("activity-gap")).toBeTruthy();
    });
    expect(screen.getByTestId("activity-gap").textContent).toContain(
      `Records from ${twoDigit(new Date(ended).getHours())}:${twoDigit(new Date(ended).getMinutes())} to ${twoDigit(new Date(backAt).getHours())}:${twoDigit(new Date(backAt).getMinutes())} were not read`,
    );
  });

  it("back in view after a while the gap since the buffer's last moment is read; a moment away reads nothing", async () => {
    const { socket, histories, answers, connectedAt } = gapRig();
    const asked = connectedAt - 120_000;
    answers.push([
      { role: "user", content: "读一下", timestamp: asked },
      {
        role: "assistant",
        content: [{ type: "text", text: "更早的回复" }],
        stopReason: "stop",
        timestamp: asked + 1000,
        durationMs: 1000,
      },
    ]);
    await handshake(socket);
    await waitFor(() => {
      expect(screen.getByTestId("activity-history")).toBeTruthy();
    });
    expect(histories).toHaveLength(1);
    // A moment away (the clock has barely moved since the last frame): nothing to read.
    setVisible("hidden");
    setVisible("visible");
    await act(async () => {});
    expect(histories).toHaveLength(1);
    // Away for minutes (the clock moves while the page is hidden): the gap is read on return.
    setVisible("hidden");
    vi.spyOn(Date, "now").mockReturnValue(connectedAt + 5 * 60_000);
    answers.push([]);
    setVisible("visible");
    await waitFor(() => {
      expect(histories).toHaveLength(2);
    });
    vi.restoreAllMocks();
  });

  function setVisible(state: "hidden" | "visible") {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    fireEvent(document, new Event("visibilitychange"));
  }

  function twoDigit(value: number): string {
    return String(value).padStart(2, "0");
  }
});

describe("ActivityPage — the pause (D4)", () => {
  // .goal/SPEC-needs-you-activity.md §3 D4: the timeline's clock pauses when the wall is
  // scrolled up, and the pause survives leaving the page and coming back.
  it("the pause survives leaving the page; scrolling the wall up pauses the clock too, and the bottom resumes it", () => {
    vi.useFakeTimers({ now: T0 + 9000 });
    const stores = seed();
    stores.dispatch(
      ev("agent", {
        runId: "r1",
        stream: "lifecycle",
        sessionKey: "agent:main:main",
        ts: T0,
        data: { phase: "start", startedAt: T0 },
      }),
    );
    renderPage(stores);
    fireEvent.click(screen.getByTestId("activity-view-timeline"));
    fireEvent.click(screen.getByTestId("activity-pause"));
    cleanup();
    // Back on the page: the pause is still on.
    renderPage(stores);
    fireEvent.click(screen.getByTestId("activity-view-timeline"));
    expect(screen.getByTestId("activity-pause").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("activity-pause"));
    expect(screen.getByTestId("activity-pause").getAttribute("aria-pressed")).toBe("false");
    // Scrolling the wall up from the bottom pauses the clock; the bottom resumes it.
    fireEvent.click(screen.getByTestId("activity-view-wall"));
    const wall = screen.getByTestId("activity-wall");
    Object.defineProperty(wall, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(wall, "clientHeight", { value: 200, configurable: true });
    wall.scrollTop = 0;
    fireEvent.scroll(wall);
    fireEvent.click(screen.getByTestId("activity-view-timeline"));
    const frozen = screen.getByTestId("activity-timeline").getAttribute("data-now");
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(screen.getByTestId("activity-timeline").getAttribute("data-now")).toBe(frozen);
    fireEvent.click(screen.getByTestId("activity-view-wall"));
    // The wall is a new element since the view came back: measured again.
    const back = screen.getByTestId("activity-wall");
    Object.defineProperty(back, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(back, "clientHeight", { value: 200, configurable: true });
    back.scrollTop = 790;
    fireEvent.scroll(back);
    fireEvent.click(screen.getByTestId("activity-view-timeline"));
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(
      Number(screen.getByTestId("activity-timeline").getAttribute("data-now")),
    ).toBeGreaterThan(Number(frozen));
  });
});

describe("ActivityPage — the page head and the empties (D3)", () => {
  // .goal/SPEC-needs-you-activity.md §3 D3: the page names itself with the date where the topbar
  // shows no tab title, 「从 hh:mm 连接起」 is the footer's small print, one now line of pills
  // lists a kind of cards on a tap, an absence over half an hour is answered with one line, and
  // each empty state has its own words.
  const SEEN = "kaijibot.activity.seenAt";

  it("names itself where the topbar does not — 动态 with today's date; 「从 hh:mm 连接起」 is the footer's small print", () => {
    // The page's own title is the phone's and the narrow layout's (from 960 px the topbar's
    // tab title stands in): the tab is laid out as the phone lays it.
    const media = installFakeLayoutMedia("phone");
    try {
      window.history.replaceState(null, "", "/activity");
      renderPage(seed());
      const heading = screen.getByRole("heading", { level: 1 });
      expect(heading.textContent).toBe("Activity");
      const today = new Intl.DateTimeFormat("en", { month: "long", day: "numeric" }).format(
        new Date(),
      );
      expect(screen.getByTestId("activity-date").textContent).toBe(today);
      const footer = screen.getByTestId("activity-footer");
      expect(footer.contains(screen.getByTestId("activity-since"))).toBe(true);
      expect(footer.textContent).toContain("Connected since");
    } finally {
      media.restore();
    }
  });

  it("the now line: one row of pills counting the cards; a tap lists that kind alone, and a running run is a card only there", () => {
    window.history.replaceState(null, "", "/activity");
    const stores = seed();
    seedBoard(stores);
    stores.dispatch(
      ev("agent", {
        runId: "r3",
        stream: "lifecycle",
        sessionKey: MAIN,
        ts: T0 + 8000,
        data: { phase: "start", startedAt: T0 + 8000 },
      }),
    );
    stores.dispatch(
      ev("agent", {
        runId: "r3",
        stream: "tool",
        sessionKey: MAIN,
        ts: T0 + 8100,
        data: { phase: "start", name: "exec", toolCallId: "c3", args: { command: "sleep 9" } },
      }),
    );
    stores.dispatch(
      ev("agent", {
        runId: "q1",
        stream: "lifecycle",
        sessionKey: WRITER,
        ts: T0 + 9000,
        data: { phase: "start", startedAt: T0 + 9000 },
      }),
    );
    stores.dispatch(
      ev("agent", {
        runId: "q1",
        stream: "tool",
        sessionKey: WRITER,
        ts: T0 + 9100,
        data: {
          phase: "start",
          name: "ask_user",
          toolCallId: "c9",
          args: { question: "周报发到哪？" },
        },
      }),
    );
    renderPage(stores);
    const now = screen.getByTestId("activity-now");
    expect(within(now).getByTestId("activity-pill-running").textContent).toBe("Doing 1");
    expect(within(now).getByTestId("activity-pill-waiting").textContent).toBe("Waiting for you 1");
    expect(within(now).getByTestId("activity-pill-failed").textContent).toBe("Failed 1");
    expect(within(now).getByTestId("activity-pill-done").textContent).toBe("Done 1");
    // The default stream is the cards, newest first; the running one is the now line's alone.
    expect(
      screen.getAllByTestId("diary-card").map((card) => card.getAttribute("data-stamp")),
    ).toEqual(["waiting", "failed", "done"]);
    fireEvent.click(within(now).getByTestId("activity-pill-running"));
    expect(address()).toBe("/activity?stamp=running");
    const running = screen.getAllByTestId("diary-card");
    expect(running).toHaveLength(1);
    expect(running[0]!.getAttribute("data-stamp")).toBe("running");
    expect(running[0]!.textContent).toContain("Run · sleep 9");
    // A second tap on the pill lets go of it.
    fireEvent.click(
      within(screen.getByTestId("activity-now")).getByTestId("activity-pill-running"),
    );
    expect(address()).toBe("/activity");
    expect(screen.getAllByTestId("diary-card")).toHaveLength(3);
  });

  it("away for more than half an hour: one line says what was done since, with its coverage; a short absence or a first visit says nothing", () => {
    window.history.replaceState(null, "", "/activity");
    localStorage.setItem(SEEN, String(Date.now() - 9 * 3_600_000));
    const stores = seed();
    seedBoard(stores);
    renderPage(stores);
    const away = screen.getByTestId("activity-away");
    expect(away.textContent).toContain("Away 9h: 1 done, 1 failed.");
    expect(away.textContent).toContain("scheduled tasks and heartbeats are not counted");
    cleanup();
    localStorage.setItem(SEEN, String(Date.now() - 10 * 60_000));
    renderPage(seed());
    expect(screen.queryByTestId("activity-away")).toBeNull();
    cleanup();
    localStorage.removeItem(SEEN);
    renderPage(seed());
    expect(screen.queryByTestId("activity-away")).toBeNull();
  });

  it("a quiet day says so once the records were read; the gateway away says so in the footer and claims nothing", async () => {
    window.history.replaceState(null, "", "/activity");
    const stores = seed();
    stores.activity.markConnected(Date.now() - 1000);
    stores.activity.backfill([]);
    renderPage(stores);
    // Not connected yet: the footer says so, and the stream says nothing.
    expect(screen.getByTestId("activity-footer").textContent).toContain("Disconnected");
    expect(screen.queryByTestId("activity-diary-empty")).toBeNull();
    await handshake(sockets!.last());
    expect(screen.getByTestId("activity-footer").textContent).not.toContain("Disconnected");
    await waitFor(() => {
      expect(screen.getByTestId("activity-diary-empty").textContent).toBe("It did nothing today.");
    });
    expect(screen.queryByTestId("activity-read-failed")).toBeNull();
  });
});
