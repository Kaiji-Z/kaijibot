// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineEntry } from "../../../domain/timeline.ts";
import { i18n } from "../../../i18n/index.ts";
import { replyActions } from "./reply-actions.ts";
import { Timeline } from "./Timeline.tsx";

// 编辑 (chat-parity C2, 2026-12-28): the LAST message the user sent offers to go back into the
// box. A click hands its words to the page, which fills the composer; what the user sends then is
// a new turn, and the old words stay in the conversation — a rewind would rewrite what is stored
// (a stop condition of the goal). The key sits on the last user bubble only: the words handed
// over must be the words on that bubble.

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

const editButton = (bubble: Element) => bubble.querySelector("[data-testid='edit-button']");

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => cleanup());

describe("the last message the user sent offers 编辑", () => {
  const turns = [
    entry("user", "周末去哪儿？", { at: 1 }),
    entry("assistant", "公园。", { at: 2 }),
    entry("user", "那吃饭呢？", { at: 3 }),
    entry("assistant", "楼下有家面馆。", { at: 4 }),
  ];

  it("only the last user bubble carries it; a click hands its words over once", () => {
    const onEdit = vi.fn();
    render(<Timeline {...base} entries={turns} edit={{ text: "那吃饭呢？" }} onEdit={onEdit} />);
    const users = screen.getAllByTestId("user-bubble");
    expect(users).toHaveLength(2);
    const button = editButton(users[1] as Element);
    expect(button).not.toBeNull();
    expect(button?.getAttribute("aria-label")).toBe("Edit");
    expect(editButton(users[0] as Element)).toBeNull();
    fireEvent.click(button as Element);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith("那吃饭呢？");
  });

  it("a turn still unanswered offers it too — that is the turn most worth correcting", () => {
    const onEdit = vi.fn();
    render(
      <Timeline
        {...base}
        entries={[entry("user", "周末去哪儿？", { at: 1 })]}
        edit={{ text: "周末去哪儿？" }}
        onEdit={onEdit}
      />,
    );
    fireEvent.click(screen.getByTestId("edit-button"));
    expect(onEdit).toHaveBeenCalledWith("周末去哪儿？");
  });

  it("not while a reply is on its way, nor with nothing to fill", () => {
    const { rerender } = render(
      <Timeline {...base} entries={turns} edit={{ text: "那吃饭呢？" }} onEdit={vi.fn()} pending />,
    );
    expect(screen.queryByTestId("edit-button")).toBeNull();
    rerender(<Timeline {...base} entries={turns} edit={null} onEdit={vi.fn()} />);
    expect(screen.queryByTestId("edit-button")).toBeNull();
  });

  it("only where those words are: a bubble that says something else carries nothing", () => {
    render(<Timeline {...base} entries={turns} edit={{ text: "上周说的那句" }} onEdit={vi.fn()} />);
    expect(screen.queryByTestId("edit-button")).toBeNull();
  });

  it("the switch off: no bubble offers it", () => {
    const before = replyActions.edit;
    replyActions.edit = false;
    try {
      render(<Timeline {...base} entries={turns} edit={{ text: "那吃饭呢？" }} onEdit={vi.fn()} />);
      expect(screen.queryByTestId("edit-button")).toBeNull();
    } finally {
      replyActions.edit = before;
    }
  });
});
