// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import type { Location, Route } from "../../app/router.ts";
import type { GatewayFrame } from "../../gateway/frames.ts";
import type { GatewayHelloOk } from "../../gateway/gateway.ts";
import { i18n } from "../../i18n/index.ts";
import { useConnectionStore } from "../../state/connectionStore.ts";
import { EMPTY_COORDINATION_STATE } from "../../state/coordinationStore.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../state/stores.ts";
import { installFakeStorage, type InstalledStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { ConversationNav } from "./ConversationNav.tsx";

// The 对话 tab's selector (spec §14.3): one row per bot and per room, each one click from its
// conversation. The state word and the step line come from deriveBotStatus (§4.4), the same
// derivation the home cards use. The connection is a fake WebSocket (R5 rule); data is seeded
// straight into the stores.

const HELLO: GatewayHelloOk = {
  type: "hello-ok",
  protocol: 3,
  server: { version: "test" },
  features: { methods: [], events: [] },
};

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
  local.restore();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

function boot(route: Route = "", id?: string) {
  window.history.replaceState(null, "", id ? `/${route}?id=${id}` : route ? `/${route}` : "/");
  const location: Location = { dir: "/", route, params: id ? { id } : {}, unknown: false };
  return render(
    <StoresProvider value={stores}>
      <ConversationNav route={location} />
    </StoresProvider>,
  );
}

function seedFrame(frame: GatewayFrame) {
  act(() => {
    stores.dispatch(frame);
  });
}

function sentFrames() {
  return sockets.last().sentFrames();
}

const framesOf = (method: string) =>
  sentFrames().filter((frame) => (frame as { method?: string }).method === method);

function room(id: string, name: string, members: string[]) {
  return {
    id,
    name,
    memberAgentIds: members,
    defaultAgentId: members[0] ?? "",
    sessionKeys: {},
    createdAtMs: 1,
    updatedAtMs: 1,
  };
}

/** One bot with a run in flight: a `read` step on `src/x.ts`, started a minute ago. */
function seedWorkingBot(id = "worker") {
  act(() => {
    stores.bots.getState().agentList({ bots: [{ id, name: id }], defaultId: id });
  });
  const now = Date.now();
  seedFrame({
    type: "event",
    event: "agent",
    payload: {
      runId: "rw",
      sessionKey: `agent:${id}:main`,
      stream: "lifecycle",
      data: { phase: "start" },
      ts: now - 65_000,
    },
  });
  seedFrame({
    type: "event",
    event: "agent",
    payload: {
      runId: "rw",
      sessionKey: `agent:${id}:main`,
      stream: "item",
      data: {
        phase: "start",
        itemId: "tool:c1",
        kind: "tool",
        name: "read",
        meta: "src/x.ts",
        status: "running",
        startedAt: now - 60_000,
      },
      ts: now - 60_000,
    },
  });
}

describe("ConversationNav", () => {
  it("holds the place until the bot list arrives, then says so when there is no room", () => {
    boot();
    expect(screen.queryByTestId("conv-bots")).toBeNull();
    expect(document.querySelector(".conv-nav__skeleton")).toBeTruthy();
    act(() => {
      stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
    });
    expect(screen.getByTestId("conv-bot-main")).toBeTruthy();
    expect(document.querySelector(".conv-nav__skeleton")).toBeNull();
    expect(screen.getByTestId("conv-rooms").textContent).toContain("No rooms yet");
  });

  it("lists every bot as a row: name, marks, the state word and the last thing it said", () => {
    boot();
    act(() => {
      stores.bots.getState().agentList({
        bots: [
          { id: "main", name: "总管", isDefault: true, emoji: "🧭" },
          { id: "writer", name: "writer" },
        ],
        defaultId: "main",
      });
      stores.bots.getState().sessionSnapshot([
        {
          key: "agent:writer:main",
          kind: "direct",
          updatedAt: 1,
          lastMessagePreview: "草稿写好了，第二章在 doc 里",
        },
      ]);
    });
    const section = screen.getByTestId("conv-bots");
    expect(section.textContent).toContain("Bots");
    const ids = [...section.querySelectorAll("[data-nav-bot]")].map((row) =>
      row.getAttribute("data-nav-bot"),
    );
    expect(ids).toEqual(["main", "writer"]);
    const main = screen.getByTestId("conv-bot-main");
    // The bot's own name, and the default mark beside it — no coordinator mark any more.
    expect(main.textContent).toContain("总管");
    expect(main.textContent).toContain("default");
    expect(main.querySelector('[data-testid="conv-coordinator-mark"]')).toBeNull();
    expect(screen.getByTestId("conv-step-main").textContent).toBe("No conversation yet");
    expect(screen.getByTestId("conv-step-writer").textContent).toBe("草稿写好了，第二章在 doc 里");
    const states = [...section.querySelectorAll('[data-testid="conv-state"]')];
    expect(states.map((node) => `${node.getAttribute("data-state")}:${node.textContent}`)).toEqual([
      "idle:Idle",
      "idle:Idle",
    ]);
    // Nothing to stop on a bot that is doing nothing.
    expect(section.querySelector('[data-testid="conv-stop"]')).toBeNull();
  });

  it("a bot at work shows the step and the time, and offers stop", () => {
    boot();
    seedWorkingBot();
    const state = screen.getByTestId("conv-state");
    expect(state.getAttribute("data-state")).toBe("working");
    expect(state.textContent).toBe("Working");
    expect(screen.getByTestId("conv-step-worker").textContent).toMatch(
      /^Reading x\.ts · 1m( \d+s)?$/,
    );
    expect(screen.getByTestId("conv-stop").textContent).toBe("Stop");
  });

  it("past eight bots the list grows a search field; under that it does not", () => {
    boot();
    act(() => {
      stores.bots.getState().agentList({
        bots: Array.from({ length: 8 }, (_, index) => ({ id: `b${index}`, name: `bot${index}` })),
        defaultId: "b0",
      });
    });
    expect(screen.queryByTestId("conv-search")).toBeNull();
    act(() => {
      stores.bots.getState().agentList({
        bots: Array.from({ length: 9 }, (_, index) => ({ id: `b${index}`, name: `bot${index}` })),
        defaultId: "b0",
      });
    });
    const field = screen.getByTestId("conv-search") as HTMLInputElement;
    expect(field.placeholder).toBe("Search bots");
    fireEvent.change(field, { target: { value: "ot8" } });
    const ids = [...screen.getByTestId("conv-bots").querySelectorAll("[data-nav-bot]")].map((row) =>
      row.getAttribute("data-nav-bot"),
    );
    expect(ids).toEqual(["b8"]);
    fireEvent.change(field, { target: { value: "nothing" } });
    expect(screen.getByTestId("conv-bots").textContent).toContain("No bot by that name.");
    fireEvent.change(field, { target: { value: "" } });
    expect(screen.getByTestId("conv-bots").querySelectorAll("[data-nav-bot]")).toHaveLength(9);
  });

  it("a bot whose last turn failed says when it failed — not 「Working on it」 under 「Failed」", () => {
    boot();
    act(() => {
      stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
    });
    const now = Date.now();
    seedFrame({
      type: "event",
      event: "agent",
      payload: {
        runId: "rf",
        sessionKey: "agent:main:main",
        stream: "lifecycle",
        data: { phase: "start", startedAt: now - 95_000 },
        ts: now - 95_000,
      },
    });
    // The turn the model's five-hour cap refused (evidence R37): the error that ended it.
    seedFrame({
      type: "event",
      event: "agent",
      payload: {
        runId: "rf",
        sessionKey: "agent:main:main",
        stream: "lifecycle",
        data: {
          phase: "error",
          error: "⚠️ API rate limit reached. Please try again later.",
          endedAt: now - 65_000,
        },
        ts: now - 65_000,
      },
    });
    const state = screen.getByTestId("conv-state");
    expect(state.getAttribute("data-state")).toBe("error");
    expect(state.textContent).toBe("Failed");
    expect(screen.getByTestId("conv-step-main").textContent).toMatch(/^Failed 1m( \d+s)? ago$/);
  });

  it("a preview the gateway wrapped in its envelope shows the words alone", () => {
    boot();
    act(() => {
      stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
      stores.bots.getState().sessionSnapshot([
        {
          key: "agent:main:main",
          kind: "direct",
          updatedAt: 1,
          // What `sessions.list` gave back on 2026-12-22 03:54 (evidence R37).
          lastMessagePreview:
            'Sender (untrusted metadata):\n```json\n{\n  "label": "operator",\n  "id": "operator"\n}\n```\n[Tue 2026-12-22 03:52 GMT+8] 请把 AGENTS.md 从头读一遍',
        },
      ]);
    });
    expect(screen.getByTestId("conv-step-main").textContent).toBe("请把 AGENTS.md 从头读一遍");
  });

  it("a bot with an open question reads as waiting, and the needs-you line counts it", () => {
    boot();
    act(() => {
      stores.bots
        .getState()
        .agentList({ bots: [{ id: "asker", name: "asker" }], defaultId: "asker" });
    });
    expect(screen.queryByTestId("conv-needs-you")).toBeNull();
    act(() => {
      stores.attention.setState(() => ({
        items: [
          {
            id: "a1",
            kind: "question",
            status: "open",
            createdAt: 1,
            updatedAt: 2,
            agentId: "asker",
            detail: {},
          },
          // A resolved item is not something that needs the user.
          {
            id: "a0",
            kind: "question",
            status: "resolved",
            createdAt: 1,
            updatedAt: 2,
            agentId: "asker",
            detail: {},
          },
        ],
        loaded: true,
      }));
    });
    expect(screen.getByTestId("conv-needs-you").textContent).toBe("Needs you1");
    expect(screen.getByTestId("conv-state").getAttribute("data-state")).toBe("waiting");
    fireEvent.click(screen.getByTestId("conv-needs-you"));
    expect(window.location.pathname + window.location.search).toBe("/inbox");
  });

  it("the rooms sit under the bots with their member count, and open on a click", () => {
    boot();
    act(() => {
      stores.coordination.setState({
        ...EMPTY_COORDINATION_STATE,
        loaded: true,
        rooms: [room("r1", "发布小组", ["main", "writer"])],
      });
    });
    const row = screen.getByTestId("conv-room-r1");
    expect(row.getAttribute("href")).toBe("/room?id=r1");
    expect(row.textContent).toContain("发布小组");
    expect(row.textContent).toContain("2 bots");
    expect(row.className).not.toContain("is-active");
    fireEvent.click(row);
    expect(window.location.pathname + window.location.search).toBe("/room?id=r1");
  });

  it("a bot row opens that bot's conversation, and marks it while it is the open one", () => {
    boot();
    act(() => {
      stores.bots.getState().agentList({
        bots: [
          { id: "main", name: "main" },
          { id: "writer", name: "writer" },
        ],
        defaultId: "main",
      });
    });
    fireEvent.click(screen.getByTestId("conv-bot-writer"));
    expect(window.location.pathname + window.location.search).toBe("/bot?id=writer");
    expect(screen.getByTestId("conv-bot-writer").getAttribute("aria-current")).toBeNull();
    cleanup();
    boot("bot", "writer");
    expect(screen.getByTestId("conv-bot-writer").getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("conv-bot-writer").closest(".conv-row")?.className).toContain(
      "is-active",
    );
    expect(screen.getByTestId("conv-bot-main").getAttribute("aria-current")).toBeNull();
  });

  it("a room row is marked while that room is the open one", () => {
    boot();
    act(() => {
      stores.coordination.setState({
        ...EMPTY_COORDINATION_STATE,
        loaded: true,
        rooms: [room("r1", "发布小组", ["main", "writer"])],
      });
    });
    cleanup();
    boot("room", "r1");
    const row = screen.getByTestId("conv-room-r1");
    expect(row.getAttribute("aria-current")).toBe("page");
    expect(row.className).toContain("is-active");
  });

  it("the + button opens the new-room drawer, and the room it creates opens", async () => {
    boot();
    act(() => {
      stores.bots.getState().agentList({
        bots: [
          { id: "main", name: "main" },
          { id: "writer", name: "writer" },
        ],
        defaultId: "main",
      });
      useConnectionStore.getState().connected(HELLO);
    });
    sockets.last().open(); // requests only go out on an open socket
    fireEvent.click(screen.getByTestId("conv-new-room"));
    fireEvent.change(screen.getByTestId("room-name-input"), { target: { value: "发布小组" } });
    fireEvent.click(screen.getByTestId("room-member-main"));
    fireEvent.click(screen.getByTestId("room-member-writer"));
    fireEvent.click(screen.getByTestId("room-create"));
    await waitFor(() => {
      expect(framesOf("rooms.create")).toHaveLength(1);
    });
    const create = framesOf("rooms.create")[0] as { id: string };
    sockets.last().receive({
      type: "res",
      id: create.id,
      ok: true,
      payload: { room: room("r9", "发布小组", ["main", "writer"]) },
    });
    await waitFor(() => {
      expect(window.location.pathname + window.location.search).toBe("/room?id=r9");
    });
  });

  it("stop is two taps: the first arms it, the second sends chat.abort with the run's session and id", async () => {
    boot();
    seedWorkingBot();
    act(() => {
      useConnectionStore.getState().connected(HELLO);
    });
    sockets.last().open();
    const stop = screen.getByTestId("conv-stop");
    fireEvent.click(stop);
    expect(stop.getAttribute("aria-pressed")).toBe("true");
    expect(stop.textContent).toBe("Stop this run?");
    expect(framesOf("chat.abort")).toHaveLength(0);
    fireEvent.click(stop);
    await waitFor(() => {
      expect(framesOf("chat.abort")).toHaveLength(1);
    });
    expect(framesOf("chat.abort")[0]?.params).toEqual({
      sessionKey: "agent:worker:main",
      runId: "rw",
    });
  });

  it("leaving the armed button disarms it, and so does the run ending", () => {
    boot();
    seedWorkingBot();
    const stop = screen.getByTestId("conv-stop");
    fireEvent.click(stop);
    expect(stop.getAttribute("aria-pressed")).toBe("true");
    fireEvent.blur(stop);
    expect(stop.getAttribute("aria-pressed")).toBe("false");
    expect(stop.textContent).toBe("Stop");
    fireEvent.click(stop);
    expect(stop.getAttribute("aria-pressed")).toBe("true");
    seedFrame({
      type: "event",
      event: "agent",
      payload: {
        runId: "rw",
        sessionKey: "agent:worker:main",
        stream: "lifecycle",
        data: { phase: "end" },
        ts: Date.now(),
      },
    });
    // The run is over: there is nothing left to stop.
    expect(screen.queryByTestId("conv-stop")).toBeNull();
    expect(screen.getByTestId("conv-state").getAttribute("data-state")).toBe("idle");
  });

  it("a stop the gateway refuses says so under the row", async () => {
    boot();
    seedWorkingBot();
    act(() => {
      useConnectionStore.getState().connected(HELLO);
    });
    sockets.last().open();
    fireEvent.click(screen.getByTestId("conv-stop"));
    fireEvent.click(screen.getByTestId("conv-stop"));
    await waitFor(() => {
      expect(framesOf("chat.abort")).toHaveLength(1);
    });
    const abort = framesOf("chat.abort")[0] as { id: string };
    sockets.last().receive({
      type: "res",
      id: abort.id,
      ok: false,
      error: { code: "NOT_FOUND", message: "no such run" },
    });
    await waitFor(() => {
      // The gateway's words, without the name of its error class.
      expect(screen.getByRole("alert").textContent).toBe("Stop failed: no such run");
    });
    // Still at work, so the row still offers stop — unarmed again.
    expect(screen.getByTestId("conv-stop").getAttribute("aria-pressed")).toBe("false");
  });
});
