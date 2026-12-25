import { X } from "lucide-react";
import { useI18n } from "../../i18n/index.ts";
import type { ModelCatalogEntry } from "../../rpc/system-data.ts";
import { effectiveFavorites, type FavoriteDraft } from "./favorites.ts";
import { modelRefOf, providerOfRef } from "./model-fields.ts";

// The favorites card of 系统 › 模型 (operator 2026-12-25): what the chat's model picker lists,
// as it stands with the page's unsaved edits. Starring happens in the catalog below — this is
// where the list is read as a whole, and where an entry leaves.

export function FavoritesCard({
  saved,
  draft,
  catalog,
  busy,
  onToggle,
}: {
  /** The favorites as they are saved: the keys of `agents.defaults.models`. */
  saved: readonly string[];
  draft: FavoriteDraft;
  /** The whole catalog, for the names. An entry it does not know is shown as it is written. */
  catalog: readonly ModelCatalogEntry[];
  busy: boolean;
  /** Flips one entry: a saved one leaves, one only starred in this page is unstarred. */
  onToggle: (ref: string) => void;
}) {
  const { t } = useI18n();
  const favorites = effectiveFavorites(saved, draft);
  const byProvider = new Map<string, string[]>();
  for (const ref of favorites) {
    const provider = providerOfRef(ref);
    byProvider.set(provider, [...(byProvider.get(provider) ?? []), ref]);
  }
  const providers = [...byProvider.keys()];
  const entryOf = (ref: string): ModelCatalogEntry | undefined =>
    catalog.find((model) => modelRefOf(model).toLowerCase() === ref.toLowerCase());

  return (
    <div className="ops-card models-favorites" data-testid="models-favorites-card">
      <div className="models-section__toolbar">
        <p className="ops-card__title">{t("models.favoritesTitle")}</p>
        <span className="models-section__count" data-testid="models-favorites-count">
          {t("models.count", { n: String(favorites.length) })}
        </span>
      </div>
      <p className="ops-row__meta">{t("models.favoritesRule")}</p>
      {favorites.length === 0 ? (
        <p className="system-empty" data-testid="models-favorites-empty">
          {t("models.favoritesEmpty")}
        </p>
      ) : null}
      {providers.map((provider) => (
        <div
          key={provider || "?"}
          className="models-section__provider"
          data-testid={`models-favorites-provider-${provider}`}
        >
          {providers.length > 1 ? (
            <span className="models-section__provider-name">{provider || "—"}</span>
          ) : null}
          <div className="models-section__list">
            {(byProvider.get(provider) ?? []).map((ref) => {
              const entry = entryOf(ref);
              const name = entry ? entry.name || entry.id : ref;
              const remove = t("models.favoriteRemove", { model: name });
              return (
                <div
                  key={ref}
                  className="models-section__row models-section__row--favorite"
                  data-testid={`models-favorite-row-${ref}`}
                >
                  <span className="models-section__name" title={name}>
                    {name}
                  </span>
                  {entry ? (
                    <span className="models-section__id mono" title={ref}>
                      {ref}
                    </span>
                  ) : (
                    // A hand-written entry (a bare id, a model the provider dropped): shown as
                    // it is, so it is recognized for what it is.
                    <span className="models-section__meta">
                      {t("models.favoritesNotInCatalog")}
                    </span>
                  )}
                  <button
                    type="button"
                    className="models-section__star"
                    aria-label={remove}
                    title={remove}
                    data-testid={`models-favorite-remove-${ref}`}
                    disabled={busy}
                    onClick={() => onToggle(ref)}
                  >
                    <X size={14} aria-hidden />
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
