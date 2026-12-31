import {
  GATEWAY_CLIENT_MODES,
  GATEWAY_CLIENT_NAMES,
} from "../../../src/gateway/protocol/client-info.js";
import { ConnectErrorDetailCodes } from "../../../src/gateway/protocol/connect-error-details.js";
import { clearStoredUiUser, readStoredUiUser } from "../domain/ui-user.ts";
import { gatewayEventBus } from "../gateway/event-bus.ts";
import {
  GatewayBrowserClient,
  isNonRecoverableAuthError,
  resolveGatewayErrorDetailCode,
  type GatewayBrowserClientOptions,
  type GatewayErrorInfo,
  type GatewayEventFrame,
  type GatewayHelloOk,
} from "../gateway/gateway.ts";
import { loadGatewayToken } from "../gateway/token-store.ts";
import { generateUUID } from "../gateway/uuid.ts";
import {
  useConnectionStore,
  type ConnectionStore,
  type ShutdownNotice,
} from "../state/connectionStore.ts";
import { computeReconnectDelayMs } from "./reconnect-backoff.ts";

// The lifecycle owner of spec 9.7: `connecting` → `connected`; a dropped socket → `reconnecting`
// with a backing-off retry; an auth failure the client cannot repair → `auth-failed`, no retries.
// The copied client reconnects on its own by default; it is started with `autoReconnect: false`
// so that this is the only place that decides when to reconnect.

export type GatewayClientLike = {
  start(): void;
  stop(): void;
  readonly willRetryWithDeviceToken: boolean;
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
};

/** What a timer of the connection is for; tests fire the two kinds apart. */
export type GatewayTimerKind = "retry" | "attempt-timeout";

export type GatewayConnectionDeps = {
  gatewayUrl: string;
  createClient: (options: GatewayBrowserClientOptions) => GatewayClientLike;
  /** `setTimeout` plus a cancel function; injected so that tests can drive time. */
  schedule: (callback: () => void, delayMs: number, kind: GatewayTimerKind) => () => void;
  random: () => number;
  /** An attempt that brings no hello within this time counts as a failed attempt. */
  attemptTimeoutMs?: number;
  computeDelayMs: (attempt: number, random: number) => number;
  /** The token of this tab for the gateway (gateway/token-store.ts). */
  loadToken: (gatewayUrl: string) => string;
  /** The remembered Control UI user (domain/ui-user.ts); null when none is remembered. */
  loadUser?: () => string | null;
  /** Forgets the remembered user; true when there was one. The gateway's registry named a
   *  user it no longer knows, so the next attempt goes on as nobody. */
  clearUser?: () => boolean;
  /** Every gateway event frame reaches the bus here. */
  emit: (frame: GatewayEventFrame) => void;
  store: { getState: () => ConnectionStore };
  /** After every successful hello, the first one and the ones after a reconnect alike. */
  onHello?: (hello: GatewayHelloOk) => void;
};

/** Fired on the bus when the client saw a gap in the global `seq`; holders of lists re-fetch. */
export const CONNECTION_GAP_EVENT = "connection:gap";

/**
 * Fired on the bus when the socket is gone. What streams over it — a reply's `chat` frames — is
 * shown from its frames and ended by its last one; with the socket gone no last one comes, so the
 * loss is said here and whatever was streaming on screen is ended by it (found 2026-12-27: after
 * the screen locked, the half-written reply stayed on for good). A frame of the same run after
 * the reconnect opens it again.
 */
export const CONNECTION_LOST_EVENT = "connection:lost";

// 1012 = Service Restart: the gateway went down on purpose, which is not an error.
const SERVICE_RESTART_CLOSE_CODE = 1012;

// The connect detail code of a refused handshake user the registry does not know (U2).
const UNKNOWN_USER_DETAIL_CODE = "UNKNOWN_USER";

// The copied client has no handshake timeout. A socket that opens the TCP connection and then
// never answers (a proxy that lost its upstream, a gateway stuck in a boot step) would keep the
// attempt “in flight” until the browser gives up, minutes later. Such an attempt is cut here and
// counts as a failed attempt, so the backoff of spec 9.7 keeps trying.
export const CONNECT_ATTEMPT_TIMEOUT_MS = 10_000;

export type CloseInfo = { code: number; reason: string; error?: GatewayErrorInfo };

/** What to show for a closed socket; null when the close needs no words (a gateway restart). */
export function describeClose(info: CloseInfo): string | null {
  if (info.error?.message) {
    return info.error.message;
  }
  if (info.code === SERVICE_RESTART_CLOSE_CODE) {
    return null;
  }
  return `disconnected (${info.code}): ${info.reason || "no reason"}`;
}

export function readShutdownNotice(payload: unknown): ShutdownNotice {
  const raw = payload as { reason?: unknown; restartExpectedMs?: unknown } | null | undefined;
  const reason =
    typeof raw?.reason === "string" && raw.reason.trim() ? raw.reason : "gateway stopping";
  return {
    reason,
    restartExpectedMs:
      typeof raw?.restartExpectedMs === "number" && Number.isFinite(raw.restartExpectedMs)
        ? raw.restartExpectedMs
        : null,
  };
}

export class GatewayConnection {
  private client: GatewayClientLike | null = null;
  private cancelRetry: (() => void) | null = null;
  private cancelAttemptTimeout: (() => void) | null = null;
  private attempt = 0;
  private started = false;
  private readonly instanceId = generateUUID();

  constructor(private readonly deps: GatewayConnectionDeps) {}

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.connect();
  }

  stop(): void {
    this.started = false;
    this.clearRetry();
    this.clearAttemptTimeout();
    const client = this.client;
    this.client = null;
    client?.stop();
    this.deps.store.getState().reset();
  }

  /** Drops the backoff and connects again now — the “retry” of the lost and auth-failed states. */
  retryNow(): void {
    if (!this.started) {
      return;
    }
    this.clearRetry();
    this.clearAttemptTimeout();
    this.attempt = 0;
    const client = this.client;
    this.client = null;
    client?.stop();
    this.connect();
  }

  /** The WebSocket address this connection talks to. */
  get gatewayUrl(): string {
    return this.deps.gatewayUrl;
  }

  get connected(): boolean {
    return this.client !== null && this.deps.store.getState().status === "connected";
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    const client = this.client;
    if (!client || !this.connected) {
      return Promise.reject(new Error("gateway not connected"));
    }
    return client.request<T>(method, params);
  }

  private clearRetry(): void {
    const cancel = this.cancelRetry;
    this.cancelRetry = null;
    cancel?.();
  }

  private clearAttemptTimeout(): void {
    const cancel = this.cancelAttemptTimeout;
    this.cancelAttemptTimeout = null;
    cancel?.();
  }

  private armAttemptTimeout(client: GatewayClientLike): void {
    this.clearAttemptTimeout();
    this.cancelAttemptTimeout = this.deps.schedule(
      () => this.handleAttemptTimeout(client),
      this.deps.attemptTimeoutMs ?? CONNECT_ATTEMPT_TIMEOUT_MS,
      "attempt-timeout",
    );
  }

  private connect(): void {
    if (!this.started) {
      return;
    }
    const gatewayUrl = this.deps.gatewayUrl;
    // Only the very first attempt is “connecting”; while the gateway is away the header keeps
    // saying that the connection is lost, whether a retry is waiting or already in flight.
    if (this.attempt === 0) {
      this.deps.store.getState().connecting(gatewayUrl);
    } else {
      this.deps.store.getState().retrying();
    }
    // The callbacks must ignore a client that was stopped or replaced in the meantime.
    const holder: { client: GatewayClientLike | null } = { client: null };
    const isCurrent = () => holder.client !== null && holder.client === this.client;
    const rememberedUser = this.deps.loadUser?.() ?? null;
    const client = this.deps.createClient({
      url: gatewayUrl,
      token: this.deps.loadToken(gatewayUrl) || undefined,
      clientName: GATEWAY_CLIENT_NAMES.CONTROL_UI,
      mode: GATEWAY_CLIENT_MODES.WEBCHAT,
      instanceId: this.instanceId,
      ...(rememberedUser ? { user: { id: rememberedUser } } : {}),
      autoReconnect: false,
      onHello: (hello) => {
        if (!isCurrent()) {
          return;
        }
        this.clearRetry();
        this.clearAttemptTimeout();
        this.attempt = 0;
        this.deps.store.getState().connected(hello);
        this.deps.onHello?.(hello);
      },
      onEvent: (evt) => {
        if (!isCurrent()) {
          return;
        }
        if (evt.event === "shutdown") {
          this.deps.store.getState().shutdownAnnounced(readShutdownNotice(evt.payload));
        }
        this.deps.emit(evt);
      },
      onGap: (info) => {
        if (!isCurrent()) {
          return;
        }
        this.deps.emit({ type: "event", event: CONNECTION_GAP_EVENT, payload: info });
      },
      onClose: (info) => {
        if (isCurrent()) {
          this.handleClose(info);
        }
      },
    });
    holder.client = client;
    this.client = client;
    client.start();
    this.armAttemptTimeout(client);
  }

  private handleClose(info: CloseInfo): void {
    this.clearAttemptTimeout();
    if (!this.started) {
      return;
    }
    const store = this.deps.store.getState();
    const detailCode = resolveGatewayErrorDetailCode(info.error);
    const errorCode = detailCode ?? info.error?.code ?? null;
    const error = describeClose(info);
    this.deps.emit({ type: "event", event: CONNECTION_LOST_EVENT, payload: { error, errorCode } });

    if (detailCode === UNKNOWN_USER_DETAIL_CODE && this.deps.clearUser?.()) {
      // The remembered user is not in the gateway's registry any more (U3): forget the pick and
      // connect as nobody at once, so the entrance asks again instead of the tab staying offline.
      this.clearRetry();
      this.clearAttemptTimeout();
      this.attempt = 0;
      this.connect();
      return;
    }

    if (isNonRecoverableAuthError(info.error)) {
      // Only the user can fix this (pair the device, change the token): stop trying.
      store.authFailed({ error: error ?? "gateway auth failed", errorCode });
      return;
    }
    if (detailCode === ConnectErrorDetailCodes.AUTH_TOKEN_MISMATCH) {
      if (this.client?.willRetryWithDeviceToken === true) {
        // The client is retrying by itself with the cached device token; wait for that — but
        // only as long as for any other attempt.
        store.connecting(this.deps.gatewayUrl);
        this.armAttemptTimeout(this.client);
        return;
      }
      // The retry was refused, or there was nothing to retry with: the token is the user's to fix.
      store.authFailed({ error: error ?? "gateway token mismatch", errorCode });
      return;
    }

    this.scheduleRetry(info);
  }

  private handleAttemptTimeout(client: GatewayClientLike): void {
    if (this.cancelAttemptTimeout === null) {
      // Disarmed before it fired (a hello came); nothing to cut.
      return;
    }
    this.cancelAttemptTimeout = null;
    if (!this.started || this.client !== client) {
      return;
    }
    // The close event of the cut client, whenever it comes, belongs to nobody.
    this.client = null;
    client.stop();
    this.scheduleRetry({ code: 0, reason: "connect attempt timed out" });
  }

  private scheduleRetry(info: CloseInfo): void {
    this.attempt += 1;
    const delayMs = this.deps.computeDelayMs(this.attempt, this.deps.random());
    this.deps.store.getState().reconnecting({
      attempt: this.attempt,
      delayMs,
      error: describeClose(info),
      errorCode: resolveGatewayErrorDetailCode(info.error) ?? info.error?.code ?? null,
    });
    this.clearRetry();
    this.cancelRetry = this.deps.schedule(
      () => {
        this.cancelRetry = null;
        this.connect();
      },
      delayMs,
      "retry",
    );
  }
}

export type BrowserGatewayConnectionDeps = Pick<
  GatewayConnectionDeps,
  "gatewayUrl" | "store" | "emit"
> &
  Partial<GatewayConnectionDeps>;

/** The connection as the browser app uses it: the copied client, real timers, the token store. */
export function createBrowserGatewayConnection(
  deps: BrowserGatewayConnectionDeps,
): GatewayConnection {
  return new GatewayConnection({
    createClient: (options) => new GatewayBrowserClient(options),
    schedule: (callback, delayMs) => {
      const timer = window.setTimeout(callback, delayMs);
      return () => window.clearTimeout(timer);
    },
    random: Math.random,
    computeDelayMs: computeReconnectDelayMs,
    loadToken: loadGatewayToken,
    loadUser: readStoredUiUser,
    clearUser: clearStoredUiUser,
    attemptTimeoutMs: CONNECT_ATTEMPT_TIMEOUT_MS,
    ...deps,
  });
}

let singleton: GatewayConnection | null = null;

export type ConnectionHooks = {
  /** Instead of the plain bus: the stores' dispatcher (state/stores.ts). */
  emit?: (frame: GatewayEventFrame) => void;
  /** After every successful hello (the first and the ones after a reconnect alike). */
  onHello?: (hello: GatewayHelloOk) => void;
};

/** Creates the app-wide connection once, with the address bootstrap resolved (app/bootstrap.ts). */
export function configureGatewayConnection(
  gatewayUrl: string,
  hooks: ConnectionHooks = {},
): GatewayConnection {
  if (!singleton) {
    singleton = createBrowserGatewayConnection({
      gatewayUrl,
      store: useConnectionStore,
      emit: hooks.emit ?? ((frame) => gatewayEventBus.emit(frame)),
      onHello: hooks.onHello,
    });
  }
  return singleton;
}

export function getGatewayConnection(): GatewayConnection {
  if (!singleton) {
    throw new Error("configureGatewayConnection() has to run before the connection is used");
  }
  return singleton;
}
