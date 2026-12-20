import {
  Brain,
  Check,
  ChevronRight,
  Circle,
  FileText,
  Globe,
  Search,
  Terminal,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { appRouter } from "../../../app/router.ts";
import { formatDuration } from "../../../domain/bot-status.ts";
import { formatStepSummary, stepCategory, summarizeRun } from "../../../domain/run-steps.ts";
import { stepLineText, stepTextForStep } from "../../../domain/step-text.ts";
import type { TimelineEntry } from "../../../domain/timeline.ts";
import { gatewayEventBus } from "../../../gateway/event-bus.ts";
import type { AgentEventPayload } from "../../../gateway/frames.ts";
import { toSanitizedMarkdownHtml } from "../../../gateway/markdown.ts";
import { useI18n } from "../../../i18n/index.ts";
import { useStores } from "../../../state/stores-context.tsx";
import { SpeakButton } from "../timeline/SpeakButton.tsx";

// §5.11's activity block: a one-line summary that counts the folded steps by kind, expanding
// into step rows (verb + object, duration, status, and a second level with the tool call's
// input and the first lines of its output). Thinking folds into its own row whose seconds tick
// live while the run streams. The failed state gets a recovery card (retry re-sends the last
// user message verbatim); the aborted state marks the block 已停止 and keeps the text.

type RunEntry = TimelineEntry & { kind: "activity" };

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  files: FileText,
  commands: Terminal,
  searches: Search,
  web: Globe,
  other: Circle,
};

export function RunActivity({
  entry,
  retry,
  onRetry,
}: {
  entry: RunEntry;
  /** The verbatim text of the user's last message, when a retry may re-send it. */
  retry?: { text: string } | null;
  onRetry?: (message: string) => void;
}) {
  const { t } = useI18n();
  const run = entry.run;
  // The spawn step's child row names the target bot (§7.4) — the store has its display name.
  const botsList = useStores().bots((state) => state.bots);
  const botNameOf = (id: string) => botsList.find((bot) => bot.id === id)?.name || id;
  const [open, setOpen] = useState(false);
  const [openStep, setOpenStep] = useState<string | null>(null);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  // The delta buffer (§5.11 performance rule): bus frames land here and flush once per
  // animation frame; the global stores never see a delta.
  const [live, setLive] = useState<{
    thinkingMs: number;
    thinkingText: string;
    outputs: Record<string, string>;
  }>(() => ({ thinkingMs: 0, thinkingText: "", outputs: {} }));
  const buffer = useRef({
    thinkingFirst: 0,
    thinkingLast: 0,
    thinkingText: "",
    outputs: {} as Record<string, string>,
  });
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const flush = () => {
      rafRef.current = null;
      const b = buffer.current;
      setLive({
        thinkingMs: b.thinkingFirst ? b.thinkingLast - b.thinkingFirst : 0,
        thinkingText: b.thinkingText.slice(-4000),
        outputs: { ...b.outputs },
      });
    };
    const schedule = () => {
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(flush);
      }
    };
    const off = gatewayEventBus.on<AgentEventPayload>("agent", (payload) => {
      if (payload.runId !== run.runId) {
        return;
      }
      const data = (payload.data ?? {}) as Record<string, unknown>;
      if (payload.stream === "thinking") {
        const ts = typeof payload.ts === "number" ? payload.ts : Date.now();
        if (!buffer.current.thinkingFirst) {
          buffer.current.thinkingFirst = ts;
        }
        buffer.current.thinkingLast = ts;
        const delta =
          typeof data.delta === "string"
            ? data.delta
            : typeof data.text === "string"
              ? data.text
              : "";
        if (delta) {
          buffer.current.thinkingText += delta;
        }
        schedule();
        return;
      }
      if (payload.stream === "command_output") {
        const callId =
          typeof data.toolCallId === "string"
            ? data.toolCallId
            : typeof data.itemId === "string"
              ? data.itemId
              : "";
        const delta =
          typeof data.output === "string"
            ? data.output
            : typeof data.delta === "string"
              ? data.delta
              : typeof data.text === "string"
                ? data.text
                : "";
        if (callId && delta) {
          buffer.current.outputs[callId] = ((buffer.current.outputs[callId] ?? "") + delta).slice(
            -8000,
          );
          schedule();
        }
      }
    });
    return () => {
      off();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [run.runId]);

  const summary = formatStepSummary(summarizeRun(run), t);
  const thinkingMs = Math.max(run.thinkingMs ?? 0, live.thinkingMs);
  const stateSuffix = run.state === "aborted" ? ` · ${t("run.stopped")}` : "";
  const now = run.endedAt ?? Date.now();

  const copyError = () => {
    const text = run.errorText ?? "";
    if (!text) {
      return;
    }
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
      },
      () => {},
    );
  };

  return (
    <div className="activity-block" data-run-id={run.runId} data-testid="activity-block">
      <button
        type="button"
        className="activity-block__toggle"
        aria-expanded={open}
        data-testid="activity-toggle"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="activity-block__chevron" aria-hidden="true">
          <ChevronRight />
        </span>
        <span className="activity-block__summary">
          {summary || t("activity.ran")}
          {stateSuffix}
        </span>
      </button>

      {run.state === "failed" ? (
        <div className="run-error-card" data-testid="run-error-card">
          <div className="run-error-card__text">
            {t("run.errorHeader", { error: run.errorText ?? t("timeline.failedNotice") })}
          </div>
          <div className="run-error-card__actions">
            {retry && onRetry ? (
              <button
                type="button"
                className="btn"
                data-testid="run-retry"
                onClick={() => onRetry(retry.text)}
              >
                {t("run.retry")}
              </button>
            ) : null}
            <button type="button" className="btn" data-testid="run-copy-error" onClick={copyError}>
              {copied ? t("run.copied") : t("run.copyError")}
            </button>
          </div>
        </div>
      ) : null}

      {thinkingMs > 0 ? (
        <div className="run-thinking">
          <button
            type="button"
            aria-expanded={thinkingOpen}
            data-testid="run-thinking-toggle"
            onClick={() => setThinkingOpen((value) => !value)}
          >
            <Brain aria-hidden="true" />
            {t("run.thinkingBlock")} · {formatDuration(thinkingMs, t)}
          </button>
          {thinkingOpen && live.thinkingText ? (
            <pre className="run-thinking__text">{live.thinkingText}</pre>
          ) : null}
        </div>
      ) : null}

      {open ? (
        <div className="run-steps" data-testid="run-steps">
          {run.steps.map((step) => {
            const line = stepLineText(stepTextForStep(step), t);
            const duration = step.startedAt
              ? formatDuration((step.endedAt ?? now) - step.startedAt, t)
              : "";
            const callId = step.id.includes(":")
              ? step.id.slice(step.id.indexOf(":") + 1)
              : step.id;
            const output = live.outputs[callId] ?? "";
            // §7.4: a policy-refused cross-bot spawn gets its own hint card under the step.
            const spawnRefused =
              step.toolName === "sessions_spawn" &&
              output.includes("not allowed for sessions_spawn");
            // §7.4: a cross-bot spawn names its target — the child row carries that bot's avatar.
            // The argsSummary writes the key as agentId= (live capture 2026-12-20).
            const spawnTarget =
              step.toolName === "sessions_spawn"
                ? (/(?:^|[,\s])agent(?:Id)?[= ]([^\s,]+)/.exec(step.argsSummary ?? "")?.[1] ?? null)
                : null;
            const StepIcon = CATEGORY_ICONS[stepCategory(step)] ?? Circle;
            return (
              <div key={step.id} className={`run-step is-${step.status}`} data-testid="run-step">
                <button
                  type="button"
                  className="run-step__row"
                  onClick={() => setOpenStep(openStep === step.id ? null : step.id)}
                >
                  <span className="run-step__icon" aria-hidden="true">
                    <StepIcon />
                  </span>
                  <span className="run-step__line">{line}</span>
                  <span className="run-step__meta">
                    {step.isError ? (
                      <X aria-hidden="true" />
                    ) : step.status === "done" ? (
                      <Check aria-hidden="true" />
                    ) : (
                      <span className="run-step__live" aria-hidden="true" />
                    )}
                    {duration}
                  </span>
                </button>
                {spawnRefused ? (
                  <div className="spawn-refused-card" data-testid="spawn-refused-card">
                    <span>{t("run.spawnRefused", { bot: run.botId ?? "" })}</span>
                    <a
                      href="system?section=coordination"
                      data-testid="spawn-refused-open"
                      onClick={(event) => {
                        event.preventDefault();
                        appRouter.navigate("system", { section: "coordination" });
                      }}
                    >
                      {t("system.coordinationOpen")} →
                    </a>
                  </div>
                ) : null}
                {spawnTarget ? (
                  <div className="run-child run-child--bot" data-testid="run-child-bot">
                    <span aria-hidden className="room-card__avatar">
                      {(botNameOf(spawnTarget) || spawnTarget).slice(0, 1).toUpperCase()}
                    </span>
                    <span>
                      {botNameOf(spawnTarget) || spawnTarget} · {t("run.subagent")}
                    </span>
                  </div>
                ) : null}
                {openStep === step.id ? (
                  <div className="run-step__detail" data-testid="run-step-detail">
                    {step.argsSummary ? (
                      <div className="run-step__args">{step.argsSummary}</div>
                    ) : null}
                    {output ? (
                      <pre className="run-step__output">
                        {output.split("\n").slice(0, 20).join("\n")}
                      </pre>
                    ) : step.isError && run.errorText ? (
                      <pre className="run-step__output run-step__output--error">
                        {run.errorText}
                      </pre>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
          {run.children.map((childId) => (
            <div key={childId} className="run-child" data-testid="run-child">
              <ChevronRight aria-hidden="true" />
              {t("run.subagent")} · {childId}
            </div>
          ))}
        </div>
      ) : null}

      {entry.final ? (
        <div className="activity-block__final">
          <div
            className="bubble bubble--assistant"
            data-testid="activity-final"
            dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(entry.final) }}
          />
          <div className="bubble__footer">
            <SpeakButton text={entry.final} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
