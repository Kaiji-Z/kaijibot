import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { useI18n } from "../../../i18n/index.ts";
import {
  fetchConfiguredProviders,
  fetchModelsCatalog,
  type ModelCatalogEntry,
} from "../../../rpc/system-data.ts";

// 系统 › 模型 (T5.2): the model catalog the old UI only surfaced inside the agents overview
// selector — now its own section. Grouped by provider with the name, id, context window and a
// reasoning mark; configured providers carry a ✓. The toggle switches between the configured
// catalog and the full catalog (models.list {fullCatalog}).

export function ModelsSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [models, setModels] = useState<ModelCatalogEntry[]>([]);
  const [configured, setConfigured] = useState<string[]>([]);
  const [full, setFull] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!connected) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([fetchModelsCatalog(request, full), fetchConfiguredProviders(request)])
      .then(([catalog, providers]) => {
        if (cancelled) {
          return;
        }
        setConfigured(providers);
        if (full) {
          setModels(catalog);
        } else {
          const configuredSet = new Set(providers);
          setModels(
            catalog.filter((model) => !model.provider || configuredSet.has(model.provider)),
          );
        }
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
  }, [connected, request, full]);

  const byProvider = new Map<string, ModelCatalogEntry[]>();
  for (const model of models) {
    const key = model.provider ?? "";
    const bucket = byProvider.get(key) ?? [];
    bucket.push(model);
    byProvider.set(key, bucket);
  }
  const providers = [...byProvider.keys()].toSorted((a, b) => a.localeCompare(b));

  return (
    <div className="models-section" data-testid="system-models">
      <div className="models-section__toolbar">
        <label className="models-section__toggle">
          <input
            type="checkbox"
            checked={full}
            data-testid="models-full-catalog"
            onChange={(event) => setFull(event.target.checked)}
          />
          <span>{t("models.fullCatalog")}</span>
        </label>
        <span className="models-section__count">
          {t("models.count", { n: String(models.length) })}
        </span>
      </div>
      {error ? (
        <p className="composer__error" role="alert">
          {error}
        </p>
      ) : null}
      {loading ? <p className="system-empty">{t("action.loading")}</p> : null}
      {!loading && models.length === 0 ? <p className="system-empty">{t("models.empty")}</p> : null}
      {providers.map((provider) => (
        <div
          key={provider || "?"}
          className="models-section__provider"
          data-testid={`models-provider-${provider}`}
        >
          <span className="models-section__provider-name">
            {provider || "—"}
            {configured.includes(provider) ? ` ${t("models.configuredMark")}` : ""}
          </span>
          <div className="models-section__list">
            {(byProvider.get(provider) ?? []).map((model) => (
              <div
                key={`${provider}/${model.id}`}
                className="models-section__row"
                data-testid="models-row"
              >
                <span className="models-section__name">{model.name || model.id}</span>
                <span className="models-section__id mono">{model.id}</span>
                <span className="models-section__meta">
                  {typeof model.contextWindow === "number" && model.contextWindow > 0
                    ? `${Math.round(model.contextWindow / 1000)}k`
                    : ""}
                  {model.reasoning ? ` · ${t("models.reasoning")}` : ""}
                </span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
