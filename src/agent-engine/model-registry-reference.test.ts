/**
 * The engine's model registry against the real one (pi-coding-agent 0.79.4).
 *
 * pi is the reference for as long as it is installed: both registries read
 * the same `models.json`, start from the same credentials and must answer the
 * same way — the models they list, the errors they report, the key and headers
 * a request gets. This file retires together with the loop-layer packages;
 * `model-registry.test.ts` then keeps the engine's own behavior pinned.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { findEnvKeys, getModels, resetApiProviders } from "@earendil-works/pi-ai";
import type { Api, Model } from "@earendil-works/pi-ai";
import { resetOAuthProviders } from "@earendil-works/pi-ai/oauth";
import { afterEach, describe, expect, it } from "vitest";
import {
  AuthStorage as PiAuthStorage,
  ModelRegistry as PiModelRegistry,
} from "../agents/pi-embedded-runner/pi-reference.test-support.js";
import { AuthStorage, type AuthStorageData } from "./auth-storage.js";
import { type ModelRegistryLike, ModelRegistry } from "./model-registry.js";
import { clearConfigValueCache } from "./resolve-config-value.js";

/** Either engine's registry, limited to what the comparison calls. */
type AnyRegistry = ModelRegistryLike;

type Credentials = { data: AuthStorageData };

const factories: Record<
  "engine" | "pi",
  {
    inMemory: (credentials: Credentials) => AnyRegistry;
    create: (credentials: Credentials, modelsJsonPath: string) => AnyRegistry;
  }
> = {
  engine: {
    inMemory: (credentials) => ModelRegistry.inMemory(AuthStorage.inMemory(credentials.data)),
    create: (credentials, modelsJsonPath) =>
      ModelRegistry.create(AuthStorage.inMemory(credentials.data), modelsJsonPath),
  },
  pi: {
    inMemory: (credentials) => PiModelRegistry.inMemory(PiAuthStorage.inMemory(credentials.data)),
    create: (credentials, modelsJsonPath) =>
      PiModelRegistry.create(PiAuthStorage.inMemory(credentials.data), modelsJsonPath),
  },
};

const KEY_VAR = "KAIJIBOT_REGISTRY_REFERENCE_KEY";
const UNSET_KEY_VAR = "KAIJIBOT_REGISTRY_REFERENCE_UNSET_KEY";
const HEADER_VAR = "KAIJIBOT_REGISTRY_REFERENCE_HEADER";
const ENV_PROVIDER = "groq";
const ENV_PROVIDER_KEY_VAR = "GROQ_API_KEY";

const roots: string[] = [];
const savedEnv: Array<[string, string | undefined]> = [];

function setEnv(name: string, value: string | undefined): void {
  savedEnv.push([name, process.env[name]]);
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

afterEach(async () => {
  // Newest save first, so a variable saved twice ends at its original value.
  for (const [name, value] of savedEnv.splice(0).toReversed()) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  clearConfigValueCache();
  resetApiProviders();
  resetOAuthProviders();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function storedCredentials(): Credentials {
  return {
    data: {
      openai: { type: "api_key", key: "stored-openai" },
      anthropic: {
        type: "oauth",
        access: "oauth-access",
        refresh: "oauth-refresh",
        expires: Date.now() + 3_600_000,
      },
    },
  };
}

function firstModelId(provider: string): string {
  return getModels(provider as Parameters<typeof getModels>[0])[0]?.id ?? `no-model-${provider}`;
}

/** A model without the methods, as plain JSON. */
function plain(model: Model<Api>): unknown {
  return JSON.parse(JSON.stringify(model));
}

type Probe = [provider: string, modelId: string];

/** Everything the comparison reads off one registry. */
async function probe(registry: AnyRegistry, probes: Probe[], providers: string[]) {
  const found = probes.map(([provider, modelId]) => registry.find(provider, modelId));
  return {
    error: registry.getError(),
    all: registry.getAll().map(plain),
    available: registry.getAvailable().map((model) => `${model.provider}/${model.id}`),
    found: found.map((model) => (model ? plain(model) : undefined)),
    auth: await Promise.all(
      found.map(async (model) =>
        model
          ? {
              has: registry.hasConfiguredAuth(model),
              oauth: registry.isUsingOAuth(model),
              request: await registry.getApiKeyAndHeaders(model),
            }
          : "missing",
      ),
    ),
    providerKeys: await Promise.all(
      providers.map((provider) => registry.getApiKeyForProvider(provider)),
    ),
    statuses: providers.map((provider) => registry.getProviderAuthStatus(provider)),
    names: providers.map((provider) => registry.getProviderDisplayName(provider)),
  };
}

/** A `models.json` layout and what the comparison looks at. */
type Layout = [name: string, modelsJson: string | undefined, probes: Probe[], providers?: string[]];

const OPENAI_ID = firstModelId("openai");
const ANTHROPIC_ID = firstModelId("anthropic");
const OPENROUTER_ID = firstModelId("openrouter");
const OPENAI_PROBES: Probe[] = [["openai", OPENAI_ID]];
const OPENAI_PROVIDERS = ["openai", "no-such-provider"];

const LAYOUTS: Layout[] = [
  [
    "no models.json",
    undefined,
    [
      ["openai", OPENAI_ID],
      ["nope", "x"],
    ],
    OPENAI_PROVIDERS,
  ],
  [
    "a built-in provider's baseUrl and compat overridden",
    JSON.stringify({
      providers: {
        openai: {
          baseUrl: "https://proxy.example.com/v1",
          compat: { supportsStore: true, openRouterRouting: { only: ["a"] } },
        },
      },
    }),
    OPENAI_PROBES,
    OPENAI_PROVIDERS,
  ],
  [
    "a custom provider with models",
    JSON.stringify({
      providers: {
        "my-local": {
          baseUrl: "http://localhost:11434/v1",
          api: "openai-completions",
          apiKey: "local-key",
          headers: { "X-Provider": "provider-header" },
          models: [
            {
              id: "llama-x",
              reasoning: true,
              input: ["text", "image"],
              cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
              contextWindow: 8192,
              maxTokens: 2048,
              headers: { "X-Model": "model-header" },
              compat: { supportsDeveloperRole: true },
            },
            { id: "llama-min" },
          ],
        },
      },
    }),
    [
      ["my-local", "llama-x"],
      ["my-local", "llama-min"],
    ],
    ["my-local"],
  ],
  [
    "a key from an environment variable",
    JSON.stringify({
      providers: {
        "my-env": {
          baseUrl: "https://env.example.com/v1",
          api: "openai-completions",
          apiKey: `$${KEY_VAR}`,
          models: [{ id: "m1" }],
        },
      },
    }),
    [["my-env", "m1"]],
    ["my-env"],
  ],
  [
    "a key from an environment variable that is not set",
    JSON.stringify({
      providers: {
        "my-env": {
          baseUrl: "https://env.example.com/v1",
          api: "openai-completions",
          apiKey: `$${UNSET_KEY_VAR}`,
          models: [{ id: "m1" }],
        },
      },
    }),
    [["my-env", "m1"]],
    ["my-env"],
  ],
  [
    "a key from a shell command",
    JSON.stringify({
      providers: {
        "my-cmd": {
          baseUrl: "https://cmd.example.com/v1",
          api: "openai-completions",
          apiKey: "!echo command-key",
          models: [{ id: "m1" }],
        },
      },
    }),
    [["my-cmd", "m1"]],
    ["my-cmd"],
  ],
  [
    "headers from the provider, the model and the environment",
    JSON.stringify({
      providers: {
        "my-headers": {
          baseUrl: "https://headers.example.com/v1",
          api: "openai-completions",
          apiKey: "k",
          headers: { "X-Provider": "provider", "X-Env": `$${HEADER_VAR}` },
          models: [{ id: "m1", headers: { "X-Model": "model", "X-Provider": "model-wins" } }],
        },
        "my-bad-header": {
          baseUrl: "https://headers.example.com/v1",
          api: "openai-completions",
          apiKey: "k",
          headers: { "X-Missing": `$${UNSET_KEY_VAR}` },
          models: [{ id: "m1" }],
        },
      },
    }),
    [
      ["my-headers", "m1"],
      ["my-bad-header", "m1"],
    ],
    ["my-headers", "my-bad-header"],
  ],
  [
    "an Authorization header built from the key",
    JSON.stringify({
      providers: {
        "my-auth": {
          baseUrl: "https://auth.example.com/v1",
          api: "openai-completions",
          authHeader: true,
          apiKey: "k",
          models: [{ id: "m1" }],
        },
        groq: { authHeader: true, headers: {} },
      },
    }),
    [
      ["my-auth", "m1"],
      ["groq", firstModelId("groq")],
    ],
    ["my-auth", "groq"],
  ],
  ["a file that is not JSON", "{not json", OPENAI_PROBES, OPENAI_PROVIDERS],
  [
    "a file that fails the schema",
    JSON.stringify({
      providers: { a: { models: [{ id: "" }, { id: "ok", cost: { input: "1" } }] } },
    }),
    OPENAI_PROBES,
    OPENAI_PROVIDERS,
  ],
  [
    "a custom provider without a baseUrl",
    JSON.stringify({
      providers: { "my-x": { api: "openai-completions", apiKey: "k", models: [{ id: "m" }] } },
    }),
    OPENAI_PROBES,
    OPENAI_PROVIDERS,
  ],
  [
    "a custom provider without a key",
    JSON.stringify({
      providers: {
        "my-x": {
          baseUrl: "https://x.example.com",
          api: "openai-completions",
          models: [{ id: "m" }],
        },
      },
    }),
    OPENAI_PROBES,
    OPENAI_PROVIDERS,
  ],
  [
    "an override-only provider that overrides nothing",
    JSON.stringify({ providers: { "my-x": { apiKey: "k" } } }),
    OPENAI_PROBES,
    OPENAI_PROVIDERS,
  ],
  [
    "a model without an api on a provider that is not built in",
    JSON.stringify({
      providers: {
        "my-x": { baseUrl: "https://x.example.com", apiKey: "k", models: [{ id: "m" }] },
      },
    }),
    OPENAI_PROBES,
    OPENAI_PROVIDERS,
  ],
  [
    "a model with an invalid contextWindow",
    JSON.stringify({ providers: { openai: { models: [{ id: "gpt-x", contextWindow: 0 }] } } }),
    OPENAI_PROBES,
    OPENAI_PROVIDERS,
  ],
  [
    "comments and trailing commas",
    `{
      // the local server
      "providers": {
        "my-local": {
          "baseUrl": "http://localhost:11434/v1", // inline
          "api": "openai-completions",
          "apiKey": "local-key",
          "models": [{ "id": "llama-x", "name": "Llama X", },],
        },
      },
    }`,
    [["my-local", "llama-x"]],
    ["my-local"],
  ],
  [
    "per-model overrides of built-in models",
    JSON.stringify({
      providers: {
        openai: {
          modelOverrides: {
            [OPENAI_ID]: {
              name: "Renamed",
              reasoning: false,
              input: ["text"],
              contextWindow: 12345,
              maxTokens: 5432,
              thinkingLevelMap: { high: "renamed-high" },
              cost: { input: 999 },
            },
          },
        },
        openrouter: {
          modelOverrides: {
            [OPENROUTER_ID]: {
              compat: { supportsStore: true, openRouterRouting: { only: ["b"] } },
            },
          },
        },
      },
    }),
    [
      ["openai", OPENAI_ID],
      ["openrouter", OPENROUTER_ID],
    ],
    OPENAI_PROVIDERS,
  ],
  [
    "a custom model that replaces a built-in id",
    JSON.stringify({ providers: { openai: { models: [{ id: OPENAI_ID, name: "Custom name" }] } } }),
    OPENAI_PROBES,
    OPENAI_PROVIDERS,
  ],
  [
    "compat at the provider level merged with the model's",
    JSON.stringify({
      providers: {
        "my-local": {
          baseUrl: "http://localhost:11434/v1",
          api: "openai-completions",
          apiKey: "local-key",
          compat: { supportsStore: true, openRouterRouting: { only: ["p"], ignore: ["x"] } },
          models: [
            { id: "m1", compat: { supportsStore: false, openRouterRouting: { only: ["m"] } } },
          ],
        },
      },
    }),
    [["my-local", "m1"]],
    ["my-local"],
  ],
  [
    "custom models of a built-in provider inherit its api and baseUrl",
    JSON.stringify({ providers: { anthropic: { models: [{ id: "claude-extra" }] } } }),
    [
      ["anthropic", "claude-extra"],
      ["anthropic", ANTHROPIC_ID],
    ],
    ["anthropic"],
  ],
  ["no providers", JSON.stringify({ providers: {} }), OPENAI_PROBES, OPENAI_PROVIDERS],
  ["a top-level array", "[1]", OPENAI_PROBES, OPENAI_PROVIDERS],
];

describe.each(["engine", "pi"] as const)("%s model registry", (name) => {
  it("lists pi-ai's built-in models", () => {
    const registry = factories[name].inMemory(storedCredentials());
    const ids = registry.getAll().map((model) => `${model.provider}/${model.id}`);

    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toContain(`openai/${OPENAI_ID}`);
    expect(registry.getError()).toBeUndefined();
  });
});

describe("the engine's registry answers like pi's", () => {
  it.each(LAYOUTS)("with %s", async (_name, modelsJson, probes, providers = []) => {
    setEnv(KEY_VAR, "env-key-value");
    setEnv(UNSET_KEY_VAR, undefined);
    setEnv(HEADER_VAR, "env-header-value");
    const root = await mkdtemp(path.join(tmpdir(), "kaijibot-registry-reference-"));
    roots.push(root);
    // One file for both registries: the errors they report name its path
    const dir = path.join(root, "agent");
    await mkdir(dir, { recursive: true });
    const modelsJsonPath = path.join(dir, "models.json");
    if (modelsJson !== undefined) {
      await writeFile(modelsJsonPath, modelsJson);
    }
    const engineRegistry = factories.engine.create(storedCredentials(), modelsJsonPath);
    const piRegistry = factories.pi.create(storedCredentials(), modelsJsonPath);

    const engineAnswer = await probe(engineRegistry, probes, providers);
    expect(engineAnswer).toEqual(await probe(piRegistry, probes, providers));
  });

  it("reads a stored OAuth credential as OAuth, and a stored key as a key", async () => {
    const probes: Probe[] = [
      ["openai", OPENAI_ID],
      ["anthropic", ANTHROPIC_ID],
    ];
    const engineRegistry = factories.engine.inMemory(storedCredentials());
    const piRegistry = factories.pi.inMemory(storedCredentials());

    const answer = await probe(engineRegistry, probes, ["openai", "anthropic"]);
    expect(answer).toEqual(await probe(piRegistry, probes, ["openai", "anthropic"]));
    expect(answer.found.length).toBe(2);
    expect(answer.auth).toEqual([
      { has: true, oauth: false, request: { ok: true, apiKey: "stored-openai" } },
      { has: true, oauth: true, request: { ok: true, apiKey: "oauth-access" } },
    ]);
  });

  it("counts a provider with an environment key as available", () => {
    setEnv(ENV_PROVIDER_KEY_VAR, "env-groq-key");
    expect(findEnvKeys(ENV_PROVIDER)).toEqual([ENV_PROVIDER_KEY_VAR]);
    const probes: Probe[] = [[ENV_PROVIDER, firstModelId(ENV_PROVIDER)]];

    const engineRegistry = factories.engine.inMemory(storedCredentials());
    const piRegistry = factories.pi.inMemory(storedCredentials());

    expect(engineRegistry.getAvailable().map((model) => `${model.provider}/${model.id}`)).toEqual(
      piRegistry.getAvailable().map((model) => `${model.provider}/${model.id}`),
    );
    expect(engineRegistry.hasConfiguredAuth(engineRegistry.find(...probes[0]) as Model<Api>)).toBe(
      true,
    );
  });
});

describe("a provider registered at runtime", () => {
  const models = [
    {
      id: "dyn-1",
      name: "Dyn One",
      reasoning: false,
      input: ["text" as const],
      cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 4096,
      maxTokens: 1024,
      headers: { "X-Model": "model" },
    },
  ];
  const registration = {
    name: "Dynamic",
    baseUrl: "https://dyn.example.com/v1",
    api: "openai-completions" as const,
    apiKey: "dyn-key",
    headers: { "X-Provider": "provider" },
    models,
  };

  async function expectSame(
    run: (registry: AnyRegistry) => unknown | Promise<unknown>,
  ): Promise<void> {
    const engineRegistry = factories.engine.inMemory(storedCredentials());
    const piRegistry = factories.pi.inMemory(storedCredentials());
    const engineAnswer = await run(engineRegistry);
    expect(engineAnswer).toEqual(await run(piRegistry));
  }

  it("replaces the models of its provider and answers for them", async () => {
    await expectSame(async (registry) => {
      registry.registerProvider("dyn", registration);
      const model = registry.find("dyn", "dyn-1");
      return {
        count: registry.getAll().filter((entry) => entry.provider === "dyn").length,
        model: model ? plain(model) : undefined,
        available: registry.getAvailable().some((entry) => entry.provider === "dyn"),
        request: model ? await registry.getApiKeyAndHeaders(model) : "missing",
        providerKey: await registry.getApiKeyForProvider("dyn"),
        status: registry.getProviderAuthStatus("dyn"),
        name: registry.getProviderDisplayName("dyn"),
        unknown: registry.find("dyn", "nope"),
      };
    });
  });

  it("overrides the baseUrl of a built-in provider when it has only that", async () => {
    await expectSame(async (registry) => {
      const before = registry.find("openai", OPENAI_ID)?.baseUrl;
      registry.registerProvider("openai", { baseUrl: "https://proxy.example.com/v1" });
      return {
        before,
        after: registry.find("openai", OPENAI_ID)?.baseUrl,
        count: registry.getAll().filter((entry) => entry.provider === "openai").length,
        request: await registry.getApiKeyAndHeaders(
          registry.find("openai", OPENAI_ID) as Model<Api>,
        ),
      };
    });
  });

  it("merges a second registration over the first", async () => {
    await expectSame(async (registry) => {
      registry.registerProvider("dyn", registration);
      registry.registerProvider("dyn", {
        name: "Renamed",
        baseUrl: "https://moved.example.com/v1",
      });
      const model = registry.find("dyn", "dyn-1") as Model<Api>;
      return {
        name: registry.getProviderDisplayName("dyn"),
        model: plain(model),
        request: await registry.getApiKeyAndHeaders(model),
      };
    });
  });

  it("refuses what it cannot register, with pi's messages", async () => {
    await expectSame((registry) => {
      const attempt = (config: Parameters<AnyRegistry["registerProvider"]>[1]) => {
        try {
          registry.registerProvider("dyn", config);
          return "registered";
        } catch (error) {
          return (error as Error).message;
        }
      };
      return {
        modelsWithoutBaseUrl: attempt({ apiKey: "k", api: "openai-completions", models }),
        modelsWithoutKey: attempt({
          baseUrl: "https://dyn.example.com/v1",
          api: "openai-completions",
          models,
        }),
        modelWithoutApi: attempt({
          baseUrl: "https://dyn.example.com/v1",
          apiKey: "k",
          models: [{ ...models[0], api: undefined }],
        }),
        streamWithoutApi: attempt({ streamSimple: (() => undefined) as never }),
      };
    });
  });

  it("carries an OAuth provider for login and names the provider after it", async () => {
    await expectSame(async (registry) => {
      registry.registerProvider("dyn-oauth", {
        baseUrl: "https://oauth.example.com/v1",
        api: "openai-completions",
        oauth: {
          name: "Dyn OAuth",
          login: async () => ({ access: "a", refresh: "r", expires: Date.now() + 3_600_000 }),
          refreshToken: async (credentials) => credentials,
          getApiKey: (credentials) => credentials.access,
        },
        models,
      });
      const model = registry.find("dyn-oauth", "dyn-1") as Model<Api>;
      return {
        name: registry.getProviderDisplayName("dyn-oauth"),
        model: plain(model),
        request: await registry.getApiKeyAndHeaders(model),
      };
    });
  });

  it("restores the built-in models when the provider is unregistered", async () => {
    await expectSame((registry) => {
      const before = plain(registry.find("openai", OPENAI_ID) as Model<Api>);
      registry.registerProvider("openai", { baseUrl: "https://proxy.example.com/v1" });
      registry.unregisterProvider("openai");
      return {
        before,
        after: plain(registry.find("openai", OPENAI_ID) as Model<Api>),
        name: registry.getProviderDisplayName("openai"),
        unknownUnregister: registry.unregisterProvider("never-registered"),
      };
    });
    resetApiProviders();
    resetOAuthProviders();
  });
});
