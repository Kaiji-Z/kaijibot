// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import type { HandoffRecord } from "../../domain/types.ts";
import { i18n } from "../../i18n/index.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores } from "../../state/stores.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { Composer, type HandoffTarget } from "./composer/Composer.tsx";
import { ReceiverHandoffCard, SenderHandoffCard } from "./handoff-cards.tsx";
import { Timeline } from "./timeline/Timeline.tsx";

// §7.4: the @ chip routes the send through bots.handoff (the composer emits onHandoff and
// never chat.send); an empty target list says so; the per-message menu hands a bubble to the
// 总管 or another bot; a 【转交】/[Handoff] message renders as the receiver card.

let sockets: InstalledFakeWebSocket;
/** A fresh instance per test: the composer keeps its draft in the stores (spec §14.4). */
let stores: ReturnType<typeof createAppStores>;

const targets: HandoffTarget[] = [
  { id: "writer", name: "writer" },
  { id: "main", name: "总管" },
];

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  stores = createAppStores();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("zh-CN");
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
});

/** Boots the composer with handoff targets (same handshake as Composer.test). */
async function bootComposer(
  over: {
    handoffTargets?: HandoffTarget[];
    onHandoff?: (toAgentId: string, message: string) => void;
  } = {},
) {
  const view = render(
    <StoresProvider value={stores}>
      <Composer
        sessionKey="agent:main:main"
        botName="main"
        running={false}
        handoffTargets={"handoffTargets" in over ? over.handoffTargets : targets}
        onHandoff={over.onHandoff ?? (() => {})}
        onSend={() => {}}
        onNewTopic={() => {}}
      />
    </StoresProvider>,
  );
  const socket = sockets.last();
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  const connect = await vi.waitFor(() => {
    const frame = socket
      .sentFrames()
      .find((candidate) => (candidate as { method?: string }).method === "connect");
    expect(frame).toBeDefined();
    return frame as { id: string };
  });
  socket.receive({
    type: "res",
    id: connect.id,
    ok: true,
    payload: {
      type: "hello-ok",
      protocol: 3,
      server: { version: "t" },
      features: { methods: [], events: [] },
    },
  });
  await act(async () => {});
  return view;
}

function sentMethods(): string[] {
  return sockets
    .last()
    .sentFrames()
    .map((frame) => (frame as { method?: string }).method)
    .filter((method): method is string => typeof method === "string");
}

describe("composer @ handoff", () => {
  it("the chip arms on a picked mention and the send goes through onHandoff, never chat.send", async () => {
    const onHandoff = vi.fn();
    await bootComposer({ onHandoff });
    const input = screen.getByTestId("composer-input");
    fireEvent.change(input, { target: { value: "@wri" } });
    // The picker lists the matching bot; picking it arms the chip and strips the @token.
    fireEvent.click(screen.getByTestId("mention-option-writer"));
    expect(screen.getByTestId("handoff-chip").textContent).toContain("writer");
    expect((input as HTMLTextAreaElement).value).toBe("");
    expect(screen.getByTestId("composer-send").textContent).toBe("转交给 writer");

    fireEvent.change(input, { target: { value: "帮我把这段总结发过去" } });
    fireEvent.submit(input.closest("form")!);
    await act(async () => {});
    expect(onHandoff).toHaveBeenCalledWith("writer", "帮我把这段总结发过去");
    expect(sentMethods()).not.toContain("chat.send");
    // The chip is consumed and the box cleared.
    expect(screen.queryByTestId("handoff-chip")).toBeNull();
    expect((input as HTMLTextAreaElement).value).toBe("");
  });

  it("no targets → the picker says 还没有别的 bot and no handoff fires", async () => {
    const onHandoff = vi.fn();
    await bootComposer({ handoffTargets: [], onHandoff });
    const input = screen.getByTestId("composer-input");
    fireEvent.change(input, { target: { value: "@" } });
    expect(screen.getByTestId("mention-empty").textContent).toBe("还没有别的 bot");
    fireEvent.submit(input.closest("form")!);
    await act(async () => {});
    expect(onHandoff).not.toHaveBeenCalled();
    expect(sentMethods()).toContain("chat.send");
  });

  it("removing the chip returns the send to chat.send", async () => {
    const onHandoff = vi.fn();
    await bootComposer({ onHandoff });
    const input = screen.getByTestId("composer-input");
    fireEvent.change(input, { target: { value: "@" } });
    fireEvent.click(screen.getByTestId("mention-option-main"));
    expect(screen.getByTestId("handoff-chip")).toBeDefined();
    fireEvent.click(screen.getByTestId("handoff-chip-remove"));
    expect(screen.queryByTestId("handoff-chip")).toBeNull();
    expect(screen.getByTestId("composer-send").textContent).toBe("发送");

    fireEvent.change(input, { target: { value: "还是自己来" } });
    fireEvent.submit(input.closest("form")!);
    await act(async () => {});
    expect(onHandoff).not.toHaveBeenCalled();
    expect(sentMethods()).toContain("chat.send");
  });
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

describe("timeline handoff menu and receiver card", () => {
  it("the bubble menu hands the message to the 总管 and to another bot, each with the quote", () => {
    const onHandoff = vi.fn();
    const onCoordinatorHandoff = vi.fn();
    render(
      <Timeline
        entries={[message("user", "开始吧"), message("assistant", "这份结论已经整理好了。")]}
        sessionKey="agent:main:main"
        handoffTargets={targets}
        coordinatorId="main"
        onHandoff={onHandoff}
        onCoordinatorHandoff={onCoordinatorHandoff}
        {...timelineBase}
      />,
    );
    // User bubbles carry no menu; the assistant one does.
    expect(
      screen.getByTestId("user-bubble").querySelector("[data-testid='bubble-handoff-toggle']"),
    ).toBeNull();
    fireEvent.click(screen.getByTestId("bubble-handoff-toggle"));
    const menu = screen.getByTestId("bubble-handoff-menu");
    expect(menu).toBeDefined();
    // 交给总管 goes through the coordinator path (§7.6: the request gains 「请由你来分派」
    // upstream), NOT through the plain handoff.
    fireEvent.click(screen.getByTestId("handoff-menu-coordinator"));
    expect(onCoordinatorHandoff).toHaveBeenNthCalledWith(
      1,
      "请处理下面引用的这条消息。",
      "这份结论已经整理好了。",
    );
    expect(onHandoff).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("bubble-handoff-toggle"));
    fireEvent.click(screen.getByTestId("handoff-menu-writer"));
    expect(onHandoff).toHaveBeenNthCalledWith(
      1,
      "writer",
      "请处理下面引用的这条消息。",
      "这份结论已经整理好了。",
    );
    // The coordinator is not listed twice.
    expect(screen.queryByTestId("handoff-menu-main")).toBeNull();
  });

  it("without onCoordinatorHandoff the 总管 item falls back to the plain handoff", () => {
    const onHandoff = vi.fn();
    render(
      <Timeline
        entries={[message("assistant", "这份结论已经整理好了。")]}
        sessionKey="agent:main:main"
        handoffTargets={targets}
        coordinatorId="main"
        onHandoff={onHandoff}
        {...timelineBase}
      />,
    );
    fireEvent.click(screen.getByTestId("bubble-handoff-toggle"));
    fireEvent.click(screen.getByTestId("handoff-menu-coordinator"));
    expect(onHandoff).toHaveBeenCalledWith(
      "main",
      "请处理下面引用的这条消息。",
      "这份结论已经整理好了。",
    );
  });

  it("a 【转交】 or [Handoff] message renders as the receiver card, whatever its role", () => {
    const zh = "【转交】来自 bot「总管」的对话\n原话：先做这个\n\n真正的任务内容";
    const en = '[Handoff] Conversation handed over by bot "writer"\nQuoted: do this\n\nthe task';
    render(
      <Timeline
        entries={[
          // The brief lands in B's session as the user turn (§7.3) — that is the live case.
          message("user", zh),
          message("assistant", en),
          message("assistant", "普通回复"),
        ]}
        sessionKey="agent:main:main"
        handoffTargets={targets}
        coordinatorId="main"
        onHandoff={() => {}}
        {...timelineBase}
      />,
    );
    expect(screen.getAllByTestId("handoff-card-receiver")).toHaveLength(2);
    // Both markers recognized; the plain assistant reply stays a bubble with its menu.
    expect(screen.getAllByTestId("assistant-bubble")).toHaveLength(1);
    expect(screen.getByTestId("assistant-bubble").textContent).toContain("普通回复");
  });
});

const record = (over: Partial<HandoffRecord>): HandoffRecord => ({
  id: "h1",
  fromAgentId: "main",
  toAgentId: "writer",
  message: "任务",
  status: "queued",
  createdAtMs: 1,
  ...over,
});

describe("handoff cards", () => {
  it("the sender card shows the target and the status; click-through hands the record back", () => {
    const onOpen = vi.fn();
    render(
      <SenderHandoffCard record={record({ status: "running", runId: "r9" })} onOpen={onOpen} />,
    );
    const card = screen.getByTestId("handoff-card-sender");
    expect(card.getAttribute("data-status")).toBe("running");
    expect(card.textContent).toContain("writer");
    expect(card.textContent).toContain("进行中");
    fireEvent.click(card);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "h1", runId: "r9" }));
  });

  it("the sender card prefers the receiver's display name and says what was handed over", () => {
    const onOpen = vi.fn();
    render(
      <SenderHandoffCard
        record={record({ status: "queued", message: "帮我把周报整理成三句话" })}
        toName="写手"
        onOpen={onOpen}
      />,
    );
    const card = screen.getByTestId("handoff-card-sender");
    expect(card.textContent).toContain("写手");
    expect(card.textContent).not.toContain("writer");
    expect(card.textContent).toContain("帮我把周报整理成三句话");
    expect(card.getAttribute("title")).toBe("帮我把周报整理成三句话");
    fireEvent.click(card);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "h1" }));
  });

  it("the receiver card names the handing bot and shows the body after the quote", () => {
    const brief = ["【转交】来自 bot「总管」的对话", "原话：先做这个", "", "真正的任务内容"].join(
      "\n",
    );
    render(<ReceiverHandoffCard text={brief} />);
    const card = screen.getByTestId("handoff-card-receiver");
    expect(card.textContent).toContain("来自 总管 的转交");
    expect(card.textContent).toContain("真正的任务内容");
  });
});
