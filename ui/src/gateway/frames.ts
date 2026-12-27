// What the gateway's `agent` event carries. The interesting fields live in `data`, one shape per
// `stream` (fixtures 2026-12-19); unknown streams are merged nowhere but still reach the bus.

import type { GatewayEventFrame } from "./gateway.ts";

export type AgentStreamName =
  | "lifecycle"
  | "assistant"
  | "thinking"
  | "item"
  | "tool"
  | "command_output"
  | "compaction"
  | string;

export type AgentEventPayload = {
  runId?: string;
  stream: AgentStreamName;
  data?: Record<string, unknown>;
  sessionKey?: string;
  seq?: number;
  ts?: number;
  error?: unknown;
};

export type ChatEventPayload = {
  runId?: string;
  sessionKey?: string;
  seq?: number;
  state?: "delta" | "final" | "error" | "aborted" | string;
  message?: {
    role?: string;
    content?: unknown;
    timestamp?: number;
    provider?: string;
    model?: string;
    stopReason?: string;
    /** How long that model call took — where the aborted / refused call ended (2026-12-22). */
    durationMs?: number;
    usage?: Record<string, unknown>;
  };
  /** On a delta for a connection that declared `chat-deltas` (2026-12-27): the words it was not
   *  shown, and where they start in the reply; such a frame carries no `message`. The final,
   *  aborted and error frames carry the whole text either way. */
  delta?: { from: number; text: string };
  /** Why a `state:"error"` frame failed, when the failure wrote no message of its own (a slash
   *  command runs no agent turn: the gateway sends the reason here and nothing else). */
  errorMessage?: string;
};

/** Two shapes share this event. The chat pipeline sends the row nested under `session` (with
 *  `phase` / `runId`); the sessions methods (create, patch, reset, delete, send, compact) send
 *  the row's fields FLAT beside `sessionKey` and `reason`, with no `key` (live 2026-12-22). */
export type SessionChangedPayload = {
  sessionKey?: string;
  /** The sessions methods' reason (create / patch / reset / new / delete / send / abort / compact). */
  reason?: string;
  compacted?: boolean;
  phase?: "start" | "end" | "message" | string;
  runId?: string;
  ts?: number;
  messageSeq?: number;
  messageId?: string;
  session?: Record<string, unknown>;
};

export type SessionMessagePayload = {
  sessionKey?: string;
  message?: {
    role?: string;
    content?: unknown;
    timestamp?: number;
    provider?: string;
    model?: string;
  };
  messageSeq?: number;
  messageId?: string;
  /** The run that wrote the row, in the id space of the `chat` frames; absent when the gateway
   *  attributes the row to no run (an older gateway never sends it). */
  runId?: string;
  session?: Record<string, unknown>;
  updatedAt?: number;
};

export type SessionToolPayload = {
  runId?: string;
  stream?: string;
  data?: Record<string, unknown>;
  sessionKey?: string;
  seq?: number;
  ts?: number;
  session?: Record<string, unknown>;
};

/** The one event frame of the gateway protocol — the store layer's name for GatewayEventFrame
 * (one definition, so the connection layer and the stores cannot drift; payload stays optional
 * per the protocol, and the store functions treat a non-object payload as no-op via asObject). */
export type GatewayFrame = GatewayEventFrame;

/** Reads the payload as one of the shapes above; `null` when it is not an object. */
export function asObject(payload: unknown): Record<string, unknown> | null {
  return payload !== null && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : null;
}
