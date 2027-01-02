import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { useI18n } from "../../../i18n/index.ts";
import { fetchAcpBackends } from "../../../rpc/acp.ts";
import {
  fetchAgentConfigContext,
  fetchConfiguredProviders,
  fetchModelsCatalog,
  patchAgentEntry,
  type AgentConfigContext,
  type ModelCatalogEntry,
} from "../../../rpc/system-data.ts";
import { agentLabel } from "../../bot/composer/picker-options.ts";
import {
  contextSuffix,
  modelRefOf,
  modelsOfProvider,
  providerIdsOf,
} from "../../model-config/model-fields.ts";

// The bot model tab (T5.2, the old Overview panel's model selector): provider select + model
// select (models.list, configured providers first, context window / reasoning suffixes — the
// shared option syntax from features/model-config/model-fields), fallback chips, and a save
// that writes agents.list entry.model {primary, fallbacks} through the read-modify-write
// config patch (the old UI saved the whole config form; the array shape forbids a small
// merge patch — evidence R24 #5–#7).
//
// 「默认运行在」 (2027-01-02, .goal/SPEC-model-picker-vendor.md §3.4) stands over the model:
// KaijiBot's own models, or a vendor's own agent — the config's `agents.list[].runtime` union,
// which the config form draws as a string box and so could not be set from here. The model stays
// the bot's (a group and a scheduled job run on it); a conversation of the chat page can still
// switch models any time from its picker. Drawn only when there is a vendor to name, or the
// bot already runs on one.

type Draft = { primary: string | null; fallbacks: string[] };

/** "" is KaijiBot's own models; otherwise the backend the bot is set on. */
const KAIJIBOT_RUNTIME = "";

function runtimeBackendOf(runtime: unknown, backends: readonly string[]): string {
  if (!runtime || typeof runtime !== "object" || (runtime as { type?: unknown }).type !== "acp") {
    return KAIJIBOT_RUNTIME;
  }
  const acp = (runtime as { acp?: { backend?: unknown } }).acp;
  // An ACP bot that names no backend runs on the configured one: the first registered stands in
  // for it, and a save names it outright.
  return typeof acp?.backend === "string" && acp.backend ? acp.backend : (backends[0] ?? "");
}

function draftOf(model: unknown): Draft {
  if (typeof model === "string") {
    return { primary: model || null, fallbacks: [] };
  }
  if (model && typeof model === "object") {
    const record = model as { primary?: unknown; fallbacks?: unknown };
    return {
      primary: typeof record.primary === "string" && record.primary ? record.primary : null,
      fallbacks: Array.isArray(record.fallbacks)
        ? record.fallbacks.filter((entry): entry is string => typeof entry === "string")
        : [],
    };
  }
  return { primary: null, fallbacks: [] };
}

export function BotsModelTab({ agentId, onSaved }: { agentId: string; onSaved?: () => void }) {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [models, setModels] = useState<ModelCatalogEntry[]>([]);
  const [providers, setProviders] = useState<string[]>([]);
  const [context, setContext] = useState<AgentConfigContext | null>(null);
  const [draft, setDraft] = useState<Draft>({ primary: null, fallbacks: [] });
  const [provider, setProvider] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  /** The registered vendor backends; none until the gateway names them, or none are there. */
  const [backends, setBackends] = useState<string[]>([]);
  const [runtime, setRuntime] = useState(KAIJIBOT_RUNTIME as string);

  useEffect(() => {
    if (!connected) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    // Asked on its own: a gateway without the method must not hold the tab's load.
    fetchAcpBackends(request)
      .then((named) => {
        if (!cancelled) {
          setBackends((named ?? []).map((backend) => backend.id));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBackends([]);
        }
      });
    Promise.all([
      fetchModelsCatalog(request, false),
      fetchConfiguredProviders(request),
      fetchAgentConfigContext(request, agentId),
    ])
      .then(([catalog, configured, agentContext]) => {
        if (cancelled) {
          return;
        }
        const configuredSet = new Set(configured);
        setModels(catalog.filter((model) => !model.provider || configuredSet.has(model.provider)));
        setProviders(configured);
        setContext(agentContext);
        const next = draftOf(agentContext.entry?.model);
        setDraft(next);
        setRuntime(runtimeBackendOf(agentContext.entry?.runtime, backends));
        setDirty(false);
        const slash = next.primary?.indexOf("/") ?? -1;
        setProvider(slash > 0 ? next.primary!.slice(0, slash) : (configured[0] ?? ""));
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(String(cause).slice(0, 200));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [connected, request, agentId]);

  const providerNames = providerIdsOf(models);
  const providerModels = modelsOfProvider(models, provider);
  const defaultsPrimary = draftOf(context?.defaults?.model).primary;
  // The stored backend is an option whether or not the gateway names it: a stale setting reads
  // as what it is. With nothing to name and nothing stored, there is no field.
  const runtimeOptions = [...new Set([...backends, ...(runtime ? [runtime] : [])])];

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next: Draft = {
        primary: draft.primary || null,
        fallbacks: draft.fallbacks.filter((entry) => entry && entry !== draft.primary),
      };
      const nextRuntime = runtime;
      await patchAgentEntry(request, agentId, (entry) => {
        if (nextRuntime) {
          entry.runtime = { type: "acp", acp: { backend: nextRuntime } };
        } else {
          // As the model's inherit: explicit null so the merge patch DELETES a saved runtime.
          entry.runtime = entry.runtime != null ? null : undefined;
        }
        if (next.fallbacks.length > 0) {
          entry.model = { primary: next.primary, fallbacks: next.fallbacks };
        } else if (next.primary) {
          // The bare string shorthand the config carries today — keep it as the write shape.
          entry.model = next.primary;
        } else {
          // Inherit: explicit null so the merge patch DELETES the saved model — an absent
          // key never removed it (JSON.stringify drops undefined; review finding).
          entry.model = entry.model != null ? null : undefined;
        }
      });
      setDraft(next);
      setDirty(false);
      // What was written stands as the context's: a later clear finds the key to delete.
      setContext((previous) =>
        previous
          ? {
              ...previous,
              entry: previous.entry
                ? {
                    ...previous.entry,
                    runtime: nextRuntime ? { type: "acp", acp: { backend: nextRuntime } } : null,
                  }
                : previous.entry,
            }
          : previous,
      );
      onSaved?.();
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bots-model" data-testid="bots-model">
      <p className="bots-model__primary mono">
        {draft.primary ?? t("bots.modelInherit", { model: defaultsPrimary ?? "—" })}
      </p>
      {error ? (
        <p className="composer__error" role="alert">
          {error}
        </p>
      ) : null}
      {loading ? <p className="system-empty">{t("action.loading")}</p> : null}
      <div className="bots-model__fields">
        {runtimeOptions.length > 0 ? (
          <label className="bots-form__field">
            <span>{t("bots.modelRuntime")}</span>
            <select
              value={runtime}
              data-testid="bots-runtime-select"
              onChange={(event) => {
                setRuntime(event.target.value);
                setDirty(true);
              }}
            >
              <option value={KAIJIBOT_RUNTIME}>{t("bots.modelRuntimeKaijibot")}</option>
              {runtimeOptions.map((backend) => (
                <option key={backend} value={backend}>
                  {agentLabel(backend)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="bots-form__field">
          <span>{t("bots.modelProvider")}</span>
          <select
            value={provider}
            data-testid="bots-model-provider"
            onChange={(event) => setProvider(event.target.value)}
          >
            {providerNames.map((name) => (
              <option key={name} value={name}>
                {name}
                {providers.includes(name) ? " ✓" : ""} ({modelsOfProvider(models, name).length})
              </option>
            ))}
          </select>
        </label>
        <label className="bots-form__field">
          <span>{t("bots.modelPrimary")}</span>
          <select
            value={draft.primary ?? ""}
            data-testid="bots-model-select"
            onChange={(event) => {
              setDraft({ ...draft, primary: event.target.value || null });
              setDirty(true);
            }}
          >
            <option value="">
              {defaultsPrimary
                ? t("bots.modelInherit", { model: defaultsPrimary })
                : t("bots.modelNone")}
            </option>
            {providerModels.map((model) => {
              const value = modelRefOf(model);
              return (
                <option key={value} value={value}>
                  {model.name || model.id}
                  {contextSuffix(model)}
                </option>
              );
            })}
          </select>
        </label>
      </div>

      <div className="bots-model__fallbacks">
        <span className="bots-kv__label">{t("bots.modelFallbacks")}</span>
        {draft.fallbacks.map((chip, index) => (
          <div key={`${chip}-${index}`} className="bots-fallback-row">
            <select
              value={chip}
              data-testid={`bots-fallback-${index}`}
              onChange={(event) => {
                const next = [...draft.fallbacks];
                next[index] = event.target.value;
                setDraft({ ...draft, fallbacks: next });
                setDirty(true);
              }}
            >
              {[chip, ...providerModels.map((model) => modelRefOf(model))]
                .filter((value, position) => position === 0 || value !== chip)
                .map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
            </select>
            <button
              type="button"
              className="btn btn--icon"
              aria-label={t("ops.remove")}
              data-testid={`bots-fallback-remove-${index}`}
              onClick={() => {
                setDraft({
                  ...draft,
                  fallbacks: draft.fallbacks.filter((_, position) => position !== index),
                });
                setDirty(true);
              }}
            >
              <X size={15} aria-hidden />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="btn"
          data-testid="bots-fallback-add"
          onClick={() => {
            const first = providerModels[0];
            const value = first ? modelRefOf(first) : "";
            if (value) {
              setDraft({ ...draft, fallbacks: [...draft.fallbacks, value] });
              setDirty(true);
            }
          }}
        >
          {t("bots.fallbackAdd")}
        </button>
      </div>

      <div className="bots-detail__actions">
        <button
          type="button"
          className="btn btn--primary"
          data-testid="bots-model-save"
          disabled={busy || !dirty || !context?.snapshot}
          onClick={() => void save()}
        >
          {t("action.save")}
        </button>
      </div>
    </div>
  );
}
