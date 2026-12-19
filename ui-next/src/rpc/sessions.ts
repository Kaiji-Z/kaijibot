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

/** `sessions.messages.subscribe` — `session.message` mirrors for sessions (the chat page, T2). */
export async function subscribeSessionMessages(
  request: GatewayRequest,
  params: { sessionKeys: string[] },
): Promise<boolean> {
  const payload =
    (await request<{ subscribed?: boolean }>("sessions.messages.subscribe", params)) ?? {};
  return payload.subscribed === true;
}
