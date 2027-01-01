// Limits of one connection to an ACP agent process.
//
// Adapted from Orca (https://github.com/stablyai/orca), MIT License,
// Copyright (c) 2026 Lovecast Inc. — src/main/acp/transport/acp-peer-limits.ts

/** One NDJSON line past this is refused: an agent that writes without a newline never gets to grow our memory. */
export const ACP_MAX_LINE_BYTES = 31 * 1024 * 1024;
/** Requests we have sent and not yet had answered. */
export const ACP_MAX_PENDING_REQUESTS = 128;
/** Requests the agent has made and we are still answering. */
export const ACP_MAX_INCOMING_REQUESTS = 128;

/** The longest delay setTimeout takes before it overflows and fires at once. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export type AcpPeerLimitsInput = {
  maxLineBytes?: number;
  maxPendingRequests?: number;
  maxIncomingRequests?: number;
  /** A deadline for every request; null means a request may wait for its answer as long as the agent runs. */
  requestTimeoutMs?: number | null;
};

export type AcpPeerLimits = {
  maxLineBytes: number;
  maxPendingRequests: number;
  maxIncomingRequests: number;
  requestTimeoutMs: number | null;
};

export function resolveAcpPeerLimits(input: AcpPeerLimitsInput = {}): AcpPeerLimits {
  return {
    maxLineBytes: bounded(input.maxLineBytes, ACP_MAX_LINE_BYTES),
    maxPendingRequests: bounded(input.maxPendingRequests, ACP_MAX_PENDING_REQUESTS),
    maxIncomingRequests: bounded(input.maxIncomingRequests, ACP_MAX_INCOMING_REQUESTS),
    requestTimeoutMs: requestTimeout(input.requestTimeoutMs),
  };
}

function bounded(value: number | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("ACP limits must be positive finite integers");
  }
  return value;
}

function requestTimeout(value: number | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_TIMER_DELAY_MS) {
    throw new Error(
      "ACP timeouts must be positive finite timer durations, at most one setTimeout can carry",
    );
  }
  return value;
}
