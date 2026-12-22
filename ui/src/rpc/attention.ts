import type { AttentionItem, AttentionItemStatus } from "../domain/types.ts";
import type { AttentionKind } from "../domain/types.ts";
import { asObject } from "../gateway/frames.ts";

// The "Needs you" methods (spec §5.5 / gateway §8.2). The snapshot pull and the ack both go
// through here so the gateway → client field mapping lives in exactly one place.

export type GatewayRequest = <T = unknown>(method: string, params?: unknown) => Promise<T>;

/** The gateway item shape (spec §8.2): ms timestamps, ms-named fields. */
export type GatewayAttentionItem = {
  id: string;
  kind: AttentionKind;
  status: AttentionItemStatus;
  agentId?: string;
  createdAtMs: number;
  updatedAtMs: number;
  detail: Record<string, unknown>;
};

export function mapAttentionItem(raw: unknown): AttentionItem | null {
  const item = asObject(raw);
  if (!item) {
    return null;
  }
  const id = typeof item.id === "string" ? item.id : null;
  const kind = typeof item.kind === "string" ? item.kind : null;
  // `attention.changed` carries the gateway shape; the store's replay path may also feed an
  // already-mapped client item through here, so `createdAt`/`updatedAt` are accepted too.
  const createdAtMs =
    typeof item.createdAtMs === "number"
      ? item.createdAtMs
      : typeof item.createdAt === "number"
        ? item.createdAt
        : null;
  if (!id || !kind || createdAtMs === null) {
    return null;
  }
  const updatedAtMs =
    typeof item.updatedAtMs === "number"
      ? item.updatedAtMs
      : typeof item.updatedAt === "number"
        ? item.updatedAt
        : createdAtMs;
  const status =
    item.status === "open" || item.status === "acknowledged" || item.status === "resolved"
      ? item.status
      : "open";
  return {
    id,
    kind: kind as AttentionKind,
    status,
    ...(typeof item.agentId === "string" ? { agentId: item.agentId } : {}),
    ...(typeof item.sessionKey === "string" ? { sessionKey: item.sessionKey } : {}),
    ...(typeof item.runId === "string" ? { runId: item.runId } : {}),
    createdAt: createdAtMs,
    updatedAt: updatedAtMs,
    detail: asObject(item.detail) ?? {},
  };
}

export function mapAttentionItems(payload: unknown): AttentionItem[] {
  const items = asObject(payload)?.items;
  if (!Array.isArray(items)) {
    return [];
  }
  return items.map(mapAttentionItem).filter((item): item is AttentionItem => item !== null);
}

/** `attention.list {status:"all", limit:200}` — the pull of §5.5 (connect and reconnect). */
export async function fetchAttentionList(request: GatewayRequest): Promise<AttentionItem[]> {
  const payload = await request("attention.list", { status: "all", limit: 200 });
  return mapAttentionItems(payload);
}

/** Notices only (run.error / run.done / handoff.done); approvals refuse an ack. */
export async function ackAttentionItem(
  request: GatewayRequest,
  id: string,
): Promise<{ ok: boolean; error?: string }> {
  const payload = await request<{ ok?: boolean }>("attention.ack", { id });
  return { ok: payload.ok === true };
}
