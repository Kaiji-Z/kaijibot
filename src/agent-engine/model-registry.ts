/**
 * Model registry — pi-ai's built-in models, the custom models and overrides
 * of `models.json`, and the API key and headers a request to a model sends —
 * ported from pi-coding-agent 0.79.4 (`dist/core/model-registry.js`,
 * `dist/core/provider-display-names.js`; MIT License, Copyright Mario Zechner,
 * https://github.com/earendil-works/pi). `model-registry.test.ts` pins its
 * behavior; the comparison with pi's own class retired with the loop-layer
 * packages.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  getModels,
  getProviders,
  registerApiProvider,
  resetApiProviders,
} from "@earendil-works/pi-ai/compat";
import type {
  Api,
  ApiStreamSimpleFunction,
  AssistantMessageEventStream,
  Context,
  Model,
  OpenAICompletionsCompat,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai/compat";
import type { AuthStatus, AuthStorageLike } from "./auth-storage.js";
import {
  type ModelInputKind,
  type ModelOverride,
  type ModelsConfig,
  stripJsonComments,
  validateModelsConfigJson,
} from "./model-registry-schema.js";
import {
  registerOAuthProvider,
  resetOAuthProviders,
  type OAuthProviderInterface,
} from "./oauth-providers.js";
import { getAgentDir, normalizePath } from "./paths.js";
import { toProviderContext } from "./provider-context.js";
import {
  clearConfigValueCache,
  getConfigValueEnvVarNames,
  isCommandConfigValue,
  isConfigValueConfigured,
  resolveConfigValueOrThrow,
  resolveConfigValueUncached,
  resolveHeadersOrThrow,
} from "./resolve-config-value.js";

export type ResolvedRequestAuth =
  | { ok: true; apiKey?: string; headers?: Record<string, string> }
  | { ok: false; error: string };

/** Input type for registerProvider API. */
export interface ProviderConfigInput {
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  api?: Api;
  streamSimple?: (
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ) => AssistantMessageEventStream;
  headers?: Record<string, string>;
  authHeader?: boolean;
  /** OAuth provider for /login support */
  oauth?: Omit<OAuthProviderInterface, "id">;
  models?: Array<{
    id: string;
    name: string;
    api?: Api;
    baseUrl?: string;
    reasoning: boolean;
    thinkingLevelMap?: Model<Api>["thinkingLevelMap"];
    input: ("text" | "image")[];
    cost: {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
    };
    contextWindow: number;
    maxTokens: number;
    headers?: Record<string, string>;
    compat?: Model<Api>["compat"];
  }>;
}

/**
 * What a consumer may call on a model registry. A structural contract on
 * purpose: consumers name the surface, not the engine's class.
 */
export interface ModelRegistryLike {
  refresh(): void;
  getError(): string | undefined;
  getAll(): Model<Api>[];
  getAvailable(): Model<Api>[];
  find(provider: string, modelId: string): Model<Api> | undefined;
  hasConfiguredAuth(model: Model<Api>): boolean;
  getApiKeyAndHeaders(model: Model<Api>): Promise<ResolvedRequestAuth>;
  getProviderAuthStatus(provider: string): AuthStatus;
  getProviderDisplayName(provider: string): string;
  getApiKeyForProvider(provider: string): Promise<string | undefined>;
  isUsingOAuth(model: Model<Api>): boolean;
  registerProvider(providerName: string, config: ProviderConfigInput): void;
  unregisterProvider(providerName: string): void;
}

type ModelCompat = Model<Api>["compat"];

/** A provider's `baseUrl`/`compat` override of its built-in models. */
type ProviderOverride = { baseUrl?: string; compat?: ModelCompat };

type CustomModelsResult = {
  models: Model<Api>[];
  overrides: Map<string, ProviderOverride>;
  modelOverrides: Map<string, Map<string, ModelOverride>>;
  error?: string;
};

/** What a request to a provider sends: a key from `models.json`, headers, an auth header flag. */
type ProviderRequestConfig = {
  apiKey?: string;
  headers?: Record<string, string>;
  authHeader?: boolean;
};

/** Display names of the built-in providers (`dist/core/provider-display-names.js`). */
export const BUILT_IN_PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  anthropic: "Anthropic",
  "amazon-bedrock": "Amazon Bedrock",
  "ant-ling": "Ant Ling",
  "azure-openai-responses": "Azure OpenAI Responses",
  cerebras: "Cerebras",
  "cloudflare-ai-gateway": "Cloudflare AI Gateway",
  "cloudflare-workers-ai": "Cloudflare Workers AI",
  deepseek: "DeepSeek",
  fireworks: "Fireworks",
  google: "Google Gemini",
  "google-vertex": "Google Vertex AI",
  groq: "Groq",
  huggingface: "Hugging Face",
  "kimi-coding": "Kimi For Coding",
  mistral: "Mistral",
  minimax: "MiniMax",
  "minimax-cn": "MiniMax (China)",
  moonshotai: "Moonshot AI",
  "moonshotai-cn": "Moonshot AI (China)",
  nvidia: "NVIDIA NIM",
  opencode: "OpenCode Zen",
  "opencode-go": "OpenCode Go",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  together: "Together AI",
  "vercel-ai-gateway": "Vercel AI Gateway",
  xai: "xAI",
  zai: "ZAI",
  "zai-coding-cn": "ZAI Coding Plan (China)",
  xiaomi: "Xiaomi MiMo",
  "xiaomi-token-plan-cn": "Xiaomi MiMo Token Plan (China)",
  "xiaomi-token-plan-ams": "Xiaomi MiMo Token Plan (Amsterdam)",
  "xiaomi-token-plan-sgp": "Xiaomi MiMo Token Plan (Singapore)",
};

function mergeCompat(
  baseCompat: ModelCompat | undefined,
  overrideCompat: ModelCompat | undefined,
): ModelCompat | undefined {
  if (!overrideCompat) {
    return baseCompat;
  }
  const merged: Record<string, unknown> = { ...baseCompat, ...overrideCompat };
  const base = baseCompat as OpenAICompletionsCompat | undefined;
  const override = overrideCompat as OpenAICompletionsCompat;
  if (base?.openRouterRouting || override.openRouterRouting) {
    merged.openRouterRouting = {
      ...base?.openRouterRouting,
      ...override.openRouterRouting,
    };
  }
  if (base?.vercelGatewayRouting || override.vercelGatewayRouting) {
    merged.vercelGatewayRouting = {
      ...base?.vercelGatewayRouting,
      ...override.vercelGatewayRouting,
    };
  }
  return merged as ModelCompat;
}

/**
 * Deep merge a model override into a model.
 * Handles nested objects (cost, compat) by merging rather than replacing.
 */
function applyModelOverride(model: Model<Api>, override: ModelOverride): Model<Api> {
  const result = { ...model };
  // Simple field overrides
  if (override.name !== undefined) {
    result.name = override.name;
  }
  if (override.reasoning !== undefined) {
    result.reasoning = override.reasoning;
  }
  if (override.thinkingLevelMap !== undefined) {
    result.thinkingLevelMap = { ...model.thinkingLevelMap, ...override.thinkingLevelMap };
  }
  const inputKinds = piInputKinds(override.input);
  if (inputKinds) {
    result.input = inputKinds;
  }
  if (override.contextWindow !== undefined) {
    result.contextWindow = override.contextWindow;
  }
  if (override.maxTokens !== undefined) {
    result.maxTokens = override.maxTokens;
  }
  // Merge cost (partial override)
  if (override.cost) {
    result.cost = {
      input: override.cost.input ?? model.cost.input,
      output: override.cost.output ?? model.cost.output,
      cacheRead: override.cost.cacheRead ?? model.cost.cacheRead,
      cacheWrite: override.cost.cacheWrite ?? model.cost.cacheWrite,
    };
  }
  // Deep merge compat
  result.compat = mergeCompat(model.compat, override.compat);
  return result;
}

function emptyCustomModelsResult(error?: string): CustomModelsResult {
  return { models: [], overrides: new Map(), modelOverrides: new Map(), error };
}

/**
 * A value `validateProviderConfig` has already required for the provider being
 * applied; pi's untyped registry reads it without the type saying so.
 */
function requiredByValidation<T>(value: T | undefined, missing: string): T {
  if (value === undefined) {
    throw new Error(missing);
  }
  return value;
}

/**
 * The input kinds of a `models.json` entry that a pi Model names. An entry may
 * also say `document`; the transports ask a model only for `image`, and the
 * document capability is read from the catalog, never from here.
 */
function piInputKinds(
  input: readonly ModelInputKind[] | undefined,
): ("text" | "image")[] | undefined {
  if (!input) {
    return undefined;
  }
  const kinds = input.filter((kind): kind is "text" | "image" => kind !== "document");
  return kinds.length > 0 ? kinds : undefined;
}

/**
 * A model as `models.json` or a provider registration defines it. pi's
 * registry is untyped JavaScript; the `api` of a definition is any non-empty
 * string the schema accepted, and pi-ai's `Api` is its union of known names.
 */
function toModel(definition: {
  id: string;
  name: string;
  api: string;
  provider: string;
  baseUrl: string;
  reasoning: boolean;
  thinkingLevelMap: Model<Api>["thinkingLevelMap"];
  input: ("text" | "image")[];
  cost: Model<Api>["cost"];
  contextWindow: number;
  maxTokens: number;
  compat: ModelCompat | undefined;
}): Model<Api> {
  return {
    id: definition.id,
    name: definition.name,
    api: definition.api as Api,
    provider: definition.provider,
    baseUrl: definition.baseUrl,
    reasoning: definition.reasoning,
    thinkingLevelMap: definition.thinkingLevelMap,
    input: definition.input,
    cost: definition.cost,
    contextWindow: definition.contextWindow,
    maxTokens: definition.maxTokens,
    headers: undefined,
    compat: definition.compat,
  };
}

/** Clear the config value command cache. Exported for testing. */
export const clearApiKeyCache = clearConfigValueCache;

/**
 * Model registry - loads and manages models, resolves API keys via AuthStorage.
 */
export class ModelRegistry implements ModelRegistryLike {
  private models: Model<Api>[] = [];
  private providerRequestConfigs = new Map<string, ProviderRequestConfig>();
  private modelRequestHeaders = new Map<string, Record<string, string>>();
  private registeredProviders = new Map<string, ProviderConfigInput>();
  private loadError: string | undefined;
  readonly authStorage: AuthStorageLike;
  private modelsJsonPath: string | undefined;

  constructor(authStorage: AuthStorageLike, modelsJsonPath?: string) {
    this.authStorage = authStorage;
    this.modelsJsonPath = modelsJsonPath ? normalizePath(modelsJsonPath) : undefined;
    this.loadModels();
  }

  static create(
    authStorage: AuthStorageLike,
    modelsJsonPath: string = join(getAgentDir(), "models.json"),
  ): ModelRegistry {
    return new ModelRegistry(authStorage, modelsJsonPath);
  }

  static inMemory(authStorage: AuthStorageLike): ModelRegistry {
    return new ModelRegistry(authStorage, undefined);
  }

  /**
   * Reload models from disk (built-in + custom from models.json).
   */
  refresh(): void {
    this.providerRequestConfigs.clear();
    this.modelRequestHeaders.clear();
    this.loadError = undefined;
    // Ensure dynamic API/OAuth registrations are rebuilt from current provider state.
    resetApiProviders();
    resetOAuthProviders();
    this.loadModels();
    for (const [providerName, config] of this.registeredProviders.entries()) {
      this.applyProviderConfig(providerName, config);
    }
  }

  /**
   * Get any error from loading models.json (undefined if no error).
   */
  getError(): string | undefined {
    return this.loadError;
  }

  private loadModels(): void {
    // Load custom models and overrides from models.json
    const {
      models: customModels,
      overrides,
      modelOverrides,
      error,
    } = this.modelsJsonPath
      ? this.loadCustomModels(this.modelsJsonPath)
      : emptyCustomModelsResult();
    if (error) {
      this.loadError = error;
      // Keep built-in models even if custom models failed to load
    }
    const builtInModels = this.loadBuiltInModels(overrides, modelOverrides);
    let combined = this.mergeCustomModels(builtInModels, customModels);
    // Let OAuth providers modify their models (e.g., update baseUrl)
    for (const oauthProvider of this.authStorage.getOAuthProviders()) {
      const cred = this.authStorage.get(oauthProvider.id);
      if (cred?.type === "oauth" && oauthProvider.modifyModels) {
        combined = oauthProvider.modifyModels(combined, cred);
      }
    }
    this.models = combined;
  }

  /** Load built-in models and apply provider/model overrides */
  private loadBuiltInModels(
    overrides: Map<string, ProviderOverride>,
    modelOverrides: Map<string, Map<string, ModelOverride>>,
  ): Model<Api>[] {
    return getProviders().flatMap((provider) => {
      const models: Model<Api>[] = getModels(provider);
      const providerOverride = overrides.get(provider);
      const perModelOverrides = modelOverrides.get(provider);
      return models.map((model) => {
        let result: Model<Api> = model;
        // Apply provider-level baseUrl/headers/compat override
        if (providerOverride) {
          result = {
            ...result,
            baseUrl: providerOverride.baseUrl ?? result.baseUrl,
            compat: mergeCompat(result.compat, providerOverride.compat),
          };
        }
        // Apply per-model override
        const modelOverride = perModelOverrides?.get(model.id);
        if (modelOverride) {
          result = applyModelOverride(result, modelOverride);
        }
        return result;
      });
    });
  }

  /** Merge custom models into built-in list by provider+id (custom wins on conflicts). */
  private mergeCustomModels(builtInModels: Model<Api>[], customModels: Model<Api>[]): Model<Api>[] {
    const merged = [...builtInModels];
    for (const customModel of customModels) {
      const existingIndex = merged.findIndex(
        (model) => model.provider === customModel.provider && model.id === customModel.id,
      );
      if (existingIndex >= 0) {
        merged[existingIndex] = customModel;
      } else {
        merged.push(customModel);
      }
    }
    return merged;
  }

  private loadCustomModels(modelsJsonPath: string): CustomModelsResult {
    if (!existsSync(modelsJsonPath)) {
      return emptyCustomModelsResult();
    }
    try {
      const content = readFileSync(modelsJsonPath, "utf-8");
      const parsed: unknown = JSON.parse(stripJsonComments(content));
      const validation = validateModelsConfigJson(parsed, modelsJsonPath);
      if (!validation.ok) {
        return emptyCustomModelsResult(validation.error);
      }
      const config = validation.config;
      // Additional validation
      this.validateConfig(config);
      const overrides = new Map<string, ProviderOverride>();
      const modelOverrides = new Map<string, Map<string, ModelOverride>>();
      for (const [providerName, providerConfig] of Object.entries(config.providers)) {
        if (providerConfig.baseUrl || providerConfig.compat) {
          overrides.set(providerName, {
            baseUrl: providerConfig.baseUrl,
            compat: providerConfig.compat as ModelCompat | undefined,
          });
        }
        this.storeProviderRequestConfig(providerName, providerConfig);
        if (providerConfig.modelOverrides) {
          modelOverrides.set(providerName, new Map(Object.entries(providerConfig.modelOverrides)));
          for (const [modelId, modelOverride] of Object.entries(providerConfig.modelOverrides)) {
            this.storeModelHeaders(providerName, modelId, modelOverride.headers);
          }
        }
      }
      return { models: this.parseModels(config), overrides, modelOverrides, error: undefined };
    } catch (error) {
      if (error instanceof SyntaxError) {
        return emptyCustomModelsResult(
          `Failed to parse models.json: ${error.message}\n\nFile: ${modelsJsonPath}`,
        );
      }
      return emptyCustomModelsResult(
        `Failed to load models.json: ${error instanceof Error ? error.message : error}\n\nFile: ${modelsJsonPath}`,
      );
    }
  }

  private validateConfig(config: ModelsConfig): void {
    const builtInProviders = new Set<string>(getProviders());
    for (const [providerName, providerConfig] of Object.entries(config.providers)) {
      const isBuiltIn = builtInProviders.has(providerName);
      const hasProviderApi = !!providerConfig.api;
      const models = providerConfig.models ?? [];
      const hasModelOverrides =
        providerConfig.modelOverrides && Object.keys(providerConfig.modelOverrides).length > 0;
      if (models.length === 0) {
        // Override-only config: needs baseUrl, headers, compat, modelOverrides, or some combination.
        if (
          !providerConfig.baseUrl &&
          !providerConfig.headers &&
          !providerConfig.compat &&
          !hasModelOverrides
        ) {
          throw new Error(
            `Provider ${providerName}: must specify "baseUrl", "headers", "compat", "modelOverrides", or "models".`,
          );
        }
      } else if (!isBuiltIn) {
        // Non-built-in providers with custom models require endpoint + auth.
        if (!providerConfig.baseUrl) {
          throw new Error(
            `Provider ${providerName}: "baseUrl" is required when defining custom models.`,
          );
        }
        if (!providerConfig.apiKey) {
          throw new Error(
            `Provider ${providerName}: "apiKey" is required when defining custom models.`,
          );
        }
      }
      // Built-in providers with custom models: baseUrl/apiKey/api are optional,
      // inherited from built-in models. Auth comes from env vars / auth storage.
      for (const modelDef of models) {
        const hasModelApi = !!modelDef.api;
        if (!hasProviderApi && !hasModelApi && !isBuiltIn) {
          throw new Error(
            `Provider ${providerName}, model ${modelDef.id}: no "api" specified. Set at provider or model level.`,
          );
        }
        // For built-in providers, api is optional — inherited from built-in models.
        if (!modelDef.id) {
          throw new Error(`Provider ${providerName}: model missing "id"`);
        }
        // Validate contextWindow/maxTokens only if provided (they have defaults)
        if (modelDef.contextWindow !== undefined && modelDef.contextWindow <= 0) {
          throw new Error(`Provider ${providerName}, model ${modelDef.id}: invalid contextWindow`);
        }
        if (modelDef.maxTokens !== undefined && modelDef.maxTokens <= 0) {
          throw new Error(`Provider ${providerName}, model ${modelDef.id}: invalid maxTokens`);
        }
      }
    }
  }

  private parseModels(config: ModelsConfig): Model<Api>[] {
    const models: Model<Api>[] = [];
    const builtInProviders = new Set<string>(getProviders());
    // Cache built-in defaults (api, baseUrl) per provider, extracted from first model.
    const builtInDefaultsCache = new Map<string, { api: string; baseUrl: string }>();
    const getBuiltInDefaults = (
      providerName: string,
    ): { api: string; baseUrl: string } | undefined => {
      if (!builtInProviders.has(providerName)) {
        return undefined;
      }
      const cached = builtInDefaultsCache.get(providerName);
      if (cached) {
        return cached;
      }
      const builtIn = getModels(providerName as Parameters<typeof getModels>[0]);
      if (builtIn.length === 0) {
        return undefined;
      }
      const defaults = { api: builtIn[0]?.api ?? "", baseUrl: builtIn[0]?.baseUrl ?? "" };
      builtInDefaultsCache.set(providerName, defaults);
      return defaults;
    };
    for (const [providerName, providerConfig] of Object.entries(config.providers)) {
      const modelDefs = providerConfig.models ?? [];
      if (modelDefs.length === 0) {
        // Override-only, no custom models
        continue;
      }
      const builtInDefaults = getBuiltInDefaults(providerName);
      for (const modelDef of modelDefs) {
        const api = modelDef.api ?? providerConfig.api ?? builtInDefaults?.api;
        if (!api) {
          continue;
        }
        const baseUrl = modelDef.baseUrl ?? providerConfig.baseUrl ?? builtInDefaults?.baseUrl;
        if (!baseUrl) {
          continue;
        }
        const compat = mergeCompat(
          providerConfig.compat as ModelCompat | undefined,
          modelDef.compat as ModelCompat | undefined,
        );
        this.storeModelHeaders(providerName, modelDef.id, modelDef.headers);
        models.push(
          toModel({
            id: modelDef.id,
            name: modelDef.name ?? modelDef.id,
            api,
            provider: providerName,
            baseUrl,
            reasoning: modelDef.reasoning ?? false,
            thinkingLevelMap: modelDef.thinkingLevelMap,
            input: piInputKinds(modelDef.input) ?? ["text"],
            cost: modelDef.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: modelDef.contextWindow ?? 128000,
            maxTokens: modelDef.maxTokens ?? 16384,
            compat,
          }),
        );
      }
    }
    return models;
  }

  /**
   * Get all models (built-in + custom).
   * If models.json had errors, returns only built-in models.
   */
  getAll(): Model<Api>[] {
    return this.models;
  }

  /**
   * Get only models that have auth configured.
   * This is a fast check that doesn't refresh OAuth tokens.
   */
  getAvailable(): Model<Api>[] {
    return this.models.filter((model) => this.hasConfiguredAuth(model));
  }

  /**
   * Find a model by provider and ID.
   */
  find(provider: string, modelId: string): Model<Api> | undefined {
    return this.models.find((model) => model.provider === provider && model.id === modelId);
  }

  /**
   * Get API key for a model.
   */
  hasConfiguredAuth(model: Model<Api>): boolean {
    const providerApiKey = this.providerRequestConfigs.get(model.provider)?.apiKey;
    return (
      this.authStorage.hasAuth(model.provider) ||
      (providerApiKey !== undefined && isConfigValueConfigured(providerApiKey))
    );
  }

  private getModelRequestKey(provider: string, modelId: string): string {
    return `${provider}:${modelId}`;
  }

  private storeProviderRequestConfig(providerName: string, config: ProviderRequestConfig): void {
    if (!config.apiKey && !config.headers && !config.authHeader) {
      return;
    }
    this.providerRequestConfigs.set(providerName, {
      apiKey: config.apiKey,
      headers: config.headers,
      authHeader: config.authHeader,
    });
  }

  private storeModelHeaders(
    providerName: string,
    modelId: string,
    headers: Record<string, string> | undefined,
  ): void {
    const key = this.getModelRequestKey(providerName, modelId);
    if (!headers || Object.keys(headers).length === 0) {
      this.modelRequestHeaders.delete(key);
      return;
    }
    this.modelRequestHeaders.set(key, headers);
  }

  /**
   * Get API key and request headers for a model.
   */
  async getApiKeyAndHeaders(model: Model<Api>): Promise<ResolvedRequestAuth> {
    try {
      const providerConfig = this.providerRequestConfigs.get(model.provider);
      const apiKeyFromAuthStorage = await this.authStorage.getApiKey(model.provider, {
        includeFallback: false,
      });
      const apiKey =
        apiKeyFromAuthStorage ??
        (providerConfig?.apiKey
          ? resolveConfigValueOrThrow(
              providerConfig.apiKey,
              `API key for provider "${model.provider}"`,
            )
          : undefined);
      const providerHeaders = resolveHeadersOrThrow(
        providerConfig?.headers,
        `provider "${model.provider}"`,
      );
      const modelHeaders = resolveHeadersOrThrow(
        this.modelRequestHeaders.get(this.getModelRequestKey(model.provider, model.id)),
        `model "${model.provider}/${model.id}"`,
      );
      let headers =
        model.headers || providerHeaders || modelHeaders
          ? { ...model.headers, ...providerHeaders, ...modelHeaders }
          : undefined;
      if (providerConfig?.authHeader) {
        if (!apiKey) {
          return { ok: false, error: `No API key found for "${model.provider}"` };
        }
        headers = { ...headers, Authorization: `Bearer ${apiKey}` };
      }
      return {
        ok: true,
        apiKey,
        headers: headers && Object.keys(headers).length > 0 ? headers : undefined,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Return auth status for a provider, including request auth configured in models.json.
   * This intentionally does not execute command-backed config values.
   */
  getProviderAuthStatus(provider: string): AuthStatus {
    const authStatus = this.authStorage.getAuthStatus(provider);
    if (authStatus.source) {
      return authStatus;
    }
    const providerApiKey = this.providerRequestConfigs.get(provider)?.apiKey;
    if (!providerApiKey) {
      return authStatus;
    }
    if (isCommandConfigValue(providerApiKey)) {
      return { configured: true, source: "models_json_command" };
    }
    const envVarNames = getConfigValueEnvVarNames(providerApiKey);
    if (envVarNames.length > 0) {
      return isConfigValueConfigured(providerApiKey)
        ? { configured: true, source: "environment", label: envVarNames.join(", ") }
        : { configured: false };
    }
    return { configured: true, source: "models_json_key" };
  }

  /**
   * Get display name for a provider.
   */
  getProviderDisplayName(provider: string): string {
    const registeredProvider = this.registeredProviders.get(provider);
    const oauthProvider = this.authStorage
      .getOAuthProviders()
      .find((candidate) => candidate.id === provider);
    return (
      registeredProvider?.name ??
      registeredProvider?.oauth?.name ??
      oauthProvider?.name ??
      BUILT_IN_PROVIDER_DISPLAY_NAMES[provider] ??
      provider
    );
  }

  /**
   * Get API key for a provider.
   */
  async getApiKeyForProvider(provider: string): Promise<string | undefined> {
    const apiKey = await this.authStorage.getApiKey(provider, { includeFallback: false });
    if (apiKey !== undefined) {
      return apiKey;
    }
    const providerApiKey = this.providerRequestConfigs.get(provider)?.apiKey;
    return providerApiKey ? resolveConfigValueUncached(providerApiKey) : undefined;
  }

  /**
   * Check if a model is using OAuth credentials (subscription).
   */
  isUsingOAuth(model: Model<Api>): boolean {
    const cred = this.authStorage.get(model.provider);
    return cred?.type === "oauth";
  }

  /**
   * Register a provider dynamically (from extensions).
   *
   * If provider has models: replaces all existing models for this provider.
   * If provider has only baseUrl/headers: overrides existing models' URLs.
   * If provider has oauth: registers OAuth provider for /login support.
   */
  registerProvider(providerName: string, config: ProviderConfigInput): void {
    this.validateProviderConfig(providerName, config);
    this.applyProviderConfig(providerName, config);
    this.upsertRegisteredProvider(providerName, config);
  }

  /**
   * Unregister a previously registered provider.
   *
   * Removes the provider from the registry and reloads models from disk so that
   * built-in models overridden by this provider are restored to their original state.
   * Also resets dynamic OAuth and API stream registrations before reapplying
   * remaining dynamic providers.
   * Has no effect if the provider was never registered.
   */
  unregisterProvider(providerName: string): void {
    if (!this.registeredProviders.has(providerName)) {
      return;
    }
    this.registeredProviders.delete(providerName);
    this.refresh();
  }

  /**
   * Upsert a provider config into registeredProviders.
   * If the provider is already registered, defined values in the incoming config
   * override existing ones; undefined values are preserved from the stored config.
   * If the provider is not registered, the incoming config is stored as-is.
   */
  private upsertRegisteredProvider(providerName: string, config: ProviderConfigInput): void {
    const existing = this.registeredProviders.get(providerName);
    if (!existing) {
      this.registeredProviders.set(providerName, config);
      return;
    }
    // A keyed merge over fields of different types; pi's registry is untyped here
    const stored = existing as unknown as Record<string, unknown>;
    const incoming = config as unknown as Record<string, unknown>;
    for (const key of Object.keys(incoming)) {
      if (incoming[key] !== undefined) {
        stored[key] = incoming[key];
      }
    }
  }

  private validateProviderConfig(providerName: string, config: ProviderConfigInput): void {
    if (config.streamSimple && !config.api) {
      throw new Error(`Provider ${providerName}: "api" is required when registering streamSimple.`);
    }
    if (!config.models || config.models.length === 0) {
      return;
    }
    if (!config.baseUrl) {
      throw new Error(`Provider ${providerName}: "baseUrl" is required when defining models.`);
    }
    if (!config.apiKey && !config.oauth) {
      throw new Error(
        `Provider ${providerName}: "apiKey" or "oauth" is required when defining models.`,
      );
    }
    for (const modelDef of config.models) {
      const api = modelDef.api || config.api;
      if (!api) {
        throw new Error(`Provider ${providerName}, model ${modelDef.id}: no "api" specified.`);
      }
    }
  }

  private applyProviderConfig(providerName: string, config: ProviderConfigInput): void {
    // Register OAuth provider if provided
    if (config.oauth) {
      // Ensure the OAuth provider ID matches the provider name
      const oauthProvider: OAuthProviderInterface = { ...config.oauth, id: providerName };
      registerOAuthProvider(oauthProvider);
    }
    if (config.streamSimple) {
      const streamSimple = config.streamSimple;
      // pi-ai hands a registered provider a transcript; `streamSimple` keeps
      // receiving the Context its type promises.
      const stream: ApiStreamSimpleFunction = (model, context, options) =>
        streamSimple(model, toProviderContext(context), options);
      registerApiProvider(
        {
          api: config.api as Api,
          stream,
          streamSimple: stream,
        },
        `provider:${providerName}`,
      );
    }
    this.storeProviderRequestConfig(providerName, config);
    if (config.models && config.models.length > 0) {
      // Full replacement: remove existing models for this provider
      this.models = this.models.filter((model) => model.provider !== providerName);
      // `validateProviderConfig` required the endpoint of a provider with models
      const baseUrl = requiredByValidation(
        config.baseUrl,
        `Provider ${providerName}: "baseUrl" is required when defining models.`,
      );
      // Parse and add new models
      for (const modelDef of config.models) {
        const api = requiredByValidation(
          modelDef.api || config.api,
          `Provider ${providerName}, model ${modelDef.id}: no "api" specified.`,
        );
        this.storeModelHeaders(providerName, modelDef.id, modelDef.headers);
        this.models.push(
          toModel({
            id: modelDef.id,
            name: modelDef.name,
            api,
            provider: providerName,
            baseUrl: modelDef.baseUrl ?? baseUrl,
            reasoning: modelDef.reasoning,
            thinkingLevelMap: modelDef.thinkingLevelMap,
            input: modelDef.input,
            cost: modelDef.cost,
            contextWindow: modelDef.contextWindow,
            maxTokens: modelDef.maxTokens,
            compat: modelDef.compat,
          }),
        );
      }
      // Apply OAuth modifyModels if credentials exist (e.g., to update baseUrl)
      if (config.oauth?.modifyModels) {
        const cred = this.authStorage.get(providerName);
        if (cred?.type === "oauth") {
          this.models = config.oauth.modifyModels(this.models, cred);
        }
      }
    } else if (config.baseUrl || config.headers) {
      // Override-only: update baseUrl for existing models. Request headers are resolved per request.
      this.models = this.models.map((model) => {
        if (model.provider !== providerName) {
          return model;
        }
        return {
          ...model,
          baseUrl: config.baseUrl ?? model.baseUrl,
        };
      });
    }
  }
}
