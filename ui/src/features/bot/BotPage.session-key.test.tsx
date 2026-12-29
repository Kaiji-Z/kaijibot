// @vitest-environment-options {"url": "http://127.0.0.1:5174/bot?id=main&session=agent%3Amain%3AUpper-Note-1"}
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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

// A conversation opened by an address whose key has capitals. The gateway files a session under
// its lower-case key and keys every event to that; the page stayed on the key from the address,
// so the reply never showed (2026-12-28, found in the lab). The gateway already answers a
// subscription with the key it filed the session under: the page follows that answer.

let sockets: InstalledFakeWebSocket;
let stores: ReturnType<typeof createAppStores>;

const TYPED = "agent:main:Upper-Note-1";
const CANONICAL = "agent:main:upper-note-1";

type Frame = { id?: string; method?: string; params?: { sessionKey?: string; key?: string } };

const framesOf = (method: string) =>
  sockets
    .last()
    .sentFrames()
    .filter((frame) => (frame as Frame).method === method) as Frame[];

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
}

/** Answers every request the page has sent so far the way the gateway does: a subscription comes
 *  back with the lower-case key the session is filed under, a history pull with no rows. */
async function answerLikeGateway(): Promise<void> {
  for (const frame of framesOf("sessions.messages.subscribe")) {
    sockets.last().receive({
      type: "res",
      id: frame.id,
      ok: true,
      payload: { subscribed: true, key: frame.params?.key?.toLowerCase() },
    });
  }
  for (const frame of framesOf("chat.history")) {
    sockets.last().receive({
      type: "res",
      id: frame.id,
      ok: true,
      payload: { messages: [] },
    });
  }
  await act(async () => {});
}

const chatDelta = (sessionKey: string, text: string) => ({
  type: "event" as const,
  event: "chat",
  payload: {
    runId: "r1",
    sessionKey,
    state: "delta",
    message: { role: "assistant", content: [{ type: "text", text }] },
  },
});

/** Opens the page, lets the gateway answer, and returns once the page settled on a key. */
async function openedAt(key: string): Promise<void> {
  await handshake();
  await answerLikeGateway();
  await waitFor(() => expect(appRouter.location.params.session).toBe(key));
  // Answer the requests the settled page made.
  await answerLikeGateway();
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

describe("a conversation opened with capitals in its key", () => {
  it("follows the key the gateway files it under: the address, the pull and the subscription", async () => {
    await openedAt(CANONICAL);
    expect(appRouter.location.route).toBe("bot");
    // The page asked once with the typed key, then once with the filed key, and let the first go.
    expect(framesOf("chat.history").map((frame) => frame.params?.sessionKey)).toEqual([
      TYPED,
      CANONICAL,
    ]);
    expect(framesOf("sessions.messages.subscribe").map((frame) => frame.params?.key)).toEqual([
      TYPED,
      CANONICAL,
    ]);
    expect(framesOf("sessions.messages.unsubscribe").map((frame) => frame.params?.key)).toEqual([
      TYPED,
    ]);
  });

  it("shows the reply, which arrives under the filed key", async () => {
    await openedAt(CANONICAL);
    await act(async () => {
      sockets.last().receive(chatDelta(CANONICAL, "here it is"));
    });
    await waitFor(() =>
      expect(screen.getByTestId("streaming-bubble").textContent?.trim()).toBe("here it is"),
    );
  });

  it("an address already in the filed form is left alone", async () => {
    // Before the gateway is connected the page has asked for nothing yet.
    act(() => {
      appRouter.navigate("bot", { id: "main", session: "agent:main:plain-1" }, { replace: true });
    });
    await handshake();
    await answerLikeGateway();
    await act(async () => {});
    expect(appRouter.location.params.session).toBe("agent:main:plain-1");
    // One pull and one subscription for it, and no unsubscribe: the page did not move.
    expect(framesOf("chat.history").map((frame) => frame.params?.sessionKey)).toEqual([
      "agent:main:plain-1",
    ]);
    expect(framesOf("sessions.messages.subscribe").map((frame) => frame.params?.key)).toEqual([
      "agent:main:plain-1",
    ]);
    expect(framesOf("sessions.messages.unsubscribe")).toEqual([]);
  });
});
