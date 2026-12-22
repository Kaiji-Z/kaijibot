// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import { ReceiverHandoffCard } from "./handoff-cards.tsx";
import { Timeline } from "./timeline/Timeline.tsx";

// Handoffs were retired from the UI on 2026-12-22 (bots work together through rooms only), so
// the one thing left to check is the read-only card for a 【转交】/[Handoff] brief that already
// sits in a transcript — whatever its role — and that a plain reply stays a bubble with no
// per-message menu.

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const timelineBase = {
  hasMore: false,
  loading: false,
  emptyText: "",
  topicDivided: false,
  onLoadEarlier: () => {},
};

const message = (
  role: "user" | "assistant",
  text: string,
): {
  kind: "message";
  role: "user" | "assistant";
  text: string;
  at: number;
  messageId: string | null;
  failed: boolean;
} => ({ kind: "message", role, text, at: 1, messageId: null, failed: false });

describe("the legacy handoff receiver card", () => {
  it("a 【转交】 or [Handoff] message renders as the receiver card, whatever its role", () => {
    installFakeStorage("localStorage");
    const zh = "【转交】来自 bot「总管」的对话\n原话：先做这个\n\n真正的任务内容";
    const en = '[Handoff] Conversation handed over by bot "writer"\nQuoted: do this\n\nthe task';
    render(
      <Timeline
        entries={[
          // The brief landed in B's session as the user turn — that is the live case.
          message("user", zh),
          message("assistant", en),
          message("assistant", "普通回复"),
        ]}
        sessionKey="agent:main:main"
        {...timelineBase}
      />,
    );
    expect(screen.getAllByTestId("handoff-card-receiver")).toHaveLength(2);
    // Both markers recognized; the plain assistant reply stays a bubble.
    expect(screen.getAllByTestId("assistant-bubble")).toHaveLength(1);
    expect(screen.getByTestId("assistant-bubble").textContent).toContain("普通回复");
  });

  it("a reply carries no handoff menu any more", () => {
    installFakeStorage("localStorage");
    render(
      <Timeline
        entries={[message("assistant", "这份结论已经整理好了。")]}
        sessionKey="agent:main:main"
        {...timelineBase}
      />,
    );
    expect(screen.queryByTestId("bubble-handoff-toggle")).toBeNull();
    expect(screen.queryByTestId("bubble-handoff-menu")).toBeNull();
  });

  it("the receiver card names the handing bot and shows the body after the quote", async () => {
    installFakeStorage("localStorage");
    await i18n.setLocale("zh-CN");
    const brief = ["【转交】来自 bot「总管」的对话", "原话：先做这个", "", "真正的任务内容"].join(
      "\n",
    );
    render(<ReceiverHandoffCard text={brief} />);
    const card = screen.getByTestId("handoff-card-receiver");
    expect(card.textContent).toContain("来自 总管 的转交");
    expect(card.textContent).toContain("真正的任务内容");
  });
});
