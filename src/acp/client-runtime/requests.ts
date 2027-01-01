import { RequestError } from "@agentclientprotocol/sdk";
import type {
  Client,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from "@agentclientprotocol/sdk";
import { z } from "zod";
import { ACP_MAX_INCOMING_REQUESTS } from "./limits.ts";

/**
 * The client side of an ACP connection: what we answer when the agent asks
 * *us* something. We advertise no file or terminal capability, so those are
 * refused by name. A permission request is put to the caller only for the
 * session this connection started; any other session, a caller that fails or
 * decides something unrecognizable, a connection that aborts, and a pile-up
 * past the incoming cap all answer `cancelled`, which is the safe answer.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), MIT License,
 * Copyright (c) 2026 Lovecast Inc. — src/main/acp/protocol/acp-session-call.ts
 */

export type AcpPermissionRequest = RequestPermissionRequest;
export type AcpPermissionDecision = RequestPermissionResponse;

export type AcpPermissionContext = {
  /** Aborts when the connection ends, so a decision wait never outlives the agent process. */
  signal: AbortSignal;
};

export type AcpClientHandlerOptions = {
  /** The session this connection started; undefined until one has. */
  startedSessionId?: () => string | undefined;
  onPermission?: (
    request: AcpPermissionRequest,
    context: AcpPermissionContext,
  ) => AcpPermissionDecision | Promise<AcpPermissionDecision>;
  /** An extension request (a method outside the protocol) from the agent. */
  onRequest?: (method: string, params: Record<string, unknown>) => unknown;
  onExtensionNotification?: (method: string, params: unknown) => void;
  onSessionUpdate?: (params: unknown) => void;
  maxIncomingRequests?: number;
  signal?: AbortSignal;
};

const decisionSchema = z.looseObject({
  outcome: z.union([
    z.looseObject({ outcome: z.literal("cancelled") }),
    z.looseObject({ outcome: z.literal("selected"), optionId: z.string() }),
    z.looseObject({ outcome: z.literal("allow_with_updates"), updates: z.unknown() }),
  ]),
});

const CANCELLED: AcpPermissionDecision = { outcome: { outcome: "cancelled" } };
const ABORTED = Symbol("aborted");

export function createAcpClientHandler(options: AcpClientHandlerOptions = {}): Client {
  const startedSessionId = options.startedSessionId ?? (() => undefined);
  const maxIncomingRequests = options.maxIncomingRequests ?? ACP_MAX_INCOMING_REQUESTS;
  let active = 0;

  const refuse = (method: string): Promise<never> =>
    Promise.reject(RequestError.methodNotFound(method));

  async function decide(
    request: AcpPermissionRequest,
    onPermission: NonNullable<AcpClientHandlerOptions["onPermission"]>,
  ): Promise<AcpPermissionDecision | typeof ABORTED> {
    const signal = options.signal;
    const pending = Promise.resolve().then(() =>
      onPermission(request, { signal: signal ?? new AbortController().signal }),
    );
    if (!signal) {
      return pending;
    }
    const aborted = new Promise<typeof ABORTED>((resolve) => {
      if (signal.aborted) {
        resolve(ABORTED);
        return;
      }
      signal.addEventListener("abort", () => resolve(ABORTED), { once: true });
    });
    return Promise.race([pending, aborted]);
  }

  return {
    async requestPermission(params) {
      const { onPermission } = options;
      if (
        params.sessionId !== startedSessionId() ||
        !onPermission ||
        active >= maxIncomingRequests
      ) {
        return CANCELLED;
      }
      active += 1;
      try {
        const decision = await decide(params, onPermission);
        if (decision === ABORTED || !decisionSchema.safeParse(decision).success) {
          return CANCELLED;
        }
        return decision;
      } catch {
        return CANCELLED;
      } finally {
        active -= 1;
      }
    },
    async sessionUpdate(params) {
      options.onSessionUpdate?.(params);
    },
    writeTextFile: () => refuse("fs/write_text_file"),
    readTextFile: () => refuse("fs/read_text_file"),
    createTerminal: () => refuse("terminal/create"),
    terminalOutput: () => refuse("terminal/output"),
    releaseTerminal: () => refuse("terminal/release"),
    waitForTerminalExit: () => refuse("terminal/wait_for_exit"),
    killTerminal: () => refuse("terminal/kill"),
    extMethod: (method, params) =>
      options.onRequest
        ? Promise.resolve(options.onRequest(method, params) as Record<string, unknown>)
        : Promise.reject(RequestError.methodNotFound(method)),
    extNotification: async (method, params) => {
      options.onExtensionNotification?.(method, params);
    },
  };
}
