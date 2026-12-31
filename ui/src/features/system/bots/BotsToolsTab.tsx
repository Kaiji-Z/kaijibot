import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import {
  normalizeToolName,
  nextOverrideLists,
  toolAllowedOf,
  type CatalogTool,
  type EntryToolOverrides,
} from "../../../domain/tool-policy.ts";
import { mainSessionKeyFor } from "../../../domain/ui-user.ts";
import { useI18n } from "../../../i18n/index.ts";
import {
  fetchAgentConfigContext,
  fetchToolsCatalog,
  fetchToolsEffective,
  patchAgentEntry,
  type AgentConfigContext,
  type EffectiveTools,
  type ToolCatalog,
} from "../../../rpc/system-data.ts";
import { useCurrentUiUser } from "../../../state/uiUserStore.ts";

// The bot tools tab (T5.2, the old Tools panel): profile + source, the live effective set for
// the bot's main session, profile preset buttons + Inherit, and the catalog groups with
// per-tool toggles that write alsoAllow/deny overrides. Enable All / Disable All / Reload /
// Save sit in the header, like the old panel.

/** A profile is named in the user's language by its id. The catalog's own labels are the
 *  gateway's English words (`PROFILE_OPTIONS`, src/agents/tool-catalog.ts); passed to `t()` as
 *  if they were keys they showed untranslated in the Chinese UI, and the translated names
 *  above were dead (review 2026-12-23). */
const PROFILE_LABEL_KEYS: Record<string, string> = {
  minimal: "bots.profileMinimal",
  coding: "bots.profileCoding",
  messaging: "bots.profileMessaging",
  full: "bots.profileFull",
};

const FALLBACK_PROFILES: ReadonlyArray<{ id: string; labelKey: string }> = Object.entries(
  PROFILE_LABEL_KEYS,
).map(([id, labelKey]) => ({ id, labelKey }));

function overridesOf(context: AgentConfigContext | null): EntryToolOverrides {
  const tools = context?.entry?.tools;
  if (!tools || typeof tools !== "object") {
    return {};
  }
  const record = tools as EntryToolOverrides;
  return {
    profile: typeof record.profile === "string" ? record.profile : undefined,
    allow: Array.isArray(record.allow) ? record.allow : undefined,
    alsoAllow: Array.isArray(record.alsoAllow) ? record.alsoAllow : undefined,
    deny: Array.isArray(record.deny) ? record.deny : undefined,
  };
}

export function BotsToolsTab({ agentId }: { agentId: string }) {
  const { t } = useI18n();
  const currentUser = useCurrentUiUser();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [catalog, setCatalog] = useState<ToolCatalog>({});
  const [effective, setEffective] = useState<EffectiveTools | null>(null);
  const [context, setContext] = useState<AgentConfigContext | null>(null);
  const [overrides, setOverrides] = useState<EntryToolOverrides>({});
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = () => {
    setLoading(true);
    setError(null);
    Promise.all([
      fetchToolsCatalog(request, agentId),
      fetchAgentConfigContext(request, agentId),
      fetchToolsEffective(request, agentId, mainSessionKeyFor(agentId, currentUser)).catch(
        () => null,
      ),
    ])
      .then(([nextCatalog, nextContext, nextEffective]) => {
        setCatalog(nextCatalog);
        setContext(nextContext);
        setEffective(nextEffective);
        setOverrides(overridesOf(nextContext));
        setDirty(false);
      })
      .catch((cause: unknown) => setError(String(cause).slice(0, 200)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!connected) {
      return;
    }
    reload();
  }, [agentId, connected, request, currentUser]);

  const groups = catalog.groups ?? [];
  const tools: CatalogTool[] = groups.flatMap((group) => group.tools);
  const profiles = catalog.profiles?.length
    ? catalog.profiles.map((profile) => ({
        id: profile.id,
        // A profile this build has no name for shows the catalog's own label.
        labelKey: PROFILE_LABEL_KEYS[profile.id] ?? profile.label,
      }))
    : FALLBACK_PROFILES.map((profile) => ({ ...profile }));
  const profile =
    overrides.profile ?? (context?.globalTools?.profile as string | undefined) ?? "full";
  const profileSource = overrides.profile
    ? t("bots.toolsSourceAgent")
    : context?.globalTools?.profile
      ? t("bots.toolsSourceGlobal")
      : t("bots.toolsSourceDefault");
  const inheritedProfile = context?.globalTools?.profile as string | undefined;
  const enabledCount = tools.filter((tool) =>
    toolAllowedOf(tool, overrides, inheritedProfile),
  ).length;
  const editable = Boolean(context?.snapshot) && !busy;

  const apply = (next: EntryToolOverrides) => {
    setOverrides(next);
    setDirty(true);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await patchAgentEntry(request, agentId, (entry) => {
        const current = entry.tools;
        // A cleared key goes out as explicit null (the merge patch deletes it): an absent
        // key never removed the saved value, and an empty array merges as a no-op — that is
        // how "Inherit" and "Enable all" silently did nothing (review finding).
        entry.tools = {
          ...(overrides.profile
            ? { profile: overrides.profile }
            : current?.profile !== undefined
              ? { profile: null }
              : {}),
          ...(overrides.allow?.length
            ? { allow: overrides.allow }
            : current?.allow !== undefined
              ? { allow: null }
              : {}),
          ...(overrides.alsoAllow?.length
            ? { alsoAllow: overrides.alsoAllow }
            : current?.alsoAllow !== undefined
              ? { alsoAllow: null }
              : {}),
          ...(overrides.deny?.length
            ? { deny: overrides.deny }
            : current?.deny !== undefined
              ? { deny: null }
              : {}),
        };
      });
      reload();
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setBusy(false);
    }
  };

  const setAll = (enabled: boolean) => {
    if (enabled) {
      apply({ ...overrides, profile: overrides.profile, allow: ["*"], deny: [], alsoAllow: [] });
      return;
    }
    const all = tools.map((tool) => normalizeToolName(tool.id));
    apply({
      ...overrides,
      profile: overrides.profile,
      allow: [],
      alsoAllow: [],
      deny: all.length > 0 ? all : ["*"],
    });
  };

  return (
    <div className="bots-tools" data-testid="bots-tools">
      <div className="bots-tools__header">
        <span className="bots-tools__count">
          {t("bots.toolsEnabledCount", { on: String(enabledCount), all: String(tools.length) })}
        </span>
        <div className="bots-tools__actions">
          <button
            type="button"
            className="btn"
            data-testid="bots-tools-enable-all"
            disabled={!editable}
            onClick={() => setAll(true)}
          >
            {t("bots.toolsEnableAll")}
          </button>
          <button
            type="button"
            className="btn"
            data-testid="bots-tools-disable-all"
            disabled={!editable}
            onClick={() => setAll(false)}
          >
            {t("bots.toolsDisableAll")}
          </button>
          <button
            type="button"
            className="btn"
            data-testid="bots-tools-reload"
            disabled={loading || busy}
            onClick={reload}
          >
            {t("bots.toolsReload")}
          </button>
          <button
            type="button"
            className="btn btn--primary"
            data-testid="bots-tools-save"
            disabled={!dirty || busy || !context?.snapshot}
            onClick={() => void save()}
          >
            {t("action.save")}
          </button>
        </div>
      </div>
      {error ? (
        <p className="composer__error" role="alert">
          {error}
        </p>
      ) : null}
      {loading && groups.length === 0 ? (
        <p className="system-empty">{t("action.loading")}</p>
      ) : null}

      <div className="bots-kv-grid">
        <div className="bots-kv">
          <span className="bots-kv__label">{t("bots.toolsProfile")}</span>
          <span className="bots-kv__value mono">{profile}</span>
        </div>
        <div className="bots-kv">
          <span className="bots-kv__label">{t("bots.toolsSource")}</span>
          <span className="bots-kv__value">{profileSource}</span>
        </div>
      </div>

      <div className="bots-tools__section">
        <span className="bots-kv__label">{t("bots.toolsEffective")}</span>
        {effective?.groups?.length ? (
          effective.groups.map((group) => (
            <div key={group.label} className="bots-tools__group">
              <span className="bots-tools__group-label">{group.label}</span>
              <div className="bots-tools__list">
                {group.tools.map((tool) => (
                  <div key={tool.label} className="bots-tools__row">
                    <span className="bots-tools__tool">
                      <span className="bots-tools__tool-name">{tool.label}</span>
                      <span className="bots-tools__tool-desc">{tool.description}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))
        ) : (
          <p className="system-empty">{t("bots.toolsEffectiveEmpty")}</p>
        )}
      </div>

      <div className="bots-tools__section">
        <span className="bots-kv__label">{t("bots.toolsPresets")}</span>
        <div className="bots-tools__presets">
          {profiles.map((option) => (
            <button
              key={option.id}
              type="button"
              className={`btn${profile === option.id ? " is-active" : ""}`}
              data-testid={`bots-tools-preset-${option.id}`}
              disabled={!editable}
              onClick={() => apply({ ...overrides, profile: option.id, allow: [] })}
            >
              {t(option.labelKey)}
            </button>
          ))}
          <button
            type="button"
            className="btn"
            data-testid="bots-tools-preset-inherit"
            disabled={!editable}
            onClick={() => apply({ ...overrides, profile: undefined, allow: [] })}
          >
            {t("bots.toolsInherit")}
          </button>
        </div>
      </div>

      <div className="bots-tools__section">
        {groups.map((group) => (
          <div key={group.id} className="bots-tools__group">
            <span className="bots-tools__group-label">
              {group.label}
              {group.source === "plugin" && group.pluginId ? ` · plugin:${group.pluginId}` : ""}
            </span>
            <div className="bots-tools__list">
              {group.tools.map((tool) => {
                const allowed = toolAllowedOf(tool, overrides, inheritedProfile);
                return (
                  <div key={tool.id} className="bots-tools__row">
                    <span className="bots-tools__tool">
                      <span className="bots-tools__tool-name mono">{tool.label}</span>
                      <span className="bots-tools__tool-desc">{tool.description}</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={allowed}
                      disabled={!editable}
                      data-testid={`bots-tool-toggle-${normalizeToolName(tool.id)}`}
                      onChange={(event) =>
                        apply({
                          ...overrides,
                          ...nextOverrideLists(
                            overrides,
                            tools,
                            tool.id,
                            event.target.checked,
                            inheritedProfile,
                          ),
                        })
                      }
                    />
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
