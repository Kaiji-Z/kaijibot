import { Search, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { useI18n } from "../../i18n/index.ts";
import {
  fetchConfiguredProviders,
  fetchModelsCatalog,
  type ModelCatalogEntry,
} from "../../rpc/system-data.ts";
import { isFavorite, type FavoriteDraft } from "./favorites.ts";
import { modelRefOf } from "./model-fields.ts";

// The catalog card (T5.2, the old ModelsSection body): every model the gateway knows, grouped
// by provider, configured ones marked ✓ — and, since the favorites (operator 2026-12-25), a star
// on every row: the catalog is where a model is starred for the chat's model picker. It sits
// under the provider manager — configuration happens above, this is the inventory — and asks
// for the whole catalog whatever it shows: `models.list` without the full catalog is the
// allowlist, so once a favorite is saved it would answer with the favorites alone, and nothing
// could be starred again. The keyed-providers view is cut here instead.

export function CatalogCard({
  saved,
  draft,
  busy,
  onToggleFavorite,
}: {
  /** The favorites as they are saved: the keys of `agents.defaults.models`. */
  saved: readonly string[];
  draft: FavoriteDraft;
  busy: boolean;
  onToggleFavorite: (ref: string) => void;
}) {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [models, setModels] = useState<ModelCatalogEntry[]>([]);
  const [configured, setConfigured] = useState<string[]>([]);
  const [full, setFull] = useState(false);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!connected) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([fetchModelsCatalog(request, true), fetchConfiguredProviders(request)])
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

  // The search is by provider, name or id, over what the view holds.
  const q = search.trim().toLowerCase();
  const listed = q
    ? models.filter((model) =>
        [model.provider ?? "", model.name ?? "", model.id].some((field) =>
          field.toLowerCase().includes(q),
        ),
      )
    : models;

  const byProvider = new Map<string, ModelCatalogEntry[]>();
  for (const model of listed) {
    const key = model.provider ?? "";
    byProvider.set(key, [...(byProvider.get(key) ?? []), model]);
  }
  const providers = [...byProvider.keys()].toSorted((a, b) => a.localeCompare(b));

  return (
    <div className="ops-card" data-testid="models-catalog-card">
      <div className="models-section__toolbar">
        <p className="ops-card__title">{t("models.catalogTitle")}</p>
        <span className="models-section__count">
          {t("models.count", { n: String(models.length) })}
        </span>
      </div>
      <div className="models-section__tools">
        <div className="models-mgr__search">
          <Search size={14} aria-hidden />
          <input
            type="text"
            value={search}
            placeholder={t("models.catalogSearchPlaceholder")}
            data-testid="models-catalog-search"
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <label className="models-section__toggle">
          <input
            type="checkbox"
            checked={full}
            data-testid="models-full-catalog"
            onChange={(event) => setFull(event.target.checked)}
          />
          <span>{t("models.fullCatalog")}</span>
        </label>
      </div>
      {error ? (
        <p className="composer__error" role="alert">
          {error}
        </p>
      ) : null}
      {loading ? <p className="system-empty">{t("action.loading")}</p> : null}
      {!loading && listed.length === 0 ? <p className="system-empty">{t("models.empty")}</p> : null}
      {providers.map((provider) => (
        <div
          key={provider || "?"}
          className="models-section__provider"
          data-testid={`models-catalog-provider-${provider}`}
        >
          <span className="models-section__provider-name">
            {provider || "—"}
            {configured.includes(provider) ? ` ${t("models.configuredMark")}` : ""}
          </span>
          <div className="models-section__list">
            {(byProvider.get(provider) ?? []).map((model) => {
              const ref = modelRefOf(model);
              const name = model.name || model.id;
              const starred = isFavorite(saved, draft, ref);
              const star = starred
                ? t("models.favoriteRemove", { model: name })
                : t("models.favoriteAdd", { model: name });
              return (
                <div
                  key={`${provider}/${model.id}`}
                  className="models-section__row"
                  data-testid="models-catalog-row"
                >
                  <span className="models-section__name" title={name}>
                    {name}
                  </span>
                  <span className="models-section__id mono" title={model.id}>
                    {model.id}
                  </span>
                  <span className="models-section__meta">
                    {typeof model.contextWindow === "number" && model.contextWindow > 0
                      ? `${Math.round(model.contextWindow / 1000)}k`
                      : ""}
                    {model.reasoning ? ` · ${t("models.reasoning")}` : ""}
                  </span>
                  <button
                    type="button"
                    className={`models-section__star${starred ? " is-on" : ""}`}
                    aria-pressed={starred}
                    aria-label={star}
                    title={star}
                    data-testid={`models-favorite-${ref}`}
                    disabled={busy}
                    onClick={() => onToggleFavorite(ref)}
                  >
                    <Star size={16} aria-hidden fill={starred ? "currentColor" : "none"} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
