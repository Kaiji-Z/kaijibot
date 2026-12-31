import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { useI18n } from "../../../i18n/index.ts";
import {
  fetchCorrectionUsers,
  fetchCorrections,
  fetchEvolutionAudit,
  fetchEvolutionRecords,
  fetchInsights,
  fetchPersonaDetail,
  fetchPersonaList,
  submitInsightFeedback,
  type EvolutionAuditView,
  type EvolutionRecordView,
  type PersonaAgentList,
  type PersonaUser,
} from "../../../rpc/system-data.ts";
import { useCurrentUiUser } from "../../../state/uiUserStore.ts";

// 系统 › 认知 (T5.3, the old cognitive/insights/evolution/corrections tabs): four sub-tabs
// under one shared user picker (persona.list drives persona/insights/evolution; corrections
// keeps its own corrections.users picker like the old page). When the gateway answers any of
// these with UNAVAILABLE (cognitive.enabled false) every tab shows the same explainer card
// with the raw error and the enable hint — never a blank page.

type CognitiveTab = "persona" | "insights" | "evolution" | "corrections";

const TABS: readonly { id: CognitiveTab; labelKey: string }[] = [
  { id: "persona", labelKey: "cognitive.tabPersona" },
  { id: "insights", labelKey: "cognitive.tabInsights" },
  { id: "evolution", labelKey: "cognitive.tabEvolution" },
  { id: "corrections", labelKey: "cognitive.tabCorrections" },
];

const COMM_STYLE_KEYS: readonly [string, string][] = [
  ["formality", "cognitive.styleFormality"],
  ["verbosity", "cognitive.styleVerbosity"],
  ["technicalLevel", "cognitive.styleTechnical"],
  ["preferredLanguage", "cognitive.styleLanguage"],
];

function shortError(cause: unknown): string {
  return String(cause)
    .replace(/^Error:\s*/, "")
    .slice(0, 220);
}

function formatTime(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return "—";
  }
  return new Date(value).toLocaleString();
}

function DisabledCard({ error }: { error: string }) {
  const { t } = useI18n();
  return (
    <div className="cognitive-disabled" data-testid="cognitive-disabled-card">
      <p className="cognitive-disabled__title">{t("cognitive.disabledTitle")}</p>
      <p className="cognitive-disabled__error">{error}</p>
      <p className="cognitive-disabled__hint">{t("cognitive.disabledHint")}</p>
    </div>
  );
}

function Select({
  testid,
  value,
  onChange,
  options,
}: {
  testid: string;
  value: string;
  onChange: (next: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <select data-testid={testid} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function userLabel(user: PersonaUser): string {
  return user.displayName || user.userId;
}

// U4 (.goal/SPEC-needs-you-activity.md §3): the page opens on the current Control UI user (the
// person picked at the entrance, U3), not on the first user in the list. When the current user
// has no profile yet they stay selected — the page says so, rather than showing someone else's.
function pickInitialTarget(
  agents: PersonaAgentList[],
  currentUserId: string | undefined,
): { agentId: string; userId: string } {
  const first = agents[0];
  if (!currentUserId) {
    return { agentId: first?.agentId ?? "", userId: first?.users[0]?.userId ?? "" };
  }
  const agentWithUser = agents.find((agent) =>
    agent.users.some((user) => user.userId === currentUserId),
  );
  return { agentId: agentWithUser?.agentId ?? first?.agentId ?? "", userId: currentUserId };
}

/** The user to select after an agent change: the current user when that agent knows them. */
function pickUserForAgent(
  agent: PersonaAgentList | undefined,
  currentUserId: string | undefined,
): string {
  if (currentUserId && agent?.users.some((user) => user.userId === currentUserId)) {
    return currentUserId;
  }
  return agent?.users[0]?.userId ?? currentUserId ?? "";
}

/** The options of a user picker; the current Control UI user is listed when the data has no
 * entry for them yet, so the picker never shows a blank selection. */
function withCurrentUserOption(
  options: { value: string; label: string }[],
  currentUiUser: { id: string; name: string } | null,
): { value: string; label: string }[] {
  if (!currentUiUser || options.some((option) => option.value === currentUiUser.id)) {
    return options;
  }
  return [{ value: currentUiUser.id, label: currentUiUser.name }, ...options];
}

export function CognitiveSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const currentUiUser = useCurrentUiUser();
  const currentUserId = currentUiUser?.id;
  const [tab, setTab] = useState<CognitiveTab>("persona");
  const [disabledError, setDisabledError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [agents, setAgents] = useState<PersonaAgentList[]>([]);
  const [agentId, setAgentId] = useState("");
  const [userId, setUserId] = useState("");
  // Corrections has its own picker (corrections.users), like the old page.
  const [corrAgentId, setCorrAgentId] = useState("");
  const [corrUserId, setCorrUserId] = useState("");
  const [corrUsers, setCorrUsers] = useState<string[]>([]);
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [insights, setInsights] = useState<Record<string, unknown>[]>([]);
  const [records, setRecords] = useState<EvolutionRecordView[]>([]);
  const [audit, setAudit] = useState<EvolutionAuditView[]>([]);
  const [corrections, setCorrections] = useState<Record<string, unknown>[]>([]);
  const [feedbackBusy, setFeedbackBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!connected) {
      return;
    }
    setLoading(true);
    setDisabledError(null);
    fetchPersonaList(request)
      .then((list) => {
        setAgents(list);
        const initial = pickInitialTarget(list, currentUserId);
        setAgentId(initial.agentId);
        setUserId(initial.userId);
        if (initial.agentId) {
          setCorrAgentId(initial.agentId);
        }
      })
      .catch((cause: unknown) => setDisabledError(shortError(cause)))
      .finally(() => setLoading(false));
  }, [connected, request, currentUserId]);

  useEffect(() => {
    if (!connected || disabledError) {
      return;
    }
    // Stale-response guard: switching user (slow persona.detail) then another user must not
    // let the slower response overwrite the newer one's state (review finding).
    let cancelled = false;
    if (tab === "persona" && agentId && userId) {
      setLoading(true);
      fetchPersonaDetail(request, agentId, userId)
        .then((next) => {
          if (!cancelled) {
            setDetail(next);
          }
        })
        .catch((cause: unknown) => {
          if (!cancelled) {
            setActionError(shortError(cause));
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
    }
    if (tab === "insights" && agentId && userId) {
      setLoading(true);
      fetchInsights(request, agentId, userId)
        .then((next) => {
          if (!cancelled) {
            setInsights(next);
          }
        })
        .catch((cause: unknown) => {
          if (!cancelled) {
            setActionError(shortError(cause));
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
    }
    if (tab === "evolution" && agentId && userId) {
      setLoading(true);
      Promise.all([
        fetchEvolutionRecords(request, agentId, userId),
        fetchEvolutionAudit(request).catch(() => []),
      ])
        .then(([nextRecords, nextAudit]) => {
          if (!cancelled) {
            setRecords(nextRecords);
            setAudit(nextAudit);
          }
        })
        .catch((cause: unknown) => {
          if (!cancelled) {
            setActionError(shortError(cause));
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
    }
    if (tab === "corrections" && corrAgentId) {
      setLoading(true);
      setCorrUsers([]);
      setCorrections([]);
      fetchCorrectionUsers(request, corrAgentId)
        .then((userIds) => {
          if (!cancelled) {
            setCorrUsers(userIds);
            setCorrUserId(
              currentUserId && userIds.includes(currentUserId)
                ? currentUserId
                : (currentUserId ?? userIds[0] ?? ""),
            );
          }
        })
        .catch((cause: unknown) => {
          if (!cancelled) {
            setActionError(shortError(cause));
          }
        })
        .finally(() => {
          if (!cancelled) {
            setLoading(false);
          }
        });
    }
    return () => {
      cancelled = true;
    };
  }, [connected, disabledError, tab, agentId, userId, corrAgentId, currentUserId]);

  useEffect(() => {
    if (!connected || disabledError || tab !== "corrections" || !corrAgentId || !corrUserId) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetchCorrections(request, corrAgentId, corrUserId)
      .then((next) => {
        if (!cancelled) {
          setCorrections(next);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setActionError(shortError(cause));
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
  }, [connected, disabledError, tab, corrAgentId, corrUserId]);

  const sendFeedback = async (id: string, feedback: string) => {
    if (!agentId || !userId) {
      return;
    }
    setFeedbackBusy(id);
    setActionError(null);
    try {
      await submitInsightFeedback(request, agentId, userId, id, feedback);
      setInsights(await fetchInsights(request, agentId, userId));
    } catch (cause) {
      setActionError(shortError(cause));
    } finally {
      setFeedbackBusy(null);
    }
  };

  const identity = (detail?.identity ?? null) as Record<string, unknown> | null;
  const rapport = (detail?.rapport ?? null) as Record<string, unknown> | null;
  const domains = (detail?.domains ?? null) as Record<string, Record<string, unknown>> | null;
  const lifecycle = (detail?.lifecycle ?? null) as Record<string, unknown> | null;
  const style = (identity?.communicationStyle ?? null) as Record<string, unknown> | null;
  const expertDomains = Array.isArray(identity?.expertDomains)
    ? (identity?.expertDomains as string[])
    : [];
  const recentFocus = Array.isArray(detail?.recentFocus) ? (detail?.recentFocus as string[]) : [];
  const domainNames = Object.keys(domains ?? {}).toSorted((a, b) => a.localeCompare(b));

  return (
    <div className="cognitive-section" data-testid="system-cognitive">
      <div className="cognitive-tabs" data-testid="cognitive-tabs" role="tablist">
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={entry.id === tab}
            className={entry.id === tab ? "cognitive-tab cognitive-tab--on" : "cognitive-tab"}
            data-testid={`cognitive-tab-${entry.id}`}
            onClick={() => {
              setTab(entry.id);
              setActionError(null);
            }}
          >
            {t(entry.labelKey)}
          </button>
        ))}
      </div>

      {disabledError ? <DisabledCard error={disabledError} /> : null}

      {!disabledError && (tab === "persona" || tab === "insights" || tab === "evolution") ? (
        <div className="cognitive-picker">
          <Select
            testid="cognitive-agent-select"
            value={agentId}
            onChange={(next) => {
              setAgentId(next);
              setUserId(
                pickUserForAgent(
                  agents.find((agent) => agent.agentId === next),
                  currentUserId,
                ),
              );
            }}
            options={agents.map((agent) => ({ value: agent.agentId, label: agent.agentId }))}
          />
          <Select
            testid="cognitive-user-select"
            value={userId}
            onChange={setUserId}
            options={withCurrentUserOption(
              (agents.find((agent) => agent.agentId === agentId)?.users ?? []).map((user) => ({
                value: user.userId,
                label: userLabel(user),
              })),
              currentUiUser,
            )}
          />
          <button
            type="button"
            className="btn"
            data-testid="cognitive-reload"
            onClick={() => {
              setActionError(null);
              if (tab === "persona" && agentId && userId) {
                fetchPersonaDetail(request, agentId, userId)
                  .then(setDetail)
                  .catch(() => undefined);
              } else if (tab === "insights" && agentId && userId) {
                fetchInsights(request, agentId, userId)
                  .then(setInsights)
                  .catch(() => undefined);
              } else if (tab === "evolution" && agentId && userId) {
                void Promise.all([
                  fetchEvolutionRecords(request, agentId, userId),
                  fetchEvolutionAudit(request).catch(() => []),
                ])
                  .then(([nextRecords, nextAudit]) => {
                    setRecords(nextRecords);
                    setAudit(nextAudit);
                  })
                  .catch((cause: unknown) => setActionError(shortError(cause)));
              }
            }}
          >
            {t("system.refresh")}
          </button>
        </div>
      ) : null}

      {actionError ? <p className="cognitive-error">{actionError}</p> : null}
      {loading && !disabledError ? (
        <p className="cognitive-loading">{t("system.loading")}</p>
      ) : null}

      {!disabledError && tab === "persona" ? (
        detail ? (
          <div className="cognitive-detail" data-testid="persona-detail">
            <div className="cognitive-card" data-testid="persona-identity">
              <h3 className="cognitive-card__title">{t("cognitive.identityTitle")}</h3>
              <p className="cognitive-kv">
                <span>{t("cognitive.displayName")}</span>
                <strong>{String(identity?.displayName ?? "—")}</strong>
              </p>
              <p className="cognitive-kv">
                <span>{t("cognitive.primaryLanguage")}</span>
                <strong>{String(identity?.primaryLanguage ?? "—")}</strong>
              </p>
              {style ? (
                <div className="cognitive-pills">
                  {COMM_STYLE_KEYS.map(([field, key]) => (
                    <span key={field} className="cognitive-pill">
                      {t(key, { value: String(style[field] ?? "—") })}
                    </span>
                  ))}
                </div>
              ) : null}
              {expertDomains.length > 0 ? (
                <div className="cognitive-chips">
                  {expertDomains.map((domain) => (
                    <span key={domain} className="cognitive-chip">
                      {domain}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            {rapport ? (
              <div className="cognitive-card" data-testid="persona-trust">
                <h3 className="cognitive-card__title">{t("cognitive.trustTitle")}</h3>
                <div className="cognitive-trustbar" aria-label={t("cognitive.trustScore")}>
                  <div
                    className="cognitive-trustbar__fill"
                    style={{ width: `${Math.round(Number(rapport.trustScore ?? 0) * 100)}%` }}
                  />
                </div>
                <p className="cognitive-kv">
                  <span>{t("cognitive.trustScore")}</span>
                  <strong>{Number(rapport.trustScore ?? 0).toFixed(2)}</strong>
                </p>
                <p className="cognitive-kv">
                  <span>{t("cognitive.totalExchanges")}</span>
                  <strong>{String(rapport.totalExchanges ?? 0)}</strong>
                </p>
                <p className="cognitive-kv">
                  <span>{t("cognitive.avgResponseLength")}</span>
                  <strong>{String(rapport.avgResponseLength ?? 0)}</strong>
                </p>
                <p className="cognitive-kv">
                  <span>{t("cognitive.selfDisclosure")}</span>
                  <strong>{Math.round(Number(rapport.selfDisclosureLevel ?? 0) * 100)}%</strong>
                </p>
              </div>
            ) : null}

            {domains && domainNames.length > 0 ? (
              <div className="cognitive-card" data-testid="persona-domains">
                <h3 className="cognitive-card__title">{t("cognitive.domainsTitle")}</h3>
                {domainNames.map((name) => {
                  const node = domains[name];
                  const keyInsights = Array.isArray(node.keyInsights)
                    ? (node.keyInsights as string[])
                    : [];
                  const extra = keyInsights.length - 3;
                  return (
                    <div key={name} className="cognitive-domain">
                      <p className="cognitive-domain__head">
                        <strong>{name}</strong>
                        {node.phase ? (
                          <span className="cognitive-pill cognitive-pill--phase">
                            {String(node.phase)}
                          </span>
                        ) : null}
                      </p>
                      <p className="cognitive-domain__meta">
                        {t("cognitive.depth", { value: String(node.depth ?? 0) })} ·{" "}
                        {t("cognitive.mentions", { value: String(node.recurrence ?? 0) })} ·{" "}
                        {t("cognitive.lastMentioned", { time: formatTime(node.lastMentioned) })}
                      </p>
                      {keyInsights.length > 0 ? (
                        <ul className="cognitive-domain__insights">
                          {keyInsights.slice(0, 3).map((insight, index) => (
                            <li key={index}>{insight}</li>
                          ))}
                        </ul>
                      ) : null}
                      {extra > 0 ? (
                        <p className="cognitive-domain__more">
                          {t("cognitive.moreInsights", { count: String(extra) })}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            <div className="cognitive-card" data-testid="persona-focus">
              <h3 className="cognitive-card__title">{t("cognitive.focusTitle")}</h3>
              {recentFocus.length > 0 ? (
                <div className="cognitive-chips">
                  {recentFocus.map((focus, index) => (
                    <span key={index} className="cognitive-chip">
                      {focus}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="cognitive-empty-line">{t("cognitive.noFocus")}</p>
              )}
            </div>

            {lifecycle ? (
              <div className="cognitive-card" data-testid="persona-lifecycle">
                <h3 className="cognitive-card__title">{t("cognitive.lifecycleTitle")}</h3>
                <p className="cognitive-kv">
                  <span>{t("cognitive.stage")}</span>
                  <span className="cognitive-pill">{String(lifecycle.stage ?? "—")}</span>
                </p>
                <p className="cognitive-kv">
                  <span>{t("cognitive.lastActive")}</span>
                  <strong>{formatTime(lifecycle.lastActiveAt)}</strong>
                </p>
                <p className="cognitive-kv">
                  <span>{t("cognitive.activeDays")}</span>
                  <strong>{String(lifecycle.totalActiveDays ?? 0)}</strong>
                </p>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="cognitive-empty" data-testid="persona-empty">
            {userId ? t("cognitive.personaEmpty") : t("cognitive.noUsers")}
          </p>
        )
      ) : null}

      {!disabledError && tab === "insights" ? (
        <div className="cognitive-list" data-testid="insight-list">
          {insights.length === 0 ? (
            <p className="cognitive-empty">
              {userId ? t("cognitive.insightsEmpty") : t("cognitive.noUsers")}
            </p>
          ) : (
            insights.map((insight, index) => {
              const id = String(insight.id ?? `insight-${index}`);
              const feedback = typeof insight.feedback === "string" ? insight.feedback : null;
              return (
                <article
                  key={id}
                  className={feedback ? `insight-card insight-card--${feedback}` : "insight-card"}
                  data-testid="insight-card"
                >
                  <p className="insight-card__text">{String(insight.content ?? "")}</p>
                  <p className="insight-card__meta">
                    {insight.resolvedMode ? (
                      <span className="cognitive-pill">{String(insight.resolvedMode)}</span>
                    ) : null}
                    <span className="insight-card__time">{formatTime(insight.generatedAt)}</span>
                    {feedback ? (
                      <span className={`insight-card__feedback is-${feedback}`}>
                        {t(`cognitive.feedbackState.${feedback}`)}
                      </span>
                    ) : null}
                  </p>
                  <div className="insight-card__actions">
                    <button
                      type="button"
                      className="btn"
                      disabled={feedbackBusy === id}
                      data-testid="insight-feedback-up"
                      onClick={() => void sendFeedback(id, "positive")}
                    >
                      👍 {t("cognitive.feedbackUp")}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={feedbackBusy === id}
                      data-testid="insight-feedback-down"
                      onClick={() => void sendFeedback(id, "negative")}
                    >
                      👎 {t("cognitive.feedbackDown")}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={feedbackBusy === id}
                      data-testid="insight-feedback-neutral"
                      onClick={() => void sendFeedback(id, "neutral")}
                    >
                      {t("cognitive.feedbackNeutral")}
                    </button>
                  </div>
                </article>
              );
            })
          )}
        </div>
      ) : null}

      {!disabledError && tab === "evolution" ? (
        <div className="cognitive-evolution" data-testid="evolution-panel">
          <div className="cognitive-card" data-testid="evolution-records">
            <h3 className="cognitive-card__title">{t("cognitive.recordsTitle")}</h3>
            {records.length === 0 ? (
              <p className="cognitive-empty">
                {userId ? t("cognitive.recordsEmpty") : t("cognitive.noUsers")}
              </p>
            ) : (
              records.map((record) => (
                <div key={record.id} className="cognitive-record">
                  <p className="cognitive-record__head">
                    <strong>{record.skillName ?? t("cognitive.recordNoDraft")}</strong>
                    {record.domain ? <span className="cognitive-pill">{record.domain}</span> : null}
                  </p>
                  <p className="cognitive-record__text">
                    {record.description ?? record.taskSummary}
                  </p>
                  <p className="cognitive-record__time">{formatTime(record.timestamp)}</p>
                </div>
              ))
            )}
          </div>
          <div className="cognitive-card" data-testid="evolution-audit">
            <h3 className="cognitive-card__title">{t("cognitive.auditTitle")}</h3>
            {audit.length === 0 ? (
              <p className="cognitive-empty">{t("cognitive.auditEmpty")}</p>
            ) : (
              audit.map((entry, index) => (
                <p key={entry.id || index} className="cognitive-audit-line">
                  <span className="cognitive-pill">{entry.operation}</span> {entry.target} ·{" "}
                  {formatTime(entry.timestamp)}
                </p>
              ))
            )}
          </div>
        </div>
      ) : null}

      {!disabledError && tab === "corrections" ? (
        <div className="cognitive-corrections" data-testid="corrections-panel">
          <div className="cognitive-picker">
            <Select
              testid="cognitive-corr-agent-select"
              value={corrAgentId}
              onChange={(next) => {
                setCorrAgentId(next);
                setCorrUserId("");
              }}
              options={agents.map((agent) => ({ value: agent.agentId, label: agent.agentId }))}
            />
            <Select
              testid="cognitive-corr-user-select"
              value={corrUserId}
              onChange={setCorrUserId}
              options={withCurrentUserOption(
                corrUsers.map((id) => ({ value: id, label: id })),
                currentUiUser,
              )}
            />
          </div>
          {corrections.length === 0 ? (
            <p className="cognitive-empty" data-testid="corrections-empty">
              {corrUserId ? t("cognitive.correctionsEmpty") : t("cognitive.noUsers")}
            </p>
          ) : (
            corrections.map((record, index) => (
              <article
                key={String(record.id ?? index)}
                className="correction-card"
                data-testid="correction-card"
              >
                <p className="correction-card__head">
                  <span className="cognitive-pill">{String(record.domain ?? "—")}</span>
                  {typeof record.reinforcedCount === "number" && record.reinforcedCount > 0 ? (
                    <span className="correction-card__count">
                      {t("cognitive.reinforced", { count: String(record.reinforcedCount) })}
                    </span>
                  ) : null}
                </p>
                <p className="correction-card__line">
                  <span>{t("cognitive.mistake")}</span>
                  {String(record.mistake ?? "")}
                </p>
                <p className="correction-card__line">
                  <span>{t("cognitive.correction")}</span>
                  {String(record.correction ?? "")}
                </p>
              </article>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
