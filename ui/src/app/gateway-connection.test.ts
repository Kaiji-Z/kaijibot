import { describe, expect, it } from "vitest";
import type {
  GatewayBrowserClientOptions,
  GatewayEventFrame,
  GatewayHelloOk,
} from "../gateway/gateway.ts";
import { createConnectionStore } from "../state/connectionStore.ts";
import {
  CONNECTION_GAP_EVENT,
  CONNECTION_LOST_EVENT,
  GatewayConnection,
  readShutdownNotice,
  type GatewayClientLike,
} from "./gateway-connection.ts";
import { computeReconnectDelayMs } from "./reconnect-backoff.ts";

const HELLO: GatewayHelloOk = {
  type: "hello-ok",
  protocol: 3,
  server: { version: "2026.12.17" },
  features: {
    methods: ["agents.list", "sessions.list", "attention.list", "coordination.get"],
    events: ["chat", "tick", "shutdown"],
  },
  auth: { role: "operator", scopes: ["operator.admin"] },
};

type FakeTimer = {
  run: () => void;
  delayMs: number;
  kind: string;
  cancelled: boolean;
  fired: boolean;
};
type FakeClient = Omit<GatewayClientLike, "willRetryWithDeviceToken"> & {
  options: GatewayBrowserClientOptions;
  startCount: number;
  stopCount: number;
  /** Mutable here so that a test can say the client is retrying with its device token. */
  willRetryWithDeviceToken: boolean;
};

function createHarness(
  random = () => 0.5,
  overrides: { loadUser?: () => string | null; clearUser?: () => boolean } = {},
) {
  const store = createConnectionStore();
  const clients: FakeClient[] = [];
  const timers: FakeTimer[] = [];
  const emitted: GatewayEventFrame[] = [];
  const hellos: GatewayHelloOk[] = [];
  let token = "tab-token";
  const connection = new GatewayConnection({
    gatewayUrl: "ws://127.0.0.1:18796/",
    store,
    emit: (frame) => emitted.push(frame),
    onHello: (hello) => hellos.push(hello),
    createClient: (options) => {
      const client: FakeClient = {
        options,
        startCount: 0,
        stopCount: 0,
        willRetryWithDeviceToken: false,
        async request<T>(method: string): Promise<T> {
          return { ok: true, method } as T;
        },
        start() {
          this.startCount += 1;
        },
        stop() {
          this.stopCount += 1;
        },
      };
      clients.push(client);
      return client;
    },
    schedule: (callback, delayMs, kind) => {
      const timer: FakeTimer = { run: callback, delayMs, kind, cancelled: false, fired: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    random,
    computeDelayMs: computeReconnectDelayMs,
    loadToken: () => token,
    ...overrides,
  });
  const pendingTimers = () => timers.filter((timer) => !timer.cancelled && !timer.fired);
  const fireKind = (kind: string) => {
    for (const timer of pendingTimers().filter((timer) => timer.kind === kind)) {
      timer.fired = true;
      timer.run();
    }
  };
  const last = () => clients[clients.length - 1] as FakeClient;
  const callbacks = () => last().options;
  return {
    connection,
    store,
    clients,
    timers,
    emitted,
    hellos,
    pendingTimers,
    /** Lets the backoff timers of the pending retries run. */
    fireRetries: () => fireKind("retry"),
    /** Lets the attempt timeouts run: the in-flight attempt brought no hello in time. */
    fireAttemptTimeouts: () => fireKind("attempt-timeout"),
    last,
    callbacks,
    setToken: (value: string) => {
      token = value;
    },
  };
}

const dropped = () => ({ code: 1006, reason: "gone" });

describe("GatewayConnection", () => {
  it("goes idle → connecting → connected on hello and records what the gateway said", () => {
    const h = createHarness();
    expect(h.store.getState().status).toBe("idle");
    h.connection.start();
    h.connection.start();
    expect(h.clients).toHaveLength(1);
    expect(h.store.getState()).toMatchObject({
      status: "connecting",
      gatewayUrl: "ws://127.0.0.1:18796/",
    });
    expect(h.last().startCount).toBe(1);
    expect(h.last().options).toMatchObject({
      url: "ws://127.0.0.1:18796/",
      token: "tab-token",
      clientName: "kaijibot-control-ui",
      mode: "webchat",
      autoReconnect: false,
    });
    expect(h.timers).toMatchObject([{ kind: "attempt-timeout", delayMs: 10_000 }]);

    h.callbacks().onHello?.(HELLO);
    expect(h.store.getState()).toMatchObject({
      status: "connected",
      serverVersion: "2026.12.17",
      capabilities: { attention: true, coordination: true },
      reconnectAttempt: 0,
      nextRetryMs: null,
    });
    expect(h.store.getState().methods).toContain("attention.list");
    expect(h.hellos).toEqual([HELLO]);
    expect(h.connection.connected).toBe(true);
    expect(h.pendingTimers()).toHaveLength(0);
  });

  it("a hello disarms the attempt timeout, so one already due cannot cut a live connection", () => {
    const h = createHarness();
    h.connection.start();
    const armed = h.timers[0];
    expect(armed?.cancelled).toBe(false);
    h.callbacks().onHello?.(HELLO);
    expect(armed?.cancelled).toBe(true);
    armed?.run();
    expect(h.store.getState().status).toBe("connected");
    expect(h.last().stopCount).toBe(0);
    expect(h.pendingTimers()).toHaveLength(0);
  });

  it("cuts an attempt that brings no hello in time, and the backoff goes on", () => {
    const h = createHarness();
    h.connection.start();
    const cut = h.last();
    h.fireAttemptTimeouts();
    expect(cut.stopCount).toBe(1);
    expect(h.store.getState()).toMatchObject({
      status: "reconnecting",
      reconnectAttempt: 1,
      nextRetryMs: 1000,
      lastError: "disconnected (0): connect attempt timed out",
      lastErrorCode: null,
    });

    // The close event of the cut client arrives later and is nobody's.
    cut.options.onClose?.(dropped());
    expect(h.store.getState().reconnectAttempt).toBe(1);
    expect(h.pendingTimers()).toMatchObject([{ kind: "retry", delayMs: 1000 }]);

    h.fireRetries();
    expect(h.clients).toHaveLength(2);
    expect(h.pendingTimers()).toMatchObject([{ kind: "attempt-timeout" }]);
    h.callbacks().onHello?.(HELLO);
    expect(h.store.getState().status).toBe("connected");
    expect(h.pendingTimers()).toHaveLength(0);
  });

  it("reconnects with the backoff sequence, and the counter starts over after a hello", () => {
    const h = createHarness();
    h.connection.start();
    h.callbacks().onHello?.(HELLO);

    const expected = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
    expected.forEach((delayMs, index) => {
      h.callbacks().onClose?.(dropped());
      expect(h.store.getState()).toMatchObject({
        status: "reconnecting",
        reconnectAttempt: index + 1,
        nextRetryMs: delayMs,
        lastError: "disconnected (1006): gone",
      });
      expect(h.pendingTimers()).toMatchObject([{ kind: "retry", delayMs }]);
      h.fireRetries();
      // The retry is in flight: still lost, no countdown; only its attempt timeout is armed.
      expect(h.store.getState()).toMatchObject({ status: "reconnecting", nextRetryMs: null });
      expect(h.pendingTimers()).toMatchObject([{ kind: "attempt-timeout" }]);
      expect(h.clients).toHaveLength(index + 2);
    });

    h.callbacks().onHello?.(HELLO);
    expect(h.store.getState()).toMatchObject({
      status: "connected",
      reconnectAttempt: 0,
      lastError: null,
    });
    h.callbacks().onClose?.(dropped());
    expect(h.store.getState()).toMatchObject({ reconnectAttempt: 1, nextRetryMs: 1000 });
  });

  it("a restart close (1012) has no error text", () => {
    const h = createHarness();
    h.connection.start();
    h.callbacks().onHello?.(HELLO);
    h.callbacks().onClose?.({ code: 1012, reason: "Service Restart" });
    expect(h.store.getState()).toMatchObject({ status: "reconnecting", lastError: null });
  });

  it("a dropped socket is said on the bus: nothing will end what streamed on it", () => {
    // Found 2026-12-27 (operator: after the screen locked, the reply stood still mid-sentence).
    // A reply streams from `chat` frames over THIS socket, and what ends it on screen is its
    // last frame; with the socket gone no last frame comes, so the connection says so itself.
    const h = createHarness();
    h.connection.start();
    h.callbacks().onHello?.(HELLO);
    const lost = () => h.emitted.filter((frame) => frame.event === CONNECTION_LOST_EVENT);
    expect(lost()).toEqual([]);

    h.callbacks().onClose?.(dropped());
    expect(lost()).toEqual([
      {
        type: "event",
        event: CONNECTION_LOST_EVENT,
        payload: { error: "disconnected (1006): gone", errorCode: null },
      },
    ]);

    // A restart close is no error, but the stream on it is over all the same.
    h.fireRetries();
    h.callbacks().onHello?.(HELLO);
    h.callbacks().onClose?.({ code: 1012, reason: "Service Restart" });
    expect(lost()).toHaveLength(2);
    expect(lost()[1]?.payload).toEqual({ error: null, errorCode: null });

    // An attempt that was cut before its hello carried nothing: it says nothing.
    h.fireRetries();
    h.fireAttemptTimeouts();
    expect(lost()).toHaveLength(2);
  });

  it("a non-recoverable auth failure stops the retries until the user asks for one", () => {
    const h = createHarness();
    h.connection.start();
    h.callbacks().onClose?.({
      code: 4008,
      reason: "connect failed",
      error: {
        code: "UNAUTHORIZED",
        message: "pairing required",
        details: { code: "PAIRING_REQUIRED" },
      },
    });
    expect(h.store.getState()).toMatchObject({
      status: "auth-failed",
      lastErrorCode: "PAIRING_REQUIRED",
      lastError: "pairing required",
      nextRetryMs: null,
    });
    expect(h.pendingTimers()).toHaveLength(0);

    h.setToken("token-after-pairing");
    h.connection.retryNow();
    expect(h.clients).toHaveLength(2);
    expect(h.last().options.token).toBe("token-after-pairing");
    expect(h.store.getState().status).toBe("connecting");
  });

  it("retryNow() after a drop is a fresh first attempt: connecting, not lost", () => {
    const h = createHarness();
    h.connection.start();
    h.callbacks().onHello?.(HELLO);
    h.callbacks().onClose?.(dropped());
    expect(h.store.getState().status).toBe("reconnecting");
    h.connection.retryNow();
    expect(h.store.getState().status).toBe("connecting");
    expect(h.store.getState().reconnectAttempt).toBe(1);
  });

  it("waits while the client repairs a token mismatch with its cached device token", () => {
    const h = createHarness();
    h.connection.start();
    h.last().willRetryWithDeviceToken = true;
    h.callbacks().onClose?.({
      code: 4008,
      reason: "connect failed",
      error: {
        code: "UNAUTHORIZED",
        message: "token mismatch",
        details: { code: "AUTH_TOKEN_MISMATCH" },
      },
    });
    expect(h.store.getState().status).toBe("connecting");
    // That repair is an attempt too: it gets the same timeout as any other.
    expect(h.pendingTimers()).toMatchObject([{ kind: "attempt-timeout", delayMs: 10_000 }]);
  });

  it("a token mismatch the client gave up on is an auth failure", () => {
    const h = createHarness();
    h.connection.start();
    h.callbacks().onClose?.({
      code: 4008,
      reason: "connect failed",
      error: {
        code: "UNAUTHORIZED",
        message: "token mismatch",
        details: { code: "AUTH_TOKEN_MISMATCH" },
      },
    });
    expect(h.store.getState()).toMatchObject({
      status: "auth-failed",
      lastErrorCode: "AUTH_TOKEN_MISMATCH",
    });
    expect(h.pendingTimers()).toHaveLength(0);
  });

  it("stop() forgets the client, so its late close event is ignored", () => {
    const h = createHarness();
    h.connection.start();
    const stopped = h.last();
    h.connection.stop();
    expect(h.store.getState().status).toBe("idle");
    expect(stopped.stopCount).toBe(1);
    stopped.options.onClose?.(dropped());
    stopped.options.onHello?.(HELLO);
    expect(h.store.getState().status).toBe("idle");
    expect(h.pendingTimers()).toHaveLength(0);
  });

  it("an in-flight retry is cancelled by stop() and by retryNow()", () => {
    const h = createHarness();
    h.connection.start();
    h.callbacks().onClose?.(dropped());
    expect(h.pendingTimers()).toHaveLength(1);
    h.connection.retryNow();
    // retryNow() dropped the old retry and armed the timeout of the attempt it started.
    expect(h.pendingTimers()).toMatchObject([{ kind: "attempt-timeout" }]);
    h.callbacks().onClose?.(dropped());
    h.connection.stop();
    expect(h.pendingTimers()).toHaveLength(0);
  });

  it("passes every event to the bus, notes a shutdown, and announces a seq gap", () => {
    const h = createHarness();
    h.connection.start();
    h.callbacks().onHello?.(HELLO);
    h.callbacks().onEvent?.({ type: "event", event: "tick", payload: { t: 1 }, seq: 7 });
    h.callbacks().onEvent?.({
      type: "event",
      event: "shutdown",
      payload: { reason: "update", restartExpectedMs: 5000 },
    });
    h.callbacks().onGap?.({ expected: 8, received: 11 });

    expect(h.emitted).toEqual([
      { type: "event", event: "tick", payload: { t: 1 }, seq: 7 },
      { type: "event", event: "shutdown", payload: { reason: "update", restartExpectedMs: 5000 } },
      { type: "event", event: CONNECTION_GAP_EVENT, payload: { expected: 8, received: 11 } },
    ]);
    expect(h.store.getState().shutdown).toEqual({ reason: "update", restartExpectedMs: 5000 });
    expect(h.connection.connected).toBe(true);

    h.callbacks().onClose?.({ code: 1001, reason: "going away" });
    h.fireRetries();
    h.callbacks().onHello?.(HELLO);
    expect(h.store.getState().shutdown).toBeNull();
  });

  it("request() refuses while not connected and goes through the client when it is", async () => {
    const h = createHarness();
    h.connection.start();
    await expect(h.connection.request("agents.list", {})).rejects.toThrow("gateway not connected");
    h.callbacks().onHello?.(HELLO);
    await expect(h.connection.request("agents.list", {})).resolves.toEqual({
      ok: true,
      method: "agents.list",
    });
    h.callbacks().onClose?.(dropped());
    await expect(h.connection.request("agents.list", {})).rejects.toThrow("gateway not connected");
  });
});

describe("readShutdownNotice", () => {
  it("fills in what the gateway left out", () => {
    expect(readShutdownNotice(undefined)).toEqual({
      reason: "gateway stopping",
      restartExpectedMs: null,
    });
    expect(readShutdownNotice({ reason: "  ", restartExpectedMs: "soon" })).toEqual({
      reason: "gateway stopping",
      restartExpectedMs: null,
    });
    expect(readShutdownNotice({ reason: "update", restartExpectedMs: 3000 })).toEqual({
      reason: "update",
      restartExpectedMs: 3000,
    });
  });
});

// U3 (.goal/SPEC-needs-you-activity.md §3): the connection speaks for the remembered Control UI
// user, and forgets a choice the registry no longer knows instead of sitting offline for good.
describe("GatewayConnection — the Control UI user", () => {
  it("the client is created with the remembered user; without one it carries none", () => {
    let stored: string | null = null;
    const h = createHarness(() => 0.5, { loadUser: () => stored });
    h.connection.start();
    expect(h.last().options.user).toBeUndefined();
    stored = "kaiji";
    h.connection.retryNow();
    expect(h.last().options.user).toEqual({ id: "kaiji" });
  });

  it("an unknown user is forgotten and the connection goes on as nobody, so the entrance asks again", () => {
    let stored: string | null = "kaiji";
    const h = createHarness(() => 0.5, {
      loadUser: () => stored,
      clearUser: () => {
        const had = stored !== null;
        stored = null;
        return had;
      },
    });
    h.connection.start();
    expect(h.last().options.user).toEqual({ id: "kaiji" });
    h.callbacks().onClose?.({
      code: 4008,
      reason: "unknown user",
      error: {
        code: "INVALID_REQUEST",
        message: "unknown user: kaiji",
        details: { code: "UNKNOWN_USER", reason: "UNKNOWN_USER", userId: "kaiji" },
      },
    });
    expect(stored).toBeNull();
    expect(h.clients).toHaveLength(2);
    expect(h.last().options.user).toBeUndefined();
    expect(h.store.getState().status).toBe("connecting");
  });

  it("without anything remembered, an unknown user is an ordinary failure of the attempt", () => {
    const h = createHarness(() => 0.5, {
      loadUser: () => null,
      clearUser: () => false,
    });
    h.connection.start();
    h.store.getState().connected(HELLO);
    h.callbacks().onClose?.({
      code: 4008,
      reason: "unknown user",
      error: {
        code: "INVALID_REQUEST",
        message: "unknown user: kaiji",
        details: { code: "UNKNOWN_USER", reason: "UNKNOWN_USER", userId: "kaiji" },
      },
    });
    expect(h.clients).toHaveLength(1);
    expect(h.store.getState().status).toBe("reconnecting");
  });
});
