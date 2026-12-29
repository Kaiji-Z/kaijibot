import type { SessionRow } from "../domain/types.ts";
import { asObject } from "../gateway/frames.ts";
import type { GatewayRequest } from "./agents.ts";

// The session-side wrappers of the hello pull and the chat page (spec 9.7).

export type SessionsListPayload = {
  sessions?: unknown[];
  defaults?: Record<string, unknown>;
};

function toRow(raw: unknown): SessionRow | null {
  const row = asObject(raw);
  if (!row || typeof row.key !== "string" || !row.key) {
    return null;
  }
  return row as unknown as SessionRow;
}

/** `sessions.list {limit, includeLastMessage}` → the session rows, freshest first. */
export async function fetchSessions(
  request: GatewayRequest,
  params: { limit: number; includeLastMessage: boolean },
): Promise<SessionRow[]> {
  const payload = ((await request<SessionsListPayload>("sessions.list", params)) ??
    {}) as SessionsListPayload;
  const sessions = Array.isArray(payload.sessions) ? payload.sessions : [];
  const rows: SessionRow[] = [];
  for (const raw of sessions) {
    const row = toRow(raw);
    if (row) {
      rows.push(row);
    }
  }
  return rows;
}

/** `sessions.subscribe` — the row updates arrive as `sessions.changed` from then on. */
export async function subscribeSessionChanges(request: GatewayRequest): Promise<boolean> {
  const payload = (await request<{ subscribed?: boolean }>("sessions.subscribe")) ?? {};
  return payload.subscribed === true;
}

/** `sessions.messages.subscribe` — `session.message` mirrors for sessions (the chat page, T2).
 * The gateway schema takes ONE `key` per call, so an array subscribes each session in turn
 * (found live in T5.8: `{sessionKeys}` was rejected INVALID_REQUEST on every bot page).
 *
 * The gateway files a session under its lower-case key and keys every event to that key; it
 * answers each call with the key it filed the session under. An address with capitals in its
 * key names the same conversation but is shown none of its replies, so a caller follows `keys`.
 * A call that failed leaves the key it asked with. */
export async function subscribeSessionMessages(
  request: GatewayRequest,
  params: { sessionKeys: string[] },
): Promise<{ subscribed: boolean; keys: string[] }> {
  const payloads = await Promise.all(
    params.sessionKeys.map((key) =>
      request<{ subscribed?: boolean; key?: string }>("sessions.messages.subscribe", { key }).catch(
        () => null,
      ),
    ),
  );
  return {
    subscribed: payloads.every((payload) => payload?.subscribed === true),
    keys: payloads.map((payload, index) => {
      const key = payload?.key;
      return typeof key === "string" && key ? key : (params.sessionKeys[index] ?? "");
    }),
  };
}

/** `sessions.messages.unsubscribe` — stops the mirrors (the page effect's cleanup). */
export async function unsubscribeSessionMessages(
  request: GatewayRequest,
  params: { sessionKeys: string[] },
): Promise<boolean> {
  const payloads = await Promise.all(
    params.sessionKeys.map((key) =>
      request<{ subscribed?: boolean }>("sessions.messages.unsubscribe", { key }).catch(() => null),
    ),
  );
  return payloads.every((payload) => payload?.subscribed === false);
}

/** `sessions.steer {key, message}` — injects into the running turn (interrupts if active). */
export function steerSession(
  request: GatewayRequest,
  params: { key: string; message: string },
): Promise<unknown> {
  return request("sessions.steer", params);
}

/** `sessions.send {key, message}` — queues the message for the session's next turn. */
export function sendSession(
  request: GatewayRequest,
  params: { key: string; message: string },
): Promise<unknown> {
  return request("sessions.send", params);
}

/** `sessions.reset {key, reason}` — `new` starts a fresh topic, `reset` clears the context. */
export function resetSession(
  request: GatewayRequest,
  params: { key: string; reason: "new" | "reset" },
): Promise<unknown> {
  return request("sessions.reset", params);
}

/** `sessions.patch {key, ...}` — session-level settings (model, thinkingLevel, the name, the
 *  pin). A `null` clears the field: the model goes back to the bot's, the name to the derived
 *  title, the pin off. */
export function patchSession(
  request: GatewayRequest,
  params: {
    key: string;
    model?: string | null;
    thinkingLevel?: string | null;
    label?: string | null;
    /** 置顶 (chat-parity C4): the gateway keeps the mark on the session, so it survives a reload. */
    pinned?: boolean | null;
  },
): Promise<unknown> {
  return request("sessions.patch", params);
}

/** `sessions.create {agentId, label?}` → the new session's key (`agent:<id>:dashboard:<uuid>`
 *  when the caller names no key; live 2026-12-22). */
export async function createSession(
  request: GatewayRequest,
  params: { agentId: string; label?: string },
): Promise<string> {
  const payload = asObject(await request("sessions.create", params));
  const key = payload?.key;
  if (typeof key !== "string" || !key) {
    throw new Error("sessions.create returned no session key");
  }
  return key;
}

/** `sessions.delete {key}` — the gateway archives the transcript. */
export function deleteSession(request: GatewayRequest, params: { key: string }): Promise<unknown> {
  return request("sessions.delete", params);
}

/** `sessions.compact {key}` — compacts the context now, or says why it did not
 *  (`compacted: false, reason: "no real conversation messages"`, live 2026-12-22). */
export async function compactSession(
  request: GatewayRequest,
  params: { key: string },
): Promise<{ compacted: boolean; reason?: string }> {
  const payload = asObject(await request("sessions.compact", params));
  const reason = payload?.reason;
  return {
    compacted: payload?.compacted === true,
    ...(typeof reason === "string" && reason ? { reason } : {}),
  };
}
