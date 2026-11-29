import fs from "node:fs";
import path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  AuthStorage as EngineAuthStorage,
  InMemoryAuthStorageBackend,
} from "../agent-engine/auth-storage.js";
import type { AuthStorageLike } from "../agent-engine/auth-storage.js";
import { ModelRegistry as EngineModelRegistry } from "../agent-engine/model-registry.js";
import type { ModelRegistryLike } from "../agent-engine/model-registry.js";
import { normalizeModelCompat } from "../plugins/provider-model-compat.js";
import {
  applyProviderResolvedModelCompatWithPlugins,
  applyProviderResolvedTransportWithPlugin,
  normalizeProviderResolvedModelWithPlugin,
  resolveProviderSyntheticAuthWithPlugin,
} from "../plugins/provider-runtime.js";
import { resolveRuntimeSyntheticAuthProviderRefs } from "../plugins/synthetic-auth.runtime.js";
import type { ProviderRuntimeModel } from "../plugins/types.js";
import { isRecord } from "../utils.js";
import { ensureAuthProfileStore } from "./auth-profiles.js";
import { resolveProviderEnvApiKeyCandidates } from "./model-auth-env-vars.js";
import { resolveEnvApiKey } from "./model-auth-env.js";
import { resolvePiCredentialMapFromStore, type PiCredentialMap } from "./pi-auth-credentials.js";

// The engine's classes (`src/agent-engine/`) are what discovery builds. pi's
// own classes still serve pi's loop: the runner passes them in
// (`src/agents/pi-embedded-runner/pi-model-access-bridge.ts`).
export { EngineAuthStorage as AuthStorage, EngineModelRegistry as ModelRegistry };
export type { AuthStorageLike, ModelRegistryLike };

/**
 * The static factories an auth storage class offers. Both the engine's class
 * and pi's fit; a class with none of them is constructed with the file path.
 */
export type AuthStorageClassLike = {
  inMemory?(data?: PiCredentialMap): AuthStorageLike;
  fromStorage?(storage: unknown): AuthStorageLike;
  create?(path: string): AuthStorageLike;
};

/** A model registry class: `create` when it has one, else its constructor. */
export type ModelRegistryClassLike = {
  create?(authStorage: AuthStorageLike, modelsJsonPath: string): ModelRegistryLike;
  new (authStorage: AuthStorageLike, modelsJsonPath: string): ModelRegistryLike;
};

export function normalizeDiscoveredPiModel<T>(value: T, agentDir: string): T {
  if (!isRecord(value)) {
    return value;
  }
  if (
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    typeof value.provider !== "string" ||
    typeof value.api !== "string"
  ) {
    return value;
  }
  const model = value as unknown as ProviderRuntimeModel;
  const pluginNormalized =
    normalizeProviderResolvedModelWithPlugin({
      provider: model.provider,
      context: {
        provider: model.provider,
        modelId: model.id,
        model,
        agentDir,
      },
    }) ?? model;
  const compatNormalized =
    applyProviderResolvedModelCompatWithPlugins({
      provider: model.provider,
      context: {
        provider: model.provider,
        modelId: model.id,
        model: pluginNormalized,
        agentDir,
      },
    }) ?? pluginNormalized;
  const transportNormalized =
    applyProviderResolvedTransportWithPlugin({
      provider: model.provider,
      context: {
        provider: model.provider,
        modelId: model.id,
        model: compatNormalized,
        agentDir,
      },
    }) ?? compatNormalized;
  return normalizeModelCompat(transportNormalized as Model<Api>) as T;
}

function instantiateModelRegistry(
  registryClass: ModelRegistryClassLike,
  authStorage: AuthStorageLike,
  modelsJsonPath: string,
): ModelRegistryLike {
  if (typeof registryClass.create === "function") {
    return registryClass.create(authStorage, modelsJsonPath);
  }
  return new registryClass(authStorage, modelsJsonPath);
}

/** The registry with KaijiBot's provider plugins applied to every model it hands out. */
function createKaijiBotModelRegistry(
  registryClass: ModelRegistryClassLike,
  authStorage: AuthStorageLike,
  modelsJsonPath: string,
  agentDir: string,
): ModelRegistryLike {
  const registry = instantiateModelRegistry(registryClass, authStorage, modelsJsonPath);
  const getAll = registry.getAll.bind(registry);
  const getAvailable = registry.getAvailable.bind(registry);
  const find = registry.find.bind(registry);

  registry.getAll = () =>
    getAll().map((entry: Model<Api>) => normalizeDiscoveredPiModel(entry, agentDir));
  registry.getAvailable = () =>
    getAvailable().map((entry: Model<Api>) => normalizeDiscoveredPiModel(entry, agentDir));
  registry.find = (provider: string, modelId: string) =>
    normalizeDiscoveredPiModel(find(provider, modelId), agentDir);

  return registry;
}

export function scrubLegacyStaticAuthJsonEntriesForDiscovery(pathname: string): void {
  if (process.env.KAIJIBOT_AUTH_STORE_READONLY === "1") {
    return;
  }
  if (!fs.existsSync(pathname)) {
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(pathname, "utf8")) as unknown;
  } catch {
    return;
  }
  if (!isRecord(parsed)) {
    return;
  }

  let changed = false;
  for (const [provider, value] of Object.entries(parsed)) {
    if (!isRecord(value)) {
      continue;
    }
    if (value.type !== "api_key") {
      continue;
    }
    delete parsed[provider];
    changed = true;
  }

  if (!changed) {
    return;
  }

  if (Object.keys(parsed).length === 0) {
    fs.rmSync(pathname, { force: true });
    return;
  }

  fs.writeFileSync(pathname, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
  fs.chmodSync(pathname, 0o600);
}

function createAuthStorage(
  AuthStorageClass: AuthStorageClassLike | (new (path: string) => AuthStorageLike),
  path: string,
  creds: PiCredentialMap,
): AuthStorageLike {
  const factory = AuthStorageClass as AuthStorageClassLike & {
    new (path: string): AuthStorageLike;
  };
  if (typeof factory.inMemory === "function") {
    return factory.inMemory(creds);
  }
  if (typeof factory.fromStorage === "function") {
    const backend = new InMemoryAuthStorageBackend();
    backend.withLock(() => ({
      result: undefined,
      next: JSON.stringify(creds, null, 2),
    }));
    return factory.fromStorage(backend);
  }
  // A class without the statics is constructed with the file path; the real
  // classes are never, they have `inMemory` or `create`.
  const withRuntimeOverride = (
    typeof factory.create === "function" ? factory.create(path) : new factory(path)
  ) as AuthStorageLike & { setRuntimeApiKey?: (provider: string, apiKey: string) => void }; // pragma: allowlist secret
  if (typeof withRuntimeOverride.setRuntimeApiKey === "function") {
    // pragma: allowlist secret
    for (const [provider, credential] of Object.entries(creds)) {
      if (credential.type === "api_key") {
        withRuntimeOverride.setRuntimeApiKey(provider, credential.key);
        continue;
      }
      withRuntimeOverride.setRuntimeApiKey(provider, credential.access);
    }
  }
  return withRuntimeOverride;
}

export function addEnvBackedPiCredentials(
  credentials: PiCredentialMap,
  env: NodeJS.ProcessEnv = process.env,
): PiCredentialMap {
  const next = { ...credentials };
  // A provider is hidden from discovery when auth storage lacks a matching
  // credential entry. Mirror env-backed provider auth here so live/model
  // discovery sees the same providers runtime auth can use.
  for (const provider of Object.keys(resolveProviderEnvApiKeyCandidates())) {
    if (next[provider]) {
      continue;
    }
    const resolved = resolveEnvApiKey(provider, env);
    if (!resolved?.apiKey) {
      continue;
    }
    next[provider] = {
      type: "api_key",
      key: resolved.apiKey,
    };
  }
  return next;
}

export function resolvePiCredentialsForDiscovery(agentDir: string): PiCredentialMap {
  const store = ensureAuthProfileStore(agentDir, { allowKeychainPrompt: false });
  const credentials = addEnvBackedPiCredentials(resolvePiCredentialMapFromStore(store));
  for (const provider of resolveRuntimeSyntheticAuthProviderRefs()) {
    if (credentials[provider]) {
      continue;
    }
    const resolved = resolveProviderSyntheticAuthWithPlugin({
      provider,
      context: {
        config: undefined,
        provider,
        providerConfig: undefined,
      },
    });
    const apiKey = resolved?.apiKey?.trim();
    if (!apiKey) {
      continue;
    }
    credentials[provider] = {
      type: "api_key",
      key: apiKey,
    };
  }
  return credentials;
}

/**
 * The auth storage discovery reads credentials through: the credential map as
 * an in-memory storage, built from the engine's class unless a loop hands in
 * its own.
 */
export function discoverAuthStorage(
  agentDir: string,
  authStorageClass:
    | AuthStorageClassLike
    | (new (path: string) => AuthStorageLike) = EngineAuthStorage,
): AuthStorageLike {
  const credentials = resolvePiCredentialsForDiscovery(agentDir);
  const authPath = path.join(agentDir, "auth.json");
  scrubLegacyStaticAuthJsonEntriesForDiscovery(authPath);
  return createAuthStorage(authStorageClass, authPath, credentials);
}

/** The models of `<agentDir>/models.json` and pi-ai, with KaijiBot's provider plugins applied. */
export function discoverModels(
  authStorage: AuthStorageLike,
  agentDir: string,
  registryClass: ModelRegistryClassLike = EngineModelRegistry,
): ModelRegistryLike {
  return createKaijiBotModelRegistry(
    registryClass,
    authStorage,
    path.join(agentDir, "models.json"),
    agentDir,
  );
}
