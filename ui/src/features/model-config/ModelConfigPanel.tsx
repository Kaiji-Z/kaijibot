import { Check, Plus, Search, Trash2, Wrench } from "lucide-react";
import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { Button } from "../../components/Button.tsx";
import { useI18n } from "../../i18n/index.ts";
import { fetchConfigSnapshot } from "../../rpc/config.ts";
import type { ModelCatalogEntry } from "../../rpc/system-data.ts";
import { CatalogCard } from "./catalog-card.tsx";
import { CustomProviderForm } from "./custom-provider-form.tsx";
import {
  favoriteChangeOf,
  favoriteRefsOf,
  saveFavorites,
  toggleFavorite,
  type FavoriteDraft,
} from "./favorites.ts";
import { FavoritesCard } from "./FavoritesCard.tsx";
import {
  customProvidersOf,
  deleteCustomProvider,
  defaultModelOf,
  fetchModels,
  fetchProviderAuthOptions,
  saveCustomProvider,
  saveDefaultModel,
  slugifyProviderId,
  storeProviderKey,
  type CustomProviderEntry,
  type DefaultModelView,
  type ProviderAuthInfo,
} from "./model-config-rpc.ts";
import { contextSuffix, modelRefOf, modelsOfProvider } from "./model-fields.ts";

// 系统 › 模型 — the model configuration page (operator 2026-12-22). One syntax for every
// model-config surface: pick a built-in provider, paste its API key (auth.storeApiKey → the
// auth-profile store), select the default model (config.patch on agents.defaults.model);
// custom providers (Base URL + protocol + model id) are config entries under
// models.providers written through the same read-modify-write patch. Selecting a model
// activates it, like the old UI's model entry did. The catalog listing (T5.2) stays as the
// card below the manager, and since 2026-12-25 carries the stars of the favorites: the model
// allowlist (`agents.defaults.models`), which the chat's model picker lists.

type Loaded = {
  providers: ProviderAuthInfo[];
  models: ModelCatalogEntry[];
  defaults: DefaultModelView;
  custom: CustomProviderEntry[];
  /** The favorites as they are saved: the keys of `agents.defaults.models`. */
  favorites: string[];
};

type Selected = { kind: "builtin" | "custom"; id: string } | null;

type CustomSave = Parameters<typeof saveCustomProvider>[2];

export function ModelConfigPanel() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selected>(null);
  const [search, setSearch] = useState("");
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** The favorites whose star was toggled and not saved yet (see favorites.ts). */
  const [favoriteDraft, setFavoriteDraft] = useState<FavoriteDraft>(() => new Set<string>());

  const reload = async (): Promise<Loaded> => {
    const [providers, models] = await Promise.all([
      fetchProviderAuthOptions(request),
      fetchModels(request),
    ]);
    const builtinIds = new Set(providers.map((provider) => provider.providerId));
    const snapshot = await fetchConfigSnapshot(request);
    const custom = customProvidersOf(snapshot.resolved, builtinIds);
    return {
      providers,
      models,
      custom,
      defaults: defaultModelOf(snapshot.resolved),
      favorites: favoriteRefsOf(snapshot.resolved),
    };
  };

  useEffect(() => {
    if (!connected) {
      return;
    }
    let cancelled = false;
    setError(null);
    reload()
      .then((next) => {
        if (cancelled) {
          return;
        }
        setLoaded(next);
        // First selection = the default model's provider, else nothing.
        setSelected((prev) => {
          if (prev) {
            return prev;
          }
          const provider = next.defaults.primary?.split("/")[0] ?? "";
          if (next.custom.some((entry) => entry.id === provider)) {
            return { kind: "custom", id: provider };
          }
          if (next.providers.some((entry) => entry.providerId === provider)) {
            return { kind: "builtin", id: provider };
          }
          return null;
        });
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(String(cause).slice(0, 200));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [connected, request]);

  /** `settled` runs once the reload has landed — for state that must not flicker while the
   *  saved values and the page's own draft of them disagree (the favorites' stars). */
  const run = (action: () => Promise<void>, message?: string, settled?: () => void) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    action()
      .then(() => reload())
      .then((next) => {
        setLoaded(next);
        settled?.();
        if (message) {
          setNotice(message);
        }
      })
      .catch((cause: unknown) =>
        setError(
          String(cause)
            .replace(/^Error:\s*/, "")
            .slice(0, 200),
        ),
      )
      .finally(() => setBusy(false));
  };

  const q = search.trim().toLowerCase();
  const filteredProviders =
    loaded?.providers.filter(
      (provider) =>
        !q ||
        provider.providerLabel.toLowerCase().includes(q) ||
        provider.providerId.toLowerCase().includes(q),
    ) ?? [];
  const filteredCustom =
    loaded?.custom.filter((entry) => !q || entry.id.toLowerCase().includes(q)) ?? [];

  const selectedBuiltin =
    loaded && selected?.kind === "builtin"
      ? (loaded.providers.find((provider) => provider.providerId === selected.id) ?? null)
      : null;
  const selectedCustom =
    loaded && selected?.kind === "custom"
      ? (loaded.custom.find((entry) => entry.id === selected.id) ?? null)
      : null;

  const activateModel = (ref: string | null) => {
    run(() => saveDefaultModel(request, ref), t("models.saved"));
  };

  // A star is not saved as it is clicked: `config.patch` is let through three times a minute,
  // and a row of stars is more toggles than that. They are held, and saved as one patch.
  const toggleFavoriteFor = (ref: string) => {
    setFavoriteDraft((draft) => toggleFavorite(draft, ref));
  };
  const saveFavoriteEdits = () => {
    const change = loaded ? favoriteChangeOf(loaded.favorites, favoriteDraft) : null;
    if (!change) {
      return;
    }
    // Cleared once the reload has landed, not once the save went through: between the two the
    // saved list is the old one, and the stars would blink off for as long as the reload takes.
    // A refused save keeps the stars as they are, to retry.
    run(
      () => saveFavorites(request, change),
      t("models.favoritesSaved"),
      () => setFavoriteDraft(new Set()),
    );
  };

  const saveKey = (provider: ProviderAuthInfo, apiKey: string, endpoint?: string) => {
    run(
      () => storeProviderKey(request, { provider: provider.providerId, apiKey, endpoint }),
      t("models.keySaved"),
    );
  };

  const saveCustom = (id: string, entry: CustomSave) => {
    run(() => saveCustomProvider(request, id, entry), t("models.saved"));
    setSelected({ kind: "custom", id });
  };

  const removeCustom = (id: string) => {
    run(() => deleteCustomProvider(request, id));
    setSelected(null);
  };

  const createCustom = (name: string, entry: CustomSave) => {
    const id = slugifyProviderId(name, new Set(loaded?.custom.map((c) => c.id) ?? []));
    saveCustom(id, entry);
    setShowCustomForm(false);
  };

  return (
    <div className="models-section" data-testid="system-models">
      {error ? (
        <p className="composer__error" role="alert" data-testid="models-error">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="ops-result" data-testid="models-notice">
          {notice}
        </p>
      ) : null}
      {loaded ? (
        <>
          <div className="ops-card" data-testid="models-default-card">
            <p className="ops-card__title">{t("models.defaultTitle")}</p>
            <p className="models-mgr__default mono" data-testid="models-default-value">
              {loaded.defaults.primary ?? t("models.defaultNone")}
            </p>
            {loaded.defaults.fallbacks.length > 0 ? (
              <p className="ops-row__meta mono">{loaded.defaults.fallbacks.join(", ")}</p>
            ) : null}
            <p className="ops-row__meta">{t("models.defaultNote")}</p>
          </div>

          <div className="ops-card models-mgr" data-testid="models-manager">
            <div className="models-mgr__list">
              <div className="models-mgr__search">
                <Search size={14} aria-hidden />
                <input
                  type="text"
                  value={search}
                  placeholder={t("models.searchPlaceholder")}
                  data-testid="models-search"
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
              <div className="models-mgr__rows">
                {filteredProviders.map((provider) => (
                  <ProviderRow
                    key={provider.providerId}
                    label={provider.providerLabel || provider.providerId}
                    id={provider.providerId}
                    active={(loaded.defaults.primary?.split("/")[0] ?? "") === provider.providerId}
                    keyed={provider.configured}
                    selected={selected?.kind === "builtin" && selected.id === provider.providerId}
                    onPick={() => {
                      setSelected({ kind: "builtin", id: provider.providerId });
                      setShowCustomForm(false);
                    }}
                  />
                ))}
                {filteredCustom.length > 0 ? (
                  <p className="models-mgr__group">{t("models.groupCustom")}</p>
                ) : null}
                {filteredCustom.map((entry) => (
                  <ProviderRow
                    key={entry.id}
                    custom
                    label={entry.id}
                    id={entry.id}
                    active={(loaded.defaults.primary?.split("/")[0] ?? "") === entry.id}
                    keyed={entry.apiKeySet}
                    selected={selected?.kind === "custom" && selected.id === entry.id}
                    onPick={() => {
                      setSelected({ kind: "custom", id: entry.id });
                      setShowCustomForm(false);
                    }}
                  />
                ))}
                {filteredProviders.length === 0 && filteredCustom.length === 0 ? (
                  <p className="system-empty" data-testid="models-provider-empty">
                    {t("models.providerEmpty")}
                  </p>
                ) : null}
              </div>
              <Button
                size="sm"
                data-testid="models-add-custom"
                onClick={() => setShowCustomForm((value) => !value)}
              >
                <Plus size={14} aria-hidden /> {t("models.addCustom")}
              </Button>
              {showCustomForm ? (
                <CustomProviderForm
                  busy={busy}
                  onCancel={() => setShowCustomForm(false)}
                  onCreate={createCustom}
                />
              ) : null}
            </div>

            <div className="models-mgr__detail" data-testid="models-manager-detail">
              {selectedBuiltin ? (
                <BuiltinDetail
                  provider={selectedBuiltin}
                  models={modelsOfProvider(loaded.models, selectedBuiltin.providerId)}
                  defaults={loaded.defaults}
                  busy={busy}
                  onSaveKey={saveKey}
                  onActivate={activateModel}
                />
              ) : null}
              {selectedCustom ? (
                <CustomDetail
                  entry={selectedCustom}
                  defaults={loaded.defaults}
                  busy={busy}
                  onSave={saveCustom}
                  onActivate={activateModel}
                  onRemove={removeCustom}
                />
              ) : null}
              {!selectedBuiltin && !selectedCustom ? (
                <p className="system-empty">{t("models.noSelection")}</p>
              ) : null}
            </div>
          </div>
          <p className="ops-row__meta">{t("models.restartNote")}</p>
          <FavoritesCard
            saved={loaded.favorites}
            draft={favoriteDraft}
            catalog={loaded.models}
            busy={busy}
            onToggle={toggleFavoriteFor}
          />
          <CatalogCard
            saved={loaded.favorites}
            draft={favoriteDraft}
            busy={busy}
            onToggleFavorite={toggleFavoriteFor}
          />
          {favoriteDraft.size > 0 ? (
            <div className="models-pending" data-testid="models-pending">
              <span className="models-pending__text">
                {t("models.pendingChanges", { n: String(favoriteDraft.size) })}
                <span className="models-pending__hint">{t("models.pendingHint")}</span>
              </span>
              {/* The two stay together: on a phone the pair drops to its own line, right-aligned. */}
              <span className="models-pending__actions">
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="models-pending-discard"
                  disabled={busy}
                  onClick={() => setFavoriteDraft(new Set())}
                >
                  {t("models.discard")}
                </Button>
                <Button
                  size="sm"
                  data-testid="models-pending-save"
                  disabled={busy}
                  onClick={saveFavoriteEdits}
                >
                  {t("models.save")}
                </Button>
              </span>
            </div>
          ) : null}
        </>
      ) : (
        <p className="system-empty">{error ? "" : t("action.loading")}</p>
      )}
    </div>
  );
}

function ProviderRow({
  label,
  id,
  custom,
  active,
  keyed,
  selected,
  onPick,
}: {
  label: string;
  id: string;
  custom?: boolean;
  active: boolean;
  keyed: boolean;
  selected: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className={`models-mgr__row${selected ? " is-selected" : ""}`}
      data-testid={`models-provider-${id}`}
      onClick={onPick}
    >
      <span
        className={`models-mgr__dot${active ? " is-active" : keyed ? " is-keyed" : ""}`}
        aria-hidden
      />
      {custom ? <Wrench size={12} aria-hidden /> : null}
      <span className="models-mgr__row-name">{label}</span>
      {active ? <Check size={14} className="models-mgr__check" aria-hidden /> : null}
    </button>
  );
}

function BuiltinDetail({
  provider,
  models,
  defaults,
  busy,
  onSaveKey,
  onActivate,
}: {
  provider: ProviderAuthInfo;
  models: ModelCatalogEntry[];
  defaults: DefaultModelView;
  busy: boolean;
  onSaveKey: (provider: ProviderAuthInfo, apiKey: string, endpoint?: string) => void;
  onActivate: (ref: string | null) => void;
}) {
  const { t } = useI18n();
  const [keyInput, setKeyInput] = useState("");
  const activeOption = models.find((model) => modelRefOf(model) === defaults.primary) ?? null;
  const authOption = provider.authOptions[0];
  return (
    <div className="models-mgr__pane">
      <p className="models-mgr__pane-title">
        <span
          className={`models-mgr__dot${provider.providerId === (defaults.primary?.split("/")[0] ?? "") ? " is-active" : provider.configured ? " is-keyed" : ""}`}
          aria-hidden
        />
        {provider.providerLabel || provider.providerId}
      </p>

      <label className="cfg-field">
        <span className="cfg-field__label">{t("models.apiKey")}</span>
        <div className="models-mgr__key-row">
          {provider.configured ? (
            <span className="models-mgr__chip" data-testid="models-key-configured">
              <Check size={12} aria-hidden /> {t("models.keyConfigured")}
            </span>
          ) : null}
          <input
            type="password"
            value={keyInput}
            placeholder={
              provider.configured ? t("models.keyOverwritePlaceholder") : t("models.keyPlaceholder")
            }
            data-testid="models-key-input"
            disabled={busy}
            onChange={(event) => setKeyInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && keyInput.trim()) {
                event.preventDefault();
                onSaveKey(provider, keyInput.trim(), authOption?.endpoint);
                setKeyInput("");
              }
            }}
          />
          <Button
            size="sm"
            data-testid="models-key-save"
            disabled={busy || !keyInput.trim()}
            onClick={() => {
              onSaveKey(provider, keyInput.trim(), authOption?.endpoint);
              setKeyInput("");
            }}
          >
            {t("models.save")}
          </Button>
        </div>
      </label>

      <label className="cfg-field">
        <span className="cfg-field__label">{t("models.model")}</span>
        <select
          value={activeOption ? modelRefOf(activeOption) : ""}
          data-testid="models-model-select"
          disabled={busy || models.length === 0}
          onChange={(event) => onActivate(event.target.value || null)}
        >
          <option value="">{t("models.defaultNone")}</option>
          {models.map((model) => (
            <option key={modelRefOf(model)} value={modelRefOf(model)}>
              {model.name || model.id}
              {contextSuffix(model)}
            </option>
          ))}
        </select>
        <span className="cfg-help">{t("models.modelHint")}</span>
      </label>
    </div>
  );
}

function CustomDetail({
  entry,
  defaults,
  busy,
  onSave,
  onActivate,
  onRemove,
}: {
  entry: CustomProviderEntry;
  defaults: DefaultModelView;
  busy: boolean;
  onSave: (id: string, next: CustomSave) => void;
  onActivate: (ref: string | null) => void;
  onRemove: (id: string) => void;
}) {
  const { t } = useI18n();
  const [keyInput, setKeyInput] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [modelId, setModelId] = useState("");
  const [contextWindow, setContextWindow] = useState("");

  const currentModels = () =>
    entry.models.map((model) => ({
      id: model.id,
      name: model.name ?? model.id,
      reasoning: model.reasoning ?? false,
      contextWindow: model.contextWindow ?? 128000,
    }));

  const saveKey = () => {
    if (!keyInput.trim()) {
      return;
    }
    onSave(entry.id, {
      baseUrl: entry.baseUrl,
      api: entry.api,
      models: currentModels(),
      apiKey: keyInput.trim(),
    });
    setKeyInput("");
  };

  const addModel = () => {
    const id = modelId.trim();
    if (!id) {
      return;
    }
    const windowValue = Number.parseInt(contextWindow.trim(), 10);
    onSave(entry.id, {
      baseUrl: entry.baseUrl,
      api: entry.api,
      models: [
        ...currentModels(),
        { id, name: id, reasoning: false, contextWindow: windowValue > 0 ? windowValue : 128000 },
      ],
    });
    setModelId("");
    setContextWindow("");
  };

  const activeInModels = entry.models.some(
    (model) => `${entry.id}/${model.id}` === defaults.primary,
  );

  return (
    <div className="models-mgr__pane">
      <p className="models-mgr__pane-title">
        <Wrench size={14} aria-hidden /> {entry.id}
        <span className="models-mgr__pane-actions">
          {confirming ? (
            <>
              <span>{t("models.deleteConfirm", { id: entry.id })}</span>
              <Button
                size="sm"
                variant="danger"
                data-testid="models-custom-delete-yes"
                disabled={busy}
                onClick={() => onRemove(entry.id)}
              >
                {t("ops.confirmYes")}
              </Button>
              <Button size="sm" onClick={() => setConfirming(false)}>
                {t("ops.confirmNo")}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="danger"
              data-testid="models-custom-delete"
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={14} aria-hidden /> {t("models.deleteProvider")}
            </Button>
          )}
        </span>
      </p>

      <label className="cfg-field">
        <span className="cfg-field__label">{t("models.baseUrl")}</span>
        <code className="models-mgr__url mono">{entry.baseUrl}</code>
      </label>
      {entry.api ? (
        <label className="cfg-field">
          <span className="cfg-field__label">{t("models.protocol")}</span>
          <code className="models-mgr__url mono">{entry.api}</code>
        </label>
      ) : null}

      <label className="cfg-field">
        <span className="cfg-field__label">{t("models.apiKey")}</span>
        <div className="models-mgr__key-row">
          {entry.apiKeySet ? (
            <span className="models-mgr__chip" data-testid="models-custom-key-configured">
              <Check size={12} aria-hidden /> {t("models.keyConfigured")}
            </span>
          ) : null}
          <input
            type="password"
            value={keyInput}
            placeholder={
              entry.apiKeySet ? t("models.keyOverwritePlaceholder") : t("models.keyPlaceholder")
            }
            data-testid="models-custom-key-input"
            disabled={busy}
            onChange={(event) => setKeyInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && keyInput.trim()) {
                event.preventDefault();
                saveKey();
              }
            }}
          />
          <Button
            size="sm"
            data-testid="models-custom-key-save"
            disabled={busy || !keyInput.trim()}
            onClick={saveKey}
          >
            {t("models.save")}
          </Button>
        </div>
      </label>

      <label className="cfg-field">
        <span className="cfg-field__label">{t("models.model")}</span>
        {/* The select is the one way to make a model the default. Shown for a single model too:
            a provider is created with exactly one, and it could never be activated from here
            without a dummy second model (review 2026-12-23). */}
        {entry.models.length > 0 ? (
          <select
            value={activeInModels ? (defaults.primary ?? "") : ""}
            data-testid="models-custom-model-select"
            disabled={busy}
            onChange={(event) => onActivate(event.target.value || null)}
          >
            <option value="">{t("models.defaultNone")}</option>
            {entry.models.map((model) => (
              <option key={model.id} value={`${entry.id}/${model.id}`}>
                {model.name || model.id}
                {model.contextWindow ? ` — ${Math.round(model.contextWindow / 1000)}k` : ""}
                {model.reasoning ? " — reasoning" : ""}
              </option>
            ))}
          </select>
        ) : (
          <span className="ops-row__meta mono">
            {entry.models[0] ? `${entry.id}/${entry.models[0].id}` : "—"}
          </span>
        )}
      </label>

      <div className="cfg-field">
        <span className="cfg-field__label">{t("models.addModel")}</span>
        <div className="models-mgr__key-row">
          <input
            type="text"
            value={modelId}
            placeholder={t("models.modelId")}
            data-testid="models-custom-model-id"
            disabled={busy}
            onChange={(event) => setModelId(event.target.value)}
          />
          <input
            type="text"
            value={contextWindow}
            placeholder={t("models.contextWindow")}
            data-testid="models-custom-model-window"
            disabled={busy}
            inputMode="numeric"
            onChange={(event) => setContextWindow(event.target.value)}
          />
          <Button
            size="sm"
            data-testid="models-custom-model-add"
            disabled={busy || !modelId.trim()}
            onClick={addModel}
          >
            {t("models.addModel")}
          </Button>
        </div>
      </div>
    </div>
  );
}
