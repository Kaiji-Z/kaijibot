import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { WebSocket } from "ws";
import { startGatewayServerHarness, type GatewayServerHarness } from "./server.e2e-ws-harness.js";
import { installGatewayTestHooks, rpcReq } from "./test-helpers.js";

// Spec §8.7 ws rows: the registry is reachable from a live connection (approval round trip
// via attention.changed / attention.list / attention.ack), and attention.changed stays behind
// the operator.read event guard while the underlying approval events keep their own guard.

installGatewayTestHooks({ scope: "suite" });

const TEST_TIMEOUT_MS = 20_000;
const EVENT_WAIT_MS = 8_000;

let harness: GatewayServerHarness;

type GatewayFrame = {
  type?: string;
  id?: string;
  ok?: boolean;
  event?: string;
  payload?: Record<string, unknown> | null;
  error?: { message?: string } | null;
};

type AttentionChanged = {
  item: {
    id: string;
    kind: string;
    status: string;
    detail: Record<string, unknown>;
  };
  reason: string;
};

beforeAll(async () => {
  harness = await startGatewayServerHarness();
});

afterAll(async () => {
  await harness.close();
});

function collectFrames(ws: WebSocket): GatewayFrame[] {
  const frames: GatewayFrame[] = [];
  const onMessage = (raw: unknown) => {
    try {
      frames.push(JSON.parse(String(raw)) as GatewayFrame);
    } catch {
      /* non-JSON frames are not ours */
    }
  };
  ws.on("message", onMessage);
  return frames;
}

async function waitForEvent<T>(
  frames: GatewayFrame[],
  event: string,
  predicate: (payload: T) => boolean,
  timeoutMs = EVENT_WAIT_MS,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const frame of frames) {
      if (frame.type === "event" && frame.event === event) {
        const payload = frame.payload as T;
        if (predicate(payload)) {
          return payload;
        }
      }
    }
    if (Date.now() > deadline) {
      throw new Error(`timeout waiting for event ${event}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("gateway attention registry over ws", () => {
  let openClients: Array<{ ws: WebSocket }> = [];

  afterEach(async () => {
    for (const client of openClients.splice(0)) {
      try {
        client.ws.close();
      } catch {
        /* already closed */
      }
    }
  });

  const openTrackedClient = async (opts?: Parameters<typeof harness.openClient>[0]) => {
    const client = await harness.openClient(opts);
    openClients.push(client);
    return client;
  };

  test(
    "approval round trip: exec.approval.requested adds an item, resolve resolves it",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const observer = await openTrackedClient({
        scopes: ["operator.read", "operator.write", "operator.approvals", "operator.admin"],
      });
      const frames = collectFrames(observer.ws);

      const requester = await openTrackedClient({
        scopes: ["operator.read", "operator.approvals"],
      });

      const empty = await rpcReq<{ items: Array<{ id: string; kind: string }> }>(
        observer.ws,
        "attention.list",
      );
      expect(empty.ok, JSON.stringify(empty.error ?? empty)).toBe(true);
      expect((empty.payload?.items ?? []).filter((item) => item.kind === "approval.exec")).toEqual(
        [],
      );

      // twoPhase so the request responds "accepted" immediately; the decision arrives later.
      const request = await rpcReq<{ status?: string; id?: string }>(
        requester.ws,
        "exec.approval.request",
        { command: "echo approval-registry-test", timeoutMs: 15_000, twoPhase: true },
      );
      expect(request.ok).toBe(true);
      const approvalId = request.payload?.id ?? "";
      expect(approvalId).toBeTruthy();

      // The registry folds the event into an open item and announces it.
      const added = await waitForEvent<AttentionChanged>(
        frames,
        "attention.changed",
        (payload) =>
          payload.item.kind === "approval.exec" &&
          payload.item.id === `approval.exec:${approvalId}`,
      );
      expect(added.reason).toBe("added");
      expect(added.item.status).toBe("open");

      const listed = await rpcReq<{ items: Array<{ id: string; status: string }> }>(
        observer.ws,
        "attention.list",
        { status: "open" },
      );
      expect(listed.ok).toBe(true);
      expect(
        (listed.payload?.items ?? []).some((item) => item.id === `approval.exec:${approvalId}`),
      ).toBe(true);

      // Approvals are only resolved through their own method — ack refuses.
      const ack = await rpcReq(observer.ws, "attention.ack", {
        id: `approval.exec:${approvalId}`,
      });
      expect(ack.ok).toBe(false);

      const resolve = await rpcReq(observer.ws, "exec.approval.resolve", {
        id: approvalId,
        decision: "allow-once",
      });
      expect(resolve.ok).toBe(true);

      const resolved = await waitForEvent<AttentionChanged>(
        frames,
        "attention.changed",
        (payload) =>
          payload.item.id === `approval.exec:${approvalId}` && payload.reason === "resolved",
      );
      expect(resolved.item.status).toBe("resolved");

      const afterList = await rpcReq<{ items: Array<{ id: string; status: string }> }>(
        observer.ws,
        "attention.list",
        {},
      );
      const item = (afterList.payload?.items ?? []).find(
        (entry) => entry.id === `approval.exec:${approvalId}`,
      );
      expect(item?.status).toBe("resolved");
    },
  );

  test(
    "attention.changed stays behind operator.read; the approval events keep their guard",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      // approvals-only client: may hear approval events, not attention.changed.
      const approvalsOnly = await openTrackedClient({
        scopes: ["operator.approvals"],
      });
      const framesApprovalsOnly = collectFrames(approvalsOnly.ws);

      const reader = await openTrackedClient({
        scopes: ["operator.read", "operator.write", "operator.approvals", "operator.admin"],
      });
      const framesReader = collectFrames(reader.ws);

      const requester = await openTrackedClient({
        scopes: ["operator.read", "operator.approvals"],
      });

      const request = await rpcReq<{ status?: string; id?: string }>(
        requester.ws,
        "exec.approval.request",
        { command: "echo attention-scope-guard", timeoutMs: 15_000, twoPhase: true },
      );
      expect(request.ok).toBe(true);
      const approvalId = request.payload?.id ?? "";

      await waitForEvent<Record<string, unknown>>(
        framesApprovalsOnly,
        "exec.approval.requested",
        (payload) => (payload as { id?: string }).id === approvalId,
      );
      await waitForEvent<AttentionChanged>(
        framesReader,
        "attention.changed",
        (payload) => payload.item.id === `approval.exec:${approvalId}`,
      );
      // By the time the reader saw attention.changed, the filtered client was already
      // evaluated in the same broadcast pass — its absence is the guard working.
      expect(framesApprovalsOnly.some((frame) => frame.event === "attention.changed")).toBe(false);

      await rpcReq(reader.ws, "exec.approval.resolve", {
        id: approvalId,
        decision: "deny",
      });
      await waitForEvent<AttentionChanged>(
        framesReader,
        "attention.changed",
        (payload) =>
          payload.item.id === `approval.exec:${approvalId}` && payload.reason === "resolved",
      );
    },
  );

  test("hello lists the attention methods and event", { timeout: TEST_TIMEOUT_MS }, async () => {
    const { hello } = await openTrackedClient({
      scopes: ["operator.read", "operator.write", "operator.approvals", "operator.admin"],
    });
    const features = (hello as { features?: { methods?: string[]; events?: string[] } }).features;
    expect(features?.methods).toContain("attention.list");
    expect(features?.methods).toContain("attention.ack");
    expect(features?.events).toContain("attention.changed");
  });
});
