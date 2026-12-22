// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { i18n } from "../../i18n/index.ts";
import { useConnectionStore } from "../../state/connectionStore.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../state/stores.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { LogsSection } from "./logs/LogsSection.tsx";
import { OverviewSection } from "./overview/OverviewSection.tsx";

// §5.9: overview reads `health`, logs read `logs.tail`; both render what the gateway returned
// and offer a refresh that calls the same method again.

const HELLO = {
  type: "hello-ok" as const,
  protocol: 3,
  server: { version: "test" },
  features: { methods: [], events: [] },
};

let sockets: InstalledFakeWebSocket;
let stores: AppStores;
let calls: Array<{ method: string; params: unknown }>;

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  useConnectionStore.getState().reset();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  stores = createAppStores();
  calls = [];
});

function wireResponder(options: { health?: Record<string, unknown>; lines?: string[] } = {}) {
  const socket = sockets.last();
  socket.onSend = (raw: string) => {
    const frame = JSON.parse(raw) as {
      type?: string;
      id?: string;
      method?: string;
      params?: unknown;
    };
    if (frame.type === "req" && frame.method === "connect") {
      socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload: HELLO });
      return;
    }
    if (frame.type === "req" && frame.method === "health") {
      calls.push({ method: frame.method ?? "", params: frame.params });
      socket.receive({
        type: "res",
        id: frame.id ?? "",
        ok: true,
        payload:
          options.health ??
          ({
            ok: true,
            ts: Date.now(),
            durationMs: 5,
            channels: { feishu: { state: "connected" } },
            channelOrder: ["feishu"],
            channelLabels: { feishu: "Feishu" },
            heartbeatSeconds: 30,
            defaultAgentId: "main",
            agents: [
              {
                agentId: "main",
                name: "Main",
                isDefault: true,
                heartbeat: {},
                sessions: { count: 3 },
              },
            ],
            sessions: { path: "/s", count: 7, recent: [] },
          } as Record<string, unknown>),
      });
      return;
    }
    if (frame.type === "req" && frame.method === "cognitive.status") {
      calls.push({ method: frame.method ?? "", params: frame.params });
      socket.receive({
        type: "res",
        id: frame.id ?? "",
        ok: true,
        payload: {
          enabled: true,
          users: 2,
          domains: 3,
          avgTrust: 0.8,
          insights: 4,
          corrections: 1,
        },
      });
      return;
    }
    if (frame.type === "req" && frame.method === "doctor.memory.status") {
      calls.push({ method: frame.method ?? "", params: frame.params });
      socket.receive({
        type: "res",
        id: frame.id ?? "",
        ok: true,
        payload: { agentId: "main", provider: "local", embedding: { ok: true } },
      });
      return;
    }
    if (frame.type === "req" && frame.method === "logs.tail") {
      calls.push({ method: frame.method ?? "", params: frame.params });
      socket.receive({
        type: "res",
        id: frame.id ?? "",
        ok: true,
        payload: { cursor: 99, lines: options.lines ?? ["line-1", "line-2"] },
      });
      return;
    }
    socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload: { ok: true } });
  };
}

async function boot(node: React.ReactNode) {
  const view = render(<StoresProvider value={stores}>{node}</StoresProvider>);
  // The responder goes on the socket INSTANCE, which exists only after the render started
  // the connection.
  wireResponder();
  const socket = sockets.last();
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  await waitFor(() => {
    expect(socket.sentFrames().some((frame) => frame.method === "connect")).toBe(true);
  });
  await act(async () => {});
  return view;
}

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
});

describe("OverviewSection", () => {
  it("renders the health summary: version, channels, agents, session count", async () => {
    await boot(<OverviewSection />);
    await waitFor(() => {
      expect(screen.getByTestId("overview-channels").textContent).toContain("Feishu");
    });
    expect(screen.getByTestId("overview-sessions").textContent).toBe("7");
    expect(screen.getByTestId("overview-agents").textContent).toContain("Main");
    expect(calls.some((entry) => entry.method === "health")).toBe(true);
  });

  it("renders the subsystem strip and the live presence count", async () => {
    await boot(<OverviewSection />);
    await waitFor(() => {
      expect(screen.getByTestId("overview-subsystems")).toBeDefined();
    });
    expect(screen.getByTestId("overview-cognitive").textContent).toContain("2 users");
    expect(screen.getByTestId("overview-memory").textContent).toContain("local");
    expect(screen.getByTestId("overview-presence").textContent).toContain("—");
    await act(async () => {
      stores.dispatch({
        type: "event",
        event: "presence",
        seq: 1,
        payload: { presence: [{ deviceFamily: "operator" }, { deviceFamily: "launcher" }] },
      } as never);
    });
    await waitFor(() => {
      expect(screen.getByTestId("overview-presence").textContent).toContain("2 online");
    });
  });

  it("the refresh button calls health again", async () => {
    await boot(<OverviewSection />);
    await waitFor(() => {
      expect(screen.getByTestId("overview-refresh")).toBeDefined();
    });
    const before = calls.filter((entry) => entry.method === "health").length;
    fireEvent.click(screen.getByTestId("overview-refresh"));
    await waitFor(() => {
      expect(calls.filter((entry) => entry.method === "health").length).toBeGreaterThan(before);
    });
  });
});

describe("LogsSection", () => {
  it("renders the tail lines and refreshes on demand", async () => {
    await boot(<LogsSection />);
    await waitFor(() => {
      expect(screen.getByTestId("logs-lines").textContent).toContain("line-1");
    });
    expect(screen.getByTestId("logs-count").textContent).toContain("2");
    const before = calls.filter((entry) => entry.method === "logs.tail").length;
    fireEvent.click(screen.getByTestId("logs-refresh"));
    await waitFor(() => {
      expect(calls.filter((entry) => entry.method === "logs.tail").length).toBeGreaterThan(before);
    });
  });
});
