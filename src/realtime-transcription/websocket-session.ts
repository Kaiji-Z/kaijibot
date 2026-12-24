import WebSocket, { type RawData } from "ws";
import type {
  RealtimeTranscriptionSession,
  RealtimeTranscriptionSessionCallbacks,
} from "./provider-types.js";

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_CLOSE_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 5;
const DEFAULT_RECONNECT_DELAY_MS = 1_000;
const DEFAULT_MAX_QUEUED_BYTES = 2 * 1024 * 1024;
const NORMAL_CLOSE_CODE = 1000;

/**
 * Provider-facing surface handed to realtime transcription callbacks. Provider
 * code uses it to frame audio, gate readiness on provider-specific session
 * events, and control connection lifecycle without touching the socket.
 */
export type RealtimeTranscriptionWebSocketTransport = {
  /** Send a JSON control/event frame (silently dropped while disconnected). */
  sendJson(value: unknown): void;
  /** Send a raw binary frame (silently dropped while disconnected). */
  sendBinary(data: Uint8Array): void;
  /** Mark the session ready; queued audio is flushed to `sendAudio` after this. */
  markReady(): void;
  isReady(): boolean;
  /** Fail the pending `connect()` promise (e.g. provider sent an error event). */
  failConnect(error: Error): void;
  /** Close the underlying socket immediately without reconnect or flush. */
  closeNow(): void;
};

export type RealtimeTranscriptionWebSocketSessionParams<TEvent> = {
  providerId: string;
  callbacks: RealtimeTranscriptionSessionCallbacks;
  /** Fresh URL per connection attempt (may embed expiring query parameters). */
  url: () => string;
  headers?: Record<string, string>;
  connectTimeoutMs?: number;
  closeTimeoutMs?: number;
  maxReconnectAttempts?: number;
  reconnectDelayMs?: number;
  /** Audio buffered while the session connects or is not ready yet. */
  maxQueuedBytes?: number;
  connectTimeoutMessage?: string;
  reconnectLimitMessage?: string;
  /** Frame one audio chunk for the provider (called once per queued chunk). */
  sendAudio: (audio: Buffer, transport: RealtimeTranscriptionWebSocketTransport) => void;
  /** Called before the socket closes on a user-initiated `close()`. */
  onClose?: (transport: RealtimeTranscriptionWebSocketTransport) => void;
  /** Called for every JSON message the provider sends. */
  onMessage: (event: TEvent, transport: RealtimeTranscriptionWebSocketTransport) => void;
};

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function rawMessageToText(data: RawData): string {
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString("utf8");
  }
  if (data instanceof Uint8Array) {
    return Buffer.from(data).toString("utf8");
  }
  return String(data);
}

/**
 * Shared WebSocket session for realtime transcription providers. Audio sent
 * before the provider marks the session ready is buffered (bounded by
 * `maxQueuedBytes`) and flushed after `markReady()`. Unexpected disconnects
 * reconnect with a bounded attempt budget; user-initiated `close()` flushes
 * framing via `onClose` and never reconnects.
 */
export function createRealtimeTranscriptionWebSocketSession<TEvent>(
  params: RealtimeTranscriptionWebSocketSessionParams<TEvent>,
): RealtimeTranscriptionSession {
  const connectTimeoutMs = params.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const closeTimeoutMs = params.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS;
  const maxReconnectAttempts = params.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS;
  const reconnectDelayMs = params.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS;
  const maxQueuedBytes = params.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES;
  const connectTimeoutMessage =
    params.connectTimeoutMessage ??
    `${params.providerId} realtime transcription connection timeout`;
  const reconnectLimitMessage =
    params.reconnectLimitMessage ??
    `${params.providerId} realtime transcription reconnect limit reached`;

  let ws: WebSocket | null = null;
  let connected = false;
  let ready = false;
  let closed = false;
  let reconnectAttempts = 0;
  let pendingAudio: Buffer[] = [];
  let pendingAudioBytes = 0;
  let connectTimer: NodeJS.Timeout | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let closeTimer: NodeJS.Timeout | null = null;
  let connectReject: ((error: Error) => void) | null = null;

  const failSession = (error: unknown) => {
    params.callbacks.onError?.(toError(error));
  };

  const clearPendingTimers = () => {
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  };

  const flushQueuedAudio = () => {
    if (!ready || ws?.readyState !== WebSocket.OPEN) {
      return;
    }
    const queued = pendingAudio;
    pendingAudio = [];
    pendingAudioBytes = 0;
    for (const audio of queued) {
      try {
        params.sendAudio(audio, transport);
      } catch (error) {
        failSession(error);
      }
    }
  };

  const transport: RealtimeTranscriptionWebSocketTransport = {
    sendJson(value) {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(value));
      }
    },
    sendBinary(data) {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(data);
      }
    },
    markReady() {
      ready = true;
      flushQueuedAudio();
    },
    isReady() {
      return ready;
    },
    failConnect(error) {
      connectReject?.(error);
    },
    closeNow() {
      closed = true;
      clearPendingTimers();
      const socket = ws;
      if (socket) {
        try {
          socket.close();
        } catch {
          try {
            socket.terminate();
          } catch {
            // ignore terminate failures on an already-dead socket
          }
        }
      }
      connected = false;
    },
  };

  function doConnect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let socket: WebSocket;
      try {
        socket = new WebSocket(params.url(), { headers: params.headers });
      } catch (error) {
        reject(toError(error));
        return;
      }
      ws = socket;
      connectReject = reject;
      connectTimer = setTimeout(() => {
        connectReject = null;
        reject(new Error(connectTimeoutMessage));
        try {
          socket.terminate();
        } catch {
          // ignore terminate failures while reporting the timeout
        }
      }, connectTimeoutMs);

      socket.on("open", () => {
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
        connectReject = null;
        connected = true;
        reconnectAttempts = 0;
        resolve();
        flushQueuedAudio();
      });

      socket.on("message", (data: RawData) => {
        let event: TEvent;
        try {
          event = JSON.parse(rawMessageToText(data)) as TEvent;
        } catch {
          failSession(
            new Error(`${params.providerId} realtime transcription sent a malformed event`),
          );
          return;
        }
        try {
          params.onMessage(event, transport);
        } catch (error) {
          failSession(error);
        }
      });

      socket.on("error", (error: Error) => {
        if (!connected) {
          if (connectTimer) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
          connectReject = null;
          reject(error);
          return;
        }
        failSession(error);
      });

      socket.on("close", () => {
        if (ws === socket) {
          ws = null;
        }
        connected = false;
        // Reconnects must re-run provider handshake framing before audio flows,
        // so readiness resets until the provider calls markReady() again.
        ready = false;
        if (closed) {
          return;
        }
        scheduleReconnect();
      });
    });
  }

  function scheduleReconnect(): void {
    if (closed) {
      return;
    }
    if (reconnectAttempts >= maxReconnectAttempts) {
      failSession(new Error(reconnectLimitMessage));
      return;
    }
    reconnectAttempts += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (closed) {
        return;
      }
      doConnect().catch((error) => {
        failSession(error);
        scheduleReconnect();
      });
    }, reconnectDelayMs);
  }

  return {
    async connect(): Promise<void> {
      closed = false;
      reconnectAttempts = 0;
      await doConnect();
    },
    sendAudio(audio: Buffer): void {
      if (closed) {
        return;
      }
      if (ready && connected && ws?.readyState === WebSocket.OPEN) {
        try {
          params.sendAudio(audio, transport);
        } catch (error) {
          failSession(error);
        }
        return;
      }
      if (pendingAudioBytes + audio.length > maxQueuedBytes) {
        return;
      }
      pendingAudio.push(audio);
      pendingAudioBytes += audio.length;
    },
    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      // Flush framing (flush/end events) while the socket is still usable.
      try {
        params.onClose?.(transport);
      } catch (error) {
        failSession(error);
      }
      const socket = ws;
      if (socket) {
        try {
          socket.close(NORMAL_CLOSE_CODE, "Transcription session closed");
        } catch {
          try {
            socket.terminate();
          } catch {
            // ignore terminate failures on an already-dead socket
          }
        }
        if (closeTimeoutMs > 0) {
          closeTimer = setTimeout(() => {
            closeTimer = null;
            try {
              socket.terminate();
            } catch {
              // ignore terminate failures on an already-dead socket
            }
          }, closeTimeoutMs);
        }
      }
      connected = false;
    },
    isConnected(): boolean {
      return connected;
    },
  };
}
