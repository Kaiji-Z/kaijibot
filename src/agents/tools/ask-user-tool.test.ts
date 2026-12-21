import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAskUserTool } from "./ask-user-tool.js";

// Spec §8.8 tool behavior: the answered wait becomes "The user answered: …", the timeout
// becomes the don't-ask-again text, and an abort rejects and cancels the question. The
// gateway line is mocked at the seam the exec approvals use (callGatewayTool).

const callMock = vi.fn();

vi.mock("./gateway.js", () => ({
  callGatewayTool: (...args: unknown[]) => callMock(...args),
}));

function askCall(params: Record<string, unknown>) {
  return callMock.mock.calls.find(
    (call) =>
      call[0] === "question.ask" &&
      JSON.stringify(call[2]).includes(JSON.stringify(params.question)),
  );
}

beforeEach(() => {
  callMock.mockReset();
  callMock.mockImplementation((method: string) => {
    if (method === "question.ask") {
      return Promise.resolve({ id: "question:test-1", expiresAtMs: Date.now() + 60_000 });
    }
    return Promise.resolve({ status: "timeout" });
  });
});

describe("ask_user tool", () => {
  it("the input schema carries no union — flat object with question/options/timeoutMinutes", () => {
    const tool = createAskUserTool();
    expect(tool.name).toBe("ask_user");
    expect(JSON.stringify(tool.parameters)).not.toContain("anyOf");
    expect(JSON.stringify(tool.parameters)).not.toContain("oneOf");
    expect(JSON.stringify(tool.parameters)).not.toContain("anyOf");
  });

  it("an answered wait returns the answer text", async () => {
    callMock.mockImplementation((method: string) => {
      if (method === "question.ask") {
        return Promise.resolve({ id: "question:test-2", expiresAtMs: Date.now() + 60_000 });
      }
      if (method === "question.wait") {
        return Promise.resolve({ status: "answered", answer: "the safe one" });
      }
      return Promise.resolve({ ok: true });
    });
    const tool = createAskUserTool({ sessionKey: "agent:main:main", agentId: "main" });
    const result = await tool.execute("t1", { question: "Which way?" }, undefined, () => {});
    // JSON.stringify escapes the quotes, so assert the pieces.
    expect(JSON.stringify(result.content)).toContain("The user answered:");
    expect(JSON.stringify(result.content)).toContain("the safe one");
    // The registration carried the session context for the attention item.
    const askParams = askCall({ question: "Which way?" })?.[2] as Record<string, unknown>;
    expect(askParams.sessionKey).toBe("agent:main:main");
    expect(askParams.agentId).toBe("main");
  });

  it("the question's timeout becomes the don't-ask-again text", async () => {
    callMock.mockImplementation((method: string) => {
      if (method === "question.ask") {
        return Promise.resolve({ id: "question:test-3", expiresAtMs: Date.now() + 1_000 });
      }
      if (method === "question.wait") {
        return Promise.resolve({ status: "timeout" });
      }
      return Promise.resolve({ ok: true });
    });
    const tool = createAskUserTool();
    const result = await tool.execute(
      "t1",
      { question: "Hello?", timeoutMinutes: 1 },
      undefined,
      () => {},
    );
    expect(JSON.stringify(result.content)).toContain("The user did not answer within 1 minutes");
  });

  it("a poll outlives the gateway's wait, and a poll-level timeout loops instead of failing", async () => {
    let waits = 0;
    callMock.mockImplementation((method: string) => {
      if (method === "question.ask") {
        // The default half hour: six polls of the 5-minute cap.
        return Promise.resolve({ id: "question:test-5", expiresAtMs: Date.now() + 30 * 60_000 });
      }
      if (method === "question.wait") {
        waits += 1;
        // The gateway's own waiter gives up first (status "timeout"); the next poll ends the run.
        return Promise.resolve(waits === 1 ? { status: "timeout" } : { status: "cancelled" });
      }
      return Promise.resolve({ ok: true });
    });
    const tool = createAskUserTool();
    const result = await tool.execute("t1", { question: "Anyone?" }, undefined, () => {});
    expect(waits).toBe(2);
    expect(JSON.stringify(result.content)).toContain("cancelled");
    const wait = callMock.mock.calls.find((call) => call[0] === "question.wait");
    const opts = wait?.[1] as { timeoutMs: number };
    const params = wait?.[2] as { id: string; timeoutMs: number };
    expect(params.id).toBe("question:test-5");
    // The server-side wait is the poll cap; the transport gets a margin on top of it.
    expect(params.timeoutMs).toBeLessThanOrEqual(300_000);
    expect(params.timeoutMs).toBeGreaterThan(299_000);
    expect(opts.timeoutMs).toBe(params.timeoutMs + 5_000);
  });

  it("an aborted run rejects the tool and cancels the question", async () => {
    const controller = new AbortController();
    callMock.mockImplementation((method: string) => {
      if (method === "question.ask") {
        return Promise.resolve({ id: "question:test-4", expiresAtMs: Date.now() + 120_000 });
      }
      if (method === "question.wait") {
        // The long poll would not resolve on its own; abort wins the race.
        return new Promise(() => {});
      }
      return Promise.resolve({ ok: true });
    });
    const tool = createAskUserTool();
    const execution = tool.execute("t1", { question: "Waiting" }, controller.signal, () => {});
    controller.abort();
    await expect(execution).rejects.toThrow("Operation aborted");
    const cancel = callMock.mock.calls.find((call) => call[0] === "question.cancel");
    expect(cancel?.[2]).toEqual({ id: "question:test-4" });
  });

  it("a registration without an id fails with a clear text", async () => {
    callMock.mockImplementation(() => Promise.resolve({}));
    const tool = createAskUserTool();
    const result = await tool.execute("t1", { question: "No id" }, undefined, () => {});
    expect(JSON.stringify(result.content)).toContain("no question id");
  });
});
