import { useEffect, useRef, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { formatDuration } from "../../../domain/bot-status.ts";
import type { StepTranslator } from "../../../domain/run-steps.ts";
import { useI18n } from "../../../i18n/index.ts";
import {
  fetchTaskDetail,
  fetchTasksList,
  type TaskDetail,
  type TaskSnapshot,
} from "../../../rpc/system-data.ts";

// 系统 › 任务 (T5.2, the old tasks tab): the snapshot list (includeFinished toggle + refresh),
// task cards with status pill / subtask badge / relative time / goal / agent·user / step
// progress, and a detail panel with the budget pills, origin, subtask results, the step trail
// and the final result (tasks.get).

const STATUS_KEYS: Record<string, string> = {
  queued: "tasks.statusQueued",
  running: "tasks.statusRunning",
  blocked: "tasks.statusBlocked",
  done: "tasks.statusDone",
  failed: "tasks.statusFailed",
  halted: "tasks.statusHalted",
  cancelled: "tasks.statusCancelled",
};

/** 「3 分钟前」-style relative time, through the translator (the old literals were English-only). */
function formatRelative(ts: number, now: number, t: StepTranslator): string {
  return t("bot.lastActive", { duration: formatDuration(Math.max(0, now - ts), t) });
}

export function TasksSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [tasks, setTasks] = useState<TaskSnapshot[]>([]);
  const [includeFinished, setIncludeFinished] = useState(false);
  const [selected, setSelected] = useState<TaskDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Only the newest list request may land (the include-finished toggle re-asks), and only the
   *  detail of the task picked last: a slow answer for a task picked before it used to flip the
   *  panel back to that one, with no card highlighted (review 2026-12-23). */
  const listTokenRef = useRef(0);
  const pickTokenRef = useRef(0);

  const load = (finished: boolean) => {
    setLoading(true);
    setError(null);
    const token = ++listTokenRef.current;
    fetchTasksList(request, finished)
      .then((next) => {
        if (listTokenRef.current === token) {
          setTasks(next);
        }
      })
      .catch((cause: unknown) => {
        if (listTokenRef.current === token) {
          setError(String(cause).slice(0, 200));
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
    load(includeFinished);
  }, [connected, request]);

  const open = (task: TaskSnapshot) => {
    setDetailLoading(true);
    setError(null);
    const token = ++pickTokenRef.current;
    fetchTaskDetail(request, task.id, task.userId)
      .then((detail) => {
        if (pickTokenRef.current === token) {
          setSelected(detail ?? null);
        }
      })
      .catch((cause: unknown) => {
        if (pickTokenRef.current === token) {
          setError(String(cause).slice(0, 200));
        }
      })
      .finally(() => {
        if (pickTokenRef.current === token) {
          setDetailLoading(false);
        }
      });
  };

  const pill = (status: string, testid?: string) => (
    <span className={`tasks-pill is-${status}`} data-testid={testid ?? `tasks-pill-${status}`}>
      {t(STATUS_KEYS[status] ?? "tasks.statusQueued")}
    </span>
  );

  return (
    <div className="tasks-section" data-testid="system-tasks">
      <div className="tasks-section__toolbar">
        <label className="tasks-section__toggle">
          <input
            type="checkbox"
            checked={includeFinished}
            data-testid="tasks-include-finished"
            onChange={(event) => {
              setIncludeFinished(event.target.checked);
              load(event.target.checked);
            }}
          />
          <span>{t("tasks.showFinished")}</span>
        </label>
        <button
          type="button"
          className="btn"
          data-testid="tasks-refresh"
          disabled={!connected || loading}
          onClick={() => load(includeFinished)}
        >
          {t("action.refresh")}
        </button>
      </div>
      {error ? (
        <p className="composer__error" role="alert">
          {error}
        </p>
      ) : null}
      {loading && tasks.length === 0 ? <p className="system-empty">{t("action.loading")}</p> : null}
      {!loading && tasks.length === 0 ? (
        <p className="system-empty" data-testid="tasks-empty">
          {t(includeFinished ? "tasks.emptyAll" : "tasks.emptyActive")}
        </p>
      ) : null}

      <div className="tasks-section__list">
        {tasks.map((task) => (
          <button
            key={`${task.id}:${task.userId}`}
            type="button"
            className="tasks-card"
            data-testid={`tasks-card-${task.id}`}
            onClick={() => open(task)}
          >
            <span className="tasks-card__head">
              {pill(task.status)}
              {task.parentTaskId ? (
                <span className="tasks-pill is-sub">{t("tasks.subtaskBadge")}</span>
              ) : null}
              <span className="tasks-card__time">
                {formatRelative(task.updatedAt, Date.now(), t)}
              </span>
            </span>
            <span className="tasks-card__goal">{task.goal}</span>
            <span className="tasks-card__meta">
              {task.agentId} · {task.userId}
              <span className="tasks-card__steps">
                {t("tasks.stepsProgress", {
                  used: String(task.usedSteps),
                  max: String(task.maxSteps),
                })}
              </span>
            </span>
          </button>
        ))}
      </div>

      {detailLoading ? <p className="system-empty">{t("tasks.loadingTrail")}</p> : null}
      {selected ? (
        <div className="tasks-detail" data-testid="tasks-detail">
          <div className="tasks-detail__head">
            {pill(selected.status)}
            <span className="tasks-pill">
              {t("tasks.stepsProgress", {
                used: String(selected.budget?.usedSteps ?? selected.usedSteps),
                max: String(selected.budget?.maxSteps ?? selected.maxSteps),
              })}
            </span>
            {selected.origin ? (
              <span className="tasks-pill">{t("tasks.origin", { origin: selected.origin })}</span>
            ) : null}
            <span className="tasks-card__time">
              {selected.agentId} · {selected.userId}
            </span>
          </div>
          <p className="tasks-detail__goal">{selected.goal}</p>
          {selected.subtaskResults?.length ? (
            <div className="tasks-detail__block" data-testid="tasks-subtasks">
              <span className="usage-block__title">{t("tasks.subtaskResults")}</span>
              {selected.subtaskResults.map((sub) => (
                <div key={sub.taskId} className="tasks-detail__sub">
                  {pill(sub.status)}
                  <span>
                    {" "}
                    {sub.agentId} · {sub.goal}
                  </span>
                  {sub.result ? <p className="tasks-detail__sub-result">{sub.result}</p> : null}
                </div>
              ))}
            </div>
          ) : null}
          <div className="tasks-detail__block">
            <span className="usage-block__title">{t("tasks.trail")}</span>
            {selected.steps?.length ? (
              selected.steps.map((step) => (
                <div key={step.index} className="tasks-step" data-testid="tasks-step">
                  <span className="tasks-step__head">
                    {t("tasks.stepLabel", { index: String(step.index) })} ·{" "}
                    {step.status === "ok"
                      ? t("tasks.stepOk")
                      : step.status === "error"
                        ? t("tasks.stepError")
                        : step.status}
                    <span className="tasks-card__time">
                      {formatRelative(step.startedAt, Date.now(), t)}
                    </span>
                  </span>
                  <span className="tasks-step__summary">
                    {step.summary || t("tasks.noSummary")}
                  </span>
                  {step.error ? <span className="tasks-step__error">{step.error}</span> : null}
                </div>
              ))
            ) : (
              <p className="system-empty">{t("tasks.noSteps")}</p>
            )}
          </div>
          {selected.result ? (
            <div className="tasks-detail__block" data-testid="tasks-result">
              <span className="usage-block__title">{t("tasks.finalResult")}</span>
              <p className="tasks-detail__result">{selected.result}</p>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
