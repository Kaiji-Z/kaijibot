import { describe, expect, it } from "vitest";
import type { GatewayRequest } from "../../rpc/agents.ts";
import {
  activatedProvidersOf,
  effectiveFavorites,
  favoriteChangeOf,
  favoriteRefsOf,
  favoritesPatch,
  isFavorite,
  saveFavorites,
  toggleFavorite,
} from "./favorites.ts";

// The favorites of 系统 › 模型 are the keys of `agents.defaults.models` — the gateway's model
// allowlist. An unsaved edit is the set of models whose state is flipped against what is saved
// (a toggle, not an add/remove pair: it survives the saved list changing underneath); one save
// is one minimal merge patch — `{}` writes a key, `null` deletes it — because `config.patch`
// answers a fourth call inside a minute with a rate limit.

const saved = ["zai/glm-5.3", "zai/glm-5.3-flash", "deepseek/deepseek-chat"];

describe("favoriteRefsOf", () => {
  it("is the keys of agents.defaults.models, sorted", () => {
    expect(
      favoriteRefsOf({
        agents: {
          defaults: { models: { "zai/glm-5.3-flash": {}, "zai/glm-5.3": { alias: "GLM" } } },
        },
      }),
    ).toEqual(["zai/glm-5.3", "zai/glm-5.3-flash"]);
  });

  it("is empty when nothing is allowlisted — an absent key, an empty map, no config at all", () => {
    expect(favoriteRefsOf({ agents: { defaults: { model: "zai/glm-5.3" } } })).toEqual([]);
    expect(favoriteRefsOf({ agents: { defaults: { models: {} } } })).toEqual([]);
    expect(favoriteRefsOf({})).toEqual([]);
    expect(favoriteRefsOf(undefined)).toEqual([]);
    // Not a map: the gateway treats an unparseable allowlist as 「every model» too.
    expect(favoriteRefsOf({ agents: { defaults: { models: ["zai/glm-5.3"] } } })).toEqual([]);
  });

  it("keeps a hand-written entry exactly as it is written", () => {
    // A bare id resolves against the gateway's default provider; the page shows it as it is,
    // so it can be recognized and removed.
    expect(
      favoriteRefsOf({ agents: { defaults: { models: { "glm-5.3-flash": { alias: "GLM" } } } } }),
    ).toEqual(["glm-5.3-flash"]);
  });
});

describe("the unsaved edits", () => {
  const none = new Set<string>();

  it("a toggle flips one model against what is saved; the same toggle again undoes it", () => {
    const once = toggleFavorite(none, "zai/glm-5.3");
    expect(isFavorite(saved, once, "zai/glm-5.3")).toBe(false);
    const twice = toggleFavorite(once, "zai/glm-5.3");
    expect(twice.size).toBe(0);
    expect(isFavorite(saved, twice, "zai/glm-5.3")).toBe(true);
  });

  it("a model that is not saved becomes a favorite, and stops being one when toggled back", () => {
    const draft = toggleFavorite(none, "zai/glm-5.1");
    expect(isFavorite(saved, draft, "zai/glm-5.1")).toBe(true);
    expect(isFavorite(saved, draft, "zai/glm-5.3")).toBe(true);
    expect(isFavorite(saved, none, "zai/glm-5.1")).toBe(false);
  });

  it("never mutates the draft it was given", () => {
    const draft = new Set(["a/b"]);
    const next = toggleFavorite(draft, "c/d");
    expect([...draft]).toEqual(["a/b"]);
    expect([...next]).toEqual(["a/b", "c/d"]);
  });

  it("matches the saved key without regard to case, and keeps the two apart otherwise", () => {
    const upper = ["ZAI/glm-5.3"];
    expect(isFavorite(upper, none, "zai/glm-5.3")).toBe(true);
    // Toggled by the name the page shows it under, not by the key as it is written.
    const toggled = toggleFavorite(none, "zai/glm-5.3");
    expect(isFavorite(upper, toggled, "ZAI/glm-5.3")).toBe(false);
    expect(isFavorite(upper, toggled, "zai/glm-5.3")).toBe(false);
    // The same toggle again undoes it, whatever the case it is named by.
    expect(toggleFavorite(toggled, "ZAI/glm-5.3").size).toBe(0);
    // A bare id is its own entry: it is not the same model as zai/<id> to the page.
    expect(isFavorite(["glm-5.3"], none, "zai/glm-5.3")).toBe(false);
  });
});

describe("effectiveFavorites", () => {
  it("is the saved list with the toggled ones taken out and the new ones added at the end", () => {
    const onDisk = ["zai/glm-5.3-flash", "deepseek/deepseek-chat", "old-model"];
    const draft = new Set(["ZAI/glm-5.3-flash", "deepseek/deepseek-reasoner", "zai/glm-5.1"]);
    expect(effectiveFavorites(onDisk, draft)).toEqual([
      "deepseek/deepseek-chat",
      "old-model",
      "deepseek/deepseek-reasoner",
      "zai/glm-5.1",
    ]);
    expect(effectiveFavorites(onDisk, new Set())).toEqual(onDisk);
  });
});

describe("favoriteChangeOf", () => {
  it("is null when nothing is toggled: there is nothing to save", () => {
    expect(favoriteChangeOf(saved, new Set())).toBeNull();
  });

  it("a toggled saved model is removed by the key as it is written on disk", () => {
    expect(favoriteChangeOf(["ZAI/glm-5.3"], new Set(["zai/glm-5.3"]))).toEqual({
      add: [],
      remove: ["ZAI/glm-5.3"],
    });
  });

  it("a toggled unsaved model is added; both kinds come out of one draft, each in order", () => {
    const draft = new Set(["zai/glm-5.1", "deepseek/deepseek-chat", "zai/glm-5.3-flash"]);
    expect(favoriteChangeOf(saved, draft)).toEqual({
      add: ["zai/glm-5.1"],
      remove: ["deepseek/deepseek-chat", "zai/glm-5.3-flash"],
    });
  });
});

describe("favoritesPatch", () => {
  it("writes an added key with an empty entry and a removed one as null, and nothing else", () => {
    // A merge patch keeps what the patch leaves out: an omitted key would survive, so a removal
    // has to be the explicit null. The empty entry adds nothing to a key that gained an alias
    // or params by hand in the meantime — the gateway deep-merges `{}` into it.
    expect(favoritesPatch({ add: ["zai/glm-5.1"], remove: ["deepseek/deepseek-chat"] })).toEqual({
      agents: { defaults: { models: { "zai/glm-5.1": {}, "deepseek/deepseek-chat": null } } },
    });
  });

  it("carries each key as its own property, a prototype's name included", () => {
    const patch = favoritesPatch({ add: ["__proto__", "constructor"], remove: [] }) as {
      agents: { defaults: { models: Record<string, unknown> } };
    };
    const models = patch.agents.defaults.models;
    expect(Object.keys(models)).toEqual(["__proto__", "constructor"]);
    expect(models.__proto__).toEqual({});
    expect(Object.getPrototypeOf(models)).toBe(Object.prototype);
    expect(JSON.stringify(patch)).toBe(
      '{"agents":{"defaults":{"models":{"__proto__":{},"constructor":{}}}}}',
    );
  });
});

describe("activatedProvidersOf", () => {
  it("is the providers that hold a key, and the config's own providers that carry one", () => {
    const resolved = {
      models: {
        providers: {
          zai: { baseUrl: "https://api.z.ai", models: [{ id: "glm-5.3" }] },
          "my-relay": { baseUrl: "https://relay.example/v1", apiKey: "REDACTED", models: [] },
          "open-relay": { baseUrl: "https://open.example/v1", models: [] },
          blank: { baseUrl: "https://blank.example/v1", apiKey: "   ", models: [] },
        },
      },
    };
    expect([...activatedProvidersOf(["deepseek"], resolved)].toSorted()).toEqual([
      "deepseek",
      "my-relay",
    ]);
  });

  it("without a config it is just the keyed providers", () => {
    expect([...activatedProvidersOf(["zai"], undefined)]).toEqual(["zai"]);
    expect([...activatedProvidersOf([], {})]).toEqual([]);
  });
});

describe("saveFavorites", () => {
  const run = async (snapshot: Record<string, unknown>) => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const request: GatewayRequest = (async (method: string, params?: unknown) => {
      calls.push({ method, params });
      return method === "config.get" ? snapshot : { ok: true };
    }) as GatewayRequest;
    await saveFavorites(request, { add: ["zai/glm-5.1"], remove: ["zai/glm-5.3"] });
    return calls;
  };

  it("reads the snapshot for its hash, then sends one patch carrying only the changed keys", async () => {
    const calls = await run({ exists: true, valid: true, hash: "h1", resolved: {} });
    expect(calls.map((call) => call.method)).toEqual(["config.get", "config.patch"]);
    expect(calls[1]?.params).toEqual({
      raw: '{"agents":{"defaults":{"models":{"zai/glm-5.1":{},"zai/glm-5.3":null}}}}',
      baseHash: "h1",
    });
  });

  it("sends no hash when the snapshot has none (a gateway without a config file yet)", async () => {
    const calls = await run({ exists: false, valid: true, resolved: {} });
    expect(calls[1]?.params).toEqual({
      raw: '{"agents":{"defaults":{"models":{"zai/glm-5.1":{},"zai/glm-5.3":null}}}}',
    });
  });
});
