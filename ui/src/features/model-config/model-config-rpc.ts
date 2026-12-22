import type { GatewayRequest } from "../../rpc/agents.ts";
import { fetchConfigSnapshot, patchConfig } from "../../rpc/config.ts";
import { asRecord, type ModelCatalogEntry } from "../../rpc/system-data.ts";

// The model-configuration data layer (the shared syntax every model-config surface uses):
// providers from auth.listProviderAuthOptions (runtime plugins + manifest-only, with
// configured flags), API keys written through auth.storeApiKey (auth-profile store — never
// into the UI's config writes), and every config change (default model, custom providers)
// through the same read-modify-write config.patch the agent entries use: config.get answers
// the REDACTED snapshot, the gateway restores redacted sentinels from disk before validating
// (src/gateway/server-methods/config.ts), so cloning the snapshot back never clobbers a
// secret with its mask.

export type ProviderAuthOptionInfo = {
  id: string;
  label: string;
  hint?: string;
  kind: string;
  endpoint?: string;
};

export type ProviderAuthInfo = {
  providerId: string;
  providerLabel: string;
  configured: boolean;
  authOptions: ProviderAuthOptionInfo[];
};

export type CustomProviderEntry = {
  id: string;
  baseUrl: string;
  api?: string;
  apiKeySet: boolean;
  models: Array<{
    id: string;
    name?: string;
    reasoning?: boolean;
    contextWindow?: number;
  }>;
};

export type DefaultModelView = {
  primary: string | null;
  fallbacks: string[];
};

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

// ── Reads ───────────────────────────────────────────────────────────────────

export async function fetchProviderAuthOptions(
  request: GatewayRequest,
): Promise<ProviderAuthInfo[]> {
  const res = asRecord(await request("auth.listProviderAuthOptions", {}));
  const providers = Array.isArray(res?.providers) ? res.providers : [];
  return providers
    .map((raw) => asRecord(raw) ?? {})
    .map((record) => ({
      providerId: asString(record.providerId) ?? "",
      providerLabel: asString(record.providerLabel) ?? "",
      configured: record.configured === true,
      authOptions: (Array.isArray(record.authOptions) ? record.authOptions : [])
        .map((option) => asRecord(option) ?? {})
        .map((option) => ({
          id: asString(option.id) ?? "",
          label: asString(option.label) ?? "",
          hint: asString(option.hint),
          kind: asString(option.kind) ?? "api_key",
          endpoint: asString(option.endpoint),
        }))
        .filter((option) => option.id !== ""),
    }))
    .filter((provider) => provider.providerId !== "");
}

export function fetchModels(request: GatewayRequest): Promise<ModelCatalogEntry[]> {
  // The manager needs every provider's models (a provider without a key still shows what it
  // offers) — the full catalog, grouped client-side.
  return (async () => {
    const res = asRecord(await request("models.list", { fullCatalog: true }));
    return Array.isArray(res?.models) ? (res.models as ModelCatalogEntry[]) : [];
  })();
}

export async function fetchDefaultModel(request: GatewayRequest): Promise<DefaultModelView> {
  const snapshot = await fetchConfigSnapshot(request);
  return defaultModelOf(snapshot.resolved);
}

export function defaultModelOf(resolved: Record<string, unknown> | undefined): DefaultModelView {
  const agents = resolved && typeof resolved === "object" ? asRecord(resolved.agents) : {};
  const defaults = asRecord(agents?.defaults);
  const model = defaults?.model;
  if (typeof model === "string") {
    return { primary: model || null, fallbacks: [] };
  }
  const record = asRecord(model);
  const fallbacks = Array.isArray(record?.fallbacks)
    ? record.fallbacks.filter((entry): entry is string => typeof entry === "string")
    : [];
  return {
    primary: asString(record?.primary) ?? null,
    fallbacks,
  };
}

export function customProvidersOf(
  resolved: Record<string, unknown> | undefined,
  builtinIds: ReadonlySet<string>,
): CustomProviderEntry[] {
  const models = resolved ? asRecord(resolved.models) : {};
  const providers = asRecord(models?.providers);
  const entries: CustomProviderEntry[] = [];
  for (const [id, raw] of Object.entries(providers ?? {})) {
    if (builtinIds.has(id)) {
      continue;
    }
    const entry = asRecord(raw);
    if (!entry) {
      continue;
    }
    const apiKey = entry.apiKey;
    const modelsList = Array.isArray(entry.models) ? entry.models : [];
    entries.push({
      id,
      baseUrl: asString(entry.baseUrl) ?? "",
      api: asString(entry.api),
      apiKeySet: typeof apiKey === "string" && apiKey.trim().length > 0,
      models: modelsList
        .map((item) => asRecord(item) ?? {})
        .map((item) => ({
          id: asString(item.id) ?? "",
          name: asString(item.name),
          reasoning: item.reasoning === true,
          contextWindow:
            typeof item.contextWindow === "number" && item.contextWindow > 0
              ? item.contextWindow
              : undefined,
        }))
        .filter((item) => item.id !== ""),
    });
  }
  return entries.toSorted((a, b) => a.id.localeCompare(b.id));
}

// ── Writes (one shared read-modify-write under the baseHash guard) ──────────

type MutableConfig = Record<string, unknown> & {
  agents?: Record<string, unknown>;
  models?: Record<string, unknown> & { providers?: Record<string, unknown> };
};

async function patchConfigMutate(
  request: GatewayRequest,
  mutate: (raw: MutableConfig) => void,
): Promise<void> {
  const snapshot = await fetchConfigSnapshot(request);
  if (!snapshot.resolved || !snapshot.hash) {
    throw new Error("config unavailable");
  }
  const raw = structuredClone(snapshot.resolved) as MutableConfig;
  mutate(raw);
  await patchConfig(request, { raw, baseHash: snapshot.hash });
}

/** The default model: the bare string shorthand when there are no fallbacks (the shape the
 *  config carries today), the object when fallbacks must survive the change. `undefined`
 *  means "leave the saved value alone" (nothing is set and the ask was to clear); `null`
 *  deletes the whole key; an object with `primary: null` deletes the primary and keeps the
 *  fallbacks. */
export function nextDefaultModelValue(
  current: DefaultModelView,
  primary: string | null,
): string | { primary?: string | null; fallbacks?: string[] } | null | undefined {
  const fallbacks = current.fallbacks.filter((entry) => entry && entry !== primary);
  if (!primary) {
    // Inherit: an explicit null deletes the saved model (an absent key never does). With
    // fallbacks saved beside the primary, only the primary goes — the list is the user's own
    // datum, and picking 「Not set」 never touched it; it used to go with the whole key
    // (review 2026-12-23).
    if (current.primary == null) {
      return undefined;
    }
    return fallbacks.length > 0 ? { primary: null, fallbacks } : null;
  }
  return fallbacks.length > 0 ? { primary, fallbacks } : primary;
}

export function saveDefaultModel(request: GatewayRequest, primary: string | null): Promise<void> {
  return patchConfigMutate(request, (raw) => {
    const agents = asRecord(raw.agents) ?? {};
    const defaults = asRecord(agents.defaults);
    const current = defaultModelOf(raw);
    const next = nextDefaultModelValue(current, primary);
    raw.agents = {
      ...agents,
      defaults: { ...defaults, ...(next === undefined ? {} : { model: next }) },
    };
  });
}

/** Full-entry write for a custom provider. config.patch is a MERGE patch (RFC 7386 semantics,
 *  `applyMergePatch`): a field omitted from the patch keeps its current value, so clearing a
 *  field must go out as an explicit `null` — the gateway deletes it before validating. That
 *  is why the key contract here is tri-state: pass a string to set apiKey, null to CLEAR it,
 *  undefined to keep what the snapshot has (a redacted sentinel the gateway restores from
 *  disk). The form-owned fields (baseUrl, api, models) are always written outright; fields
 *  the form does not own are left untouched by omitting them. */
export function saveCustomProvider(
  request: GatewayRequest,
  id: string,
  entry: {
    baseUrl: string;
    api?: string;
    models: Array<{
      id: string;
      name: string;
      reasoning: boolean;
      contextWindow: number;
    }>;
    apiKey?: string | null;
  },
): Promise<void> {
  return patchConfigMutate(request, (raw) => {
    const models = asRecord(raw.models) ?? {};
    const providers = asRecord(models.providers) ?? {};
    const previous = asRecord(providers[id]) ?? {};
    // A model that is already saved keeps every field the form does not own (contextTokens,
    // per-model headers, compat, a hand-set maxTokens or cost): rebuilt from the four fields the
    // form shows, a save reset each of them to a default (review 2026-12-23).
    const savedModels = new Map<string, Record<string, unknown>>();
    for (const item of Array.isArray(previous.models) ? previous.models : []) {
      const record = asRecord(item);
      if (record && typeof record.id === "string") {
        savedModels.set(record.id, record);
      }
    }
    // Fields the form does not own (auth, headers, request, …) are left out of the patch —
    // a merge patch keeps omitted fields, so a hand-set auth header survives a form edit.
    const apiKey =
      entry.apiKey === undefined ? previous.apiKey : entry.apiKey === null ? null : entry.apiKey;
    providers[id] = {
      baseUrl: entry.baseUrl,
      ...(entry.api ? { api: entry.api } : {}),
      // apiKey: undefined keeps the saved value; null deletes it (merge-patch contract).
      ...(apiKey === undefined
        ? {}
        : apiKey === null || apiKey === ""
          ? { apiKey: null }
          : { apiKey }),
      models: entry.models.map((model) => {
        const saved = savedModels.get(model.id);
        const kept = saved
          ? Object.fromEntries(Object.entries(saved).filter(([key]) => !FORM_MODEL_FIELDS.has(key)))
          : {};
        return {
          // What a model with nothing else saved gets (as every form-made model always did).
          ...NEW_MODEL_FIELDS,
          ...kept,
          id: model.id,
          name: model.name || model.id,
          reasoning: model.reasoning,
          contextWindow: model.contextWindow > 0 ? model.contextWindow : 128000,
        };
      }),
    };
    raw.models = { ...models, providers };
  });
}

/** The fields of a model the form shows and writes; every other saved field is kept as is. */
const FORM_MODEL_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "name",
  "reasoning",
  "contextWindow",
]);

const NEW_MODEL_FIELDS = {
  input: ["text"],
  maxTokens: 8192,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

/** Deletes a custom provider. A merge patch only deletes through an explicit null — an
 *  emptied providers map would merge into a no-op — so this is a minimal patch carrying
 *  exactly `{models: {providers: {[id]: null}}}`. */
export function deleteCustomProvider(request: GatewayRequest, id: string): Promise<void> {
  return patchConfigMutate(request, (raw) => {
    const models = asRecord(raw.models) ?? {};
    const providers = asRecord(models.providers) ?? {};
    providers[id] = null;
    raw.models = { ...models, providers };
  });
}

// ── Credentials ─────────────────────────────────────────────────────────────

/** auth.storeApiKey — the key goes into the auth-profile store (all agents when no
 *  agentId), the gateway seeds the provider's manifest models into the config and
 *  invalidates the model catalog. The value is never read back. */
export function storeProviderKey(
  request: GatewayRequest,
  params: { provider: string; apiKey: string; endpoint?: string },
): Promise<void> {
  return (async () => {
    await request("auth.storeApiKey", {
      provider: params.provider,
      apiKey: params.apiKey,
      ...(params.endpoint ? { endpoint: params.endpoint } : {}),
    });
  })();
}

// ── Ids ─────────────────────────────────────────────────────────────────────

/** A provider id from the user's name: lowercase, letter start, `[a-z0-9_-]`, ≤63 chars —
 *  the same shape auth.storeApiKey enforces. Collisions get a -2/-3 suffix. */
export function slugifyProviderId(name: string, takenIds: ReadonlySet<string>): string {
  const slug =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .replace(/^[^a-z]+/, "") || "custom";
  const base = slug.slice(0, 56);
  if (!takenIds.has(base)) {
    return base;
  }
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${base}-${n}`;
    if (!takenIds.has(candidate)) {
      return candidate;
    }
  }
  return `${base}-${Date.now().toString(36)}`;
}
