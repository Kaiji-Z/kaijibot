// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=coordination"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configureGatewayConnection,
  getGatewayConnection,
} from "../../../app/gateway-connection.ts";
import { i18n } from "../../../i18n/index.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores } from "../../../state/stores.ts";
import { installFakeStorage } from "../../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../../test-fixtures/fake-websocket.ts";
import { CoordinationSection } from "./CoordinationSection.tsx";

// §7.7: the two switches write the exact config keys, confirm first, and re-read afterwards.
// The accepted shapes come from src/agents/tools/sessions-access.ts (allow: ["*"]) and
// subagent-spawn.ts (allowAgents: ["*"]).

let sockets: InstalledFakeWebSocket;

/** The config the fake gateway answers config.get with (mutated when a patch lands). */
let diskConfig: Record<string, unknown>;

const sentMethods = () =>
  sockets
    .last()
    .sentFrames()
    .map((frame) => (frame as { method?: string }).method ?? frame.event);

function answer(method: string, payload: unknown) {
  const socket = sockets.last();
  const frame = socket
    .sentFrames()
    .filter((candidate) => (candidate as { method?: string }).method === method)
    .at(-1) as { id: string } | undefined;
  if (!frame) {
    throw new Error(`no ${method} frame to answer`);
  }
  socket.receive({ type: "res", id: frame.id, ok: true, payload });
}

async function handshake() {
  const socket = sockets.last();
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  await waitFor(() => {
    expect(sentMethods()).toContain("connect");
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

/** Answers every unanswered config.get with the current disk config (snapshot + hash). */
function answerGets() {
  const socket = sockets.last();
  const answered = new Set<string>();
  for (const frame of socket.sentFrames()) {
    const typed = frame as { id?: string; method?: string };
    if (typed.method !== "config.get" || !typed.id || answered.has(typed.id)) {
      continue;
    }
    answered.add(typed.id);
    socket.receive({
      type: "res",
      id: typed.id,
      ok: true,
      payload: {
        exists: true,
        valid: true,
        hash: "h1",
        resolved: structuredClone(diskConfig),
      },
    });
  }
}

function lastFrame(method: string): { params?: Record<string, unknown> } | undefined {
  return sockets
    .last()
    .sentFrames()
    .filter((frame) => (frame as { method?: string }).method === method)
    .at(-1) as { params?: Record<string, unknown> } | undefined;
}

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("zh-CN");
  diskConfig = {
    agents: { defaults: { subagents: { allowAgents: [] } } },
    tools: { agentToAgent: { enabled: false } },
  };
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
});

function renderSection() {
  const stores = createAppStores();
  render(
    <StoresProvider value={stores}>
      <CoordinationSection />
    </StoresProvider>,
  );
  return stores;
}

describe("CoordinationSection", () => {
  it("reads both switches as off by default, then writes allowAgents=[*] after confirm", async () => {
    renderSection();
    await handshake();
    await waitFor(() => expect(sentMethods()).toContain("config.get"));
    answerGets();
    await waitFor(() => {
      expect(screen.getByTestId("coord-toggle-spawn").textContent).toBe("已关闭");
    });
    expect(screen.getByTestId("coord-toggle-send").textContent).toBe("已关闭");

    // The toggle opens the confirm sheet; nothing is written before it.
    fireEvent.click(screen.getByTestId("coord-toggle-spawn"));
    expect(screen.getByTestId("coord-confirm")).toBeDefined();
    expect(sentMethods()).not.toContain("config.patch");
    fireEvent.click(screen.getByTestId("coord-confirm"));
    await waitFor(() => expect(sentMethods()).toContain("config.patch"));
    const patch = lastFrame("config.patch")!;
    expect(patch.params?.baseHash).toBe("h1");
    const raw = JSON.parse(String(patch.params?.raw));
    expect(raw.agents.defaults.subagents.allowAgents).toEqual(["*"]);
    // The write resolves first; the component then fires the read-back in a microtask.
    answer("config.patch", {});
    await act(async () => {});

    // The fake gateway applied the merge patch; the read-back confirms it.
    diskConfig = structuredClone(raw);
    answerGets();
    await act(async () => {});
    await waitFor(() => {
      expect(screen.getByTestId("coord-toggle-spawn").textContent).toBe("已打开");
    });
    expect(screen.getByTestId("coord-toggle-send").textContent).toBe("已关闭");
  });

  it("the send switch writes enabled=true with allow=[*], and off writes enabled=false", async () => {
    renderSection();
    await handshake();
    await waitFor(() => expect(sentMethods()).toContain("config.get"));
    answerGets();
    await waitFor(() => {
      expect(screen.getByTestId("coord-toggle-send").textContent).toBe("已关闭");
    });
    fireEvent.click(screen.getByTestId("coord-toggle-send"));
    fireEvent.click(screen.getByTestId("coord-confirm"));
    await waitFor(() => expect(sentMethods()).toContain("config.patch"));
    const on = JSON.parse(String(lastFrame("config.patch")!.params?.raw));
    expect(on.tools.agentToAgent.enabled).toBe(true);
    expect(on.tools.agentToAgent.allow).toEqual(["*"]);
    answer("config.patch", {});
    await act(async () => {});
    diskConfig = structuredClone(on);
    answerGets();
    await act(async () => {});
    await waitFor(() => {
      expect(screen.getByTestId("coord-toggle-send").textContent).toBe("已打开");
    });

    fireEvent.click(screen.getByTestId("coord-toggle-send"));
    fireEvent.click(screen.getByTestId("coord-confirm"));
    await waitFor(() => {
      const patches = sockets
        .last()
        .sentFrames()
        .filter((frame) => (frame as { method?: string }).method === "config.patch");
      expect(patches.length).toBeGreaterThanOrEqual(2);
    });
    const off = JSON.parse(String(lastFrame("config.patch")!.params?.raw));
    expect(off.tools.agentToAgent.enabled).toBe(false);
    // An explicit allow stays (harmless while enabled=false) — the switch only flips enabled.
    expect(off.tools.agentToAgent.allow).toBeUndefined();
    answer("config.patch", {});
    diskConfig = structuredClone({ tools: { agentToAgent: { enabled: false } } });
    answerGets();
  });
});
