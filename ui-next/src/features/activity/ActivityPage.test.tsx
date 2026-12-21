// @vitest-environment-options {"url": "http://127.0.0.1:5174/activity"}
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasSelectorColumn } from "../../app/breakpoints.ts";
import { appRouter } from "../../app/router.ts";
import { useLayout } from "../../app/useLayout.ts";
import type { GatewayFrame } from "../../gateway/frames.ts";
import { i18n } from "../../i18n/index.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores } from "../../state/stores.ts";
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

// Runs are drawn against a 1-hour window ending at `now`, so fixture times sit ~1 min ago.
const T0 = Date.now() - 60_000;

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

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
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
