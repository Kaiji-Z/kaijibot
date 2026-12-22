// @vitest-environment-options {"url": "http://127.0.0.1:5174/bot?id=main"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { appRouter } from "../../app/router.ts";
import { i18n } from "../../i18n/index.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores } from "../../state/stores.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { BotPage } from "./BotPage.tsx";

// Spec §14.4: a conversation's history shows from where it was left (the last rows, then the
// pull's); the pull on its way is a skeleton, not the words of an empty conversation (the page
// used to say 「说第一句话」 for as long as a booting gateway took to answer); a pull the
// gateway refused says so and offers to try again.

let sockets: InstalledFakeWebSocket;
let stores: ReturnType<typeof createAppStores>;

const MAIN = "agent:main:main";
const WRITER = "agent:writer:main";

type Frame = {
  id?: string;
  method?: string;
  params?: { sessionKey?: string; limit?: number };
};

function historyFrames(sessionKey: string): Frame[] {
  return sockets
    .last()
    .sentFrames()
    .filter(
      (frame) =>
        (frame as Frame).method === "chat.history" &&
        (frame as Frame).params?.sessionKey === sessionKey,
    ) as Frame[];
}

/** Answers the newest `chat.history` of `sessionKey`. */
async function answerHistory(
  sessionKey: string,
  reply: { ok: true; messages: unknown[] } | { ok: false },
): Promise<void> {
  await waitFor(() => expect(historyFrames(sessionKey).length).toBeGreaterThan(0));
  const frame = historyFrames(sessionKey).at(-1)!;
  sockets.last().receive(
    reply.ok
      ? { type: "res", id: frame.id, ok: true, payload: { messages: reply.messages } }
      : {
          type: "res",
          id: frame.id,
          ok: false,
          error: { code: "UNAVAILABLE", message: "gateway is starting" },
        },
  );
  await act(async () => {});
}

const said = (text: string) => ({ role: "assistant", content: text, timestamp: 1000 });

async function handshake(): Promise<void> {
  const socket = sockets.last();
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  await waitFor(() => {
    expect(socket.sentFrames().some((frame) => (frame as Frame).method === "connect")).toBe(true);
  });
  const connect = socket.sentFrames().find((frame) => (frame as Frame).method === "connect")!;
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
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("zh-CN");
  stores = createAppStores();
  render(
    <StoresProvider value={stores}>
      <BotPage />
    </StoresProvider>,
  );
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
});

describe("the bot page's history (spec §14.4)", () => {
  it("while the pull is on its way the timeline is waiting, not an empty conversation", async () => {
    await handshake();
    await waitFor(() => expect(historyFrames(MAIN)).toHaveLength(1));
    expect(screen.getByTestId("timeline-loading")).toBeTruthy();
    expect(screen.queryByText("跟 main 说第一句话。")).toBeNull();
    // And with the rows it is the conversation.
    await answerHistory(MAIN, { ok: true, messages: [said("here it is")] });
    expect(await screen.findByText("here it is")).toBeTruthy();
    expect(screen.queryByTestId("timeline-loading")).toBeNull();
  });

  it("a refused pull says so, and trying again pulls again", async () => {
    await handshake();
    await answerHistory(MAIN, { ok: false });
    expect(screen.getByTestId("timeline-failed").textContent).toContain("没能加载对话。");
    expect(screen.queryByText("跟 main 说第一句话。")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(historyFrames(MAIN)).toHaveLength(2));
    expect(screen.queryByTestId("timeline-failed")).toBeNull();
    await answerHistory(MAIN, { ok: true, messages: [said("second time")] });
    expect(await screen.findByText("second time")).toBeTruthy();
    expect(screen.queryByTestId("timeline-loading")).toBeNull();
    // The success ends the retry: no third pull follows it. Nulling the retry record used to
    // drop the attempt count back to zero and run the pull's effect again — a second pull and a
    // resubscribe right after the first (review 2026-12-23).
    await act(async () => {});
    expect(historyFrames(MAIN)).toHaveLength(2);
  });

  it("going back to a conversation shows its last rows before the gateway answers", async () => {
    await handshake();
    await answerHistory(MAIN, { ok: true, messages: [said("said before")] });
    expect(await screen.findByText("said before")).toBeTruthy();
    act(() => {
      appRouter.navigate("bot", { id: "writer" });
    });
    await answerHistory(WRITER, { ok: true, messages: [] });
    expect(await screen.findByText("跟 writer 说第一句话。")).toBeTruthy();
    act(() => {
      appRouter.navigate("bot", { id: "main" });
    });
    // Its rows are there at once; the pull for what is newest follows behind them.
    expect(screen.getByText("said before")).toBeTruthy();
    expect(screen.queryByTestId("timeline-loading")).toBeNull();
    await waitFor(() => expect(historyFrames(MAIN)).toHaveLength(2));
  });

  it("「加载更早」 pulls a larger tail of the same conversation", async () => {
    await handshake();
    await answerHistory(MAIN, {
      ok: true,
      messages: Array.from({ length: 50 }, (_, index) => said(`m${index}`)),
    });
    expect(screen.getByText("m0")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "加载更早" }));
    await waitFor(() => expect(historyFrames(MAIN)).toHaveLength(2));
    expect(historyFrames(MAIN)[1]!.params!.limit).toBe(150);
    // A tail smaller than the ask says there is nothing earlier: the button goes away.
    await answerHistory(MAIN, { ok: true, messages: [said("only this")] });
    expect(await screen.findByText("only this")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "加载更早" })).toBeNull();
  });
});
