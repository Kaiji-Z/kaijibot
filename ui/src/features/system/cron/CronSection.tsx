import { useEffect, useRef, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import { fetchConfigSnapshot } from "../../../rpc/config.ts";
import {
  addCronJob,
  fetchAgentsList,
  fetchCronJobs,
  fetchCronRuns,
  fetchCronStatus,
  fetchModelsCatalog,
  removeCronJob,
  runCronJob,
  updateCronJob,
  type CronJob,
  type CronRunEntry,
  type CronStatusResult,
} from "../../../rpc/system-data.ts";
import { CronForm, buildCronJobBody, formatCronSchedule, type CronFormState } from "./CronForm.tsx";
import { describeSchedule } from "./schedule-text.ts";

// 系统 › 定时任务 (T5.4, the old cron tab): the status strip (enabled state, job count, next
// wake, refresh), the all/enabled/disabled filter pills, the query search, job cards with the
// enable toggle, expandable details and recent runs (cron.runs), and the actions run-now /
// edit / clone / remove. 新建 opens the form sheet (also used for edit and clone). The run
// link opens the run's session on the owning bot's page. A card says its schedule in words
// (schedule-text.ts, 2027-01-01) and keeps the expression in its detail.

function relative(ms: number | undefined): string {
  if (typeof ms !== "number" || ms <= 0) {
    return "—";
  }
  const minutes = Math.round((ms - Date.now()) / 60_000);
  // A time in the past keeps its sign: 「-12m」 is a run that was due, 「12m」 one to come.
  const size = Math.abs(minutes);
  const sign = minutes < 0 ? "-" : "";
  if (size < 1) {
    return "now";
  }
  if (size < 120) {
    return `${sign}${size}m`;
  }
  return `${sign}${Math.round(size / 60)}h`;
}

type Filter = "all" | "enabled" | "disabled";

export function CronSection() {
  const { t, locale } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [status, setStatus] = useState<CronStatusResult | null>(null);
  const [jobs, setJobs] = useState<CronJob[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [agents, setAgents] = useState<{ id: string }[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [channels, setChannels] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [runs, setRuns] = useState<Record<string, CronRunEntry[]>>({});
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<{ job: CronJob | null; clone: boolean } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState<CronJob | null>(null);
  const listTokenRef = useRef(0);

  const shortError = (cause: unknown) =>
    String(cause)
      .replace(/^Error:\s*/, "")
      .slice(0, 220);

  const loadJobs = (nextFilter: Filter, nextQuery: string, offset?: number) => {
    setLoading(true);
    setError(null);
    // Only the newest list request may land: two quick filter clicks used to let the slower
    // answer win, and the list showed jobs of a filter that was no longer active (review
    // 2026-12-23).
    const token = ++listTokenRef.current;
    fetchCronJobs(request, {
      enabled: nextFilter,
      query: nextQuery.trim() || undefined,
      offset,
      limit: 50,
    })
      .then((page) => {
        if (listTokenRef.current !== token) {
          return;
        }
        setJobs(offset ? (prev) => [...prev, ...page.jobs] : page.jobs);
        setHasMore(page.hasMore);
        setNextOffset(page.nextOffset);
      })
      .catch((cause: unknown) => {
        if (listTokenRef.current === token) {
          setError(shortError(cause));
        }
      })
      .finally(() => {
        if (listTokenRef.current === token) {
          setLoading(false);
        }
      });
  };

  useEffect(() => {
    if (!connected) {
      return;
    }
    fetchCronStatus(request)
      .then(setStatus)
      .catch(() => undefined);
    loadJobs("all", "");
    fetchAgentsList(request)
      .then((list) => setAgents(list.agents.map((agent) => ({ id: agent.id }))))
      .catch(() => undefined);
    fetchModelsCatalog(request)
      .then((models) => setModels(models.map((model) => `${model.provider}/${model.id}`)))
      .catch(() => undefined);
    fetchConfigSnapshot(request)
      .then((snapshot) => {
        const raw = snapshot.resolved as {
          agents?: { list?: Array<{ bindings?: Record<string, unknown> }> };
        };
        const found = new Set<string>();
        for (const entry of raw.agents?.list ?? []) {
          for (const channel of Object.keys(entry.bindings ?? {})) {
            found.add(channel);
          }
        }
        setChannels([...found]);
      })
      .catch(() => undefined);
  }, [connected, request]);

  const refreshAll = () => {
    fetchCronStatus(request)
      .then(setStatus)
      .catch(() => undefined);
    loadJobs(filter, query);
    setExpanded(null);
    setRuns({});
  };

  const toggle = (job: CronJob, enabled: boolean) => {
    setError(null);
    updateCronJob(request, job.id, { enabled })
      .then(() => loadJobs(filter, query))
      .catch((cause: unknown) => setError(shortError(cause)));
  };

  const runNow = (job: CronJob) => {
    setError(null);
    runCronJob(request, job.id)
      .then(() => loadJobs(filter, query))
      .catch((cause: unknown) => setError(shortError(cause)));
  };

  const remove = (job: CronJob) => {
    setError(null);
    setConfirmingRemove(null);
    removeCronJob(request, job.id)
      .then(() => {
        if (expanded === job.id) {
          setExpanded(null);
        }
        loadJobs(filter, query);
      })
      .catch((cause: unknown) => setError(shortError(cause)));
  };

  const expand = (job: CronJob) => {
    if (expanded === job.id) {
      setExpanded(null);
      return;
    }
    setExpanded(job.id);
    fetchCronRuns(request, job.id)
      .then((entries) => setRuns((prev) => ({ ...prev, [job.id]: entries })))
      .catch(() => setRuns((prev) => ({ ...prev, [job.id]: [] })));
  };

  const submitForm = (form: CronFormState) => {
    const target = editing?.job && !editing.clone ? editing.job : null;
    // An update says 「cleared」 with null; a new job leaves the blank out.
    const { job, errors } = buildCronJobBody(form, { mode: target ? "update" : "create" });
    if (Object.keys(errors).length > 0) {
      return;
    }
    setSubmitting(true);
    setFormError(null);
    const call = target ? updateCronJob(request, target.id, job) : addCronJob(request, job);
    call
      .then(() => {
        setFormOpen(false);
        setEditing(null);
        loadJobs(filter, query);
        fetchCronStatus(request)
          .then(setStatus)
          .catch(() => undefined);
      })
      .catch((cause: unknown) => setFormError(shortError(cause)))
      .finally(() => setSubmitting(false));
  };

  const openForm = (job: CronJob | null, clone: boolean) => {
    setFormError(null);
    setEditing(job ? { job, clone } : null);
    setFormOpen(true);
  };

  return (
    <div className="cron-section" data-testid="system-cron">
      <div className="cron-strip" data-testid="cron-strip">
        <div className="cron-strip__cell">
          <span className="cron-strip__label">{t("cron.strip.enabled")}</span>
          <span className={status?.enabled ? "cron-pill cron-pill--ok" : "cron-pill"}>
            {status ? (status.enabled ? t("cron.strip.on") : t("cron.strip.off")) : "—"}
          </span>
        </div>
        <div className="cron-strip__cell">
          <span className="cron-strip__label">{t("cron.strip.jobs")}</span>
          <strong>{status?.jobs ?? "—"}</strong>
        </div>
        <div className="cron-strip__cell">
          <span className="cron-strip__label">{t("cron.strip.nextWake")}</span>
          <strong>{status?.nextWakeAtMs ? relative(status.nextWakeAtMs) : "—"}</strong>
        </div>
        <Button data-testid="cron-refresh" onClick={refreshAll} disabled={loading}>
          {t("system.refresh")}
        </Button>
      </div>
      {!status?.enabled ? <p className="cron-note">{t("cron.strip.disabledNote")}</p> : null}

      <div className="cron-toolbar">
        <div className="cron-pills">
          {(["all", "enabled", "disabled"] as Filter[]).map((key) => (
            <button
              key={key}
              type="button"
              className={filter === key ? "cron-pill-btn cron-pill-btn--on" : "cron-pill-btn"}
              data-testid={`cron-filter-${key}`}
              onClick={() => {
                setFilter(key);
                loadJobs(key, query);
              }}
            >
              {t(`cron.filter.${key}`)}
            </button>
          ))}
        </div>
        <input
          className="cron-search"
          placeholder={t("cron.searchPlaceholder")}
          value={query}
          data-testid="cron-search"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              loadJobs(filter, query);
            }
          }}
        />
        <Button data-testid="cron-new" onClick={() => openForm(null, false)}>
          + {t("cron.new")}
        </Button>
      </div>

      {error ? <p className="cron-error">{error}</p> : null}
      {loading && jobs.length === 0 ? <p className="cron-loading">{t("system.loading")}</p> : null}
      {!loading && jobs.length === 0 ? (
        <p className="cron-empty" data-testid="cron-empty">
          {t("cron.empty")}
        </p>
      ) : null}

      <div className="cron-list">
        {jobs.map((job) => {
          const lastStatus = job.state?.lastRunStatus ?? job.state?.lastStatus;
          return (
            <article
              key={job.id}
              className={expanded === job.id ? "cron-card cron-card--open" : "cron-card"}
              data-testid={`cron-card-${job.id}`}
            >
              <button
                type="button"
                className="cron-card__head"
                data-testid={`cron-card-head-${job.id}`}
                onClick={() => expand(job)}
              >
                <span className={job.enabled ? "cron-dot cron-dot--on" : "cron-dot"} />
                <span
                  className={
                    lastStatus === "ok"
                      ? "cron-last cron-last--ok"
                      : lastStatus === "error"
                        ? "cron-last cron-last--error"
                        : "cron-last"
                  }
                >
                  {lastStatus === "ok" ? "✓" : lastStatus === "error" ? "✗" : "—"}
                </span>
                <span className="cron-card__info">
                  <span
                    className="cron-card__schedule"
                    title={formatCronSchedule(job.schedule)}
                    data-testid={`cron-schedule-${job.id}`}
                  >
                    {describeSchedule(job.schedule, locale, t)}
                  </span>
                  <span className="cron-card__name">{job.name || job.id}</span>
                  {job.agentId || (job.payload.kind === "agentTurn" && job.payload.model) ? (
                    <span className="cron-card__tags">
                      {job.agentId ? <span className="cron-tag">{String(job.agentId)}</span> : null}
                      {job.payload.kind === "agentTurn" && job.payload.model ? (
                        <span className="cron-tag">{String(job.payload.model)}</span>
                      ) : null}
                    </span>
                  ) : null}
                </span>
              </button>
              <label
                className="cron-switch"
                onClick={(event) => event.stopPropagation()}
                data-testid={`cron-toggle-${job.id}`}
              >
                <input
                  type="checkbox"
                  checked={job.enabled}
                  onChange={(event) => toggle(job, event.target.checked)}
                />
                <span />
              </label>

              {expanded === job.id ? (
                <div className="cron-card__detail" data-testid={`cron-detail-${job.id}`}>
                  <p className="cron-card__meta">
                    <span className="cron-tag cron-tag--mono">
                      {formatCronSchedule(job.schedule)}
                    </span>
                    <span className="cron-tag">{job.sessionTarget}</span>
                    <span className="cron-tag">{job.wakeMode}</span>
                    <span className="cron-card__time">
                      {t("cron.next", { time: relative(job.state?.nextRunAtMs) })} ·{" "}
                      {t("cron.last", { time: relative(job.state?.lastRunAtMs) })}
                    </span>
                  </p>
                  <p className="cron-card__payload">
                    {String(
                      job.payload.kind === "systemEvent"
                        ? job.payload.text
                        : (job.payload.message ?? ""),
                    )}
                  </p>
                  <div className="cron-runs" data-testid={`cron-runs-${job.id}`}>
                    <p className="cron-runs__title">{t("cron.runs")}</p>
                    {(runs[job.id] ?? []).length === 0 ? (
                      <p className="cron-card__time">{t("cron.runsEmpty")}</p>
                    ) : (
                      (runs[job.id] ?? []).map((entry, index) => (
                        <p
                          key={index}
                          className={
                            entry.status === "error" ? "cron-run cron-run--error" : "cron-run"
                          }
                        >
                          <span className="cron-run__time">
                            {entry.ts ? new Date(entry.ts).toLocaleString() : "—"}
                          </span>
                          <span className="cron-run__summary">
                            {entry.summary ?? entry.error ?? t("cron.runNoSummary")}
                            {entry.sessionKey ? (
                              <a
                                href={`/bot?id=${encodeURIComponent(job.agentId ?? "main")}&session=${encodeURIComponent(entry.sessionKey)}`}
                              >
                                {t("cron.openChat")}
                              </a>
                            ) : null}
                          </span>
                          {typeof entry.durationMs === "number" ? (
                            <span className="cron-run__ms">{entry.durationMs}ms</span>
                          ) : null}
                        </p>
                      ))
                    )}
                  </div>
                  <div className="cron-card__actions">
                    <Button data-testid={`cron-run-${job.id}`} onClick={() => runNow(job)}>
                      {t("cron.runNow")}
                    </Button>
                    <Button
                      data-testid={`cron-edit-${job.id}`}
                      onClick={() => openForm(job, false)}
                    >
                      {t("cron.edit")}
                    </Button>
                    <Button
                      data-testid={`cron-clone-${job.id}`}
                      onClick={() => openForm(job, true)}
                    >
                      {t("cron.clone")}
                    </Button>
                    {confirmingRemove === job ? (
                      <>
                        <span className="cron-confirm">{t("cron.removeConfirm")}</span>
                        <Button
                          variant="danger"
                          data-testid={`cron-remove-yes-${job.id}`}
                          onClick={() => remove(job)}
                        >
                          {t("cron.removeYes")}
                        </Button>
                        <Button
                          data-testid={`cron-remove-no-${job.id}`}
                          onClick={() => setConfirmingRemove(null)}
                        >
                          {t("cron.removeNo")}
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="danger"
                        data-testid={`cron-remove-${job.id}`}
                        onClick={() => setConfirmingRemove(job)}
                      >
                        {t("cron.remove")}
                      </Button>
                    )}
                  </div>
                </div>
              ) : null}
            </article>
          );
        })}
      </div>

      {hasMore && nextOffset !== null ? (
        <div className="cron-more">
          <Button disabled={loading} onClick={() => loadJobs(filter, query, nextOffset)}>
            {t("cron.loadMore")}
          </Button>
        </div>
      ) : null}

      {formOpen ? (
        <CronForm
          key={editing ? `${editing.job?.id ?? "new"}:${editing.clone ? "clone" : "edit"}` : "new"}
          open={formOpen}
          onOpenChange={setFormOpen}
          editing={editing}
          agents={agents}
          models={models}
          channels={channels}
          submitting={submitting}
          error={formError}
          onSubmit={submitForm}
        />
      ) : null}
    </div>
  );
}
