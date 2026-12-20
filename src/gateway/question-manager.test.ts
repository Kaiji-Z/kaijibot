import { describe, expect, it, vi } from "vitest";
import {
  createQuestionManager,
  DEFAULT_QUESTION_TIMEOUT_MINUTES,
  type QuestionAttentionRegistry,
} from "./question-manager.js";

// The ask_user state (spec §8.8): ask upserts an open registry item, answer/timeout/cancel
// settle the waiter and resolve it. The manager writes through the registry (the broadcast
// source), never around it.

function fakeRegistry() {
  const upserts: Array<Record<string, unknown>> = [];
  const resolves: string[] = [];
  const registry: QuestionAttentionRegistry = {
    upsertQuestion: (record) => {
      upserts.push({ ...record });
      return { id: record.id, kind: "question", status: "open" };
    },
    resolveQuestion: (id) => {
      resolves.push(id);
      return { id, kind: "question", status: "resolved" };
    },
  };
  return { registry, upserts, resolves };
}

describe("question manager", () => {
  it("ask registers, upserts the open registry item and arms the default timeout", () => {
    const { registry, upserts, resolves } = fakeRegistry();
    const manager = createQuestionManager({ registry });
    const record = manager.ask({ question: "Which way?", options: ["A", "B"] });
    expect(record.id.startsWith("question:")).toBe(true);
    expect(record.timeoutMinutes).toBe(DEFAULT_QUESTION_TIMEOUT_MINUTES);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({
      id: record.id,
      question: "Which way?",
      options: ["A", "B"],
    });
    expect(resolves).toHaveLength(0);
    expect(manager.get(record.id)?.question).toBe("Which way?");
    manager.dispose();
  });

  it("answer resolves the waiter and resolves the registry item", async () => {
    const { registry, resolves } = fakeRegistry();
    const manager = createQuestionManager({ registry });
    const record = manager.ask({ question: "Proceed?" });
    const waiting = manager.wait(record.id, 5_000);
    const answered = manager.answer(record.id, "yes, go ahead");
    expect(answered).toBe(true);
    await expect(waiting).resolves.toEqual({ status: "answered", answer: "yes, go ahead" });
    expect(resolves).toEqual([record.id]);
    expect(manager.get(record.id)).toBeNull();
    manager.dispose();
  });

  it("a second answer finds nothing (the question is gone)", () => {
    const { registry } = fakeRegistry();
    const manager = createQuestionManager({ registry });
    const record = manager.ask({ question: "Once only" });
    expect(manager.answer(record.id, "first")).toBe(true);
    expect(manager.answer(record.id, "second")).toBe(false);
    manager.dispose();
  });

  it("wait rejects on an unknown id", async () => {
    const { registry } = fakeRegistry();
    const manager = createQuestionManager({ registry });
    await expect(manager.wait("question:missing", 100)).rejects.toThrow(/not found/);
    manager.dispose();
  });

  it("the timeout sweep settles the waiter and resolves the registry item", async () => {
    vi.useFakeTimers();
    try {
      const { registry, resolves } = fakeRegistry();
      const manager = createQuestionManager({ registry, now: Date.now });
      const record = manager.ask({ question: "Slow user", timeoutMinutes: 1 });
      const waiting = manager.wait(record.id, 120_000);
      const settled = vi.fn();
      void waiting.then(settled);
      vi.advanceTimersByTime(61_000);
      // The sweep resolves the waiter synchronously; the .then lands on the microtask queue.
      await Promise.resolve();
      await Promise.resolve();
      expect(settled).toHaveBeenCalledWith({ status: "timeout" });
      expect(resolves).toEqual([record.id]);
      expect(manager.get(record.id)).toBeNull();
      manager.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancel settles the waiter with cancelled (the chat.abort path)", async () => {
    const { registry } = fakeRegistry();
    const manager = createQuestionManager({ registry });
    const record = manager.ask({ question: "Will be aborted" });
    const waiting = manager.wait(record.id, 120_000);
    expect(manager.cancel(record.id)).toBe(true);
    await expect(waiting).resolves.toEqual({ status: "cancelled" });
    manager.dispose();
  });
});
