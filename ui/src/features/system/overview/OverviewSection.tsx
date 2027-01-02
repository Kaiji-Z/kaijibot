import { useEffect, useState, useSyncExternalStore } from "react";
import { appRouter } from "../../../app/router.ts";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { useI18n } from "../../../i18n/index.ts";
import {
  fetchHealthSummary,
  type ChannelHealthView,
  type HealthSummaryView,
} from "../../../rpc/health.ts";
import {
  fetchCognitiveStatus,
  fetchMemoryDoctorStatus,
  type CognitiveStatus,
  type MemoryDoctorStatus,
} from "../../../rpc/system-data.ts";
import { useStores } from "../../../state/stores-context.tsx";
import { memoryStateOf } from "./memory-state.ts";

// 系统 › 概览 (§5.9): the gateway's health at a glance — server version, channels with their
// state, agents with session counts, the session total, plus the subsystem strip (T5.5: the
// old settings status page's cognitive + memory-doctor probes, and the live presence count
// from the presence event stream). The memory row reads through memory-state.ts: a sentence a
// person can act on, never the gateway's raw error. Each channel's state is worded from what
// the health map carries for it (rpc/health.ts), never a raw word — and an empty list says what
// it is: no instance reported, not a claim about the config (2027-01-02, the operator).

/** Where 「配置 Embedding 模型」 lands: the config form searched for the word — the provider,
 *  the remote key and URL and the model come first among the matches (2027-01-02, lab). The
 *  form brings that first field into view; the ancestors' help texts stand over it otherwise. */
const EMBEDDING_SETUP_QUERY = "embedding";

/** A channel's state in the page's words; a failing one reads as not running, and the reason
 *  follows it. A row that says nothing shows a dash. */
function channelWord(t: (key: string) => string, state: ChannelHealthView["state"]): string {
  switch (state) {
    case "running":
      return t("system.overview.channelRunning");
    case "unconfigured":
      return t("system.overview.channelUnconfigured");
    case "stopped":
    case "error":
      return t("system.overview.channelStopped");
    default:
      return "—";
  }
}

export function OverviewSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const stores = useStores();
  const presenceCount = useSyncExternalStore(
    stores.presence.subscribe,
    () => stores.presence.getState().count,
  );
  const [health, setHealth] = useState<HealthSummaryView | null>(null);
  const [cognitive, setCognitive] = useState<CognitiveStatus | null>(null);
  const [memory, setMemory] = useState<MemoryDoctorStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = () => {
    setError(null);
    setLoading(true);
    Promise.all([
      fetchHealthSummary((method, params) => connection.request(method, params)),
      fetchCognitiveStatus(connection.request).catch(() => null),
      fetchMemoryDoctorStatus(connection.request).catch(() => null),
    ])
      .then(([summary, nextCognitive, nextMemory]) => {
        setHealth(summary);
        setCognitive(nextCognitive);
        setMemory(nextMemory);
        if (!summary) {
          setError(t("system.overview.unavailable"));
        }
      })
      .catch((err: unknown) => setError(String(err).slice(0, 200)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (connection.status === "connected") {
      load();
    }
  }, [connection.status]);

  const version = connection.serverVersion;
  const memoryState = memoryStateOf(memory);

  return (
    <div className="system-section-body" data-testid="system-overview">
      <div className="system-kv">
        <span className="system-kv__label">{t("system.overview.version")}</span>
        <span className="system-kv__value" data-testid="overview-version">
          {version ?? "—"}
        </span>
      </div>
      {error ? (
        <p className="system-error" role="alert">
          {error}
        </p>
      ) : null}
      {!health && !error ? <p className="system-muted">{t("system.loading")}</p> : null}
      {health ? (
        <>
          <div className="system-kv">
            <span className="system-kv__label">{t("system.overview.sessions")}</span>
            <span className="system-kv__value" data-testid="overview-sessions">
              {String(health.sessionCount)}
            </span>
          </div>
          <div className="system-kv">
            <span className="system-kv__label">{t("system.overview.presence")}</span>
            <span className="system-kv__value" data-testid="overview-presence">
              {presenceCount === null
                ? "—"
                : t("system.overview.presenceCount", { count: String(presenceCount) })}
            </span>
          </div>
          <h3 className="system-group-title">{t("system.overview.subsystems")}</h3>
          <ul className="system-list" data-testid="overview-subsystems">
            <li className="system-list__row" data-testid="overview-cognitive">
              <span>{t("system.overview.cognitive")}</span>
              <span className="system-kv__value">
                {cognitive === null
                  ? "—"
                  : cognitive.enabled
                    ? t("system.overview.cognitiveOn", {
                        users: String(cognitive.users),
                        domains: String(cognitive.domains),
                        insights: String(cognitive.insights),
                      })
                    : t("system.overview.cognitiveOff")}
              </span>
            </li>
            <li
              className={`system-list__row${memoryState.kind === "ok" || memoryState.kind === "unknown" ? "" : " system-list__row--stack"}`}
              data-testid="overview-memory"
              data-memory={memoryState.kind}
            >
              <span>{t("system.overview.memory")}</span>
              <span className="system-kv__value">
                {memoryState.kind === "ok" ? (
                  t("system.overview.memoryOk", { provider: memoryState.provider })
                ) : memoryState.kind === "unconfigured" ? (
                  <span className="overview-memory__note">
                    {t("system.overview.memoryNoEmbedding")}{" "}
                    <button
                      type="button"
                      className="btn"
                      data-testid="overview-memory-setup"
                      onClick={() =>
                        appRouter.navigate("system", {
                          section: "config",
                          q: EMBEDDING_SETUP_QUERY,
                        })
                      }
                    >
                      {t("system.overview.memorySetup")}
                    </button>
                  </span>
                ) : memoryState.kind === "failed" ? (
                  <span className="overview-memory__note">
                    {t("system.overview.memoryFail", { error: memoryState.reason })}{" "}
                    <button
                      type="button"
                      className="btn"
                      data-testid="overview-memory-setup"
                      onClick={() =>
                        appRouter.navigate("system", {
                          section: "config",
                          q: EMBEDDING_SETUP_QUERY,
                        })
                      }
                    >
                      {t("system.overview.memorySetup")}
                    </button>
                  </span>
                ) : (
                  "—"
                )}
              </span>
            </li>
          </ul>
          <h3 className="system-group-title">{t("system.overview.channels")}</h3>
          <ul className="system-list" data-testid="overview-channels">
            {health.channels.length === 0 ? (
              <li className="system-list__row system-list__row--stack">
                <span className="system-kv__value overview-memory__note">
                  <span className="system-muted">{t("system.overview.noChannels")}</span>{" "}
                  <button
                    type="button"
                    className="btn"
                    data-testid="overview-channels-link"
                    onClick={() => appRouter.navigate("system", { section: "channels" })}
                  >
                    {t("system.overview.channelsLink")}
                  </button>
                </span>
              </li>
            ) : (
              health.channels.map((channel) => (
                <li
                  key={channel.id}
                  // A reason is a sentence: under the name, left-aligned (a phone's narrow
                  // column beside the name broke it into two right-aligned lines).
                  className={`system-list__row${channel.detail ? " system-list__row--stack" : ""}`}
                  data-testid={`overview-channel-${channel.id}`}
                  data-state={channel.state}
                >
                  <span>{channel.label}</span>
                  <span className="system-kv__value">
                    {channelWord(t, channel.state)}
                    {channel.detail ? ` — ${channel.detail}` : ""}
                  </span>
                </li>
              ))
            )}
          </ul>
          <h3 className="system-group-title">{t("system.overview.agents")}</h3>
          <ul className="system-list" data-testid="overview-agents">
            {health.agents.map((agent) => (
              <li key={agent.agentId} className="system-list__row">
                <span>
                  {agent.name ?? agent.agentId}
                  {agent.isDefault ? ` · ${t("home.defaultMark")}` : ""}
                </span>
                <span className="system-kv__value">
                  {t("system.overview.sessionCount", { count: String(agent.sessionCount) })}
                </span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="btn"
            data-testid="overview-refresh"
            disabled={loading}
            onClick={load}
          >
            {t("system.refresh")}
          </button>
        </>
      ) : null}
    </div>
  );
}
