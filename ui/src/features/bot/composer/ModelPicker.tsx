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
  KAIJIBOT_AGENT_ID,
  pickerAgents,
  pickerGroups,
  pickerRule,
  type PickerAgent,
  type PickerGroup,
  type PickerRule,
  type PickerVendor,
} from "./picker-options.ts";
import type { BackendModelsState } from "./use-backend-models.ts";

// The composer's model picker (operator 2026-12-25): one provider at a time. The list is what
// the gateway allows a session to switch to (`models.list`, not the full catalog) — the
// favorites when there are any, every model otherwise — cut and grouped by picker-options.ts.
// A row of provider chips stands over the models when there is more than one; the picker opens
// on the provider the session runs on. It lives beside the composer, not in it: the composer
// was 884 lines, and the picker is a page of its own.
//
// Three levels since 2027-01-02 (operator, .goal/SPEC-model-picker-vendor.md): 智能体 → 提供商 →
// 模型. Above the providers a row of agents — KaijiBot, and one per registered vendor backend
// (Antigravity) — shown as soon as there is a vendor to name. A vendor is one agent with one
// provider, itself, so its models stand directly under it; a conversation on one opens there.
// 「先读后搬」: opening a vendor's agent asks the gateway for the account's models for this
// conversation (use-backend-models.ts) — a probe session reads them and is closed again; the
// conversation moves only when a model is picked, by the `/model <vendor>/<model>` command.
// Without a vendor the picker is the one it always was.

export type ModelCatalog =
  | { status: "loading" }
  | { status: "failed"; error: string }
  | { status: "ready"; groups: PickerGroup[]; rule: PickerRule };

/**
 * What the picker lists, fetched once per composer the first time it opens. Beside the catalog
 * it asks the two things that say how far the list is cut — the providers that hold a key, and
 * the config the favorites are read off; either may fail, and the picker still opens. A failed
 * catalog is asked for again on the next open: one refusal used to close the picker for the
 * page's lifetime (review 2026-12-23).
 */
export function useModelCatalog(
  open: boolean,
  currentModel: string | null,
  defaultModel?: string,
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

  if (failed !== null) {
    return { status: "failed", error: failed };
  }
  if (!fetched) {
    return { status: "loading" };
  }
  const running = runningProvidersOf(currentModel, defaultModel);
  const rule = pickerRule(fetched.favorites);
  const groups = pickerGroups(fetched.catalog, rule, {
    activated: [...fetched.activated],
    running,
  });
  return { status: "ready", groups, rule };
}

/** The vendor side of the picker's agent row, as the composer hands it down. */
export type PickerAgents = {
  /** The registered backends (`acp.backends`); null until the gateway answers. */
  backends: string[] | null;
  /** Where the conversation runs, as the page asked it; null on KaijiBot's own models. */
  vendor: PickerVendor | null;
  /** The readings of the vendors' models for this conversation, by backend. */
  backendModels: Readonly<Record<string, BackendModelsState>>;
};

export function ModelPicker({
  catalog,
  currentModel,
  defaultModel,
  onPick,
  onPickDefault,
  onPickVendor,
  agents,
  onAskBackend,
  onSendCommand,
}: {
  catalog: ModelCatalog;
  currentModel: string | null;
  /** The bot's configured model — what 「恢复默认」 returns to. */
  defaultModel?: string;
  onPick: (ref: string) => void;
  onPickDefault: () => void;
  /** One of a vendor's models, by backend and id: the conversation moves there, or its live
   *  session switches — the composer decides which. */
  onPickVendor?: (backend: string, model: string) => void;
  /** The vendor agents; without one there is no agent row and the picker is KaijiBot's own. */
  agents?: PickerAgents;
  /** Asks for a vendor's models for this conversation — read, never moved. */
  onAskBackend?: (backend: string) => void;
  /** Sends a command in the conversation — the way on when a vendor cannot be read. */
  onSendCommand?: (command: string) => void;
}) {
  const { t } = useI18n();
  const own = catalog.status === "ready" ? catalog.groups : [];
  const vendor = agents?.vendor ?? null;
  const backends = agents?.backends ?? null;
  const backendModels = agents?.backendModels ?? {};
  const list = useMemo(
    () => pickerAgents({ own, vendor, backends, backendModels }),
    [own, vendor, backends, backendModels],
  );
  // No vendor to name: the one agent is the picker it always was, with no row over it.
  const row: PickerAgent[] | null = vendor !== null || (backends?.length ?? 0) > 0 ? list : null;

  /** The agent chip tapped this time; null follows the conversation — the vendor it runs on. */
  const [pickedAgent, setPickedAgent] = useState<string | null>(null);
  /** The provider chip tapped this time; null follows the first group — the provider in use. */
  const [picked, setPicked] = useState<string | null>(null);
  const activeAgent =
    pickedAgent !== null && row?.some((agent) => agent.id === pickedAgent)
      ? pickedAgent
      : (row?.find((agent) => agent.vendor && agent.id === vendor?.backend)?.id ??
        row?.[0]?.id ??
        KAIJIBOT_AGENT_ID);
  const agent = row?.find((candidate) => candidate.id === activeAgent);
  // With no row the one agent is KaijiBot's, and its notes are the picker's.
  const onKaijibot = !row || activeAgent === KAIJIBOT_AGENT_ID;
  const groups = agent?.providers ?? own;
  const active =
    picked !== null && groups.some((group) => group.provider === picked)
      ? picked
      : (groups[0]?.provider ?? "");
  const shown = groups.find((group) => group.provider === active);

  // 「先读后搬」: the vendor's models are asked for when its agent is opened, not before.
  const vendorState = agent?.vendor;
  const agentId = agent?.id;
  const askBackend = onAskBackend;
  useEffect(() => {
    if (vendorState?.state === "idle" && askBackend && agentId) {
      askBackend(agentId);
    }
  }, [vendorState?.state, askBackend, agentId]);

  return (
    <div className="composer__panel composer__panel--models" data-testid="model-picker">
      {row && row.length > 1 ? (
        // One agent at a time, over the providers: the row scrolls sideways and never wraps, as
        // the provider row does (a wrapped chip row takes the models' height away on a phone).
        <div
          className="composer__agents"
          role="tablist"
          aria-label={t("composer.modelPickerAgents")}
          data-testid="model-agent-tabs"
        >
          {row.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              role="tab"
              aria-selected={candidate.id === activeAgent}
              className={`filter-chip composer__provider${candidate.id === activeAgent ? " is-active" : ""}`}
              data-testid={`model-agent-${candidate.id}`}
              onClick={() => {
                setPickedAgent(candidate.id);
                setPicked(null);
              }}
            >
              {candidate.label}
            </button>
          ))}
        </div>
      ) : null}
      {catalog.status === "failed" ? (
        <div className="composer__command" role="alert">
          {t("composer.modelLoadFailed", { error: catalog.error })}
        </div>
      ) : null}
      {catalog.status === "loading" && !vendorState ? (
        <div className="composer__command">{t("info.loading")}</div>
      ) : null}
      {catalog.status === "ready" && groups.length === 0 && !vendorState ? (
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
        {vendorState?.state === "idle" || vendorState?.state === "loading" ? (
          // The reading is on its way: a probe session may be starting on the vendor.
          <div className="composer__command" data-testid="model-backend-loading">
            {t("composer.modelBackendLoading", { backend: agent?.label ?? agentId ?? "" })}
          </div>
        ) : null}
        {vendorState?.state === "unavailable" ? (
          <div className="composer__picker-note" data-testid="model-backend-unavailable">
            <div role="status">
              {t("composer.modelBackendUnavailable", {
                backend: agent?.label ?? agentId ?? "",
                message: vendorState.message,
              })}
            </div>
            {vendorState.doctor?.code === "AGY_SIGN_IN_REQUIRED" && onSendCommand ? (
              <button
                type="button"
                className="filter-chip composer__provider"
                data-testid="model-backend-sign-in"
                onClick={() => onSendCommand("/acp login")}
              >
                {t("composer.modelBackendSignIn")}
              </button>
            ) : null}
            {/* The way on when the vendor is not there yet: `/acp install` says how. A doctor's
                installCommand is a sentence for a person, not a command to send — and a vendor
                that is installed but signed out carries one too (`agy login`): the sign-in chip
                is its way on, and no install is offered beside it. */}
            {vendorState.doctor?.installCommand &&
            vendorState.doctor?.code !== "AGY_SIGN_IN_REQUIRED" &&
            onSendCommand ? (
              <button
                type="button"
                className="filter-chip composer__provider"
                data-testid="model-backend-install"
                onClick={() => onSendCommand("/acp install")}
              >
                {t("composer.modelBackendInstall")}
              </button>
            ) : null}
            {askBackend && agentId ? (
              <button
                type="button"
                className="filter-chip composer__provider"
                data-testid="model-backend-retry"
                onClick={() => askBackend(agentId)}
              >
                {t("composer.modelBackendRetry")}
              </button>
            ) : null}
          </div>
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
              onClick={() =>
                shown.vendor && onPickVendor ? onPickVendor(shown.provider, model.id) : onPick(ref)
              }
            >
              <span className="composer__command-name">
                {model.name ?? model.id}
                {selected ? " ✓" : ""}
              </span>
              <span className="composer__command-desc">{ref}</span>
            </button>
          );
        })}
        {vendorState && vendorState.state !== "unavailable" ? (
          // What a pick does: the conversation moves, and what was said goes with it.
          <div className="composer__picker-note" data-testid="model-backend-move-hint">
            {t("composer.modelBackendMoveHint", { backend: agent?.label ?? agentId ?? "" })}
          </div>
        ) : null}
      </div>
      {onKaijibot && catalog.status === "ready" && catalog.rule.kind === "favorites" ? (
        <div className="composer__picker-note">
          {t("composer.modelPickerFavorites", { n: String(catalog.rule.count) })}
        </div>
      ) : null}
      {onKaijibot && catalog.status === "ready" && catalog.rule.kind === "activated" ? (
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
