import { describe, expect, it } from "vitest";
import {
  ACP_MAX_INCOMING_REQUESTS,
  ACP_MAX_LINE_BYTES,
  ACP_MAX_PENDING_REQUESTS,
  resolveAcpPeerLimits,
} from "./limits.ts";

describe("resolveAcpPeerLimits", () => {
  it("defaults to the Orca limits: 31 MiB frames, 128 pending and 128 incoming, no request deadline", () => {
    expect(ACP_MAX_LINE_BYTES).toBe(31 * 1024 * 1024);
    expect(ACP_MAX_PENDING_REQUESTS).toBe(128);
    expect(ACP_MAX_INCOMING_REQUESTS).toBe(128);
    expect(resolveAcpPeerLimits()).toEqual({
      maxLineBytes: 31 * 1024 * 1024,
      maxPendingRequests: 128,
      maxIncomingRequests: 128,
      requestTimeoutMs: null,
    });
  });

  it("takes an explicit tighter or looser limit and an explicit deadline", () => {
    const limits = resolveAcpPeerLimits({
      maxLineBytes: 1024,
      maxPendingRequests: 4,
      maxIncomingRequests: 2,
      requestTimeoutMs: 5_000,
    });
    expect(limits).toEqual({
      maxLineBytes: 1024,
      maxPendingRequests: 4,
      maxIncomingRequests: 2,
      requestTimeoutMs: 5_000,
    });
  });

  it("refuses zero, negative, fractional and non-finite limits and deadlines", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => resolveAcpPeerLimits({ maxLineBytes: bad })).toThrow(/positive finite/);
      expect(() => resolveAcpPeerLimits({ maxPendingRequests: bad })).toThrow(/positive finite/);
      expect(() => resolveAcpPeerLimits({ maxIncomingRequests: bad })).toThrow(/positive finite/);
      expect(() => resolveAcpPeerLimits({ requestTimeoutMs: bad })).toThrow(/positive finite/);
    }
  });

  it("treats a null deadline as no deadline and an undefined field as its default", () => {
    expect(resolveAcpPeerLimits({ requestTimeoutMs: null }).requestTimeoutMs).toBeNull();
    expect(resolveAcpPeerLimits({ maxLineBytes: 2048 }).maxPendingRequests).toBe(128);
  });
});
