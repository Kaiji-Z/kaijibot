// @vitest-environment-options {"url": "http://127.0.0.1:5174/activity"}
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import type { GatewayFrame } from "../../gateway/frames.ts";
import { i18n } from "../../i18n/index.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../state/stores.ts";
import {
  installFakeLayoutMedia,
  type InstalledFakeLayoutMedia,
} from "../../test-fixtures/fake-match-media.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { ActivityInspector } from "./ActivityInspector.tsx";
import { ActivityNav } from "./ActivityNav.tsx";
import { ActivityPage } from "./ActivityPage.tsx";

// R38 (spec §14.3): the 动态 tab's three columns. The view, the filters and what the details
// column is about all live in the address: the selector column writes it, the page follows it,
// a row picked on the page writes it too. Frames go through the real stores dispatcher.

// Runs are drawn against a 1-hour window ending at `now`, so fixture times sit ~1 min ago.
const T0 = Date.now() - 60_000;

const ev = (event: string, payload: Record<string, unknown>): GatewayFrame =>
  ({
    type: "event",
    event,
    payload,
  }) as GatewayFrame;

let stores: AppStores;
let layoutMedia: InstalledFakeLayoutMedia;
let sockets: InstalledFakeWebSocket | null = null;

const address = () => decodeURIComponent(window.location.pathname + window.location.search);

const main = (runId: string, stream: string, ts: number, data: Record<string, unknown>) =>
  ev("agent", { runId, stream, sessionKey: "agent:main:main", ts, data });

const writer = (runId: string, stream: string, ts: number, data: Record<string, unknown>) =>
  ev("agent", { runId, stream, sessionKey: "agent:writer:main", ts, data });

/** main reads a file and replies (run r1, done); writer writes one and its run fails (r2).
 *  Four wall rows: two tool calls, one reply, one error. */
function replay() {
  stores.dispatch(main("r1", "lifecycle", T0, { phase: "start", startedAt: T0 }));
  stores.dispatch(
    main("r1", "tool", T0 + 100, {
      phase: "start",
      name: "read",
      toolCallId: "c1",
      args: { path: "README.md" },
    }),
  );
  stores.dispatch(main("r1", "tool", T0 + 2100, { phase: "result", toolCallId: "c1" }));
  stores.dispatch(main("r1", "lifecycle", T0 + 4000, { phase: "end", endedAt: T0 + 4000 }));
  stores.dispatch(
    ev("chat", {
      runId: "r1",
      sessionKey: "agent:main:main",
      state: "final",
      ts: T0 + 4100,
      message: { role: "assistant", content: [{ type: "text", text: "读完了" }] },
    }),
  );
  stores.dispatch(writer("r2", "lifecycle", T0 + 5000, { phase: "start", startedAt: T0 + 5000 }));
  stores.dispatch(
    writer("r2", "tool", T0 + 5100, {
      phase: "start",
      name: "write",
      toolCallId: "c2",
      args: { path: "notes.md" },
    }),
  );
  stores.dispatch(writer("r2", "tool", T0 + 5300, { phase: "result", toolCallId: "c2" }));
  stores.dispatch(writer("r2", "lifecycle", T0 + 7000, { phase: "error", errorMessage: "boom" }));
}

/** The tab as the shell lays it out on the wide layout: selector, page, details. */
function renderTab(url = "/activity") {
  window.history.replaceState(null, "", url);
  return render(
    <StoresProvider value={stores}>
      <ActivityNav />
      <ActivityPage />
      <ActivityInspector />
    </StoresProvider>,
  );
}

const rowIds = () =>
  screen.getAllByTestId("activity-row").map((row) => row.getAttribute("data-row-id"));

beforeEach(async () => {
  layoutMedia = installFakeLayoutMedia("wide");
  // The page asks the connection for its state; its socket stays unopened in these tests.
  sockets = installFakeWebSocket();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  stores = createAppStores();
  stores.bots.getState().agentList({
    bots: [
      { id: "main", name: "main" },
      { id: "writer", name: "writer" },
    ],
    defaultId: "main",
  });
});

afterEach(() => {
  cleanup();
  layoutMedia.restore();
  if (sockets) {
    getGatewayConnection().stop();
    sockets.restore();
    sockets = null;
  }
  window.history.replaceState(null, "", "/activity");
});

describe("ActivityNav — the selector writes the address, the page follows", () => {
  // D1 (.goal/SPEC-needs-you-activity.md §3): since 2026-12-30 (operator) the plain address is
  // the diary on every screen size; the board is a view. That supersedes 2026-12-22's default.
  it("the plain address is the diary (D1); the board's own address says how full each column is", () => {
    replay();
    stores.bots.getState().sessionSnapshot([
      { key: "agent:main:main", kind: "direct", updatedAt: T0 + 4100, sessionId: "s1" },
      { key: "agent:writer:main", kind: "direct", updatedAt: T0 + 7000, sessionId: "s2" },
    ]);
    renderTab();
    expect(address()).toBe("/activity");
    expect(screen.getByTestId("activity-diary")).toBeTruthy();
    expect(screen.queryByTestId("activity-board")).toBeNull();
    expect(screen.getByTestId("activity-view-diary").getAttribute("aria-pressed")).toBe("true");
    // The kinds narrow the wall alone: they are not offered on the diary either.
    expect(screen.queryByTestId("activity-filter-cat-tool")).toBeNull();

    fireEvent.click(screen.getByTestId("activity-view-board"));
    expect(address()).toBe("/activity?view=board");
    expect(screen.getByTestId("activity-board")).toBeTruthy();
    expect(screen.queryByTestId("activity-diary")).toBeNull();
    expect(screen.queryByTestId("activity-wall")).toBeNull();
    expect(screen.getByTestId("activity-view-board").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("activity-filter-cat-tool")).toBeNull();
    // main's run finished, writer's failed.
    const inspector = screen.getByTestId("inspector-activity");
    expect(inspector.getAttribute("data-kind")).toBe("board");
    expect(screen.getByTestId("inspector-activity-count-done").textContent).toBe("1");
    expect(screen.getByTestId("inspector-activity-count-error").textContent).toBe("1");
    expect(screen.getByTestId("inspector-activity-count-running").textContent).toBe("0");
    expect(inspector.textContent).toContain("A card opens its conversation.");

    fireEvent.click(screen.getByTestId("activity-view-wall"));
    expect(address()).toBe("/activity?view=wall");
    expect(screen.getByTestId("activity-wall")).toBeTruthy();
    expect(screen.getByTestId("activity-filter-cat-tool").textContent).toContain("2");
  });

  it("each kind shows how many events it has; a pick narrows the wall and the address says so", () => {
    replay();
    renderTab("/activity?view=wall");
    expect(address()).toBe("/activity?view=wall");
    expect(screen.getByTestId("activity-filter-cat-tool").textContent).toContain("2");
    expect(screen.getByTestId("activity-filter-cat-message").textContent).toContain("1");
    expect(screen.getByTestId("activity-filter-cat-error").textContent).toContain("1");
    expect(screen.getByTestId("activity-filter-cat-approval").textContent).toContain("0");

    fireEvent.click(screen.getByTestId("activity-filter-cat-tool"));
    expect(address()).toBe("/activity?view=wall&cat=tool");
    expect(rowIds()).toHaveLength(2);
    expect(screen.getByTestId("activity-filter-cat-tool").getAttribute("aria-pressed")).toBe(
      "true",
    );

    fireEvent.change(screen.getByTestId("activity-filter-bot"), { target: { value: "writer" } });
    expect(address()).toBe("/activity?view=wall&cat=tool&bot=writer");
    expect(rowIds()).toHaveLength(1);
    expect(screen.getAllByTestId("activity-row")[0]!.textContent).toContain("notes.md");
    // The counts follow the bot: main's rows are out.
    expect(screen.getByTestId("activity-filter-cat-tool").textContent).toContain("1");
    expect(screen.getByTestId("activity-filter-cat-message").textContent).toContain("0");

    fireEvent.click(screen.getByTestId("activity-view-timeline"));
    expect(address()).toBe("/activity?view=timeline&cat=tool&bot=writer");
    expect(screen.getByTestId("activity-timeline")).toBeTruthy();
    expect(screen.getByTestId("activity-view-timeline").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("activity-view-wall"));
    expect(address()).toBe("/activity?view=wall&cat=tool&bot=writer");
    expect(screen.getByTestId("activity-wall")).toBeTruthy();
  });

  it("a link naming a bot the list no longer has filters nothing", () => {
    replay();
    renderTab("/activity?view=wall&bot=ghost&cat=tool");
    expect((screen.getByTestId("activity-filter-bot") as HTMLSelectElement).value).toBe("*");
    expect(rowIds()).toHaveLength(2);
    // The next change writes the bot away, not the stale name back.
    fireEvent.click(screen.getByTestId("activity-filter-cat-message"));
    expect(address()).toBe("/activity?view=wall&cat=message");
  });

  it("a link from before the board that names a row lands on the wall", () => {
    replay();
    renderTab("/activity?row=w1-0");
    expect(address()).toBe("/activity?row=w1-0");
    expect(screen.getByTestId("activity-wall")).toBeTruthy();
  });
});

describe("ActivityPage with a details column — a picked row", () => {
  it("a row's pick is the address's, and the details column shows what was called and how it went", () => {
    replay();
    renderTab("/activity?view=wall");
    // Nothing picked yet: how many of each kind the buffer holds.
    expect(screen.getByTestId("inspector-activity").getAttribute("data-kind")).toBe("summary");
    expect(screen.getByTestId("inspector-activity-count-tool").textContent).toBe("2");
    expect(screen.getByTestId("inspector-activity-count-approval").textContent).toBe("0");

    const read = screen.getAllByTestId("activity-row")[0]!;
    const readId = read.getAttribute("data-row-id");
    fireEvent.click(read);
    expect(address()).toBe(`/activity?view=wall&row=${readId}`);
    expect(read.getAttribute("aria-pressed")).toBe("true");
    const inspector = screen.getByTestId("inspector-activity");
    expect(inspector.getAttribute("data-kind")).toBe("row");
    expect(inspector.textContent).toContain("Read · README.md");
    expect(inspector.textContent).toContain("main");
    expect(inspector.textContent).toContain("Tool calls");
    expect(inspector.textContent).toContain("Done");
    expect(inspector.textContent).toContain("2s");
    expect(inspector.textContent).toContain("r1");
    expect(inspector.textContent).toContain("agent:main:main");
    expect(screen.getByTestId("inspector-activity-args").textContent).toBe(
      '{\n  "path": "README.md"\n}',
    );

    // The way into the conversation this event belongs to.
    fireEvent.click(screen.getByTestId("inspector-activity-open"));
    expect(address()).toBe("/bot?id=main&session=agent:main:main");
  });

  it("a reply's row carries its whole text; a second click on the picked row puts it back", () => {
    replay();
    renderTab("/activity?view=wall&cat=message");
    const reply = screen.getByTestId("activity-row");
    const replyId = reply.getAttribute("data-row-id");
    fireEvent.click(reply);
    // The filter stays in the address; the pick is added to it.
    expect(address()).toBe(`/activity?view=wall&cat=message&row=${replyId}`);
    expect(screen.getByTestId("inspector-activity-text").textContent).toBe("读完了");
    expect(screen.queryByTestId("inspector-activity-args")).toBeNull();
    fireEvent.click(screen.getByTestId("activity-row"));
    expect(address()).toBe("/activity?view=wall&cat=message");
    expect(screen.getByTestId("inspector-activity").getAttribute("data-kind")).toBe("summary");
  });

  it("a filter change lets go of the picked row", () => {
    replay();
    renderTab("/activity?view=wall");
    const read = screen.getAllByTestId("activity-row")[0]!;
    fireEvent.click(read);
    expect(address()).toBe(`/activity?view=wall&row=${read.getAttribute("data-row-id")}`);
    fireEvent.click(screen.getByTestId("activity-filter-cat-message"));
    expect(address()).toBe("/activity?view=wall&cat=message");
    expect(screen.getByTestId("inspector-activity").getAttribute("data-kind")).toBe("summary");
  });

  it("a link to a row that has left the buffer says so", () => {
    replay();
    renderTab("/activity?row=w1-0");
    expect(screen.getByTestId("inspector-activity").getAttribute("data-kind")).toBe("gone");
    expect(screen.getByTestId("inspector-activity").textContent).toContain(
      "That row has scrolled out of the buffer.",
    );
    // The wall is still the wall.
    expect(rowIds()).toHaveLength(4);
  });
});

describe("ActivityInspector — on the timeline", () => {
  it("the runs of the buffer are listed, newest first; one opens with its steps and a way back", () => {
    replay();
    renderTab("/activity?view=timeline");
    expect(screen.getByTestId("inspector-activity").getAttribute("data-kind")).toBe("run-list");
    const listed = screen
      .getAllByTestId(/^inspector-activity-run-/)
      .map((row) => row.getAttribute("data-testid"));
    expect(listed).toEqual(["inspector-activity-run-r2", "inspector-activity-run-r1"]);

    fireEvent.click(screen.getByTestId("inspector-activity-run-r1"));
    expect(address()).toBe("/activity?view=timeline&run=r1");
    const inspector = screen.getByTestId("inspector-activity");
    expect(inspector.getAttribute("data-kind")).toBe("run");
    expect(inspector.textContent).toContain("main · Done");
    expect(inspector.textContent).toContain("r1");
    const steps = screen.getByTestId("inspector-activity-steps");
    // The run's two events in order: the read, then the reply.
    expect(steps.children).toHaveLength(2);
    expect(steps.textContent).toContain("Read · README.md");
    expect(steps.textContent).toContain("Replied · 读完了");
    expect(steps.textContent).toContain("2s · Done");
    fireEvent.click(screen.getByTestId("inspector-activity-open"));
    expect(address()).toBe("/bot?id=main&session=agent:main:main");

    // The back button leads to the list: the pick is let go, the address says so.
    cleanup();
    renderTab("/activity?view=timeline&run=r1");
    fireEvent.click(screen.getByTestId("inspector-activity-back"));
    expect(address()).toBe("/activity?view=timeline");
    expect(screen.getByTestId("inspector-activity").getAttribute("data-kind")).toBe("run-list");
  });

  it("a failed run lists its steps up to the error; the bot filter narrows the list of runs", () => {
    replay();
    renderTab("/activity?view=timeline&run=r2");
    const inspector = screen.getByTestId("inspector-activity");
    expect(inspector.getAttribute("data-kind")).toBe("run");
    expect(inspector.textContent).toContain("writer · Failed");
    expect(screen.getByTestId("inspector-activity-steps").textContent).toContain(
      "Write · notes.md",
    );
    expect(screen.getByTestId("inspector-activity-steps").textContent).toContain("boom");

    cleanup();
    renderTab("/activity?view=timeline&bot=writer");
    expect(screen.getAllByTestId(/^inspector-activity-run-/)).toHaveLength(1);
    expect(screen.getByTestId("inspector-activity-run-r2")).toBeTruthy();
  });

  it("a run that left only lifecycle frames says it has no steps", () => {
    replay();
    stores.dispatch(main("r0", "lifecycle", T0 - 5000, { phase: "start", startedAt: T0 - 5000 }));
    stores.dispatch(main("r0", "lifecycle", T0 - 4000, { phase: "end", endedAt: T0 - 4000 }));
    renderTab("/activity?view=timeline&run=r0");
    const inspector = screen.getByTestId("inspector-activity");
    expect(inspector.getAttribute("data-kind")).toBe("run");
    expect(inspector.textContent).toContain("main · Done");
    expect(screen.queryByTestId("inspector-activity-steps")).toBeNull();
    expect(inspector.textContent).toContain("This run left no events in the buffer.");
  });
});

describe("ActivityPage with a details column — the diary (D2)", () => {
  // .goal/SPEC-needs-you-activity.md §3 D2: a tap on a card opens its details — the result, why,
  // the steps folded until asked for, the parameters last. The details live in the inspector,
  // so the tab is rendered whole here (selector, page, details).
  const MAIN = "agent:main:main";

  it("a tap opens the details: result, why, the steps folded, the parameters last", () => {
    window.history.replaceState(null, "", "/activity");
    stores.bots
      .getState()
      .sessionSnapshot([{ key: MAIN, kind: "direct", sessionId: "s1", updatedAt: T0 }]);
    stores.activity.backfill([
      {
        receivedAt: T0 - 1000,
        frame: {
          type: "event",
          event: "sessions.changed",
          payload: {
            sessionKey: MAIN,
            phase: "start",
            runId: "h1",
            ts: T0 - 1000,
            userText: "看一下 README",
          },
        },
      },
      {
        receivedAt: T0,
        frame: {
          type: "event",
          event: "agent",
          payload: {
            runId: "h1",
            stream: "tool",
            sessionKey: MAIN,
            ts: T0,
            data: { phase: "start", name: "read", toolCallId: "c1", args: { path: "README.md" } },
          },
        },
      },
      {
        receivedAt: T0 + 800,
        frame: {
          type: "event",
          event: "agent",
          payload: {
            runId: "h1",
            stream: "tool",
            sessionKey: MAIN,
            ts: T0 + 800,
            data: { phase: "result", name: "read", toolCallId: "c1", isError: false },
          },
        },
      },
      {
        receivedAt: T0 + 900,
        frame: {
          type: "event",
          event: "chat",
          payload: {
            runId: "h1",
            sessionKey: MAIN,
            state: "final",
            ts: T0 + 900,
            message: {
              role: "assistant",
              content: [{ type: "text", text: "README 讲安装\n还有一节讲配置" }],
            },
          },
        },
      },
    ]);
    renderTab();
    const card = screen.getByTestId("diary-card");
    expect(card.textContent).toContain("看一下 README");
    fireEvent.click(card);
    expect(address()).toBe("/activity?item=h1");
    const inspector = screen.getByTestId("inspector-activity");
    expect(inspector.getAttribute("data-kind")).toBe("diary");
    expect(inspector.textContent).toContain("README 讲安装");
    expect(inspector.textContent).toContain("看一下 README");
    // The steps are folded until asked for.
    expect(screen.queryByTestId("inspector-diary-steps")).toBeNull();
    fireEvent.click(screen.getByTestId("inspector-diary-toggle"));
    const steps = screen.getByTestId("inspector-diary-steps");
    expect(within(steps).getAllByTestId("inspector-diary-step")).toHaveLength(2);
    // The parameters come last: the run, the session, when.
    expect(inspector.textContent).toContain("README.md");
    expect(inspector.textContent).toContain("h1");
    expect(inspector.textContent).toContain(MAIN);
  });
});

describe("ActivityPage without a selector column (the phone)", () => {
  it("the page's header keeps the view switch and the filters, writing the same address", () => {
    layoutMedia.set("phone");
    replay();
    window.history.replaceState(null, "", "/activity?view=wall");
    render(
      <StoresProvider value={stores}>
        <ActivityPage />
      </StoresProvider>,
    );
    // No selector column beside it; since S4 (§14.2) the details live in the drawer and a row
    // is a pick for it — a button, not a dead div.
    expect(screen.queryByTestId("activity-nav")).toBeNull();
    expect(screen.getAllByTestId("activity-row")[0]!.tagName).toBe("BUTTON");
    expect(screen.getAllByTestId("activity-filter-cat-tool")).toHaveLength(1);

    fireEvent.click(screen.getByTestId("activity-filter-cat-tool"));
    expect(address()).toBe("/activity?view=wall&cat=tool");
    expect(rowIds()).toHaveLength(2);
    fireEvent.change(screen.getByTestId("activity-filter-bot"), { target: { value: "main" } });
    expect(address()).toBe("/activity?view=wall&cat=tool&bot=main");
    expect(rowIds()).toHaveLength(1);
    fireEvent.click(screen.getByTestId("activity-view-timeline"));
    expect(address()).toBe("/activity?view=timeline&cat=tool&bot=main");
    expect(screen.getByTestId("activity-timeline")).toBeTruthy();
    // The board keeps the bot filter on the phone too; the kinds are the wall's alone. Since D1
    // (2026-12-30) the board is a view, so its address names it; the diary's would not.
    fireEvent.click(screen.getByTestId("activity-view-board"));
    expect(address()).toBe("/activity?view=board&cat=tool&bot=main");
    expect(screen.getByTestId("activity-board")).toBeTruthy();
    expect(screen.getByTestId("activity-filter-bot")).toBeTruthy();
    expect(screen.queryByTestId("activity-filter-cat-tool")).toBeNull();
  });
});
