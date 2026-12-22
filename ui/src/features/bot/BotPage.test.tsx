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

// T2.5 regression: the history pull fires only after the handshake — a mount-time pull runs
// before the hello and is rejected with "gateway not connected" (the live empty-timeline bug).

let sockets: InstalledFakeWebSocket;
let stores: ReturnType<typeof createAppStores>;

async function handshake() {
  const socket = sockets.last();
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  await waitFor(() => {
    expect(
      socket.sentFrames().some((frame) => (frame as { method?: string }).method === "connect"),
    ).toBe(true);
  });
  const connect = socket
    .sentFrames()
    .find((frame) => (frame as { method?: string }).method === "connect")!;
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

const sentMethods = () =>
  sockets
    .last()
    .sentFrames()
    .map((frame) => (frame as { method?: string }).method ?? frame.event);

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

describe("BotPage history pull", () => {
  it("waits for the hello before pulling chat.history", async () => {
    // Mount happens before the socket opens: no requests yet (they would be rejected).
    expect(sentMethods()).not.toContain("chat.history");
    await handshake();
    await waitFor(() => {
      const frames = sockets
        .last()
        .sentFrames()
        .filter((frame) => (frame as { method?: string }).method === "chat.history");
      expect(frames).toHaveLength(1);
      expect((frames[0] as { params?: { sessionKey?: string } }).params?.sessionKey).toBe(
        "agent:main:main",
      );
    });
    expect(screen.getByTestId("composer")).toBeDefined();
  });

  it("opens the bot's OWN conversation even when a room or subagent session of it was active last", async () => {
    // 2026-12-21: the page took the first session row carrying the bot's id, so `?id=main`
    // opened — and sent into — a room's session or a subagent child whenever one was the most
    // recently active; the bot's own conversation almost never showed.
    act(() => {
      stores.bots.setState((state) => ({
        ...state,
        rows: {
          "agent:main:dashboard:eb02": {
            key: "agent:main:dashboard:eb02",
            kind: "direct",
            updatedAt: 5_000,
          },
          "agent:main:subagent:e776": {
            key: "agent:main:subagent:e776",
            kind: "direct",
            updatedAt: 9_000,
          },
        },
      }));
    });
    await handshake();
    await waitFor(() => {
      const frames = sockets
        .last()
        .sentFrames()
        .filter((frame) => (frame as { method?: string }).method === "chat.history");
      expect(frames).toHaveLength(1);
      expect((frames[0] as { params?: { sessionKey?: string } }).params?.sessionKey).toBe(
        "agent:main:main",
      );
    });
    const subscribe = sockets
      .last()
      .sentFrames()
      .find((frame) => (frame as { method?: string }).method === "sessions.messages.subscribe");
    expect((subscribe as { params?: { key?: string } }).params?.key).toBe("agent:main:main");
  });

  it("a session the gateway left `running` after a stop is not believed once the transcript says the turn was stopped", async () => {
    // 2026-12-22 03:33 (evidence R37): `chat.abort` answered, an `aborted` row landed, but no
    // lifecycle end followed and `sessions.list` kept saying `running` — the page showed the bot
    // at work, typing dots and all, for as long as it stayed open.
    act(() => {
      stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
      stores.bots.getState().sessionSnapshot([
        {
          key: "agent:main:main",
          kind: "direct",
          updatedAt: 7300,
          status: "running",
          startedAt: 1000,
        },
      ]);
    });
    const socket = sockets.last();
    socket.onSend = (raw: string) => {
      const frame = JSON.parse(raw) as { type?: string; id?: string; method?: string };
      if (frame.type === "req" && frame.method === "chat.history") {
        socket.receive({
          type: "res",
          id: frame.id ?? "",
          ok: true,
          payload: {
            messages: [
              { role: "user", content: "读一遍", timestamp: 1000 },
              {
                role: "assistant",
                content: [
                  { type: "toolCall", id: "c1", name: "read", arguments: { path: "AGENTS.md" } },
                ],
                stopReason: "toolUse",
                timestamp: 1010,
                durationMs: 4000,
              },
              {
                role: "toolResult",
                content: "# AGENTS.md",
                toolCallId: "c1",
                toolName: "read",
                timestamp: 5010,
              },
              {
                role: "assistant",
                content: [],
                stopReason: "aborted",
                timestamp: 7100,
                durationMs: 177,
              },
            ],
          },
        });
      }
    };
    await handshake();
    await waitFor(() => {
      expect(document.querySelector(".page-bot__status")?.getAttribute("data-state")).toBe("idle");
    });
    expect(screen.queryByTestId("timeline-typing")).toBeNull();
    expect(stores.bots.getState().runs["settled:agent:main:main"]).toMatchObject({
      state: "aborted",
      endedAt: 7277,
    });
    // The turn keeps its mark after the reload, and nothing is left in progress.
    expect(screen.getByTestId("activity-toggle").textContent).toContain("已停止");
    expect(screen.getByTestId("activity-block").getAttribute("data-state")).toBe("aborted");
  });
});

describe("BotPage composer chips", () => {
  it("show the session row's own model and thinking level, with no draft typed yet", async () => {
    // 2026-12-22 (operator: the chips showed constants). After a reload the level picked with
    // /think and the model picked in the composer live on the session row; the page hands both
    // to the composer. The row may carry the model as an id next to its provider.
    act(() => {
      stores.bots.getState().agentList({
        bots: [{ id: "main", name: "main", model: { primary: "zai/glm-5.3-flash" } }],
        defaultId: "main",
      });
      stores.bots.getState().sessionSnapshot([
        {
          key: "agent:main:main",
          kind: "direct",
          updatedAt: 100,
          thinkingLevel: "high",
          modelProvider: "zai",
          model: "glm-5.1",
        },
      ]);
    });
    await handshake();
    await waitFor(() => {
      expect(screen.getByTestId("composer-model-chip").textContent).toContain("zai/glm-5.1");
    });
    expect(screen.getByTestId("composer-think").textContent).toContain("high");
    // The model is the session's own, not the bot's — so the way back to the default is offered.
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => {
      expect(screen.getByTestId("model-option-default").textContent).toContain("zai/glm-5.3-flash");
    });
  });

  it("a session with no model of its own shows the bot's model", async () => {
    act(() => {
      stores.bots.getState().agentList({
        bots: [{ id: "main", name: "main", model: { primary: "zai/glm-5.3-flash" } }],
        defaultId: "main",
      });
    });
    await handshake();
    await waitFor(() => {
      expect(screen.getByTestId("composer-model-chip").textContent).toContain("zai/glm-5.3-flash");
    });
  });

  it("a thinking pick reaches the chip through the gateway's flat sessions.changed frame", async () => {
    // 2026-12-22 (live capture on the isolated gateway): `sessions.patch` is answered and then
    // the gateway broadcasts `sessions.changed` with the row's fields FLAT beside `sessionKey`
    // — no `key`, nothing nested under `session` (the chat pipeline's shape). The store dropped
    // that frame, so a pick never reached the row and the chip could only show a copy of its own.
    act(() => {
      stores.bots.getState().agentList({
        bots: [{ id: "main", name: "main", model: { primary: "zai/glm-5.3-flash" } }],
        defaultId: "main",
      });
      stores.bots
        .getState()
        .sessionSnapshot([{ key: "agent:main:main", kind: "direct", updatedAt: 100 }]);
    });
    const socket = sockets.last();
    socket.onSend = (raw: string) => {
      const frame = JSON.parse(raw) as {
        type?: string;
        id?: string;
        method?: string;
        params?: { thinkingLevel?: string };
      };
      if (frame.type === "req" && frame.method === "sessions.patch") {
        socket.receive({
          type: "res",
          id: frame.id ?? "",
          ok: true,
          payload: { ok: true, key: "agent:main:main" },
        });
        // The connection hands every event to the stores (main.tsx wires `emit` to
        // `stores.dispatch`); a test socket has no such hook, so the frame goes in the same way.
        stores.dispatch({
          type: "event",
          event: "sessions.changed",
          payload: {
            sessionKey: "agent:main:main",
            reason: "patch",
            ts: 200,
            updatedAt: 200,
            sessionId: "s1",
            kind: "direct",
            thinkingLevel: frame.params?.thinkingLevel,
            modelProvider: "zai",
            model: "glm-5.3-flash",
          },
        });
      }
    };
    await handshake();
    await waitFor(() => {
      expect(screen.getByTestId("composer-think").textContent).toContain("auto");
    });
    fireEvent.click(screen.getByTestId("composer-think"));
    fireEvent.click(screen.getByRole("button", { name: "high" }));
    await waitFor(() => {
      expect(screen.getByTestId("composer-think").textContent).toContain("high");
    });
    // The row itself holds the level now, the way a reload will find it.
    expect(stores.bots.getState().rows["agent:main:main"]?.thinkingLevel).toBe("high");
  });
});

describe("BotPage session title", () => {
  it("a session other than the bot's own is named in the header; the bot's own is not", async () => {
    // 2026-12-22 (operator: the rail picks a bot's sessions): the header says which
    // conversation is open — the name the user gave, else what the gateway titled it.
    act(() => {
      stores.bots.getState().agentList({
        bots: [{ id: "main", name: "main", model: { primary: "zai/glm-5.3-flash" } }],
        defaultId: "main",
      });
      stores.bots.getState().sessionSnapshot([
        { key: "agent:main:main", kind: "direct", updatedAt: 5 },
        {
          key: "agent:main:dashboard:s1",
          kind: "direct",
          updatedAt: 10,
          label: "picker check",
          modelProvider: "zai",
          model: "glm-5.3-flash",
        },
        {
          key: "agent:main:dashboard:s2",
          kind: "direct",
          updatedAt: 11,
          lastMessagePreview: "帮我看一下 /reset 的行为",
          modelProvider: "zai",
          model: "glm-5.3-flash",
        },
      ]);
    });
    await handshake();
    expect(screen.queryByTestId("page-session-title")).toBeNull();
    act(() => {
      appRouter.navigate("bot", { id: "main", session: "agent:main:dashboard:s1" });
    });
    await waitFor(() => {
      expect(screen.getByTestId("page-session-title").textContent).toBe("picker check");
    });
    act(() => {
      appRouter.navigate("bot", { id: "main", session: "agent:main:dashboard:s2" });
    });
    await waitFor(() => {
      expect(screen.getByTestId("page-session-title").textContent).toBe("帮我看一下 /reset 的行为");
    });
    act(() => {
      appRouter.navigate("bot", { id: "main" });
    });
    await waitFor(() => {
      expect(screen.queryByTestId("page-session-title")).toBeNull();
    });
  });
});

describe("BotPage conversation state", () => {
  it("a side conversation is not 「running」 because the bot's own conversation is", async () => {
    // Review 2026-12-23: the composer's mode, the stop bar and the question card read the BOT's
    // state — every conversation of it. With the bot's own conversation busy, a side
    // conversation's composer went into steer mode: each message left as sessions.steer into an
    // idle session.
    await handshake();
    act(() => {
      appRouter.navigate("bot", { id: "main", session: "agent:main:dashboard:s1" });
    });
    await waitFor(() => {
      expect(screen.getByTestId("page-session-title")).toBeTruthy();
    });
    act(() => {
      stores.bots.setState((state) => ({
        ...state,
        rows: {
          ...state.rows,
          "agent:main:main": {
            key: "agent:main:main",
            kind: "direct",
            updatedAt: 9_000,
            status: "running",
            startedAt: 9_000,
          },
        },
      }));
    });
    // The header chip says how the bot is doing…
    await waitFor(() => {
      expect(document.querySelector(".page-bot__status")?.getAttribute("data-state")).toBe(
        "working",
      );
    });
    // …and this conversation's own composer sends a new message: no steer/queue chips, no bar
    // offering another conversation's stop.
    expect(document.querySelector(".composer__modes")).toBeNull();
    expect(screen.queryByTestId("current-step-bar")).toBeNull();
  });
});
