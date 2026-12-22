// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineEntry } from "../../../domain/timeline.ts";
import { i18n } from "../../../i18n/index.ts";
import { clearScrollMarks, recallScroll } from "./scroll-memory.ts";
import { Timeline } from "./Timeline.tsx";

// Spec §14.4: a conversation on its way is not an empty one, a refused pull says so, and a
// conversation opened again is where it was left — unless the reader was at its latest.

const MAIN = "agent:main:main";
const WRITER = "agent:writer:main";

const entry = (role: "user" | "assistant", text: string): TimelineEntry => ({
  kind: "message",
  role,
  text,
  at: 1,
  messageId: null,
  failed: false,
});

const talk = [entry("user", "first words"), entry("assistant", "first reply")];

function page(sessionKey: string, over: Record<string, unknown> = {}) {
  return (
    <Timeline
      entries={talk}
      sessionKey={sessionKey}
      hasMore={false}
      loading={false}
      emptyText="Say the first word."
      topicDivided={false}
      onLoadEarlier={() => {}}
      {...over}
    />
  );
}

function viewport(): HTMLElement {
  return screen.getByTestId("timeline-viewport");
}

/** jsdom lays nothing out: the viewport is told how tall its content and itself are. */
function laidOut(scrollHeight: number, clientHeight: number): void {
  Object.defineProperty(viewport(), "scrollHeight", {
    value: scrollHeight,
    configurable: true,
  });
  Object.defineProperty(viewport(), "clientHeight", {
    value: clientHeight,
    configurable: true,
  });
}

/** The reader wheels up to `top` — a wheel, then the scroll it causes. */
function readAt(top: number): void {
  fireEvent.wheel(viewport());
  viewport().scrollTop = top;
  fireEvent.scroll(viewport());
}

beforeEach(async () => {
  clearScrollMarks();
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the timeline while the history is on its way, or did not come", () => {
  it("an empty list is waiting, not an empty conversation", () => {
    render(
      <Timeline
        entries={[]}
        sessionKey={MAIN}
        hasMore={false}
        loading={true}
        emptyText="Say the first word."
        topicDivided={false}
        onLoadEarlier={() => {}}
      />,
    );
    expect(screen.getByTestId("timeline-loading").getAttribute("role")).toBe("status");
    expect(screen.queryByText("Say the first word.")).toBeNull();
  });

  it("rows already on screen are shown while a refresh is on its way", () => {
    render(page(MAIN, { loading: true }));
    expect(screen.getByText("first reply")).toBeTruthy();
    expect(screen.queryByTestId("timeline-loading")).toBeNull();
  });

  it("a refused pull says so and offers to try again", () => {
    const onRetryHistory = vi.fn();
    render(
      <Timeline
        entries={[]}
        sessionKey={MAIN}
        hasMore={false}
        loading={false}
        emptyText="Say the first word."
        topicDivided={false}
        onLoadEarlier={() => {}}
        failed={true}
        onRetryHistory={onRetryHistory}
      />,
    );
    const failed = screen.getByTestId("timeline-failed");
    expect(failed.textContent).toContain("Could not load the conversation.");
    expect(screen.queryByText("Say the first word.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetryHistory).toHaveBeenCalledTimes(1);
  });

  it("with the last visit's rows on screen the refusal is a line above them", () => {
    render(page(MAIN, { failed: true, onRetryHistory: () => {} }));
    const stale = screen.getByTestId("timeline-stale");
    expect(stale.textContent).toContain("the newest did not come");
    expect(screen.getByText("first reply")).toBeTruthy();
    expect(screen.queryByTestId("timeline-failed")).toBeNull();
  });
});

describe("a conversation opened again is where it was left (spec §14.4)", () => {
  it("one left partway up opens at that place, and says so with the way back", () => {
    const view = render(page(MAIN));
    laidOut(1000, 300);
    readAt(100);
    expect(recallScroll(MAIN)).toEqual({ top: 100, atBottom: false });
    view.rerender(page(WRITER));
    expect(screen.queryByRole("button", { name: "Back to the latest" })).toBeNull();
    view.rerender(page(MAIN));
    expect(viewport().scrollTop).toBe(100);
    expect(screen.getByRole("button", { name: "Back to the latest" })).toBeTruthy();
  });

  it("one left at its latest follows to what is newest now", () => {
    const view = render(page(MAIN));
    laidOut(1000, 300);
    readAt(700);
    expect(recallScroll(MAIN)).toEqual({ top: 700, atBottom: true });
    view.rerender(page(WRITER));
    view.rerender(page(MAIN));
    expect(viewport().scrollTop).toBe(1000);
    expect(screen.queryByRole("button", { name: "Back to the latest" })).toBeNull();
  });

  it("nothing is scrolled to until the rows are there", () => {
    const view = render(page(MAIN));
    laidOut(1000, 300);
    readAt(100);
    view.rerender(page(WRITER));
    const leftByTheOther = viewport().scrollTop;
    // Back to the first one with nothing on screen yet: no place to scroll to, so none.
    view.rerender(page(MAIN, { entries: [], loading: true }));
    expect(viewport().scrollTop).toBe(leftByTheOther);
    expect(screen.getByTestId("timeline-loading")).toBeTruthy();
    // The rows land; so does the reader.
    view.rerender(page(MAIN));
    expect(viewport().scrollTop).toBe(100);
  });

  it("a conversation never scrolled keeps no position", () => {
    render(page(MAIN));
    expect(recallScroll(MAIN)).toBeNull();
    expect(recallScroll("agent:nobody:main")).toBeNull();
  });
});
