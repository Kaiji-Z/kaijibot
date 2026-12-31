import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyDeepLink, parseDeepLink, resolveSessionRedirect } from "../domain/deep-link.ts";
import type { GatewayHelloOk } from "../gateway/gateway.ts";
import type { GatewayRequest } from "../rpc/agents.ts";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import {
  createOnHello,
  FAILED_PULL_RETRY_MS,
  runInitialSync,
  type InitialSyncDeps,
} from "./initial-sync.ts";
import { loadRecord, saveRecord } from "./stale-decisions.ts";
import { createAppStores, type AppStores } from "./stores.ts";

// The decision record lives in localStorage, and jsdom without a URL has none of it.
let local: InstalledStorage;
beforeEach(() => {
  local = installFakeStorage("localStorage");
});
afterEach(() => {
  local.restore();
});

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
      // full snapshot, orchestratorAgentId and handoffs included — the UI reads the rooms.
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
    expect(stores.coordination.getState().loaded).toBe(true);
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

  it("runs only the named queries when asked (the retry of a refused one)", async () => {
    const stores = freshStores();
    const { request, calls } = fakeRequest({
      "sessions.list": { sessions: [{ key: "agent:main:main", kind: "direct", updatedAt: 1 }] },
    });
    const result = await runInitialSync(
      { request, stores, attentionCapable: true, coordinationCapable: true },
      new Set(["sessions.list"]),
    );
    expect(calls.map((call) => call.method)).toEqual(["sessions.list"]);
    expect(result).toEqual({ pulled: ["sessions.list"], failed: [] });
    expect(stores.bots.getState().rows["agent:main:main"]?.key).toBe("agent:main:main");
  });

  // N4 (.goal/SPEC-needs-you-activity.md §3): the attention store carries what the pull did —
  // a refusal stays a refusal (the inbox offers a retry instead of loading for good), a gateway
  // without the method is 不支持 rather than an empty list.
  it("a refused attention.list leaves the refusal on the attention store; the next good pull clears it", async () => {
    const stores = freshStores();
    const failing = fakeRequest({ "attention.list": new Error("boom") });
    await runInitialSync({
      request: failing.request,
      stores,
      attentionCapable: true,
      coordinationCapable: false,
    });
    expect(stores.attention.getState()).toMatchObject({
      loaded: false,
      error: expect.stringContaining("boom"),
    });
    const ok = fakeRequest({
      "attention.list": {
        items: [
          {
            id: "approval.exec:1",
            kind: "approval.exec",
            status: "open",
            createdAtMs: 1,
            updatedAtMs: 1,
            detail: {},
          },
        ],
      },
    });
    await runInitialSync(
      { request: ok.request, stores, attentionCapable: true, coordinationCapable: false },
      new Set(["attention.list"]),
    );
    expect(stores.attention.getState()).toMatchObject({ loaded: true, error: null });
    expect(stores.attention.getState().items.map((entry) => entry.id)).toEqual(["approval.exec:1"]);
  });

  it("a gateway without the method is marked unsupported, not empty", async () => {
    const stores = freshStores();
    await runInitialSync({
      request: fakeRequest({}).request,
      stores,
      attentionCapable: false,
      coordinationCapable: false,
    });
    expect(stores.attention.getState()).toMatchObject({
      loaded: true,
      unsupported: true,
      items: [],
    });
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

  // N4 (.goal/SPEC-needs-you-activity.md §3): after a hello the page compares the decisions it
  // last saw open with the list. The gateway keeps them in memory, so a gateway that started
  // after they were seen took them away — 「重启时有 N 件没等到你，已失效」; a gateway up all
  // along means they were handled elsewhere, and nothing is said.
  it("a hello from a gateway that restarted since the open decisions were seen names them 已失效", async () => {
    const seen = { seenAt: Date.now() - 600_000 };
    saveRecord({ open: { "approval.exec:a": seen, "question:q": seen }, stale: null });
    const stores = freshStores();
    const { request } = fakeRequest({ "attention.list": { items: [] } });
    const onHello = createOnHello({ stores, navigate: () => {}, hash: () => "", request });
    await onHello({
      ...HELLO,
      features: { methods: ["attention.list"], events: [] },
      snapshot: { uptimeMs: 60_000 },
    });
    expect(stores.attention.getState().stale).toMatchObject({ count: 2 });
    // The record now holds what is open after the hello — nothing — and the notice, so a reload
    // does not lose it.
    expect(loadRecord().open).toEqual({});
    expect(loadRecord().stale).toMatchObject({ count: 2 });
  });

  it("a hello from a gateway that was up all along says nothing — they were handled elsewhere", async () => {
    saveRecord({ open: { "approval.exec:a": { seenAt: Date.now() - 600_000 } }, stale: null });
    const stores = freshStores();
    const { request } = fakeRequest({ "attention.list": { items: [] } });
    const onHello = createOnHello({ stores, navigate: () => {}, hash: () => "", request });
    await onHello({
      ...HELLO,
      features: { methods: ["attention.list"], events: [] },
      snapshot: { uptimeMs: 24 * 3_600_000 },
    });
    expect(stores.attention.getState().stale).toBeNull();
    expect(loadRecord().stale).toBeNull();
  });

  it("a refused pull does not judge the record — the list is unknown, not empty", async () => {
    saveRecord({ open: { "approval.exec:a": { seenAt: Date.now() - 600_000 } }, stale: null });
    const stores = freshStores();
    const { request } = fakeRequest({ "attention.list": new Error("boom") });
    const onHello = createOnHello({ stores, navigate: () => {}, hash: () => "", request });
    await onHello({
      ...HELLO,
      features: { methods: ["attention.list"], events: [] },
      snapshot: { uptimeMs: 60_000 },
    });
    expect(stores.attention.getState().stale).toBeNull();
    expect(loadRecord().open).toEqual({ "approval.exec:a": { seenAt: expect.any(Number) } });
  });

  // The gateway answers before its startup sequence is over and a turn sent then waits; hello's
  // cached health is where a client first learns whether that is the case (gateway follow-up #1).
  it("takes the gateway's 「still starting」 from hello's snapshot", async () => {
    const stores = freshStores();
    const { request } = fakeRequest({
      "agents.list": { defaultId: "main", agents: [{ id: "main" }] },
      "sessions.list": { sessions: [] },
      "sessions.subscribe": { subscribed: true },
    });
    const onHello = createOnHello({
      stores,
      navigate: () => {},
      hash: () => "",
      request,
    });

    await onHello({ ...HELLO, snapshot: { health: { booting: true } } });
    expect(stores.boot.getState()).toEqual({ booting: true });

    await onHello({ ...HELLO, snapshot: { health: { booting: false } } });
    expect(stores.boot.getState()).toEqual({ booting: false });
  });

  it("asks a refused query again a moment later — only that query, and not after a clean pull", async () => {
    // One refusal at boot left the inbox on 「loading」 for good: nothing re-pulled while the
    // connection stayed up (review 2026-12-23).
    vi.useFakeTimers();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const stores = freshStores();
      const calls: string[] = [];
      let refusedOnce = false;
      const request = vi.fn(async (method: string): Promise<unknown> => {
        calls.push(method);
        if (method === "agents.list") {
          return { defaultId: "main", agents: [{ id: "main" }] };
        }
        if (method === "sessions.list") {
          return { sessions: [] };
        }
        if (method === "attention.list" && !refusedOnce) {
          refusedOnce = true;
          throw new Error("not ready");
        }
        return {};
      });
      const onHello = createOnHello({
        stores,
        navigate: () => {},
        hash: () => "",
        request: request as GatewayRequest,
      });
      const hello: GatewayHelloOk = {
        ...HELLO,
        features: { methods: [...(HELLO.features?.methods ?? []), "attention.list"], events: [] },
      };

      await onHello(hello);
      expect(calls).toEqual([
        "agents.list",
        "sessions.list",
        "sessions.subscribe",
        "attention.list",
      ]);
      expect(stores.attention.getState().loaded).toBe(false);
      expect(warned).toHaveBeenCalledWith("[KaijiBot] initial pull incomplete:", "attention.list");

      await vi.advanceTimersByTimeAsync(FAILED_PULL_RETRY_MS);
      expect(calls.slice(4)).toEqual(["attention.list"]);
      expect(stores.attention.getState().loaded).toBe(true);

      // A pull with nothing refused asks nothing more.
      const before = calls.length;
      await onHello(hello);
      await vi.advanceTimersByTimeAsync(FAILED_PULL_RETRY_MS * 2);
      expect(calls.slice(before)).toEqual([
        "agents.list",
        "sessions.list",
        "sessions.subscribe",
        "attention.list",
      ]);
    } finally {
      warned.mockRestore();
      vi.useRealTimers();
    }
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

// U3 (.goal/SPEC-needs-you-activity.md §3): after a hello, who is using the Control UI is read
// from the gateway — the user the handshake resolved (`hello.user`) and the registry list.
describe("createOnHello — the Control UI user", () => {
  it("reads the user registry when the hello names a user, and keeps the list", async () => {
    const stores = freshStores();
    const { request, calls } = fakeRequest({
      "ui.users.list": {
        users: [
          { id: "operator", name: "Operator", legacy: true },
          { id: "kaiji", name: "Kaiji" },
        ],
      },
      "agents.list": { defaultId: "main", agents: [{ id: "main" }] },
      "sessions.list": { sessions: [] },
      "sessions.subscribe": { subscribed: true },
    });
    const onHello = createOnHello({ stores, navigate: () => {}, hash: () => "", request });
    await onHello({
      ...HELLO,
      features: { methods: ["ui.users.list"], events: [] },
      user: { id: "kaiji", name: "Kaiji" },
    } as GatewayHelloOk);
    expect(calls.map((call) => call.method)).toEqual([
      "ui.users.list",
      "agents.list",
      "sessions.list",
      "sessions.subscribe",
    ]);
    expect(stores.uiUser.getState()).toMatchObject({
      users: [
        { id: "operator", name: "Operator", legacy: true },
        { id: "kaiji", name: "Kaiji" },
      ],
      current: { id: "kaiji", name: "Kaiji" },
      loaded: true,
      unsupported: false,
    });
  });

  it("a hello without a user is the multi-user switch off: nothing is asked, the app stays as before", async () => {
    const stores = freshStores();
    const { request, calls } = fakeRequest({
      "agents.list": { defaultId: "main", agents: [{ id: "main" }] },
      "sessions.list": { sessions: [] },
      "sessions.subscribe": { subscribed: true },
    });
    const onHello = createOnHello({ stores, navigate: () => {}, hash: () => "", request });
    await onHello({ ...HELLO, features: { methods: ["ui.users.list"], events: [] } });
    expect(calls.map((call) => call.method)).not.toContain("ui.users.list");
    expect(stores.uiUser.getState()).toMatchObject({
      users: [],
      current: null,
      loaded: true,
      unsupported: true,
    });
  });
});
