import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectErrorDetailCodes } from "../../../src/gateway/protocol/connect-error-details.js";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import {
  FakeWebSocket,
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../test-fixtures/fake-websocket.ts";
import { loadDeviceAuthToken, storeDeviceAuthToken } from "./device-auth.ts";
import { loadOrCreateDeviceIdentity } from "./device-identity.ts";
import {
  CONTROL_UI_DISPLAY_NAME,
  CONTROL_UI_OPERATOR_SCOPES,
  GatewayBrowserClient,
  GatewayRequestError,
  type GatewayConnectParams,
  type GatewayHelloOk,
} from "./gateway.ts";

const URL_UNDER_TEST = "ws://127.0.0.1:18796/";
const DEVICE_TOKEN_KEY = "kaijibot.control.token.v1:ws://127.0.0.1:18796";

const HELLO: GatewayHelloOk = {
  type: "hello-ok",
  protocol: 3,
  server: { version: "2026.12.17" },
  features: { methods: ["agents.list", "chat.send"], events: ["chat"] },
  auth: { deviceToken: "device-token-from-hello", role: "operator", scopes: ["operator.read"] },
};

let sockets: InstalledFakeWebSocket;
let local: InstalledStorage;
let session: InstalledStorage;
let client: GatewayBrowserClient | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("crypto", webcrypto);
  local = installFakeStorage("localStorage");
  session = installFakeStorage("sessionStorage");
  sockets = installFakeWebSocket();
});

afterEach(() => {
  client?.stop();
  client = null;
  sockets.restore();
  local.restore();
  session.restore();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// The connect plan awaits Web Crypto, so the `connect` frame is sent a few event-loop turns
// after open. Fake time alone does not carry it there: the key signing runs on the thread pool
// and its answer needs real loop turns, which a loaded machine delivers later than fake ticks
// (the 750 ms grace test failed twice that way in a full-suite run). So every tick also gives
// the loop one real turn — through the setImmediate captured before the fake timers replace it.
const realSetImmediate = globalThis.setImmediate;

async function untilSent(socket: FakeWebSocket, count: number) {
  for (let i = 0; i < 2000 && socket.sent.length < count; i += 1) {
    await vi.advanceTimersByTimeAsync(1);
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  }
  expect(socket.sent.length).toBeGreaterThanOrEqual(count);
}

function connectFrameOf(socket: FakeWebSocket) {
  const frame = socket.lastSentFrame as unknown as {
    id: string;
    method: string;
    params: GatewayConnectParams;
  };
  expect(frame.method).toBe("connect");
  return frame;
}

function start(overrides: Partial<ConstructorParameters<typeof GatewayBrowserClient>[0]> = {}) {
  client = new GatewayBrowserClient({ url: URL_UNDER_TEST, ...overrides });
  client.start();
  const socket = sockets.last();
  socket.open();
  return socket;
}

async function handshake(socket: FakeWebSocket, reply: "ok" | "error" = "ok") {
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "nonce-1" } });
  await untilSent(socket, 1);
  const frame = connectFrameOf(socket);
  socket.receive(
    reply === "ok"
      ? { type: "res", id: frame.id, ok: true, payload: HELLO }
      : {
          type: "res",
          id: frame.id,
          ok: false,
          error: {
            code: "UNAUTHORIZED",
            message: "pairing required",
            details: { code: ConnectErrorDetailCodes.PAIRING_REQUIRED },
          },
        },
  );
  return frame.params;
}

describe("GatewayBrowserClient (copied from the old UI)", () => {
  it("claims the identity the gateway and the launcher expect", async () => {
    const onHello = vi.fn();
    const socket = start({ token: "shared-token", onHello });
    const params = await handshake(socket);

    expect(params.client.id).toBe("kaijibot-control-ui");
    expect(params.client.mode).toBe("webchat");
    // `platform` is whatever the browser reports (Launcher contract: no deviceFamily claim).
    expect(params.client.platform).toBe(navigator.platform ?? "web");
    expect("deviceFamily" in params.client).toBe(false);
    // Paired under this name: without one the gateway's devices list shows a device id.
    expect(params.client.displayName).toBe(CONTROL_UI_DISPLAY_NAME);
    expect(params.role).toBe("operator");
    expect(params.scopes).toEqual([...CONTROL_UI_OPERATOR_SCOPES]);
    expect(params.minProtocol).toBe(3);
    expect(params.maxProtocol).toBe(3);
    expect(params.caps).toContain("tool-events");
    // Declared since 2026-12-27: `chat` deltas come as the new words and their offset, and the
    // per-token `agent` assistant event is not sent.
    expect(params.caps).toContain("chat-deltas");
    // Declared since 2026-12-28: the client reads the `withheld` count on a numbered frame and
    // passes over the events it names before it reads a gap — so the gateway tells it.
    expect(params.caps).toContain("withheld");
    expect(params.auth?.token).toBe("shared-token");
    expect(params.device?.nonce).toBe("nonce-1");

    // The signature comes from the browser profile's Ed25519 identity.
    const identity = await loadOrCreateDeviceIdentity();
    expect(params.device?.id).toBe(identity.deviceId);
    expect(params.device?.publicKey).toBe(identity.publicKey);
    expect(params.device?.signature.length).toBeGreaterThan(80);

    expect(onHello).toHaveBeenCalledWith(HELLO);
    // The device token of the hello is kept in the device auth store for the next connection
    // (Launcher contract, device auth) — not in the tab's gateway-token entry.
    expect(
      (await loadDeviceAuthToken({ deviceId: identity.deviceId, role: "operator" }))?.token,
    ).toBe("device-token-from-hello");
    expect(session.storage.getItem(DEVICE_TOKEN_KEY)).toBeNull();
  });

  it("without a challenge it sends connect after the 750 ms grace, with an empty nonce", async () => {
    const socket = start();
    await vi.advanceTimersByTimeAsync(700);
    expect(socket.sent).toHaveLength(0);
    await untilSent(socket, 1);
    expect(connectFrameOf(socket).params.device?.nonce).toBe("");
  });

  it("reports a gap in the global seq exactly once", async () => {
    const onGap = vi.fn();
    const onEvent = vi.fn();
    const socket = start({ onGap, onEvent });
    const event = (seq?: number) => ({
      type: "event",
      event: "health",
      payload: { ok: true },
      ...(seq === undefined ? {} : { seq }),
    });
    socket.receive(event(1));
    socket.receive(event(2));
    socket.receive(event(5));
    expect(onGap).toHaveBeenCalledTimes(1);
    expect(onGap).toHaveBeenCalledWith({ expected: 3, received: 5 });
    socket.receive(event(6));
    socket.receive(event(3)); // a late frame is not a gap
    socket.receive(event()); // targeted events carry no seq
    expect(onGap).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledTimes(6);
  });

  // An event the gateway left out of this connection on purpose — the per-token `agent` event
  // a `chat-deltas` client asked not to get — is not a miss. The next frame says how many came
  // before it (chat-parity C8, 2026-12-28): until it did, every delta read as a gap and the UI
  // re-pulled five lists per tick.
  it("a gap the frame says was withheld from this connection is no gap", async () => {
    const onGap = vi.fn();
    const socket = start({ onGap });
    const event = (seq: number, withheld?: number) => ({
      type: "event",
      event: "chat",
      payload: { ok: true },
      seq,
      ...(withheld === undefined ? {} : { withheld }),
    });
    socket.receive(event(1));
    socket.receive(event(3, 1));
    expect(onGap).not.toHaveBeenCalled();
    // Two withheld, then two really missing: the hole is between 5 and 9.
    socket.receive(event(9, 2));
    expect(onGap).toHaveBeenCalledTimes(1);
    expect(onGap).toHaveBeenCalledWith({ expected: 6, received: 9 });
    socket.receive(event(10));
    expect(onGap).toHaveBeenCalledTimes(1);
  });

  it("routes each response to its request and rejects with the gateway error", async () => {
    const socket = start();
    const ok = client?.request("agents.list", { x: 1 });
    await untilSent(socket, 1);
    const first = socket.lastSentFrame as unknown as {
      id: string;
      method: string;
      params: unknown;
    };
    expect(first.method).toBe("agents.list");
    expect(first.params).toEqual({ x: 1 });

    const failing = client?.request("sessions.delete", {});
    await untilSent(socket, 2);
    const second = socket.lastSentFrame as unknown as { id: string };
    expect(second.id).not.toBe(first.id);

    socket.receive({ type: "res", id: first.id, ok: true, payload: { defaultId: "main" } });
    socket.receive({
      type: "res",
      id: second.id,
      ok: false,
      error: { code: "NOT_FOUND", message: "no such session" },
    });
    await expect(ok).resolves.toEqual({ defaultId: "main" });
    await expect(failing).rejects.toMatchObject({ gatewayCode: "NOT_FOUND" });
    await expect(failing).rejects.toBeInstanceOf(GatewayRequestError);
  });

  it("with autoReconnect off it does not reconnect by itself; start() connects again", async () => {
    const onClose = vi.fn();
    const socket = start({ autoReconnect: false, onClose });
    await handshake(socket);
    socket.dropped(1006, "gone");
    expect(onClose).toHaveBeenCalledWith({ code: 1006, reason: "gone", error: undefined });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets.count()).toBe(1);
    expect(client?.willRetryWithDeviceToken).toBe(false);

    client?.start();
    expect(sockets.count()).toBe(2);
    expect(sockets.last().url).toBe(URL_UNDER_TEST);
  });

  it("keeps the old reconnect behavior when autoReconnect is not set", async () => {
    const socket = start();
    socket.dropped(1006, "gone");
    await vi.advanceTimersByTimeAsync(700);
    expect(sockets.count()).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(sockets.count()).toBe(2);
  });

  it("does not reconnect after a non-recoverable auth failure", async () => {
    const onClose = vi.fn();
    const socket = start({ onClose });
    await handshake(socket, "error");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose.mock.calls[0]?.[0].error.code).toBe("UNAUTHORIZED");
    expect(sockets.count()).toBe(1);
  });

  it("still retries once with the cached device token after a token mismatch", async () => {
    const identity = await loadOrCreateDeviceIdentity();
    storeDeviceAuthToken({
      deviceId: identity.deviceId,
      role: "operator",
      token: "device-token-from-last-time",
      scopes: ["operator.read"],
    });
    const socket = start({ autoReconnect: false, token: "rotated-shared-token" });
    socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "nonce-1" } });
    await untilSent(socket, 1);
    const first = connectFrameOf(socket);
    expect(first.params.auth?.deviceToken).toBeUndefined();
    socket.receive({
      type: "res",
      id: first.id,
      ok: false,
      error: {
        code: "UNAUTHORIZED",
        message: "token mismatch",
        details: {
          code: ConnectErrorDetailCodes.AUTH_TOKEN_MISMATCH,
          canRetryWithDeviceToken: true,
        },
      },
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(client?.willRetryWithDeviceToken).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets.count()).toBe(2);

    const second = sockets.last();
    second.open();
    second.receive({ type: "event", event: "connect.challenge", payload: { nonce: "nonce-2" } });
    await untilSent(second, 1);
    const retry = connectFrameOf(second);
    expect(retry.params.device?.nonce).toBe("nonce-2");
    expect(retry.params.auth?.token).toBe("rotated-shared-token");
    expect(retry.params.auth?.deviceToken).toBe("device-token-from-last-time");

    // The retry is refused too: that is final, the owner has to stop.
    second.receive({
      type: "res",
      id: retry.id,
      ok: false,
      error: {
        code: "UNAUTHORIZED",
        message: "token mismatch",
        details: { code: ConnectErrorDetailCodes.AUTH_TOKEN_MISMATCH },
      },
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets.count()).toBe(2);
    expect(client?.willRetryWithDeviceToken).toBe(false);
  });
});

// U3 (.goal/SPEC-needs-you-activity.md §3): the Control UI's connect frame carries the chosen
// user (U2's `user?: { id }`), and nothing when no one is remembered.
describe("GatewayBrowserClient — the Control UI user", () => {
  it("the connect frame carries user when one is given, and omits the key otherwise", async () => {
    const named = start({ user: { id: "kaiji" } });
    const params = await handshake(named);
    expect(params.user).toEqual({ id: "kaiji" });
    client?.stop();
    client = null;
    sockets.reset();

    const plain = start();
    const plainParams = await handshake(plain);
    expect("user" in plainParams).toBe(false);
  });
});
