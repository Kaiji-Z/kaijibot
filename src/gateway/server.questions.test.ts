import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { WebSocket } from "ws";
import { startGatewayServerHarness, type GatewayServerHarness } from "./server.e2e-ws-harness.js";
import { installGatewayTestHooks, rpcReq } from "./test-helpers.js";

// Spec §8.8 over a live connection: question.ask announces the open item through
// attention.changed, question.answer resolves the waiter and the item, question.wait answers,
// and the hello lists the new methods.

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
  item: { id: string; kind: string; status: string; detail: Record<string, unknown> };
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

describe("gateway questions over ws", () => {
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
    "ask → attention.changed added → answer → wait resolves and the item resolves",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const observer = await openTrackedClient({
        scopes: ["operator.read", "operator.write", "operator.approvals", "operator.admin"],
      });
      const frames = collectFrames(observer.ws);
      const asker = await openTrackedClient({ scopes: ["operator.approvals"] });

      const ask = await rpcReq<{ id?: string; expiresAtMs?: number }>(asker.ws, "question.ask", {
        question: "Which approach should I take?",
        options: ["fast", "safe"],
        timeoutMinutes: 2,
      });
      expect(ask.ok, JSON.stringify(ask.error ?? ask)).toBe(true);
      const questionId = ask.payload?.id ?? "";
      expect(questionId.startsWith("question:")).toBe(true);

      const added = await waitForEvent<AttentionChanged>(
        frames,
        "attention.changed",
        (payload) => payload.item.kind === "question" && payload.item.id === questionId,
      );
      expect(added.reason).toBe("added");
      expect(added.item.detail.question).toBe("Which approach should I take?");
      expect(added.item.detail.options).toEqual(["fast", "safe"]);

      // The registry is the broadcast source: attention.list must contain the item too
      // (the live T3.5 run caught an event-only path that skipped the registry).
      const listed = await rpcReq<{
        items?: Array<{ id?: string; kind?: string; status?: string }>;
      }>(observer.ws, "attention.list", { status: "open", limit: 200 });
      const openItem = (listed.payload?.items ?? []).find((entry) => entry.id === questionId);
      expect(openItem?.kind).toBe("question");
      expect(openItem?.status).toBe("open");

      // The answer comes from the operator (write scope is enough).
      const answerer = await openTrackedClient({ scopes: ["operator.read", "operator.write"] });
      const answered = await rpcReq(answerer.ws, "question.answer", {
        id: questionId,
        answer: "the safe one",
      });
      expect(answered.ok, JSON.stringify(answered.error ?? answered)).toBe(true);

      const resolved = await waitForEvent<AttentionChanged>(
        frames,
        "attention.changed",
        (payload) => payload.item.id === questionId && payload.reason === "resolved",
      );
      expect(resolved.item.status).toBe("resolved");

      // The list reflects the resolution as well.
      const relisted = await rpcReq<{
        items?: Array<{ id?: string; kind?: string; status?: string }>;
      }>(observer.ws, "attention.list", { status: "all", limit: 200 });
      const settledItem = (relisted.payload?.items ?? []).find((entry) => entry.id === questionId);
      expect(settledItem?.status).toBe("resolved");

      // Answering again finds nothing.
      const again = await rpcReq(answerer.ws, "question.answer", {
        id: questionId,
        answer: "second",
      });
      expect(again.ok).toBe(false);
    },
  );

  test(
    "question.wait resolves with the answer; an unknown id refuses",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const asker = await openTrackedClient({
        scopes: ["operator.approvals", "operator.read", "operator.write"],
      });

      const missing = await rpcReq(asker.ws, "question.wait", {
        id: "question:missing",
        timeoutMs: 500,
      });
      expect(missing.ok).toBe(false);

      const ask = await rpcReq<{ id?: string }>(asker.ws, "question.ask", {
        question: "Ready?",
        timeoutMinutes: 2,
      });
      const questionId = ask.payload?.id ?? "";

      const answerer = await openTrackedClient({ scopes: ["operator.read", "operator.write"] });
      // Fire the wait first, then answer while it is in flight — the §8.8 race in miniature.
      const waitPromise = rpcReq<{ status?: string; answer?: string }>(asker.ws, "question.wait", {
        id: questionId,
        timeoutMs: 15_000,
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const answer = await rpcReq(answerer.ws, "question.answer", {
        id: questionId,
        answer: "ready when you are",
      });
      expect(answer.ok).toBe(true);
      const waited = await waitPromise;
      expect(waited.ok).toBe(true);
      expect(waited.payload?.status).toBe("answered");
      expect(waited.payload?.answer).toBe("ready when you are");
    },
  );

  test(
    "question.cancel settles the question (the chat.abort path)",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const asker = await openTrackedClient({
        scopes: ["operator.approvals", "operator.read", "operator.write"],
      });
      const ask = await rpcReq<{ id?: string }>(asker.ws, "question.ask", {
        question: "Will be cancelled",
        timeoutMinutes: 5,
      });
      const questionId = ask.payload?.id ?? "";
      const waitPromise = rpcReq<{ status?: string }>(asker.ws, "question.wait", {
        id: questionId,
        timeoutMs: 15_000,
      });
      const cancel = await rpcReq(asker.ws, "question.cancel", { id: questionId });
      expect(cancel.ok).toBe(true);
      const waited = await waitPromise;
      expect(waited.payload?.status).toBe("cancelled");
    },
  );

  test("hello lists the question methods", { timeout: TEST_TIMEOUT_MS }, async () => {
    const { hello } = await openTrackedClient({ scopes: ["operator.read"] });
    const features = (hello as { features?: { methods?: string[] } }).features;
    expect(features?.methods).toContain("question.ask");
    expect(features?.methods).toContain("question.wait");
    expect(features?.methods).toContain("question.answer");
    expect(features?.methods).toContain("question.cancel");
  });
});
