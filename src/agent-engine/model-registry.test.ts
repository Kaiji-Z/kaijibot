/**
 * The engine's model registry on its own. The comparison with pi's own class
 * (`model-registry-reference.test.ts`) retired with the loop-layer packages;
 * this file pins the behavior without pi.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { getModels, resetApiProviders } from "@earendil-works/pi-ai/compat";
import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import { AuthStorage, type AuthStorageData } from "./auth-storage.js";
import { clearApiKeyCache, ModelRegistry } from "./model-registry.js";
import { resetOAuthProviders } from "./oauth-providers.js";

const KEY_VAR = "KAIJIBOT_REGISTRY_UNIT_KEY";
const UNSET_VAR = "KAIJIBOT_REGISTRY_UNIT_UNSET";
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
  clearApiKeyCache();
  resetApiProviders();
  resetOAuthProviders();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function modelsJsonPath(modelsJson?: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "kaijibot-registry-unit-"));
  roots.push(root);
  const file = path.join(root, "models.json");
  if (modelsJson !== undefined) {
    await writeFile(file, modelsJson);
  }
  return file;
}

function firstModelId(provider: string): string {
  return getModels(provider as Parameters<typeof getModels>[0])[0]?.id ?? `no-model-${provider}`;
}

/** The message V8 gives for text that is not JSON. */
function parseMessage(text: string): string {
  try {
    JSON.parse(text);
  } catch (error) {
    return (error as Error).message;
  }
  return "";
}

const OPENAI_ID = firstModelId("openai");

function stored(data: AuthStorageData = {}): AuthStorage {
  return AuthStorage.inMemory(data);
}

function customProvider(overrides: object = {}): string {
  return JSON.stringify({
    providers: {
      "my-local": {
        baseUrl: "http://localhost:11434/v1",
        api: "openai-completions",
        apiKey: "local-key",
        models: [{ id: "llama-x" }],
        ...overrides,
      },
    },
  });
}

describe("ModelRegistry.inMemory", () => {
  it("lists pi-ai's built-in models and finds them by provider and id", () => {
    const registry = ModelRegistry.inMemory(stored());

    expect(registry.getAll().length).toBeGreaterThan(0);
    expect(registry.find("openai", OPENAI_ID)).toMatchObject({ provider: "openai", id: OPENAI_ID });
    expect(registry.find("openai", "no-such-model")).toBeUndefined();
    expect(registry.getError()).toBeUndefined();
  });

  it("offers the models of the providers that have a key", () => {
    setEnv(ENV_PROVIDER_KEY_VAR, "env-groq-key");
    const storage = stored({ openai: { type: "api_key", key: "stored" } });
    storage.setRuntimeApiKey("anthropic", "runtime");
    const registry = ModelRegistry.inMemory(storage);
    const available = registry.getAvailable().map((model) => model.provider);

    expect(available).toContain("openai");
    expect(available).toContain("anthropic");
    expect(available).toContain(ENV_PROVIDER);
    expect(registry.hasConfiguredAuth(registry.find("openai", OPENAI_ID) as Model<Api>)).toBe(true);
  });

  it("hands a request its key from the auth storage", async () => {
    // Keyless means no key anywhere, the environment included: a shell that
    // exports the variable must not turn this into a false failure
    setEnv(ENV_PROVIDER_KEY_VAR, undefined);
    const registry = ModelRegistry.inMemory(
      stored({
        openai: { type: "api_key", key: "stored" },
        anthropic: {
          type: "oauth",
          access: "oauth-access",
          refresh: "r",
          expires: Date.now() + 3_600_000,
        },
      }),
    );
    const openai = registry.find("openai", OPENAI_ID) as Model<Api>;
    const anthropic = registry.find("anthropic", firstModelId("anthropic")) as Model<Api>;
    const keyless = registry.find("groq", firstModelId("groq")) as Model<Api>;

    expect(await registry.getApiKeyAndHeaders(openai)).toEqual({
      ok: true,
      apiKey: "stored",
      headers: undefined,
    });
    expect(await registry.getApiKeyAndHeaders(anthropic)).toEqual({
      ok: true,
      apiKey: "oauth-access",
      headers: undefined,
    });
    expect(registry.isUsingOAuth(anthropic)).toBe(true);
    expect(registry.isUsingOAuth(openai)).toBe(false);
    // A provider without any key gets a request without one
    expect(registry.hasConfiguredAuth(keyless)).toBe(false);
    expect(await registry.getApiKeyAndHeaders(keyless)).toEqual({
      ok: true,
      apiKey: undefined,
      headers: undefined,
    });
    expect(await registry.getApiKeyForProvider("groq")).toBeUndefined();
    expect(await registry.getApiKeyForProvider("openai")).toBe("stored");
  });

  it("names providers", () => {
    const registry = ModelRegistry.inMemory(stored());

    expect(registry.getProviderDisplayName("openai")).toBe("OpenAI");
    // pi-ai 1.7 declares an OAuth flow for xai; the registry seeds only the
    // flows 1.7's predecessor shipped, so the name stays the table's.
    expect(registry.getProviderDisplayName("xai")).toBe("xAI");
    expect(registry.getProviderDisplayName("zai")).toBe("ZAI");
    expect(registry.getProviderDisplayName("no-such-provider")).toBe("no-such-provider");
  });
});

describe("ModelRegistry.create", () => {
  it("reads models.json: a custom provider, a built-in override, a replaced model", async () => {
    const registry = ModelRegistry.create(
      stored(),
      await modelsJsonPath(
        JSON.stringify({
          providers: {
            "my-local": {
              baseUrl: "http://localhost:11434/v1",
              api: "openai-completions",
              apiKey: "local-key",
              models: [{ id: "llama-x" }],
            },
            openai: {
              baseUrl: "https://proxy.example.com/v1",
              modelOverrides: { [OPENAI_ID]: { name: "Renamed", cost: { input: 999 } } },
              models: [{ id: "gpt-extra" }],
            },
          },
        }),
      ),
    );

    expect(registry.find("my-local", "llama-x")).toEqual({
      id: "llama-x",
      name: "llama-x",
      api: "openai-completions",
      provider: "my-local",
      baseUrl: "http://localhost:11434/v1",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 16384,
      headers: undefined,
    });
    const overridden = registry.find("openai", OPENAI_ID) as Model<Api>;
    expect(overridden).toMatchObject({
      name: "Renamed",
      baseUrl: "https://proxy.example.com/v1",
      cost: { input: 999 },
    });
    expect(overridden?.cost.output).toBe(getModels("openai")[0]?.cost.output);
    // A custom model of a built-in provider inherits the provider's api and baseUrl
    expect(registry.find("openai", "gpt-extra")).toMatchObject({
      api: overridden?.api,
      baseUrl: "https://proxy.example.com/v1",
    });
    expect(
      registry.getAll().filter((model) => model.provider === "openai" && model.id === OPENAI_ID),
    ).toHaveLength(1);
    expect(registry.getError()).toBeUndefined();
  });

  it("accepts comments and trailing commas", async () => {
    const registry = ModelRegistry.create(
      stored(),
      await modelsJsonPath(
        `{
          // the local server
          "providers": {
            "my-local": {
              "baseUrl": "http://localhost:11434/v1", // inline
              "api": "openai-completions",
              "apiKey": "local-key",
              "models": [{ "id": "llama-x", },],
            },
          },
        }`,
      ),
    );

    expect(registry.getError()).toBeUndefined();
    expect(registry.find("my-local", "llama-x")).toMatchObject({ name: "llama-x" });
  });

  it("reads a plan the model planner wrote: document inputs and models.dev overrides", async () => {
    const builtInId = firstModelId("deepseek");
    const registry = ModelRegistry.create(
      stored(),
      await modelsJsonPath(
        JSON.stringify({
          providers: {
            deepseek: {
              models: [
                {
                  id: "deepseek-chat",
                  name: "DeepSeek Chat",
                  reasoning: true,
                  input: ["text", "document"],
                  contextWindow: 1000000,
                  maxTokens: 384000,
                },
                { id: "deepseek-reader", input: ["text", "image", "document"] },
                { id: "deepseek-files-only", input: ["document"] },
              ],
              modelOverrides: {
                [builtInId]: {
                  contextWindow: 1048576,
                  reasoning: true,
                  input: ["text", "image", "document"],
                },
              },
            },
          },
        }),
      ),
    );

    // The planner names a third input kind; a pi Model keeps the two pi knows
    expect(registry.getError()).toBeUndefined();
    expect(registry.find("deepseek", "deepseek-chat")).toMatchObject({
      input: ["text"],
      contextWindow: 1000000,
      maxTokens: 384000,
    });
    expect(registry.find("deepseek", "deepseek-reader")?.input).toEqual(["text", "image"]);
    expect(registry.find("deepseek", "deepseek-files-only")?.input).toEqual(["text"]);
    expect(registry.find("deepseek", builtInId)).toMatchObject({
      contextWindow: 1048576,
      input: ["text", "image"],
    });
  });

  it("reports a file that is not JSON, and keeps the built-in models", async () => {
    const file = await modelsJsonPath("{not json");
    const registry = ModelRegistry.create(stored(), file);

    expect(registry.getError()).toBe(
      `Failed to parse models.json: ${parseMessage("{not json")}\n\nFile: ${file}`,
    );
    expect(registry.find("openai", OPENAI_ID)).toBeDefined();
    expect(registry.getAll().some((model) => model.provider === "my-local")).toBe(false);
  });

  it("reports every place a file fails the schema", async () => {
    const file = await modelsJsonPath(
      JSON.stringify({
        providers: { "my-x": { models: [{ id: "" }, { id: "ok", cost: { input: "1" } }] } },
      }),
    );
    const registry = ModelRegistry.create(stored(), file);

    expect(registry.getError()).toBe(
      [
        "Invalid models.json schema:",
        "  - providers.my-x.models.0.id: must not have fewer than 1 characters",
        "  - providers.my-x.models.1.cost.output: must have required properties output, cacheRead, cacheWrite",
        "  - providers.my-x.models.1.cost.input: must be number",
        "",
        `File: ${file}`,
      ].join("\n"),
    );
  });

  it("reports what a provider definition lacks, and keeps the built-in models", async () => {
    const file = await modelsJsonPath(
      JSON.stringify({
        providers: { "my-x": { api: "openai-completions", apiKey: "k", models: [{ id: "m" }] } },
      }),
    );
    const registry = ModelRegistry.create(stored(), file);

    expect(registry.getError()).toBe(
      `Failed to load models.json: Provider my-x: "baseUrl" is required when defining custom models.\n\nFile: ${file}`,
    );
    expect(registry.find("openai", OPENAI_ID)).toBeDefined();
  });

  it("resolves a request's key and headers from models.json", async () => {
    setEnv(KEY_VAR, "env-key");
    setEnv(UNSET_VAR, undefined);
    const providers = {
      "my-env": {
        baseUrl: "https://env.example.com/v1",
        api: "openai-completions",
        apiKey: `$${KEY_VAR}`,
        models: [{ id: "m1" }],
      },
      "my-unset": {
        baseUrl: "https://env.example.com/v1",
        api: "openai-completions",
        apiKey: `$${UNSET_VAR}`,
        models: [{ id: "m1" }],
      },
      "my-cmd": {
        baseUrl: "https://cmd.example.com/v1",
        api: "openai-completions",
        apiKey: "!echo command-key",
        models: [{ id: "m1" }],
      },
      "my-headers": {
        baseUrl: "https://headers.example.com/v1",
        api: "openai-completions",
        apiKey: "k",
        headers: { "X-Provider": "provider", "X-Env": `$${KEY_VAR}` },
        models: [{ id: "m1", headers: { "X-Model": "model", "X-Provider": "model-wins" } }],
      },
      "my-bad-header": {
        baseUrl: "https://headers.example.com/v1",
        api: "openai-completions",
        apiKey: "k",
        headers: { "X-Missing": `$${UNSET_VAR}` },
        models: [{ id: "m1" }],
      },
      "my-auth": {
        baseUrl: "https://auth.example.com/v1",
        api: "openai-completions",
        authHeader: true,
        apiKey: "k",
        models: [{ id: "m1" }],
      },
    };
    const modelsJson = JSON.stringify({ providers });
    const registry = ModelRegistry.create(stored(), await modelsJsonPath(modelsJson));
    const request = async (source: ModelRegistry, provider: string) =>
      source.getApiKeyAndHeaders(source.find(provider, "m1") as Model<Api>);

    expect(await request(registry, "my-env")).toEqual({
      ok: true,
      apiKey: "env-key",
      headers: undefined,
    });
    expect(await request(registry, "my-unset")).toEqual({
      ok: false,
      error: `Failed to resolve API key for provider "my-unset" from environment variable: ${UNSET_VAR}`,
    });
    expect(await request(registry, "my-cmd")).toEqual({
      ok: true,
      apiKey: "command-key",
      headers: undefined,
    });
    expect(await request(registry, "my-headers")).toEqual({
      ok: true,
      apiKey: "k",
      headers: { "X-Provider": "model-wins", "X-Env": "env-key", "X-Model": "model" },
    });
    expect(await request(registry, "my-bad-header")).toEqual({
      ok: false,
      error: `Failed to resolve provider "my-bad-header" header "X-Missing" from environment variable: ${UNSET_VAR}`,
    });
    expect(await request(registry, "my-auth")).toEqual({
      ok: true,
      apiKey: "k",
      headers: { Authorization: "Bearer k" },
    });
    // A stored key outranks the one in models.json
    const withStored = ModelRegistry.create(
      stored({ "my-env": { type: "api_key", key: "stored" } }),
      await modelsJsonPath(modelsJson),
    );
    expect(await request(withStored, "my-env")).toEqual({
      ok: true,
      apiKey: "stored",
      headers: undefined,
    });
  });

  it("reports which source would authenticate a provider", async () => {
    setEnv(KEY_VAR, "env-key");
    setEnv(UNSET_VAR, undefined);
    const registry = ModelRegistry.create(
      stored({ openai: { type: "api_key", key: "stored" } }),
      await modelsJsonPath(
        JSON.stringify({
          providers: {
            literal: { apiKey: "k", headers: {} },
            env: { apiKey: `$${KEY_VAR}`, headers: {} },
            unset: { apiKey: `$${UNSET_VAR}`, headers: {} },
            command: { apiKey: "!echo x", headers: {} },
            openai: { apiKey: "k", headers: {} },
          },
        }),
      ),
    );

    expect(registry.getProviderAuthStatus("literal")).toEqual({
      configured: true,
      source: "models_json_key",
    });
    expect(registry.getProviderAuthStatus("env")).toEqual({
      configured: true,
      source: "environment",
      label: KEY_VAR,
    });
    expect(registry.getProviderAuthStatus("unset")).toEqual({ configured: false });
    expect(registry.getProviderAuthStatus("command")).toEqual({
      configured: true,
      source: "models_json_command",
    });
    // The auth storage outranks models.json
    expect(registry.getProviderAuthStatus("openai")).toEqual({
      configured: true,
      source: "stored",
    });
  });

  it("reads the file again on refresh", async () => {
    const file = await modelsJsonPath(customProvider());
    const registry = ModelRegistry.create(stored(), file);
    expect(registry.find("my-local", "llama-x")).toMatchObject({
      baseUrl: "http://localhost:11434/v1",
    });

    await writeFile(file, customProvider({ baseUrl: "http://moved.example.com/v1" }));
    registry.refresh();

    expect(registry.find("my-local", "llama-x")).toMatchObject({
      baseUrl: "http://moved.example.com/v1",
    });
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
    },
  ];

  it("replaces the models of its provider", async () => {
    const registry = ModelRegistry.inMemory(stored());
    registry.registerProvider("dyn", {
      name: "Dynamic",
      baseUrl: "https://dyn.example.com/v1",
      api: "openai-completions",
      apiKey: "dyn-key",
      models,
    });

    expect(registry.find("dyn", "dyn-1")).toMatchObject({
      name: "Dyn One",
      provider: "dyn",
      baseUrl: "https://dyn.example.com/v1",
      contextWindow: 4096,
    });
    expect(registry.getProviderDisplayName("dyn")).toBe("Dynamic");
    expect(registry.getAvailable().map((model) => model.provider)).toContain("dyn");
    expect(await registry.getApiKeyForProvider("dyn")).toBe("dyn-key");
    expect(registry.getProviderAuthStatus("dyn")).toEqual({
      configured: true,
      source: "models_json_key",
    });
  });

  it("refuses what it cannot register", () => {
    const registry = ModelRegistry.inMemory(stored());
    const message = (config: Parameters<typeof registry.registerProvider>[1]) => {
      try {
        registry.registerProvider("dyn", config);
        return "registered";
      } catch (error) {
        return (error as Error).message;
      }
    };

    expect(message({ apiKey: "k", api: "openai-completions", models })).toBe(
      'Provider dyn: "baseUrl" is required when defining models.',
    );
    expect(
      message({ baseUrl: "https://dyn.example.com/v1", api: "openai-completions", models }),
    ).toBe('Provider dyn: "apiKey" or "oauth" is required when defining models.');
    expect(
      message({
        baseUrl: "https://dyn.example.com/v1",
        apiKey: "k",
        models: [{ ...models[0], api: undefined }],
      }),
    ).toBe('Provider dyn, model dyn-1: no "api" specified.');
    expect(message({ streamSimple: (() => undefined) as never })).toBe(
      'Provider dyn: "api" is required when registering streamSimple.',
    );
  });

  it("restores the built-in models when it is unregistered", () => {
    const registry = ModelRegistry.inMemory(stored());
    const before = registry.find("openai", OPENAI_ID)?.baseUrl;

    registry.registerProvider("openai", { baseUrl: "https://proxy.example.com/v1" });
    expect(registry.find("openai", OPENAI_ID)?.baseUrl).toBe("https://proxy.example.com/v1");
    registry.unregisterProvider("openai");
    expect(registry.find("openai", OPENAI_ID)?.baseUrl).toBe(before);
    // Unregistering a provider that was never registered changes nothing
    registry.unregisterProvider("never-registered");
    expect(registry.find("openai", OPENAI_ID)?.baseUrl).toBe(before);
  });
});
