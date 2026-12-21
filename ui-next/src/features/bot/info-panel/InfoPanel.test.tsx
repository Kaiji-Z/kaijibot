// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configureGatewayConnection,
  getGatewayConnection,
} from "../../../app/gateway-connection.ts";
import { appRouter } from "../../../app/router.ts";
import type { RunView } from "../../../domain/types.ts";
import { i18n } from "../../../i18n/index.ts";
import { EMPTY_COORDINATION_STATE } from "../../../state/coordinationStore.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores } from "../../../state/stores.ts";
import { installFakeStorage } from "../../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../../test-fixtures/fake-websocket.ts";
import { InfoPanel } from "./InfoPanel.tsx";

// T2.7 acceptance: four tabs; 概况 shows the model, the config-read channel binding and the
// last runs; 协调 lists the bot's handoffs, rooms and subtask lanes (T4.5); 其他对话 lists the
// bot's non-main sessions and navigates with session= on click; 用量 renders the live
// sessions.usage shape. The requests go through the fake-socket handshake, like the page
// itself does (R10b: no requests before hello).

let sockets: InstalledFakeWebSocket;

const run = (over: Partial<RunView> = {}): RunView => ({
  runId: "r1",
  sessionKey: "agent:main:main",
  startedAt: Date.now() - 60_000,
  endedAt: Date.now() - 30_000,
  state: "done",
  steps: [],
  children: [],
  ...over,
});

const RESPONSES: Record<string, unknown> = {
  // sessions.list {agentId} is server-scoped to that bot: only its own sessions come back.
  "sessions.list": {
    sessions: [
      { key: "agent:main:main" },
      { key: "agent:main:subagent:abc", displayName: "research" },
    ],
  },
  "sessions.usage": {
    sessions: [
      {
        key: "agent:main:main",
        usage: {
          totalTokens: 43_208,
          totalCost: 0.0014,
          dailyBreakdown: [
            { date: "2026-12-19", tokens: 100, cost: 0.0001 },
            { date: "2026-12-20", tokens: 43_208, cost: 0.0014 },
          ],
        },
      },
    ],
  },
  // The real `agents.list` is an ARRAY of {id, …} entries (session-utils.ts) — the fixture
  // used to model an object keyed by bot id, a shape the gateway never sends.
  "config.get": { agents: { list: [{ id: "main", bindings: { feishu: { appId: "x" } } }] } },
};

async function handshakeAndAnswer() {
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
  await answerPending();
}

/** Answers every still-unanswered request frame with the canned payload. */
const answeredIds = new Set<string>();

async function answerPending() {
  const socket = sockets.last();
  for (const frame of socket.sentFrames() as Array<{ id: string; method?: string }>) {
    if (frame.method && RESPONSES[frame.method] && !answeredIds.has(frame.id)) {
      answeredIds.add(frame.id);
      socket.receive({
        type: "res",
        id: frame.id,
        ok: true,
        payload: RESPONSES[frame.method]!,
      });
    }
  }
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
  answeredIds.clear();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  getGatewayConnection().start(); // the page owns the connection; the panel only uses it
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
});

describe("InfoPanel", () => {
  it("概况 shows the model, the config-read channel binding, and the recent runs", async () => {
    render(
      <InfoPanel
        botId="main"
        sessionKey="agent:main:main"
        bot={{ id: "main", name: "main", model: "zai/glm-5.3-flash" }}
        runs={[run()]}
      />,
    );
    await handshakeAndAnswer();
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByTestId("info-overview").textContent).toContain("zai/glm-5.3-flash");
    await waitFor(() => {
      expect(screen.getByTestId("info-overview").textContent).toContain("bound");
    });
    expect(screen.getAllByTestId("info-run")).toHaveLength(1);
    expect(screen.getByTestId("info-run").textContent).toContain("Done");
    expect(sentMethods()).toContain("config.get");
  });

  it("协调 lists this bot's handoffs, rooms and subtask lanes (T4.5)", () => {
    const stores = createAppStores();
    stores.coordination.setState(() => ({
      ...EMPTY_COORDINATION_STATE,
      loaded: true,
      coordinatorAgentId: null,
      rooms: [
        {
          id: "r1",
          name: "发布小组",
          memberAgentIds: ["main", "writer"],
          defaultAgentId: "main",
          sessionKeys: { main: "agent:main:room-r1", writer: "agent:writer:room-r1" },
          createdAtMs: 1,
          updatedAtMs: 1,
        },
      ],
      handoffs: [
        {
          id: "h1",
          fromAgentId: "main",
          toAgentId: "writer",
          message: "任务",
          status: "done",
          createdAtMs: 1,
        },
        {
          id: "h2",
          toAgentId: "main",
          message: "回来",
          status: "queued",
          createdAtMs: 2,
        },
      ],
    }));
    stores.bots.getState().agentList({
      bots: [
        { id: "main", name: "main" },
        { id: "writer", name: "writer" },
      ],
      defaultId: "main",
    });
    stores.bots.setState((state) => ({
      ...state,
      runs: {
        r9: run({
          runId: "r9",
          botId: "main",
          sessionKey: "agent:main:subagent:abc",
          state: "running",
          endedAt: undefined,
        }),
      },
    }));
    render(
      <StoresProvider value={stores}>
        <InfoPanel botId="main" sessionKey="agent:main:main" runs={[]} />
      </StoresProvider>,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Coordination" }));
    const tab = screen.getByTestId("info-coordination");
    // The sent handoff (named), the received one, the room and the spawned-subtask lane.
    expect(tab.textContent).toContain("writer");
    expect(screen.getByTestId("info-coord-sent")).toBeDefined();
    expect(screen.getByTestId("info-coord-received")).toBeDefined();
    expect(screen.getByTestId("info-coord-room").textContent).toContain("发布小组");
    expect(screen.getByTestId("info-coord-lane")).toBeDefined();
  });

  it("其他对话 lists the non-main sessions and navigates with session= on click", async () => {
    const navigate = vi.spyOn(appRouter, "navigate").mockImplementation(() => {});
    render(<InfoPanel botId="main" sessionKey="agent:main:main" runs={[]} />);
    await handshakeAndAnswer();
    fireEvent.click(screen.getByRole("tab", { name: "Other threads" }));
    await answerPending();
    await waitFor(() => {
      expect(screen.getAllByTestId("info-thread")).toHaveLength(1);
    });
    fireEvent.click(screen.getByTestId("info-thread"));
    expect(navigate).toHaveBeenCalledWith("bot", {
      id: "main",
      session: "agent:main:subagent:abc",
    });
    navigate.mockRestore();
  });

  it("用量 renders the session's tokens, cost and the daily tail", async () => {
    render(<InfoPanel botId="main" sessionKey="agent:main:main" runs={[]} />);
    await handshakeAndAnswer();
    fireEvent.click(screen.getByRole("tab", { name: "Usage" }));
    await answerPending();
    await waitFor(() => {
      expect(screen.getByTestId("info-usage").textContent).toContain("43.2k");
    });
    expect(screen.getByTestId("info-usage").textContent).toContain("$0.0014");
    expect(screen.getAllByTestId("info-usage-day")).toHaveLength(2);
    const usageFrame = sockets
      .last()
      .sentFrames()
      .find((frame) => (frame as { method?: string }).method === "sessions.usage") as {
      params?: { key?: string };
    };
    expect(usageFrame.params?.key).toBe("agent:main:main");
  });
});
