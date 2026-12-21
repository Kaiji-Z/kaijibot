// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import type { GatewayFrame } from "../../gateway/frames.ts";
import type { GatewayHelloOk } from "../../gateway/gateway.ts";
import { i18n } from "../../i18n/index.ts";
import { useConnectionStore } from "../../state/connectionStore.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../state/stores.ts";
import { installFakeLayoutMedia } from "../../test-fixtures/fake-match-media.ts";
import { installFakeStorage, type InstalledStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { HomePage } from "./HomePage.tsx";

// Spec 5.4: the four card states, the stop flow's exact `chat.abort` params, the filter chips
// and the disconnected header. The connection is a fake WebSocket (R5 rule); data is seeded
// straight into the stores the page reads through the context.

const HELLO: GatewayHelloOk = {
  type: "hello-ok",
  protocol: 3,
  server: { version: "test" },
  features: { methods: [], events: [] },
};

let media: ReturnType<typeof installFakeLayoutMedia>;
let local: InstalledStorage;
let sockets: InstalledFakeWebSocket;
let stores: AppStores;

beforeEach(async () => {
  local = installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  window.history.replaceState(null, "", "/");
  useConnectionStore.getState().reset();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  stores = createAppStores();
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  media?.restore();
  local.restore();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

function boot(layout: "phone" | "wide" = "wide") {
  media = installFakeLayoutMedia(layout);
  return render(
    <StoresProvider value={stores}>
      <HomePage />
    </StoresProvider>,
  );
}

function goConnected() {
  act(() => {
    useConnectionStore.getState().connected(HELLO);
  });
}

function seedFrame(frame: GatewayFrame) {
  act(() => {
    stores.dispatch(frame);
  });
}

describe("HomePage", () => {
  it("skeleton first, one card named main when the gateway has one bot", () => {
    boot();
    // Not loaded yet: skeleton, not the empty state.
    expect(screen.queryByText("No bots yet")).toBeNull();
    act(() => {
      stores.bots
        .getState()
        .agentList({ bots: [{ id: "main", name: "main", isDefault: true }], defaultId: "main" });
      stores.bots.getState().sessionSnapshot([]);
    });
    goConnected();
    const cards = screen.getByTestId("bot-cards").children;
    expect(cards).toHaveLength(1);
    expect(screen.getByText("main")).toBeDefined();
    expect(screen.getByTestId("bot-cards").querySelector(".bot-card__badge")?.textContent).toBe(
      "Idle",
    );
    // An idle bot that has said nothing yet says so — it used to read 「在处理」/「Working on
    // it」 through the generic step word (seen live 2026-12-21 on both scratch bots).
    const stepLine = screen.getByTestId("bot-cards").querySelector('[data-testid="step-line"]');
    expect(stepLine?.textContent).toBe("No conversation yet");
  });

  it("renders the four card states: working (with stop), waiting, error and idle", () => {
    boot();
    goConnected();
    act(() => {
      stores.bots.getState().agentList({
        bots: [
          { id: "worker", name: "worker" },
          { id: "asker", name: "asker" },
          { id: "broken", name: "broken" },
          { id: "sleeper", name: "sleeper" },
        ],
        defaultId: null,
      });
    });
    // worker: a run in flight with a tool step.
    seedFrame({
      type: "event",
      event: "agent",
      payload: {
        runId: "rw",
        sessionKey: "agent:worker:main",
        stream: "lifecycle",
        data: { phase: "start" },
        ts: Date.now() - 5_000,
      },
    });
    seedFrame({
      type: "event",
      event: "agent",
      payload: {
        runId: "rw",
        sessionKey: "agent:worker:main",
        stream: "item",
        data: {
          phase: "start",
          itemId: "tool:c1",
          kind: "tool",
          name: "read",
          meta: "src/x.ts",
          status: "running",
          startedAt: Date.now() - 4_000,
        },
        ts: Date.now() - 4_000,
      },
    });
    // asker: an open approval item.
    act(() => {
      stores.attention.setState(() => ({
        items: [
          {
            id: "a1",
            kind: "approval.exec",
            status: "open",
            createdAt: 1,
            updatedAt: 2,
            agentId: "asker",
            detail: {},
          },
        ],
        loaded: true,
      }));
    });
    // broken: a failed run.
    seedFrame({
      type: "event",
      event: "chat",
      payload: {
        runId: "rb",
        sessionKey: "agent:broken:main",
        state: "final",
        message: {
          role: "assistant",
          provider: "kaijibot",
          model: "gateway-injected",
          content: [{ type: "text", text: "⚠️ Agent failed before reply: boom" }],
          timestamp: Date.now() - 60_000,
        },
      },
    });

    const list = screen.getByTestId("bot-cards");
    expect(list.children).toHaveLength(4);
    const stateOf = (id: string) =>
      list.querySelector(`[data-bot-id="${id}"] .bot-card__badge`)?.getAttribute("data-state");
    expect(stateOf("asker")).toBe("waiting");
    expect(stateOf("worker")).toBe("working");
    expect(stateOf("broken")).toBe("error");
    expect(stateOf("sleeper")).toBe("idle");
    // The step line shows the tool verb with its object; the idle card shows nothing specific.
    expect(
      list.querySelector('[data-bot-id="worker"] [data-testid="step-line"]')?.textContent,
    ).toContain("x.ts");
    // Only the working card has a stop button.
    expect(screen.getAllByTestId("stop-button")).toHaveLength(1);
  });

  it("stop asks for confirmation and sends chat.abort with the run's sessionKey and runId", async () => {
    boot();
    goConnected();
    sockets.last().open(); // requests only go out on an open socket
    act(() => {
      stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
      stores.bots
        .getState()
        .sessionSnapshot([{ key: "agent:main:main", kind: "direct", updatedAt: 1 }]);
    });
    seedFrame({
      type: "event",
      event: "agent",
      payload: {
        runId: "r-run",
        sessionKey: "agent:main:main",
        stream: "lifecycle",
        data: { phase: "start" },
        ts: 1,
      },
    });
    fireEvent.click(screen.getByTestId("stop-button"));
    // The confirm sheet shows the current step line, not the raw action.
    expect(screen.getByTestId("confirm-stop")).toBeDefined();
    const socket = sockets.last();
    socket.sent.length = 0;
    fireEvent.click(screen.getByTestId("confirm-stop"));
    await waitFor(() => {
      const abort = socket.sentFrames().find((frame) => {
        const method = (frame as { method?: string }).method;
        return method === "chat.abort";
      }) as { method?: string; params?: Record<string, unknown> } | undefined;
      expect(abort).toBeDefined();
      expect(abort?.params).toEqual({ sessionKey: "agent:main:main", runId: "r-run" });
    });
  });

  it("the filter chips filter the cards and remember the choice", () => {
    boot();
    goConnected();
    act(() => {
      stores.bots.getState().agentList({
        bots: [
          { id: "busy", name: "busy" },
          { id: "calm", name: "calm" },
        ],
        defaultId: null,
      });
      stores.bots.getState().sessionSnapshot([
        { key: "agent:busy:main", kind: "direct", updatedAt: 1 },
        { key: "agent:calm:main", kind: "direct", updatedAt: 1 },
      ]);
    });
    seedFrame({
      type: "event",
      event: "agent",
      payload: {
        runId: "rb2",
        sessionKey: "agent:busy:main",
        stream: "lifecycle",
        data: { phase: "start" },
        ts: 1,
      },
    });
    expect(screen.getByTestId("bot-cards").children).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Working" }));
    expect(screen.getByTestId("bot-cards").children).toHaveLength(1);
    expect(
      screen.getByTestId("bot-cards").querySelector("[data-bot-id]")?.getAttribute("data-bot-id"),
    ).toBe("busy");
    // Remembered for the next visit.
    expect(local.storage.getItem("kaijibot.control.home-filter.v1")).toBe("working");
  });

  it("while reconnecting the badge goes grey and the header shows the last update time", () => {
    boot();
    goConnected();
    act(() => {
      stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
    });
    act(() => {
      useConnectionStore
        .getState()
        .reconnecting({ attempt: 1, delayMs: 1000, error: null, errorCode: null });
    });
    const badge = screen.getByTestId("bot-cards").querySelector(".bot-card__badge");
    expect(badge?.className).toContain("is-grey");
    expect(screen.getByTestId("last-update").textContent).toMatch(
      /Connection lost · last update \d{2}:\d{2}/,
    );
  });

  it("the needs-you strip appears only when open items exist", () => {
    boot();
    goConnected();
    act(() => {
      stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
    });
    expect(screen.queryByText(/need you/)).toBeNull();
    act(() => {
      stores.attention.setState(() => ({
        items: [
          {
            id: "a2",
            kind: "question",
            status: "open",
            createdAt: 1,
            updatedAt: 1,
            agentId: "main",
            detail: {},
          },
        ],
        loaded: true,
      }));
    });
    expect(screen.getByText("1 thing(s) need you")).toBeDefined();
  });
});
