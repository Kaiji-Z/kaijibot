import {
  ADMIN_SCOPE,
  APPROVALS_SCOPE,
  PAIRING_SCOPE,
  READ_SCOPE,
  WRITE_SCOPE,
} from "./method-scopes.js";
import {
  GATEWAY_CLIENT_CAPS,
  hasGatewayClientCap,
  type GatewayClientCap,
} from "./protocol/client-info.js";
import { MAX_BUFFERED_BYTES } from "./server-constants.js";
import type { GatewayWsClient } from "./server/ws-types.js";
import { logWs, shouldLogWs, summarizeAgentEventForWsLog } from "./ws-log.js";

const EVENT_SCOPE_GUARDS: Record<string, string[]> = {
  "exec.approval.requested": [APPROVALS_SCOPE],
  "exec.approval.resolved": [APPROVALS_SCOPE],
  "plugin.approval.requested": [APPROVALS_SCOPE],
  "plugin.approval.resolved": [APPROVALS_SCOPE],
  "device.pair.requested": [PAIRING_SCOPE],
  "device.pair.resolved": [PAIRING_SCOPE],
  "node.pair.requested": [PAIRING_SCOPE],
  "node.pair.resolved": [PAIRING_SCOPE],
  "attention.changed": [READ_SCOPE],
  "coordination.changed": [READ_SCOPE],
  "sessions.changed": [READ_SCOPE],
  "session.message": [READ_SCOPE],
  "session.tool": [READ_SCOPE],
};

export type GatewayBroadcastStateVersion = {
  presence?: number;
  health?: number;
};

export type GatewayBroadcastOpts = {
  dropIfSlow?: boolean;
  stateVersion?: GatewayBroadcastStateVersion;
  /** An encoding of the same event for the connections that declared a client capability. */
  forCap?: GatewayBroadcastVariant;
};

export type GatewayBroadcastVariant = {
  /** The capability a connection declares in the `caps` of its `connect` params. */
  cap: GatewayClientCap;
  /**
   * What those connections get instead of the common payload; `null` leaves them out of the
   * event. One event all the same: both frames carry the event's one `seq`, and the next
   * numbered frame a left-out connection receives says how many were left out before it
   * (`withheld`, 2026-12-28) so that the event's `seq` does not read as a hole.
   */
  payload: unknown | null;
};

export type GatewayBroadcastFn = (
  event: string,
  payload: unknown,
  opts?: GatewayBroadcastOpts,
) => void;

export type GatewayBroadcastToConnIdsFn = (
  event: string,
  payload: unknown,
  connIds: ReadonlySet<string>,
  opts?: GatewayBroadcastOpts,
) => void;

function hasEventScope(client: GatewayWsClient, event: string): boolean {
  const required = EVENT_SCOPE_GUARDS[event];
  if (!required) {
    return true;
  }
  const role = client.connect.role ?? "operator";
  if (role !== "operator") {
    return false;
  }
  const scopes = Array.isArray(client.connect.scopes) ? client.connect.scopes : [];
  if (scopes.includes(ADMIN_SCOPE)) {
    return true;
  }
  if (required.includes(READ_SCOPE)) {
    return scopes.includes(READ_SCOPE) || scopes.includes(WRITE_SCOPE);
  }
  return required.some((scope) => scopes.includes(scope));
}

export function createGatewayBroadcaster(params: { clients: Set<GatewayWsClient> }) {
  let seq = 0;
  /**
   * Per connection, the numbered events since its last frame that it was left out of — by a
   * capability it declared (the `chat-deltas` variant encodes the reply as deltas, so the
   * per-token `agent` event is withheld) or by its scopes (the event is not on its stream at
   * all, but it still took a `seq`). They are not a miss on the stream it reads, so the next
   * numbered frame carries the count as `withheld` and the client's gap check passes over them.
   * Without it the Control UI — a `chat-deltas` connection since 2026-12-27 — saw every streamed
   * delta as a gap and re-pulled five lists per tick (lab 2026-12-28: 34 pulls in a 6 s reply).
   * `withheld` is an additive optional field on the event frame, and only a connection that
   * said it reads it is told: one that declared a capability whose own left-out events already
   * ride on it, or the `withheld` capability (every `GatewayClient` declares it since
   * 2026-12-28, and its gap check reads the field like the Control UI does). Being outside an
   * event's scopes counts for those connections only; any other client keeps the gap it always
   * had, for it validates a frame against its schema and would drop one carrying a field it
   * does not know.
   */
  const withheldFrom = new WeakMap<GatewayWsClient, number>();
  const WITHHELD_HEAD = '{"type":"event"';
  /** Whether the connection reads the `withheld` note (see `withheldFrom`). */
  const readsWithheld = (c: GatewayWsClient): boolean =>
    hasGatewayClientCap(c.connect.caps, GATEWAY_CLIENT_CAPS.WITHHELD) ||
    hasGatewayClientCap(c.connect.caps, GATEWAY_CLIENT_CAPS.CHAT_DELTAS);

  const broadcastInternal = (
    event: string,
    payload: unknown,
    opts?: GatewayBroadcastOpts,
    targetConnIds?: ReadonlySet<string>,
  ) => {
    if (params.clients.size === 0) {
      return;
    }
    const isTargeted = Boolean(targetConnIds);
    const eventSeq = isTargeted ? undefined : ++seq;
    const variant = opts?.forCap;
    // Each frame body is built when a client is found that reads it: a reply's delta is sent as
    // two encodings, and a gateway with only Control UIs on it never builds the whole-text one.
    const bodyOf = (framePayload: unknown) =>
      JSON.stringify({
        type: "event",
        event,
        payload: framePayload,
        seq: eventSeq,
        stateVersion: opts?.stateVersion,
      });
    // The note of what was withheld goes in front of the body it rides on, once per connection.
    const withNote = (body: string, count: number) =>
      `${WITHHELD_HEAD},"withheld":${count}${body.slice(WITHHELD_HEAD.length)}`;
    let commonFrame: string | undefined;
    let variantFrame: string | null | undefined;
    if (shouldLogWs()) {
      const logMeta: Record<string, unknown> = {
        event,
        seq: eventSeq ?? "targeted",
        clients: params.clients.size,
        targets: targetConnIds ? targetConnIds.size : undefined,
        dropIfSlow: opts?.dropIfSlow,
        variant: variant ? { cap: variant.cap, withheld: variant.payload === null } : undefined,
        presenceVersion: opts?.stateVersion?.presence,
        healthVersion: opts?.stateVersion?.health,
      };
      if (event === "agent") {
        Object.assign(logMeta, summarizeAgentEventForWsLog(payload));
      }
      logWs("out", "event", logMeta);
    }
    for (const c of params.clients) {
      if (targetConnIds && !targetConnIds.has(c.connId)) {
        continue;
      }
      if (!hasEventScope(c, event)) {
        // Outside this connection's scopes: the event took a `seq` it will never receive. A
        // connection that said it reads `withheld` is told, so the number is no hole to it; any
        // other keeps the gap it always had — told, it would drop a frame it does not know.
        if (eventSeq !== undefined && readsWithheld(c)) {
          withheldFrom.set(c, (withheldFrom.get(c) ?? 0) + 1);
        }
        continue;
      }
      let out: string;
      if (variant && hasGatewayClientCap(c.connect.caps, variant.cap)) {
        if (variant.payload === null) {
          // Left out by its own declaration: the event is numbered on the stream it does read.
          if (eventSeq !== undefined) {
            withheldFrom.set(c, (withheldFrom.get(c) ?? 0) + 1);
          }
          continue;
        }
        variantFrame ??= bodyOf(variant.payload);
        out = variantFrame;
      } else {
        commonFrame ??= bodyOf(payload);
        out = commonFrame;
      }
      if (eventSeq !== undefined) {
        const withheld = withheldFrom.get(c);
        if (withheld) {
          // The note rides on this frame alone. A frame dropped below is a real miss and takes
          // the note down with it: the hole it leaves is the client's to see.
          withheldFrom.delete(c);
          out = withNote(out, withheld);
        }
      }
      const slow = c.socket.bufferedAmount > MAX_BUFFERED_BYTES;
      if (slow && opts?.dropIfSlow) {
        continue;
      }
      if (slow) {
        try {
          c.socket.close(1008, "slow consumer");
        } catch {
          /* ignore */
        }
        continue;
      }
      try {
        c.socket.send(out);
      } catch {
        /* ignore */
      }
    }
  };

  const broadcast: GatewayBroadcastFn = (event, payload, opts) =>
    broadcastInternal(event, payload, opts);

  const broadcastToConnIds: GatewayBroadcastToConnIdsFn = (event, payload, connIds, opts) => {
    if (connIds.size === 0) {
      return;
    }
    broadcastInternal(event, payload, opts, connIds);
  };

  return { broadcast, broadcastToConnIds };
}
