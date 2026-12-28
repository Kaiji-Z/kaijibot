import { create, type StoreApi, type UseBoundStore } from "zustand";
import { detectCapabilities, type GatewayCapabilities } from "../gateway/capabilities.ts";
import type { GatewayHelloOk } from "../gateway/gateway.ts";

// Connection state (spec 9.5 / 9.7). The state machine itself is app/gateway-connection.ts; this
// store only holds what the UI reads: status, what the gateway said about itself, the last error.

export type ConnectionStatus = "idle" | "connecting" | "connected" | "reconnecting" | "auth-failed";

export type ShutdownNotice = { reason: string; restartExpectedMs: number | null };

export type ConnectionState = {
  status: ConnectionStatus;
  gatewayUrl: string;
  serverVersion: string | null;
  /** The negotiated ws protocol version from hello-ok (§5.10 关于). */
  protocol: number | null;
  /** `hello.features.methods`: the methods this gateway serves. */
  methods: readonly string[];
  /** `hello.features.events`. */
  events: readonly string[];
  capabilities: GatewayCapabilities;
  lastError: string | null;
  /** The connect-error detail code when there is one, else the gateway error code. */
  lastErrorCode: string | null;
  /** The largest frame the gateway's socket takes (`hello.policy.maxPayload`); null when the
   *  gateway announced none — a bigger frame closes the connection (chat-parity C7). */
  maxPayloadBytes: number | null;
  /** Counts up from 1 while reconnecting; 0 otherwise. */
  reconnectAttempt: number;
  nextRetryMs: number | null;
  /** The gateway announced that it is going down. */
  shutdown: ShutdownNotice | null;
};

export type ConnectionActions = {
  connecting: (gatewayUrl: string) => void;
  /** A retry is in flight: the connection is still “lost” until a hello says otherwise. */
  retrying: () => void;
  connected: (hello: GatewayHelloOk) => void;
  reconnecting: (info: {
    attempt: number;
    delayMs: number;
    error: string | null;
    errorCode: string | null;
  }) => void;
  authFailed: (info: { error: string; errorCode: string | null }) => void;
  shutdownAnnounced: (notice: ShutdownNotice) => void;
  reset: () => void;
};

export type ConnectionStore = ConnectionState & ConnectionActions;

const INITIAL_STATE: ConnectionState = {
  status: "idle",
  gatewayUrl: "",
  serverVersion: null,
  protocol: null,
  methods: [],
  events: [],
  capabilities: { attention: false, coordination: false },
  lastError: null,
  lastErrorCode: null,
  maxPayloadBytes: null,
  reconnectAttempt: 0,
  nextRetryMs: null,
  shutdown: null,
};

export function createConnectionStore(): UseBoundStore<StoreApi<ConnectionStore>> {
  return create<ConnectionStore>()((set) => ({
    ...INITIAL_STATE,
    connecting: (gatewayUrl) =>
      set({
        status: "connecting",
        gatewayUrl,
        lastError: null,
        lastErrorCode: null,
      }),
    retrying: () => set({ status: "reconnecting", nextRetryMs: null }),
    connected: (hello) =>
      set({
        status: "connected",
        serverVersion: typeof hello.server?.version === "string" ? hello.server.version : null,
        protocol: typeof hello.protocol === "number" ? hello.protocol : null,
        methods: [...(hello.features?.methods ?? [])],
        events: [...(hello.features?.events ?? [])],
        capabilities: detectCapabilities(hello.features?.methods),
        maxPayloadBytes:
          typeof hello.policy?.maxPayload === "number" && hello.policy.maxPayload > 0
            ? hello.policy.maxPayload
            : null,
        lastError: null,
        lastErrorCode: null,
        reconnectAttempt: 0,
        nextRetryMs: null,
        shutdown: null,
      }),
    reconnecting: ({ attempt, delayMs, error, errorCode }) =>
      set({
        status: "reconnecting",
        lastError: error,
        lastErrorCode: errorCode,
        reconnectAttempt: attempt,
        nextRetryMs: delayMs,
      }),
    authFailed: ({ error, errorCode }) =>
      set({
        status: "auth-failed",
        lastError: error,
        lastErrorCode: errorCode,
        reconnectAttempt: 0,
        nextRetryMs: null,
      }),
    shutdownAnnounced: (notice) => set({ shutdown: notice }),
    reset: () => set({ ...INITIAL_STATE }),
  }));
}

export const useConnectionStore = createConnectionStore();

export function selectHasMethod(store: ConnectionState, method: string): boolean {
  return store.methods.includes(method);
}
