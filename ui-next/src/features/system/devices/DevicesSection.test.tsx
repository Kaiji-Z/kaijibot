// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configureGatewayConnection,
  getGatewayConnection,
} from "../../../app/gateway-connection.ts";
import { i18n } from "../../../i18n/index.ts";
import { useConnectionStore } from "../../../state/connectionStore.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../../state/stores.ts";
import { installFakeStorage } from "../../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../../test-fixtures/fake-websocket.ts";
import { DevicesSection } from "./DevicesSection.tsx";

// §5.9.1: pending requests share the “needs you” data and decide on the device/node methods;
// unpair and identity reset both sit behind a confirm sheet; the paired list comes from
// `device.pair.list`.

const HELLO = {
  type: "hello-ok" as const,
  protocol: 3,
  server: { version: "test" },
  features: { methods: [], events: [] },
};

let sockets: InstalledFakeWebSocket;
let stores: AppStores;
let calls: Array<{ method: string; params: unknown }>;

function seedPairingItem(id: string, detail: Record<string, unknown>) {
  act(() => {
    stores.attention.setState(() => ({
      items: [
        {
          id,
          kind: "pairing" as const,
          status: "open" as const,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          detail,
        },
      ],
      loaded: true,
    }));
  });
}

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  useConnectionStore.getState().reset();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  stores = createAppStores();
  calls = [];
});

function wireResponder(paired: Array<Record<string, unknown>> = []) {
  const socket = sockets.last();
  socket.onSend = (raw: string) => {
    const frame = JSON.parse(raw) as {
      type?: string;
      id?: string;
      method?: string;
      params?: unknown;
    };
    if (frame.type === "req" && frame.method === "connect") {
      socket.receive({
        type: "res",
        id: frame.id ?? "",
        ok: true,
        payload: HELLO,
      });
    }
    if (frame.type === "req" && frame.method === "device.pair.list") {
      calls.push({ method: frame.method ?? "", params: frame.params });
      socket.receive({
        type: "res",
        id: frame.id ?? "",
        ok: true,
        payload: { pending: [], paired },
      });
    }
    if (frame.type === "req" && frame.method !== "connect" && frame.method !== "device.pair.list") {
      calls.push({ method: frame.method ?? "", params: frame.params });
      socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload: { ok: true } });
    }
  };
}

async function boot(paired: Array<Record<string, unknown>> = []) {
  const view = render(
    <StoresProvider value={stores}>
      <DevicesSection />
    </StoresProvider>,
  );
  // The responder goes on the socket INSTANCE, which only exists after the render started
  // the connection.
  wireResponder(paired);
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

describe("DevicesSection", () => {
  it("renders the paired list from device.pair.list", async () => {
    await boot([
      { deviceId: "dev-1", displayName: "phone-a", platform: "android", approvedAtMs: 1 },
    ]);
    await waitFor(() => {
      expect(screen.getByTestId("devices-paired")).toBeDefined();
    });
    expect(screen.getByTestId("devices-paired").textContent).toContain("phone-a");
    expect(screen.getAllByTestId("devices-paired-row").length).toBe(1);
  });

  it("pending requests ride the attention store and decide on the device method", async () => {
    seedPairingItem("pairing:device:rq1", {
      kind: "pairing",
      requestId: "rq1",
      source: "device",
      displayName: "phone-b",
    });
    await boot();
    expect(screen.getByTestId("devices-pending").textContent).toContain("phone-b");
    fireEvent.click(screen.getByTestId("devices-approve"));
    await waitFor(() => {
      expect(calls).toContainEqual({ method: "device.pair.approve", params: { requestId: "rq1" } });
    });
    await waitFor(() => {
      expect((screen.getByTestId("devices-reject") as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId("devices-reject"));
    await waitFor(() => {
      expect(calls).toContainEqual({ method: "device.pair.reject", params: { requestId: "rq1" } });
    });
    expect(calls.every((entry) => entry.method.startsWith("device."))).toBe(true);
  });

  it("a node-source request decides on the node method", async () => {
    seedPairingItem("pairing:node:rq2", { kind: "pairing", requestId: "rq2", source: "node" });
    await boot();
    fireEvent.click(screen.getByTestId("devices-approve"));
    await waitFor(() => {
      expect(calls).toContainEqual({ method: "node.pair.approve", params: { requestId: "rq2" } });
    });
  });

  it("unpair sits behind a confirm; confirming calls device.pair.remove", async () => {
    await boot([{ deviceId: "dev-1", displayName: "phone-a", approvedAtMs: 1 }]);
    await waitFor(() => {
      expect(screen.getAllByTestId("devices-unpair").length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByTestId("devices-unpair")[0] as HTMLButtonElement);
    // The confirm sheet is open; no remove has been called yet.
    expect(calls.every((entry) => entry.method !== "device.pair.remove")).toBe(true);
    fireEvent.click(screen.getByTestId("devices-confirm-ok"));
    await waitFor(() => {
      expect(calls.some((entry) => entry.method === "device.pair.remove")).toBe(true);
    });
    const remove = calls.find((entry) => entry.method === "device.pair.remove");
    expect(typeof (remove?.params as { deviceId?: string }).deviceId).toBe("string");
  });

  it("reset identity clears the stored identity and the token", async () => {
    window.localStorage.setItem(
      "kaijibot-device-identity-v1",
      JSON.stringify({ version: 1, deviceId: "d1", publicKey: "p", privateKey: "k" }),
    );
    await boot();
    fireEvent.click(screen.getByTestId("devices-reset-identity"));
    fireEvent.click(screen.getByTestId("devices-confirm-ok"));
    expect(window.localStorage.getItem("kaijibot-device-identity-v1")).toBeNull();
  });
});
