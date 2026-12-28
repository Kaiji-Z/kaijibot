// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineEntry } from "../../../domain/timeline.ts";
import { i18n } from "../../../i18n/index.ts";
import { replyActions } from "./reply-actions.ts";
import { Timeline } from "./Timeline.tsx";

// 重新生成 (chat-parity C1, 2026-12-28): the LAST reply offers to ask again. A click re-sends
// the words of the turn it answered — the same road a failed turn's 重试 takes (onRetry) — and
// the reply that was stays on the page. An earlier reply offers nothing: asking again from the
// middle of a conversation is a branch, which rewrites what is stored (out of scope).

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
  sessionKey: "agent:main:main",
  hasMore: false,
  loading: false,
  emptyText: "",
  topicDivided: false,
  onLoadEarlier: () => {},
};

const regenerateButton = (bubble: Element) =>
  bubble.querySelector("[data-testid='regenerate-button']");

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => cleanup());

describe("the last reply offers to ask again", () => {
  it("only the last reply carries it; a click re-sends that turn's user words once", () => {
    const onRetry = vi.fn();
    render(
      <Timeline
        {...base}
        entries={[
          entry("user", "周末去哪儿？", { at: 1 }),
          entry("assistant", "公园。", { at: 2 }),
          entry("user", "那吃饭呢？", { at: 3 }),
          entry("assistant", "楼下有家面馆。", { at: 4 }),
        ]}
        regenerate={{ text: "那吃饭呢？" }}
        onRetry={onRetry}
      />,
    );
    const replies = screen.getAllByTestId("assistant-bubble");
    expect(replies).toHaveLength(2);
    const button = regenerateButton(replies[1] as Element);
    expect(button).not.toBeNull();
    expect(button?.getAttribute("aria-label")).toBe("Regenerate");
    expect(regenerateButton(replies[0] as Element)).toBeNull();
    fireEvent.click(button as Element);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith("那吃饭呢？");
  });

  it("with nothing to ask again for — a run on, or no reply yet — no reply carries it", () => {
    render(
      <Timeline
        {...base}
        entries={[
          entry("user", "周末去哪儿？", { at: 1 }),
          entry("assistant", "公园。", { at: 2 }),
        ]}
        regenerate={null}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("regenerate-button")).toBeNull();
  });

  it("not while a reply is on its way: the words being written are not a reply to ask after", () => {
    render(
      <Timeline
        {...base}
        entries={[
          entry("user", "周末去哪儿？", { at: 1 }),
          entry("assistant", "公园。", { at: 2 }),
        ]}
        regenerate={{ text: "周末去哪儿？" }}
        onRetry={vi.fn()}
        pending
      />,
    );
    expect(screen.queryByTestId("regenerate-button")).toBeNull();
  });

  it("the switch off: no reply offers it", () => {
    const before = replyActions.regenerate;
    replyActions.regenerate = false;
    try {
      render(
        <Timeline
          {...base}
          entries={[
            entry("user", "周末去哪儿？", { at: 1 }),
            entry("assistant", "公园。", { at: 2 }),
          ]}
          regenerate={{ text: "周末去哪儿？" }}
          onRetry={vi.fn()}
        />,
      );
      expect(screen.queryByTestId("regenerate-button")).toBeNull();
      expect(screen.getByTestId("copy-button")).toBeDefined();
    } finally {
      replyActions.regenerate = before;
    }
  });
});
