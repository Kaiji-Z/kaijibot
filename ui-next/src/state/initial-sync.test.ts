import { describe, expect, it, vi } from "vitest";
import { applyDeepLink, parseDeepLink, resolveSessionRedirect } from "../domain/deep-link.ts";
import type { GatewayHelloOk } from "../gateway/gateway.ts";
import { createOnHello, runInitialSync, type InitialSyncDeps } from "./initial-sync.ts";
import { createAppStores, type AppStores } from "./stores.ts";

// The hello pull of spec 9.7, in order, capability-gated, never failing as a whole; and the
// `session=<key>` half of the deep link that lands after it.

const HELLO: GatewayHelloOk = {
  type: "hello-ok",
  protocol: 3,
  server: { version: "test" },
  features: {
    methods: ["agents.list", "sessions.list", "sessions.subscribe"],
    events: [],
  },
};

function fakeRequest(responses: Record<string, unknown>) {
  const calls: { method: string; params: unknown }[] = [];
  const request = vi.fn(async (method: string, params?: unknown) => {
    calls.push({ method, params });
    if (!(method in responses)) {
      throw new Error(`no answer scripted for ${method}`);
    }
    const value = responses[method];
    if (value instanceof Error) {
      throw value;
    }
    return value;
  });
  return { request: request as InitialSyncDeps["request"], calls };
}

function freshStores(): AppStores {
  const stores = createAppStores();
  // The bus of the app-level stores is shared; nothing subscribes in these tests.
  return stores;
}

describe("runInitialSync", () => {
  it("runs the five queries in order when the gateway has them all", async () => {
    const stores = freshStores();
    const { request, calls } = fakeRequest({
      "agents.list": { defaultId: "main", agents: [{ id: "main" }, { id: "writer" }] },
      "sessions.list": { sessions: [{ key: "agent:main:main", kind: "direct", updatedAt: 1 }] },
      "sessions.subscribe": { subscribed: true },
      "attention.list": { items: [] },
      // The wire shape pinned by the live gateway (R18): coordination.get answers the
      // full snapshot, with orchestratorAgentId (the client maps it to the coordinator).
      "coordination.get": {
        coordination: { version: 1, orchestratorAgentId: "main", rooms: [], handoffs: [] },
      },
    });
    const result = await runInitialSync({
      request,
      stores,
      attentionCapable: true,
      coordinationCapable: true,
    });
    expect(calls.map((call) => call.method)).toEqual([
      "agents.list",
      "sessions.list",
      "sessions.subscribe",
      "attention.list",
      "coordination.get",
    ]);
    expect(calls[1]?.params).toEqual({ limit: 200, includeLastMessage: true });
    expect(calls[3]?.params).toEqual({ status: "all", limit: 200 });
    expect(result).toEqual({
      pulled: [
        "agents.list",
        "sessions.list",
        "sessions.subscribe",
        "attention.list",
        "coordination.get",
      ],
      failed: [],
    });
    expect(stores.bots.getState().bots.map((bot) => bot.id)).toEqual(["main", "writer"]);
    expect(stores.bots.getState().rows["agent:main:main"]?.key).toBe("agent:main:main");
    expect(stores.attention.getState().loaded).toBe(true);
    expect(stores.coordination.getState().coordinatorAgentId).toBe("main");
  });

  it("skips the two capability-gated queries and keeps going past a failing one", async () => {
    const stores = freshStores();
    const { request, calls } = fakeRequest({
      "agents.list": { defaultId: "main", agents: [{ id: "main" }] },
      "sessions.list": new Error("boom"),
      "sessions.subscribe": { subscribed: true },
    });
    const result = await runInitialSync({
      request,
      stores,
      attentionCapable: false,
      coordinationCapable: false,
    });
    expect(calls.map((call) => call.method)).toEqual([
      "agents.list",
      "sessions.list",
      "sessions.subscribe",
    ]);
    expect(result.pulled).toEqual(["agents.list", "sessions.subscribe"]);
    expect(result.failed).toEqual([
      { method: "sessions.list", error: expect.stringContaining("boom") },
    ]);
  });
});

describe("createOnHello", () => {
  it("pulls with the capabilities of hello and then navigates the session deep link", async () => {
    const stores = freshStores();
    const { request, calls } = fakeRequest({
      "agents.list": { defaultId: "main", agents: [{ id: "main" }] },
      "sessions.list": { sessions: [{ key: "agent:writer:main", kind: "direct", updatedAt: 2 }] },
      "sessions.subscribe": { subscribed: true },
      "attention.list": [],
      "coordination.get": {},
    });
    const navigated: { route: string; params: Record<string, string>; options: unknown }[] = [];
    const onHello = createOnHello({
      stores,
      navigate: (route, params, options) => navigated.push({ route, params, options }),
      hash: () => "#session=agent%3Awriter%3Amain",
      request,
    });
    await onHello({
      ...HELLO,
      features: {
        methods: [...(HELLO.features?.methods ?? []), "attention.list", "coordination.get"],
        events: [],
      },
    });
    expect(calls.map((call) => call.method)).toEqual([
      "agents.list",
      "sessions.list",
      "sessions.subscribe",
      "attention.list",
      "coordination.get",
    ]);
    expect(navigated).toEqual([
      {
        route: "bot",
        params: { id: "writer", session: "agent:writer:main" },
        options: { replace: true },
      },
    ]);
  });
});

describe("resolveSessionRedirect", () => {
  it("reads session= from the hash; agent keys carry the bot, others do not", () => {
    expect(resolveSessionRedirect("#token=x&session=agent%3Amain%3Amain")).toEqual({
      route: "bot",
      params: { id: "main", session: "agent:main:main" },
    });
    expect(resolveSessionRedirect("#session=room%3Ar1%3Amain")).toEqual({
      route: "bot",
      params: { session: "room:r1:main" },
    });
    expect(resolveSessionRedirect("#token=x")).toBeNull();
    expect(resolveSessionRedirect("#session=%20")).toBeNull();
  });

  it("the parsed hash keeps session= so the redirect can read it after the token left", () => {
    const plan = parseDeepLink({ hash: "#token=secret&session=agent%3Amain%3Amain", search: "" });
    const hash = `#${plan.nextHash}`;
    expect(hash).toBe("#session=agent%3Amain%3Amain");
    expect(resolveSessionRedirect(hash)?.params.id).toBe("main");
    // And applyDeepLink rewrites the address to exactly what is left (hash keeps the `#`).
    let replaced: unknown = null;
    applyDeepLink(plan, {
      saveToken: () => {},
      replaceUrl: (next) => {
        replaced = next;
      },
      warnQueryToken: () => {},
    });
    expect(replaced).toEqual({ search: "", hash: "#session=agent%3Amain%3Amain" });
  });
});
