// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.ts";
import { EMPTY_COORDINATION_STATE } from "../state/coordinationStore.ts";
import { StoresProvider } from "../state/stores-context.tsx";
import { createAppStores } from "../state/stores.ts";
import { installFakeStorage } from "../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../test-fixtures/fake-websocket.ts";
import { configureGatewayConnection, getGatewayConnection } from "./gateway-connection.ts";
import { hasInspector, PaneInspector, PaneSelector, tabOf } from "./panes.tsx";
import type { Location, Route } from "./router.ts";

// Which tab a route belongs to and what the two side columns hold for it (spec §14.1).

describe("tabOf", () => {
  it("a bot's conversation and a room are the 对话 tab; every other route is its own tab", () => {
    expect(tabOf("")).toBe("home");
    expect(tabOf("bot")).toBe("home");
    expect(tabOf("room")).toBe("home");
    expect(tabOf("inbox")).toBe("inbox");
    expect(tabOf("activity")).toBe("activity");
    expect(tabOf("system")).toBe("system");
    expect(tabOf("settings")).toBe("settings");
  });
});

describe("hasInspector", () => {
  it("only 对话 has something for the details column so far", () => {
    expect(hasInspector("home")).toBe(true);
    expect(hasInspector("inbox")).toBe(false);
    expect(hasInspector("activity")).toBe(false);
    expect(hasInspector("system")).toBe(false);
    expect(hasInspector("settings")).toBe(false);
  });
});

let sockets: InstalledFakeWebSocket;

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
});

function at(route: Route, params: Record<string, string> = {}): Location {
  return { dir: "/", route, params, unknown: false };
}

function renderPane(
  node: React.ReactNode,
  seed?: (stores: ReturnType<typeof createAppStores>) => void,
) {
  const stores = createAppStores();
  seed?.(stores);
  return render(<StoresProvider value={stores}>{node}</StoresProvider>);
}

describe("the selector column", () => {
  it("the 对话 tab shows the bots and rooms to choose from", () => {
    renderPane(<PaneSelector route={at("")} />);
    expect(screen.getByTestId("conv-nav")).toBeTruthy();
  });

  it("another tab names itself for now (its selector comes with R38)", () => {
    renderPane(<PaneSelector route={at("inbox")} />);
    const placeholder = screen.getByTestId("pane-selector-inbox");
    expect(placeholder.textContent).toBe("Needs you");
    expect(screen.queryByTestId("conv-nav")).toBeNull();
  });
});

describe("the details column", () => {
  it("nothing is open in the 对话 tab: the overview", () => {
    renderPane(<PaneInspector route={at("")} />);
    expect(screen.getByTestId("inspector-overview")).toBeTruthy();
  });

  it("a bot's conversation: that bot", () => {
    renderPane(
      <PaneInspector route={at("bot", { id: "writer", session: "agent:writer:main" })} />,
      (stores) => {
        stores.bots.getState().agentList({
          bots: [{ id: "writer", name: "writer" }],
          defaultId: "writer",
        });
      },
    );
    expect(screen.getByTestId("inspector-bot")).toBeTruthy();
  });

  it("a room that is gone says so instead of drawing an empty column", () => {
    renderPane(<PaneInspector route={at("room", { id: "nope" })} />);
    const inspector = screen.getByTestId("inspector-room");
    expect(inspector.textContent).toBe("This room no longer exists.");
  });

  it("a room: its members, each one a link to that bot's conversation", () => {
    renderPane(<PaneInspector route={at("room", { id: "r1" })} />, (stores) => {
      stores.bots.getState().agentList({
        bots: [
          { id: "main", name: "总管" },
          { id: "writer", name: "writer" },
        ],
        defaultId: "main",
      });
      stores.coordination.setState({
        ...EMPTY_COORDINATION_STATE,
        loaded: true,
        rooms: [
          {
            id: "r1",
            name: "发布小组",
            memberAgentIds: ["main", "writer"],
            defaultAgentId: "writer",
            sessionKeys: {},
            createdAtMs: 1,
            updatedAtMs: 1,
          },
        ],
      });
    });
    const inspector = screen.getByTestId("inspector-room");
    expect(inspector.querySelector(".inspector__title")?.textContent).toBe("发布小组");
    const main = screen.getByTestId("inspector-member-main");
    expect(main.getAttribute("href")).toBe("/bot?id=main");
    expect(main.textContent).toContain("总管");
    expect(main.textContent).toContain("Idle");
    // The room's default bot wears the mark.
    expect(screen.getByTestId("inspector-member-writer").textContent).toContain("default");
    expect(main.textContent).not.toContain("default");
  });

  it("another tab has no details column yet", () => {
    const { container } = renderPane(<PaneInspector route={at("system")} />);
    expect(container.textContent).toBe("");
  });
});
