import { describe, expect, it } from "vitest";
import { createLiveZaiCaller, LIVE_ZAI_MODEL, RETRY_DELAYS_MS } from "./live-zai.js";

// The live suites' one way to the z.ai coding endpoint, against a scripted fetch. What the
// endpoint really answers is in the module's header (2026-12-29).

type Scripted = { status: number; body: unknown } | "drop";

function scriptedFetch(responses: Scripted[]) {
  const calls: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string> | undefined;
    calls.push({
      url: String(input),
      auth: headers?.Authorization ?? null,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    const next = responses.shift();
    if (next === undefined) {
      throw new Error("no scripted response left");
    }
    if (next === "drop") {
      throw new TypeError("fetch failed");
    }
    return new Response(JSON.stringify(next.body), {
      status: next.status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchFn, calls };
}

const ok = (content: string): Scripted => ({
  status: 200,
  body: { choices: [{ message: { content }, finish_reason: "stop" }] },
});
const limited = (): Scripted => ({
  status: 429,
  body: { error: { code: "1302", message: "Rate limit reached for requests" } },
});

function caller(responses: Scripted[], maxCompletionTokens = 4000) {
  const fetch = scriptedFetch(responses);
  const waits: number[] = [];
  const call = createLiveZaiCaller("k-test", {
    temperature: 0.7,
    maxCompletionTokens,
    fetchFn: fetch.fetchFn,
    wait: async (ms) => {
      waits.push(ms);
    },
  });
  return { call, calls: fetch.calls, waits };
}

describe("live-zai: one completion, retried when the limit asks for it", () => {
  it("sends the request the endpoint takes: the model, its lowest effort, and the key", async () => {
    const { call, calls } = caller([ok("draft")]);
    await expect(call("a prompt")).resolves.toBe("draft");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.auth).toBe("Bearer k-test");
    expect(calls[0]?.body).toMatchObject({
      model: LIVE_ZAI_MODEL,
      temperature: 0.7,
      max_completion_tokens: 4000,
      thinking: { type: "enabled" },
      reasoning_effort: "low",
    });
  });

  it("tries again after a limit, waiting a little longer each time", async () => {
    const { call, calls, waits } = caller([limited(), limited(), ok("second try")]);
    await expect(call("a prompt")).resolves.toBe("second try");
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([RETRY_DELAYS_MS[0], RETRY_DELAYS_MS[1]]);
  });

  it("gives up after the last retry, saying what the endpoint said and how many tries it took", async () => {
    const { call, calls, waits } = caller([limited(), limited(), limited(), limited()]);
    await expect(call("a prompt")).rejects.toThrow(
      /HTTP 429 \(code 1302\): Rate limit reached for requests — after 4 tries/,
    );
    expect(calls).toHaveLength(4);
    expect(waits).toEqual([...RETRY_DELAYS_MS]);
  });

  it("does not try again on a refusal that names the request", async () => {
    const { call, calls, waits } = caller([
      { status: 400, body: { error: { code: "1210", message: "not supported" } } },
    ]);
    await expect(call("a prompt")).rejects.toThrow(
      /HTTP 400 \(code 1210\): not supported — after 1 try/,
    );
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it("tries again when the request itself fails on the way", async () => {
    const { call, calls } = caller(["drop", ok("back on the wire")]);
    await expect(call("a prompt")).resolves.toBe("back on the wire");
    expect(calls).toHaveLength(2);
  });

  it("tries again on a server fault", async () => {
    const { call, calls } = caller([
      { status: 503, body: { error: { message: "upstream busy" } } },
      ok("served"),
    ]);
    await expect(call("a prompt")).resolves.toBe("served");
    expect(calls).toHaveLength(2);
  });

  it("tries again when the answer came back with no words", async () => {
    const { call, calls } = caller([
      {
        status: 200,
        body: { choices: [{ message: { content: "" }, finish_reason: "length" }] },
      },
      ok("words this time"),
    ]);
    await expect(call("a prompt")).resolves.toBe("words this time");
    expect(calls).toHaveLength(2);
  });
});
