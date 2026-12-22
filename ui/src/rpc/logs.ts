import { asObject } from "../gateway/frames.ts";
import type { GatewayRequest } from "./attention.ts";

// The gateway log tail (§5.9 logs). `logs.tail` returns the newest lines plus the cursor to
// continue from; the section shows the lines verbatim and offers a refresh.

export type LogTailView = {
  cursor: number;
  lines: string[];
};

export function mapLogTail(raw: unknown): LogTailView {
  const payload = asObject(raw) ?? {};
  const lines = Array.isArray(payload.lines)
    ? payload.lines.filter((line): line is string => typeof line === "string")
    : [];
  return {
    cursor: typeof payload.cursor === "number" ? payload.cursor : 0,
    lines,
  };
}

/** `logs.tail {limit}` — the newest log lines for the system › logs section. */
export async function fetchLogTail(request: GatewayRequest, limit = 200): Promise<LogTailView> {
  const payload = await request("logs.tail", { limit });
  return mapLogTail(payload);
}
