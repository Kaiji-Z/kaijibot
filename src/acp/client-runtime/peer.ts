import { ClientSideConnection, ndJsonStream, RequestError } from "@agentclientprotocol/sdk";
import type {
  AnyMessage,
  AuthenticateRequest,
  CancelNotification,
  Client,
  InitializeRequest,
  ListSessionsRequest,
  LoadSessionRequest,
  NewSessionRequest,
  PromptRequest,
  ResumeSessionRequest,
  SetSessionConfigOptionRequest,
  SetSessionModeRequest,
  SetSessionModelRequest,
} from "@agentclientprotocol/sdk";
import { AcpClientError, toAcpClientError } from "./errors.ts";
import { limitLineBytes } from "./framing.ts";
import type { AcpPeerLimits } from "./limits.ts";

/**
 * One connection to an ACP agent over NDJSON, on top of the SDK's
 * `ClientSideConnection`, with the guards the SDK leaves to its caller:
 *
 * - a frame past the line cap fails the connection instead of growing in memory;
 * - at most `maxPendingRequests` of our requests wait for an answer at once,
 *   and the one past it is refused before it reaches the wire;
 * - a request past its deadline fails as a timeout, and the agent is told to
 *   drop it (`$/cancel_request`) while the connection stays up;
 * - `session/update` notifications are read here, not by the SDK: the SDK
 *   checks them against the protocol's own shapes and drops a kind it does not
 *   know, where an update we do not recognize must be kept.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), MIT License,
 * Copyright (c) 2026 Lovecast Inc. — src/main/acp/transport/acp-json-rpc-peer.ts
 */

export type AcpPeerResponse =
  | { result: unknown }
  | { error: { code: number; message: string; data?: unknown } };

export type AcpPeerRequestOptions = {
  /** A deadline for this request; null means it may wait as long as the agent runs. */
  timeoutMs?: number | null;
  signal?: AbortSignal;
};

export type AcpPeer = {
  readonly limits: AcpPeerLimits;
  /** Aborts when the connection has ended, from either side. */
  readonly signal: AbortSignal;
  readonly closed: Promise<void>;
  /** Why the connection ended, once it ended badly; null while it stands or when we closed it. */
  failure(): AcpClientError | null;
  request<T>(
    method: string,
    params: unknown,
    settle: (response: AcpPeerResponse) => T,
    options?: AcpPeerRequestOptions,
  ): Promise<T>;
  notify(method: string, params?: unknown): Promise<void>;
  /** A notification from the agent; `"*"` hears every method. Returns the unsubscribe. */
  onNotification(method: string, listener: (params: unknown, method: string) => void): () => void;
  /** Ends the connection from our side; its requests fail as connection_closed, or with `reason` when one is given. */
  close(reason?: AcpClientError): void;
};

type Outcome =
  | { kind: "response"; response: AcpPeerResponse }
  | { kind: "failure"; error: unknown }
  | { kind: "timeout" }
  | { kind: "cancelled" };

type Pending = {
  method: string;
  id: number | string | undefined;
  settled: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  detach: () => void;
  finish: (outcome: Outcome) => void;
};

const CANCEL_REQUEST_METHOD = "$/cancel_request";
const SESSION_UPDATE_METHOD = "session/update";

type WireRequest = Extract<AnyMessage, { id: string | number | null; method: string }>;
type WireNotification = Extract<AnyMessage, { method: string }>;

const isRequestFrame = (message: AnyMessage): message is WireRequest =>
  "method" in message && "id" in message;
const isNotification = (message: AnyMessage): message is WireNotification => "method" in message;

/** The SDK exposes one typed method a protocol request; anything else is an extension method. */
function sendRequest(
  connection: ClientSideConnection,
  method: string,
  params: unknown,
): Promise<unknown> {
  switch (method) {
    case "initialize":
      return connection.initialize(params as InitializeRequest);
    case "session/new":
      return connection.newSession(params as NewSessionRequest);
    case "session/load":
      return connection.loadSession(params as LoadSessionRequest);
    case "session/resume":
      return connection.unstable_resumeSession(params as ResumeSessionRequest);
    case "session/list":
      return connection.listSessions(params as ListSessionsRequest);
    case "authenticate":
      return connection.authenticate(params as AuthenticateRequest);
    case "session/prompt":
      return connection.prompt(params as PromptRequest);
    case "session/set_mode":
      return connection.setSessionMode(params as SetSessionModeRequest);
    case "session/set_model":
      return connection.unstable_setSessionModel(params as SetSessionModelRequest);
    case "session/set_config_option":
      return connection.setSessionConfigOption(params as SetSessionConfigOptionRequest);
    default:
      return connection.extMethod(method, params as Record<string, unknown>);
  }
}

function sendNotification(
  connection: ClientSideConnection,
  method: string,
  params: unknown,
): Promise<void> {
  if (method === "session/cancel") {
    return connection.cancel(params as CancelNotification);
  }
  return connection.extNotification(method, params as Record<string, unknown>);
}

/** An error the agent answered with, whether the SDK wrapped it or passed its object through. */
function readAgentError(error: unknown): { code: number; message: string; data?: unknown } | null {
  if (error instanceof RequestError) {
    return { code: error.code, message: error.message, data: error.data };
  }
  if (typeof error === "object" && error !== null && "code" in error && "message" in error) {
    const { code, message, data } = error as { code: unknown; message: unknown; data?: unknown };
    if (typeof code === "number" && typeof message === "string") {
      return { code, message, data };
    }
  }
  return null;
}

export function createAcpPeer(
  stdio: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> },
  client: Client,
  limits: AcpPeerLimits,
): AcpPeer {
  let failure: AcpClientError | null = null;
  let closedByUs = false;
  const ended = new AbortController();
  const pending = new Set<Pending>();
  /** Our requests in the order they were made, each waiting for the id the SDK gives its frame. */
  const awaitingIds: Pending[] = [];
  const listeners = new Map<string, Set<(params: unknown, method: string) => void>>();

  function failPending(error: AcpClientError): void {
    // finish() removes the entry it settles; a Set takes that while it is being iterated.
    for (const entry of pending) {
      entry.finish({ kind: "failure", error: error.forMethod(entry.method) });
    }
  }

  /** The connection is over: every request still waiting learns why. */
  function onConnectionEnd(): void {
    if (ended.signal.aborted) {
      return;
    }
    failPending(
      failure ??
        new AcpClientError(
          "connection_closed",
          closedByUs ? "ACP connection was closed" : "ACP agent disconnected",
        ),
    );
    ended.abort();
  }

  const capped = limitLineBytes(stdio.readable, limits.maxLineBytes, (seen) => {
    failure = new AcpClientError(
      "frame_too_large",
      `ACP agent sent a ${seen}-byte frame, past the ${limits.maxLineBytes}-byte line cap`,
    );
    onConnectionEnd();
    return failure;
  });

  const dispatchNotification = (method: string, params: unknown): void => {
    for (const key of [method, "*"]) {
      for (const listener of listeners.get(key) ?? []) {
        try {
          listener(params, method);
        } catch {
          // A listener's failure is not the connection's.
        }
      }
    }
  };

  const inner = ndJsonStream(stdio.writable, capped);

  const outgoing = new TransformStream<AnyMessage, AnyMessage>({
    transform(message, controller) {
      if (isRequestFrame(message)) {
        // The SDK writes requests in the order they were made, so this frame belongs to the oldest request of ours.
        const entry = awaitingIds.shift();
        if (entry && message.id !== null) {
          entry.id = message.id;
        }
      }
      controller.enqueue(message);
    },
  });
  void outgoing.readable.pipeTo(inner.writable).catch(() => {});

  const incoming = inner.readable.pipeThrough(
    new TransformStream<AnyMessage, AnyMessage>({
      transform(message, controller) {
        if (isRequestFrame(message)) {
          // A request from the agent: the SDK checks its shape and hands it to our client.
          controller.enqueue(message);
          return;
        }
        if (isNotification(message)) {
          dispatchNotification(message.method, message.params);
          if (message.method === SESSION_UPDATE_METHOD) {
            return;
          }
        }
        controller.enqueue(message);
      },
    }),
  );

  const connection = new ClientSideConnection(() => client, {
    readable: incoming,
    writable: outgoing.writable,
  });
  connection.signal.addEventListener("abort", onConnectionEnd, { once: true });
  void connection.closed.then(onConnectionEnd, onConnectionEnd);

  const cancelOnTheWire = (id: Pending["id"]): void => {
    if (id === undefined) {
      return;
    }
    void sendNotification(connection, CANCEL_REQUEST_METHOD, { id }).catch(() => {});
  };

  const peer: AcpPeer = {
    limits,
    signal: ended.signal,
    closed: connection.closed,
    failure: () => failure,
    request<T>(
      method: string,
      params: unknown,
      settle: (response: AcpPeerResponse) => T,
      options: AcpPeerRequestOptions = {},
    ) {
      if (ended.signal.aborted) {
        const closed =
          failure ??
          new AcpClientError(
            "connection_closed",
            `ACP connection is closed; ${method} was not sent`,
          );
        return Promise.reject(closed.forMethod(method));
      }
      if (pending.size >= limits.maxPendingRequests) {
        return Promise.reject(
          new AcpClientError(
            "too_many_requests",
            `${limits.maxPendingRequests} ACP requests are already waiting; ${method} was not sent`,
            { method },
          ),
        );
      }
      return new Promise<T>((resolve, reject) => {
        const entry: Pending = {
          method,
          id: undefined,
          settled: false,
          timer: null,
          detach: () => {},
          finish: (outcome) => {
            if (entry.settled) {
              return;
            }
            entry.settled = true;
            if (entry.timer) {
              clearTimeout(entry.timer);
            }
            entry.detach();
            pending.delete(entry);
            if (outcome.kind === "timeout" || outcome.kind === "cancelled") {
              cancelOnTheWire(entry.id);
              reject(
                outcome.kind === "timeout"
                  ? new AcpClientError("timeout", `ACP request ${method} passed its deadline`, {
                      method,
                    })
                  : new AcpClientError("cancelled", `ACP request ${method} was cancelled`, {
                      method,
                    }),
              );
              return;
            }
            if (outcome.kind === "failure") {
              reject(toAcpClientError(outcome.error, method, failure));
              return;
            }
            try {
              resolve(settle(outcome.response));
            } catch (error) {
              reject(toAcpClientError(error, method, failure));
            }
          },
        };
        pending.add(entry);
        awaitingIds.push(entry);

        const timeoutMs =
          options.timeoutMs === undefined ? limits.requestTimeoutMs : options.timeoutMs;
        if (timeoutMs !== null) {
          entry.timer = setTimeout(() => entry.finish({ kind: "timeout" }), timeoutMs);
        }
        const signal = options.signal;
        if (signal) {
          const onAbort = () => entry.finish({ kind: "cancelled" });
          signal.addEventListener("abort", onAbort, { once: true });
          entry.detach = () => signal.removeEventListener("abort", onAbort);
        }

        sendRequest(connection, method, params).then(
          (result) => entry.finish({ kind: "response", response: { result } }),
          (error: unknown) => {
            // The SDK rejects with the agent's error object as it came: { code, message, data }.
            const agentError = readAgentError(error);
            if (agentError) {
              entry.finish({ kind: "response", response: { error: agentError } });
              return;
            }
            entry.finish({ kind: "failure", error });
          },
        );
      });
    },
    notify(method, params) {
      if (ended.signal.aborted) {
        return Promise.resolve();
      }
      return sendNotification(connection, method, params).catch(() => {});
    },
    onNotification(method, listener) {
      const set = listeners.get(method) ?? new Set();
      set.add(listener);
      listeners.set(method, set);
      return () => {
        set.delete(listener);
      };
    },
    close(reason) {
      if (ended.signal.aborted) {
        return;
      }
      if (reason) {
        failure = reason;
      }
      closedByUs = true;
      failPending(failure ?? new AcpClientError("connection_closed", "ACP connection was closed"));
      ended.abort();
    },
  };

  return peer;
}
