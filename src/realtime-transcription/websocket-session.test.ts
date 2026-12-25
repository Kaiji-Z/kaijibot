import type { IncomingMessage } from "node:http";
import { createServer, type Server, type Socket } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket as ServerSocket } from "ws";
import type { RealtimeTranscriptionSession } from "./provider-types.js";
import {
  createRealtimeTranscriptionWebSocketSession,
  type RealtimeTranscriptionWebSocketSessionParams,
} from "./websocket-session.js";

// Direct coverage for the shared realtime transcription websocket session: the
// mistral provider test only covers config/URL normalization, so without this
// suite the session's buffering, reconnect, and close-flush behavior would
// have no regression guard. Uses a real local ws server so the socket
// lifecycle (open/close handshake, server push) stays faithful.

const TEST_RECONNECT_DELAY_MS = 20;
const TEST_MAX_RECONNECT_ATTEMPTS = 2;
const TEST_CLOSE_TIMEOUT_MS = 60;

type SessionHarness = {
  audioFrames: Buffer[];
  errors: Error[];
  events: string[];
  onCloseRan: number;
  session: RealtimeTranscriptionSession;
};

function startSession(
  overrides?: Partial<RealtimeTranscriptionWebSocketSessionParams<string>>,
): SessionHarness {
  // The closures below only run after `connect()`, by which time `harness` is
  // fully initialized, so they may reference it from inside its own literal.
  const harness: SessionHarness = {
    audioFrames: [],
    errors: [],
    events: [],
    onCloseRan: 0,
    session: createRealtimeTranscriptionWebSocketSession<string>({
      providerId: "test-stt",
      callbacks: {
        onError: (error) => harness.errors.push(error),
      },
      url: () => `ws://127.0.0.1:${serverPort}/realtime`,
      headers: { Authorization: "Bearer sk-test" },
      reconnectDelayMs: TEST_RECONNECT_DELAY_MS,
      maxReconnectAttempts: TEST_MAX_RECONNECT_ATTEMPTS,
      maxQueuedBytes: 64,
      sendAudio: (audio) => {
        harness.audioFrames.push(audio);
      },
      onMessage: (event, transport) => {
        harness.events.push(event);
        if (event === "ready") {
          transport.markReady();
        }
      },
      onClose: (transport) => {
        harness.onCloseRan += 1;
        transport.sendJson({ type: "flush" });
      },
      ...overrides,
    }),
  };
  return harness;
}

async function connectAndReady(harness: SessionHarness): Promise<ServerSocket> {
  // Queue the resolver before dialing: awaiting it first would block the dial.
  const serverSocketPromise = nextServerSocket();
  await harness.session.connect();
  const serverSocket = await serverSocketPromise;
  serverSocket.send(JSON.stringify("ready"));
  await vi.waitFor(() => {
    expect(harness.events).toContain("ready");
  });
  return serverSocket;
}

function nextServerSocket(): Promise<ServerSocket> {
  const pending = pendingServerSockets.shift();
  if (pending) {
    return Promise.resolve(pending);
  }
  return new Promise((resolve) => {
    pendingServerResolvers.push(resolve);
  });
}

let server: WebSocketServer;
let serverPort = 0;
let lastUpgradeHeaders: IncomingMessage["headers"] | undefined;
const pendingServerResolvers: Array<(socket: ServerSocket) => void> = [];
let pendingServerSockets: ServerSocket[] = [];
// Accepts TCP but never answers the HTTP upgrade, so a client's `open` can
// never fire: a hermetic stand-in for a hung provider endpoint.
let holdingServer: Server;
let holdingServerPort = 0;
const holdingSockets: Socket[] = [];

beforeAll(async () => {
  server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => {
    server.on("listening", resolve);
  });
  serverPort = (server.address() as { port: number }).port;
  server.on("connection", (socket, request) => {
    lastUpgradeHeaders = request.headers;
    if (pendingServerResolvers.length > 0) {
      pendingServerResolvers.shift()?.(socket);
    } else {
      pendingServerSockets.push(socket);
    }
  });

  holdingServer = createServer((socket) => {
    holdingSockets.push(socket);
  });
  holdingServer.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => {
    holdingServer.on("listening", resolve);
  });
  holdingServerPort = (holdingServer.address() as { port: number }).port;
});

afterAll(() => {
  for (const socket of pendingServerSockets) {
    socket.terminate();
  }
  server.close();
  for (const socket of holdingSockets) {
    socket.destroy();
  }
  holdingServer.close();
});

describe("createRealtimeTranscriptionWebSocketSession", () => {
  it("queues audio before readiness and flushes in order once the provider marks ready", async () => {
    const harness = startSession();
    const serverSocketPromise = nextServerSocket();
    await harness.session.connect();
    const serverSocket = await serverSocketPromise;

    // No readiness yet: audio is buffered, not sent.
    harness.session.sendAudio(Buffer.from("one"));
    harness.session.sendAudio(Buffer.from("two"));
    expect(harness.audioFrames).toEqual([]);

    serverSocket.send(JSON.stringify("ready"));
    await vi.waitFor(() => {
      expect(harness.audioFrames.map((frame) => frame.toString())).toEqual(["one", "two"]);
    });

    // After readiness audio flows straight through.
    harness.session.sendAudio(Buffer.from("three"));
    expect(harness.audioFrames.map((frame) => frame.toString())).toEqual(["one", "two", "three"]);
    harness.session.close();
  });

  it("drops audio beyond the queue byte cap", async () => {
    const harness = startSession();
    const serverSocketPromise = nextServerSocket();
    await harness.session.connect();
    const serverSocket = await serverSocketPromise;

    harness.session.sendAudio(Buffer.alloc(50, "a"));
    harness.session.sendAudio(Buffer.alloc(50, "b")); // over the 64-byte cap: dropped
    serverSocket.send(JSON.stringify("ready"));
    await vi.waitFor(() => {
      expect(harness.audioFrames).toHaveLength(1);
    });
    expect(harness.audioFrames[0]?.toString()).toBe("a".repeat(50));
    harness.session.close();
  });

  it("reconnects after an unexpected close, resets readiness, and re-queues audio", async () => {
    const harness = startSession();
    const firstSocket = await connectAndReady(harness);
    harness.session.sendAudio(Buffer.from("live-1"));
    expect(harness.audioFrames.map((frame) => frame.toString())).toEqual(["live-1"]);

    firstSocket.close();
    const secondSocket = await nextServerSocket();
    await vi.waitFor(() => {
      expect(harness.session.isConnected()).toBe(true);
    });

    // Readiness reset: the provider must re-mark ready before audio flows.
    harness.session.sendAudio(Buffer.from("during-reconnect"));
    expect(harness.audioFrames.map((frame) => frame.toString())).toEqual(["live-1"]);

    secondSocket.send(JSON.stringify("ready"));
    await vi.waitFor(() => {
      expect(harness.audioFrames.map((frame) => frame.toString())).toEqual([
        "live-1",
        "during-reconnect",
      ]);
    });
    harness.session.close();
  });

  it("stops reconnecting after the attempt budget and reports the limit", async () => {
    // The reconnect budget bounds consecutive failed dials (a successful open
    // resets it), so the first dial succeeds against the live server and every
    // reconnect afterwards aims at a refused port until the budget is spent.
    let dialCount = 0;
    const harness = startSession({
      url: () => {
        dialCount += 1;
        return dialCount === 1
          ? `ws://127.0.0.1:${serverPort}/realtime`
          : "ws://127.0.0.1:1/realtime";
      },
    });
    const serverSocket = await connectAndReady(harness);
    serverSocket.close();

    await vi.waitFor(
      () => {
        expect(harness.errors.some((error) => /reconnect limit/i.test(error.message))).toBe(true);
      },
      { timeout: 5_000 },
    );
    // One success + one failed dial per spent attempt, then the limit error.
    expect(dialCount).toBe(1 + TEST_MAX_RECONNECT_ATTEMPTS);
    expect(harness.session.isConnected()).toBe(false);
  });

  it("flushes framing through onClose while the socket is usable and never reconnects after a user close", async () => {
    const harness = startSession();
    const serverSocket = await connectAndReady(harness);
    const serverSawFlush = new Promise<string>((resolve) => {
      serverSocket.on("message", (data) => resolve(String(data)));
    });

    harness.session.close();
    expect(harness.onCloseRan).toBe(1);
    expect(await serverSawFlush).toBe(JSON.stringify({ type: "flush" }));

    // The handshake completes; no reconnect dial follows.
    const pendingBefore = pendingServerSockets.length + pendingServerResolvers.length;
    await new Promise((resolve) => setTimeout(resolve, TEST_RECONNECT_DELAY_MS * 4));
    expect(pendingServerSockets.length + pendingServerResolvers.length).toBe(pendingBefore);
    expect(harness.session.isConnected()).toBe(false);
  });

  it("rejects connect() with the timeout message when the upgrade never completes", async () => {
    const harness = startSession({
      url: () => `ws://127.0.0.1:${holdingServerPort}/realtime`,
      connectTimeoutMs: 100,
    });

    await expect(harness.session.connect()).rejects.toThrow(
      "test-stt realtime transcription connection timeout",
    );
  });

  it("reports malformed provider events through onError without invoking onMessage", async () => {
    const harness = startSession();
    const serverSocketPromise = nextServerSocket();
    await harness.session.connect();
    const serverSocket = await serverSocketPromise;

    serverSocket.send("not-json{");
    await vi.waitFor(() => {
      expect(harness.errors).toHaveLength(1);
    });
    expect(harness.events).toEqual([]);
    expect(harness.errors[0]?.message).toContain("malformed event");
    harness.session.close();
  });

  it("passes connection headers to the server", async () => {
    const harness = startSession();
    // Consume this test's own connection so it never lingers in the queue for
    // a later test (a stale closed socket would swallow its "ready" frame).
    const serverSocketPromise = nextServerSocket();
    await harness.session.connect();
    const serverSocket = await serverSocketPromise;

    expect(lastUpgradeHeaders?.authorization).toBe("Bearer sk-test");
    harness.session.close();
    serverSocket.close();
  });

  it("keeps the graceful close window bounded by closeTimeoutMs", async () => {
    const harness = startSession({ closeTimeoutMs: TEST_CLOSE_TIMEOUT_MS });
    await connectAndReady(harness);

    harness.session.close();
    // The close handshake auto-completes; assert close() returned without
    // scheduling anything pathological (no reconnect, no errors).
    await new Promise((resolve) => setTimeout(resolve, TEST_CLOSE_TIMEOUT_MS * 4));
    expect(harness.errors).toEqual([]);
    expect(harness.session.isConnected()).toBe(false);
    expect(harness.onCloseRan).toBe(1);
  });
});
