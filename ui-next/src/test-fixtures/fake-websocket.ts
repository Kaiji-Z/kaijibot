// Test helper: a controllable stand-in for the browser WebSocket, scriptable from a test.
//   const sockets = installFakeWebSocket();
//   client.start();            → sockets.last is the new socket
//   sockets.last.open();       → fires "open"
//   sockets.last.receive({…}); → fires "message" with the JSON-encoded frame
//   sockets.last.dropped(1006, "gone") → fires "close"

export type FakeCloseEvent = { code: number; reason: string; wasClean: boolean };
type Listener = (event: unknown) => void;

export class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  static instances: FakeWebSocket[] = [];
  readonly sent: string[] = [];
  readyState = FakeWebSocket.CONNECTING;
  closeCalls: Array<{ code?: number; reason?: string }> = [];
  /** Scripted responder: sees every outgoing frame; may answer synchronously via receive(). */
  onSend: ((data: string) => void) | null = null;
  private closeEmitted = false;
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(
    public readonly url: string,
    _protocols?: string | string[],
  ) {
    FakeWebSocket.instances.push(this);
  }

  get lastSentFrame() {
    const raw = this.sent[this.sent.length - 1];
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  }

  sentFrames(): Array<Record<string, unknown>> {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }

  addEventListener(type: string, listener: Listener) {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    this.sent.push(data);
    this.onSend?.(data);
  }

  close(code?: number, reason?: string) {
    this.closeCalls.push({ code, reason });
    this.readyState = FakeWebSocket.CLOSED;
    // The browser delivers the close event asynchronously; a microtask keeps that ordering.
    if (!this.closeEmitted) {
      this.closeEmitted = true;
      queueMicrotask(() => {
        this.emit("close", { code: code ?? 1005, reason: reason ?? "", wasClean: true });
      });
    }
  }

  // ---- scripting helpers (not part of the WebSocket interface) ----

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.emit("open", {});
  }

  receive(frame: unknown) {
    this.emit("message", { data: JSON.stringify(frame) });
  }

  /** The peer closed the socket (the close event arrives after `close()`). */
  dropped(code = 1006, reason = "") {
    this.readyState = FakeWebSocket.CLOSED;
    if (this.closeEmitted) {
      return;
    }
    this.closeEmitted = true;
    const event: FakeCloseEvent = { code, reason, wasClean: code === 1000 };
    this.emit("close", event);
  }

  private emit(type: string, event: unknown) {
    for (const listener of Array.from(this.listeners.get(type) ?? [])) {
      listener(event);
    }
  }
}

export type InstalledFakeWebSocket = {
  last: () => FakeWebSocket;
  count: () => number;
  reset: () => void;
  restore: () => void;
};

export function installFakeWebSocket(): InstalledFakeWebSocket {
  const original = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
  FakeWebSocket.instances = [];
  Object.defineProperty(globalThis, "WebSocket", {
    value: FakeWebSocket,
    configurable: true,
    writable: true,
  });
  const last = () => {
    const socket = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    if (!socket) {
      throw new Error("no WebSocket was created");
    }
    return socket;
  };
  return {
    last,
    count: () => FakeWebSocket.instances.length,
    reset: () => {
      FakeWebSocket.instances = [];
    },
    restore: () => {
      FakeWebSocket.instances = [];
      if (original) {
        Object.defineProperty(globalThis, "WebSocket", original);
      } else {
        Reflect.deleteProperty(globalThis, "WebSocket");
      }
    },
  };
}
