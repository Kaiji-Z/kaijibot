import { useEffect, useMemo, useState } from "react";
import { appRouter } from "../../../app/router.ts";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { useI18n } from "../../../i18n/index.ts";
import { fetchConfigSnapshot } from "../../../rpc/config.ts";
import {
  fetchConfiguredProviders,
  fetchModelsCatalog,
  type ModelCatalogEntry,
} from "../../../rpc/system-data.ts";
import {
  activatedProvidersOf,
  favoriteRefsOf,
  runningProvidersOf,
} from "../../model-config/favorites.ts";
import { modelRefOf } from "../../model-config/model-fields.ts";
import {
  pickerGroups,
  pickerRule,
  vendorGroup,
  type PickerGroup,
  type PickerRule,
  type PickerVendor,
} from "./picker-options.ts";

// The composer's model picker (operator 2026-12-25): one provider at a time. The list is what
// the gateway allows a session to switch to (`models.list`, not the full catalog) — the
// favorites when there are any, every model otherwise — cut and grouped by picker-options.ts.
// A row of provider chips stands over the models when there is more than one; the picker opens
// on the provider the session runs on. It lives beside the composer, not in it: the composer
// was 884 lines, and the picker is a page of its own.
//
// A conversation on a vendor's own agent (C2) gets that vendor as a group of its own, first:
// the account's models as the session's agent states them, each one a switch of the live
// session (`acp.session.model`), not a patch of the session onto a model of KaijiBot's. The
// page asks the gateway where the conversation runs (use-vendor-conversation.ts) and hands the
// answer down.

export type ModelCatalog =
  | { status: "loading" }
  | { status: "failed"; error: string }
  | { status: "ready"; groups: PickerGroup[]; rule: PickerRule };

/**
 * What the picker lists, fetched once per composer the first time it opens. Beside the catalog
 * it asks the two things that say how far the list is cut — the providers that hold a key, and
 * the config the favorites are read off; either may fail, and the picker still opens. A failed
 * catalog is asked for again on the next open: one refusal used to close the picker for the
 * page's lifetime (review 2026-12-23). The vendor's group is the answer the page holds.
 */
export function useModelCatalog(
  open: boolean,
  currentModel: string | null,
  defaultModel?: string,
  vendor: PickerVendor | null = null,
): ModelCatalog {
  const connection = useGatewayConnection();
  const request = connection.request;
  const [fetched, setFetched] = useState<{
    catalog: ModelCatalogEntry[];
    activated: ReadonlySet<string>;
    favorites: number | null;
  } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    if (!open || fetched) {
      return;
    }
    let cancelled = false;
    setFailed(null);
    const config = fetchConfigSnapshot(request)
      .then((snapshot) => ({
        favorites: favoriteRefsOf(snapshot.resolved).length,
        resolved: snapshot.resolved,
      }))
      .catch(() => null);
    Promise.all([
      fetchModelsCatalog(request, false),
      fetchConfiguredProviders(request).catch(() => [] as string[]),
      config,
    ])
      .then(([catalog, keyed, snapshot]) => {
        if (cancelled) {
          return;
        }
        setFetched({
          catalog,
          activated: activatedProvidersOf(keyed, snapshot?.resolved),
          favorites: snapshot?.favorites ?? null,
        });
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setFailed(String(cause).slice(0, 200));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, fetched, request]);

  const running = useMemo(
    () => runningProvidersOf(currentModel, defaultModel),
    [currentModel, defaultModel],
  );
  if (failed !== null) {
    return { status: "failed", error: failed };
  }
  if (!fetched) {
    return { status: "loading" };
  }
  const rule = pickerRule(fetched.favorites);
  const own = pickerGroups(fetched.catalog, rule, { activated: [...fetched.activated], running });
  return {
    status: "ready",
    groups: vendor ? [vendorGroup(vendor), ...own] : own,
    rule,
  };
}

export function ModelPicker({
  catalog,
  currentModel,
  defaultModel,
  onPick,
  onPickDefault,
  onPickVendor,
}: {
  catalog: ModelCatalog;
  currentModel: string | null;
  /** The bot's configured model — what 「恢复默认」 returns to. */
  defaultModel?: string;
  onPick: (ref: string) => void;
  onPickDefault: () => void;
  /** One of the vendor's models, by id: the live session is switched there. */
  onPickVendor?: (model: string) => void;
}) {
  const { t } = useI18n();
  const groups = catalog.status === "ready" ? catalog.groups : [];
  /** The chip tapped this time; null follows the first group — the provider in use. */
  const [picked, setPicked] = useState<string | null>(null);
  const active =
    picked !== null && groups.some((group) => group.provider === picked)
      ? picked
      : (groups[0]?.provider ?? "");
  const shown = groups.find((group) => group.provider === active);

  return (
    <div className="composer__panel composer__panel--models" data-testid="model-picker">
      {catalog.status === "failed" ? (
        <div className="composer__command" role="alert">
          {t("composer.modelLoadFailed", { error: catalog.error })}
        </div>
      ) : null}
      {catalog.status === "loading" ? (
        <div className="composer__command">{t("info.loading")}</div>
      ) : null}
      {catalog.status === "ready" && groups.length === 0 ? (
        <div className="composer__command">{t("composer.modelPickerEmpty")}</div>
      ) : null}
      {groups.length > 1 ? (
        // One provider at a time: the row scrolls sideways and never wraps (a wrapped chip row
        // pushes the models out of the panel's height on a phone).
        <div
          className="composer__providers"
          role="tablist"
          aria-label={t("composer.modelPickerProviders")}
          data-testid="model-provider-tabs"
        >
          {groups.map((group) => (
            <button
              key={group.provider || "?"}
              type="button"
              role="tab"
              aria-selected={group.provider === active}
              className={`filter-chip composer__provider${group.provider === active ? " is-active" : ""}`}
              data-testid={`model-provider-${group.provider}`}
              onClick={() => setPicked(group.provider)}
            >
              {group.provider || "—"}
              <span className="composer__provider-count">{group.models.length}</span>
            </button>
          ))}
        </div>
      ) : null}
      {/* The one part that scrolls: the chips above and the note below stay in view. */}
      <div
        className="composer__model-list"
        role="listbox"
        aria-label={t("composer.modelPickerLabel")}
      >
        {defaultModel && currentModel !== defaultModel ? (
          <button
            type="button"
            role="option"
            aria-selected={false}
            className="composer__command"
            data-testid="model-option-default"
            onClick={onPickDefault}
          >
            <span className="composer__command-name">
              {t("composer.modelUseDefault", { model: defaultModel })}
            </span>
          </button>
        ) : null}
        {shown?.models.map((model) => {
          const ref = modelRefOf(model);
          // A vendor's group marks the model its live session runs, as the agent stated it — the
          // page's row may still name the one before a `/acp model` — and the row's own too.
          const selected = shown.vendor
            ? (shown.vendor.current !== null && shown.vendor.current === model.id) ||
              ref === currentModel
            : ref === currentModel;
          return (
            <button
              key={ref}
              type="button"
              role="option"
              aria-selected={selected}
              className={`composer__command${selected ? " is-selected" : ""}`}
              data-testid={`model-option-${ref}`}
              onClick={() => (shown.vendor && onPickVendor ? onPickVendor(model.id) : onPick(ref))}
            >
              <span className="composer__command-name">
                {model.name ?? model.id}
                {selected ? " ✓" : ""}
              </span>
              <span className="composer__command-desc">{ref}</span>
            </button>
          );
        })}
      </div>
      {shown?.vendor && shown.models.length === 0 ? (
        // A bot configured for the vendor, before its first message: there is no session to
        // read the account's models off yet.
        <div className="composer__picker-note" data-testid="model-picker-vendor-empty">
          {t("composer.modelPickerVendorEmpty", { backend: shown.provider })}
        </div>
      ) : null}
      {catalog.status === "ready" && catalog.rule.kind === "favorites" ? (
        <div className="composer__picker-note">
          {t("composer.modelPickerFavorites", { n: String(catalog.rule.count) })}
        </div>
      ) : null}
      {catalog.status === "ready" && catalog.rule.kind === "activated" ? (
        <button
          type="button"
          className="composer__picker-note composer__picker-note--link"
          data-testid="model-picker-go-star"
          onClick={() => appRouter.navigate("system", { section: "models" })}
        >
          {t("composer.modelPickerNoFavorites")}
          <span className="composer__picker-note-link">{t("composer.modelPickerGoStar")}</span>
        </button>
      ) : null}
    </div>
  );
}
