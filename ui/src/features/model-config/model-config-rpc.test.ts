import { describe, expect, it } from "vitest";
import { mergePatch } from "../../test-fixtures/merge-patch.ts";
import {
  customProvidersOf,
  defaultModelOf,
  deleteCustomProvider,
  fetchProviderAuthOptions,
  nextDefaultModelValue,
  saveCustomProvider,
  saveDefaultModel,
  slugifyProviderId,
} from "./model-config-rpc.ts";

// The model-config data layer: the provider list shape, the default-model write shapes (the
// bare-string shorthand vs the object that preserves fallbacks), the custom-provider writes
// under REAL merge-patch semantics (config.patch applies applyMergePatch — a field omitted
// from the patch keeps its value; only an explicit null deletes), and the id slug rules
// auth.storeApiKey enforces.

type Call = { method: string; params: unknown };

type ResponderFn = (method: string, params: unknown) => unknown;

function fakeRequest(calls: Call[], respond: ResponderFn) {
  return async <T = unknown>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params });
    return respond(method, params) as T;
  };
}

const CONFIG: {
  agents: { defaults: { model: unknown } };
  models: { providers: Record<string, Record<string, unknown>> };
} = {
  agents: { defaults: { model: "zai/glm-5.3-flash" } },
  models: {
    providers: {
      zai: { baseUrl: "https://api.z.ai", models: [{ id: "glm-5.3-flash" }] },
      "my-relay": {
        baseUrl: "https://relay.example/v1",
        api: "openai-completions",
        models: [{ id: "relay-mini", name: "Relay Mini", reasoning: true, contextWindow: 32000 }],
      },
    },
  },
};

describe("fetchProviderAuthOptions", () => {
  it("maps the provider/auth-option shape and drops empty entries", async () => {
    const calls: Call[] = [];
    const request = fakeRequest(calls, () => ({
      providers: [
        {
          providerId: "zai",
          providerLabel: "Z.AI",
          configured: true,
          authOptions: [{ id: "api_key", label: "API key", kind: "api_key", endpoint: "ep" }],
        },
        { providerId: "", providerLabel: "", configured: false, authOptions: [] },
      ],
    }));
    const providers = await fetchProviderAuthOptions(request);
    expect(calls[0]?.method).toBe("auth.listProviderAuthOptions");
    expect(providers).toHaveLength(1);
    expect(providers[0]).toMatchObject({
      providerId: "zai",
      providerLabel: "Z.AI",
      configured: true,
    });
    expect(providers[0]?.authOptions[0]).toMatchObject({ id: "api_key", endpoint: "ep" });
  });
});

describe("defaultModelOf / nextDefaultModelValue", () => {
  it("reads the bare string and the object", () => {
    expect(defaultModelOf(CONFIG)).toEqual({ primary: "zai/glm-5.3-flash", fallbacks: [] });
    expect(
      defaultModelOf({ agents: { defaults: { model: { primary: "a/b", fallbacks: ["c/d"] } } } }),
    ).toEqual({ primary: "a/b", fallbacks: ["c/d"] });
    expect(defaultModelOf({})).toEqual({ primary: null, fallbacks: [] });
  });

  it("writes the bare string without fallbacks and the object with them", () => {
    expect(nextDefaultModelValue({ primary: "a/b", fallbacks: [] }, "zai/glm")).toBe("zai/glm");
    expect(nextDefaultModelValue({ primary: "a/b", fallbacks: ["c/d"] }, "zai/glm")).toEqual({
      primary: "zai/glm",
      fallbacks: ["c/d"],
    });
    // Selecting a fallback as primary drops it from the fallback list.
    expect(
      nextDefaultModelValue({ primary: "a/b", fallbacks: ["zai/glm", "c/d"] }, "zai/glm"),
    ).toEqual({ primary: "zai/glm", fallbacks: ["c/d"] });
    // Clearing: explicit null (a merge patch deletes), and undefined when nothing is saved.
    expect(nextDefaultModelValue({ primary: "a/b", fallbacks: [] }, null)).toBeNull();
    expect(nextDefaultModelValue({ primary: null, fallbacks: [] }, null)).toBeUndefined();
    // Clearing the primary of a default that has fallbacks keeps the list: 「Not set」 never
    // touched it, and the whole key used to go (review 2026-12-23).
    expect(nextDefaultModelValue({ primary: "a/b", fallbacks: ["c/d"] }, null)).toEqual({
      primary: null,
      fallbacks: ["c/d"],
    });
    expect(nextDefaultModelValue({ primary: null, fallbacks: ["c/d"] }, null)).toBeUndefined();
  });
});

describe("saveDefaultModel", () => {
  it("round-trips the snapshot and writes the model under the baseHash guard", async () => {
    const calls: Call[] = [];
    let config = structuredClone(CONFIG);
    const request = fakeRequest(calls, (method, params) => {
      if (method === "config.get") {
        return { resolved: structuredClone(config), hash: "h1" };
      }
      if (method === "config.patch") {
        config = mergePatch(
          config,
          JSON.parse((params as { raw?: string }).raw ?? ""),
        ) as typeof config;
        return { ok: true };
      }
      throw new Error(`unexpected ${method}`);
    });
    await saveDefaultModel(request, "openai/gpt");
    expect(config.agents.defaults.model).toBe("openai/gpt");
    expect(calls.some((call) => call.method === "config.patch")).toBe(true);
    const patch = calls.find((call) => call.method === "config.patch");
    expect((patch?.params as { baseHash?: string } | undefined)?.baseHash).toBe("h1");
  });
});

describe("customProvidersOf", () => {
  it("lists entries not in the built-in set with their models", () => {
    const custom = customProvidersOf(CONFIG, new Set(["zai"]));
    expect(custom).toHaveLength(1);
    expect(custom[0]).toMatchObject({
      id: "my-relay",
      baseUrl: "https://relay.example/v1",
      api: "openai-completions",
      apiKeySet: false,
    });
    expect(custom[0]?.models[0]).toMatchObject({ id: "relay-mini", reasoning: true });
  });

  it("counts a non-empty (possibly redacted) apiKey as set", () => {
    const config = {
      models: { providers: { x: { baseUrl: "u", apiKey: "__KAIJIBOT_REDACTED__", models: [] } } },
    };
    expect(customProvidersOf(config, new Set())[0]?.apiKeySet).toBe(true);
  });
});

describe("saveCustomProvider", () => {
  it("writes a full entry and replaces the previous one field for field", async () => {
    const calls: Call[] = [];
    let config = structuredClone(CONFIG);
    const request = fakeRequest(calls, (method, params) => {
      if (method === "config.get") {
        return { resolved: structuredClone(config), hash: "h2" };
      }
      if (method === "config.patch") {
        config = mergePatch(
          config,
          JSON.parse((params as { raw?: string }).raw ?? ""),
        ) as typeof config;
        return { ok: true };
      }
      throw new Error(`unexpected ${method}`);
    });
    await saveCustomProvider(request, "my-relay", {
      baseUrl: "https://relay2.example/v1",
      api: "anthropic-messages",
      models: [{ id: "m2", name: "M2", reasoning: false, contextWindow: 0 }],
    });
    const entry = config.models.providers["my-relay"] as Record<string, unknown>;
    expect(entry.baseUrl).toBe("https://relay2.example/v1");
    expect(entry.api).toBe("anthropic-messages");
    expect(entry.apiKey).toBeUndefined();
    expect(entry.models).toEqual([
      {
        id: "m2",
        name: "M2",
        reasoning: false,
        input: ["text"],
        contextWindow: 128000,
        maxTokens: 8192,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ]);
  });

  it("keeps every field of a saved model that the form does not show", async () => {
    // The save rebuilt each model from the four fields the form has, so a hand-set maxTokens,
    // cost, input kinds, contextTokens or headers went back to defaults (review 2026-12-23).
    const calls: Call[] = [];
    let config: typeof CONFIG = structuredClone(CONFIG);
    config.models.providers["my-relay"] = {
      ...config.models.providers["my-relay"],
      models: [
        {
          id: "relay-mini",
          name: "Relay Mini",
          reasoning: true,
          contextWindow: 32000,
          input: ["text", "image"],
          maxTokens: 200_000,
          cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
          contextTokens: 220_000,
          headers: { "x-repo": "on" },
        },
      ],
    };
    const request = fakeRequest(calls, (method, params) => {
      if (method === "config.get") {
        return { resolved: structuredClone(config), hash: "h3" };
      }
      if (method === "config.patch") {
        config = mergePatch(
          config,
          JSON.parse((params as { raw?: string }).raw ?? ""),
        ) as typeof config;
        return { ok: true };
      }
      throw new Error(`unexpected ${method}`);
    });
    await saveCustomProvider(request, "my-relay", {
      baseUrl: "https://relay.example/v1",
      api: "openai-completions",
      models: [{ id: "relay-mini", name: "Relay Mini", reasoning: true, contextWindow: 32000 }],
    });
    const entry = config.models.providers["my-relay"] as {
      models: Array<Record<string, unknown>>;
    };
    expect(entry.models[0]).toEqual({
      id: "relay-mini",
      name: "Relay Mini",
      reasoning: true,
      contextWindow: 32000,
      input: ["text", "image"],
      maxTokens: 200_000,
      cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
      contextTokens: 220_000,
      headers: { "x-repo": "on" },
    });
  });

  it("keeps a redacted apiKey the snapshot carries unless the form sets or clears it", async () => {
    const calls: Call[] = [];
    let config = structuredClone(CONFIG);
    config.models.providers["my-relay"].apiKey = "__KAIJIBOT_REDACTED__";
    const request = fakeRequest(calls, (method, params) => {
      if (method === "config.get") {
        return { resolved: structuredClone(config), hash: "h3" };
      }
      if (method === "config.patch") {
        config = mergePatch(
          config,
          JSON.parse((params as { raw?: string }).raw ?? ""),
        ) as typeof config;
        return { ok: true };
      }
      throw new Error(`unexpected ${method}`);
    });
    await saveCustomProvider(request, "my-relay", {
      baseUrl: "https://relay2.example/v1",
      models: [{ id: "m2", name: "M2", reasoning: false, contextWindow: 1 }],
    });
    expect(config.models.providers["my-relay"].apiKey).toBe("__KAIJIBOT_REDACTED__");
    await saveCustomProvider(request, "my-relay", {
      baseUrl: "https://relay2.example/v1",
      models: [{ id: "m2", name: "M2", reasoning: false, contextWindow: 1 }],
      apiKey: null,
    });
    expect(config.models.providers["my-relay"].apiKey).toBeUndefined();
  });

  it("keeps fields the form does not own (merge keeps omitted fields)", async () => {
    const calls: Call[] = [];
    let config = structuredClone(CONFIG);
    config.models.providers["my-relay"].headers = { "x-key": "hand-set" };
    const request = fakeRequest(calls, (method, params) => {
      if (method === "config.get") {
        return { resolved: structuredClone(config), hash: "h4" };
      }
      if (method === "config.patch") {
        config = mergePatch(
          config,
          JSON.parse((params as { raw?: string }).raw ?? ""),
        ) as typeof config;
        return { ok: true };
      }
      throw new Error(`unexpected ${method}`);
    });
    await saveCustomProvider(request, "my-relay", {
      baseUrl: "https://relay3.example/v1",
      models: [{ id: "m3", name: "M3", reasoning: false, contextWindow: 1 }],
    });
    expect(config.models.providers["my-relay"].headers).toEqual({ "x-key": "hand-set" });
    expect(config.models.providers["my-relay"].baseUrl).toBe("https://relay3.example/v1");
  });
});

describe("deleteCustomProvider", () => {
  it("deletes through an explicit null in the patch (merge-patch contract)", async () => {
    const calls: Call[] = [];
    let config = structuredClone(CONFIG);
    const request = fakeRequest(calls, (method, params) => {
      if (method === "config.get") {
        return { resolved: structuredClone(config), hash: "h5" };
      }
      if (method === "config.patch") {
        config = mergePatch(
          config,
          JSON.parse((params as { raw?: string }).raw ?? ""),
        ) as typeof config;
        return { ok: true };
      }
      throw new Error(`unexpected ${method}`);
    });
    await deleteCustomProvider(request, "my-relay");
    const patch = JSON.parse(
      String(
        (calls.find((call) => call.method === "config.patch")?.params as { raw?: string })?.raw,
      ),
    ) as { models?: { providers?: Record<string, unknown> } };
    expect(patch.models?.providers?.["my-relay"]).toBeNull();
    expect(config.models.providers["my-relay"]).toBeUndefined();
    expect(config.models.providers.zai).toBeDefined();
  });
});

describe("slugifyProviderId", () => {
  it("slugs names into the provider-id shape", () => {
    expect(slugifyProviderId("My Relay!", new Set())).toBe("my-relay");
    expect(slugifyProviderId("  中转  ", new Set())).toBe("custom");
    expect(slugifyProviderId("9lives", new Set())).toBe("lives");
    expect(slugifyProviderId("abc", new Set(["abc"]))).toBe("abc-2");
    expect(slugifyProviderId("abc", new Set(["abc", "abc-2"]))).toBe("abc-3");
  });
});
