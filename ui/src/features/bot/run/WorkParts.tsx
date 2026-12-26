import { Brain, Check, Circle, Clock, FileText, Globe, Search, Terminal, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useState } from "react";
import { getGatewayConnection } from "../../../app/gateway-connection.ts";
import { appRouter } from "../../../app/router.ts";
import { formatDuration } from "../../../domain/bot-status.ts";
import { stepCategory } from "../../../domain/run-steps.ts";
import { stepLineText, stepTextForStep, toolTextOf } from "../../../domain/step-text.ts";
import type { StepView, ThinkingPart, ToolPart, WorkPart } from "../../../domain/types.ts";
import { toSanitizedMarkdownHtml } from "../../../gateway/markdown.ts";
import { useI18n } from "../../../i18n/index.ts";
import { useStores } from "../../../state/stores-context.tsx";
import { runAttentionAction } from "../../inbox/attention-actions.ts";
import { thinkingWindow } from "./thinking-window.ts";

// The rows of a turn's work, in the order they happened (spec §14.5): a thought, something the
// bot said on the way, a tool — each one line, a tool's with its state and, opened, its input
// and what it returned. A tool parked for an approval offers the decision in its own row.

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  files: FileText,
  commands: Terminal,
  searches: Search,
  web: Globe,
  other: Circle,
};

/** Below one second a tool's time is noise, and the formatter's smallest word is a second. */
const LEAST_DURATION_MS = 1000;

export function WorkParts({
  parts,
  now,
  outputs,
  thinkingText,
  thinkingChars = 0,
  botId,
}: {
  parts: WorkPart[];
  /** The clock the running rows count against (ticks once a second while the turn runs). */
  now: number;
  /** Command output so far, by call id — the bus buffer, which the rows do not carry. */
  outputs: Record<string, string>;
  /** The thought's words as they stream, when a stream brings them: its last window. */
  thinkingText: string;
  /** How much the thought in progress has streamed altogether — the window is only its tail. */
  thinkingChars?: number;
  /** The bot doing the work (the spawn-refusal hint names it). */
  botId?: string;
}) {
  return (
    <>
      {parts.map((part, index) => {
        // Parts only ever gain at the end, so a non-tool row keeps its place's key.
        const key = part.kind === "tool" ? `tool:${part.callId}` : `${part.kind}:${index}`;
        switch (part.kind) {
          case "thinking":
            return (
              <ThinkingRow
                key={key}
                part={part}
                now={now}
                text={part.live ? thinkingText : ""}
                streamed={part.live ? thinkingChars : 0}
              />
            );
          case "text":
            return (
              <div key={key} className="run-step run-step--text" data-testid="run-text">
                <span className="run-step__icon" aria-hidden="true" />
                {/* A remark between tools is one step of the block, not a bubble — but it is
                    still what the bot said, in markdown: it streamed as a bold bubble, and the
                    row used to show 「**this**」 and `[that](url)` raw (2026-12-25; found again
                    2026-12-26 with the marks glued to Chinese words, which never came off). */}
                <div
                  className="run-step__said bubble__markdown"
                  dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(part.text) }}
                />
              </div>
            );
          default:
            return (
              <ToolRow
                key={key}
                part={part}
                now={now}
                output={outputs[part.callId] ?? ""}
                botId={botId}
              />
            );
        }
      })}
    </>
  );
}

function ThinkingRow({
  part,
  now,
  text,
  streamed,
}: {
  part: ThinkingPart;
  now: number;
  text: string;
  streamed: number;
}) {
  const { t } = useI18n();
  const [show, setShow] = useState(false);
  const { startedAt, endedAt } = part;
  const label = part.live
    ? t("work.thinkingLive")
    : startedAt !== undefined && endedAt !== undefined
      ? t("work.thinkingFor", { duration: formatDuration(endedAt - startedAt, t) })
      : t("run.thinkingBlock");
  const elapsed =
    part.live && startedAt !== undefined
      ? ` · ${formatDuration(Math.max(0, now - startedAt), t)}`
      : "";
  // What opens is a window on the thought (thinking-window.ts); the count is of the whole
  // thought — of what has streamed so far while it still streams. The count used to be the
  // window's own length: 「思考中」 read 4000 字 from the moment the window filled.
  const words = thinkingWindow(part.text || text);
  const count = part.live ? Math.max(streamed, words.length) : part.text.length;
  const isTail = count > words.length;
  const row = (
    <>
      <span className="run-step__icon" aria-hidden="true">
        <Brain />
      </span>
      <span className="run-step__line">
        {label}
        {elapsed}
      </span>
      {words ? (
        <span className="run-step__meta">{t("work.words", { count: String(count) })}</span>
      ) : null}
    </>
  );
  return (
    <div
      className={`run-step run-step--thinking${part.live ? " is-running" : ""}`}
      data-testid="run-thinking"
    >
      {words ? (
        <button
          type="button"
          className="run-step__row"
          aria-expanded={show}
          data-testid="run-thinking-toggle"
          onClick={() => setShow((value) => !value)}
        >
          {row}
        </button>
      ) : (
        <div className="run-step__row">{row}</div>
      )}
      {show && words ? (
        <>
          {isTail ? (
            <p className="run-thinking__tail" data-testid="run-thinking-tail-note">
              {t("work.wordsTail", { count: String(words.length) })}
            </p>
          ) : null}
          <pre className="run-thinking__text" data-testid="run-thinking-text">
            {words}
          </pre>
        </>
      ) : null}
    </div>
  );
}

function ToolRow({
  part,
  now,
  output,
  botId,
}: {
  part: ToolPart;
  now: number;
  output: string;
  botId?: string;
}) {
  const { t } = useI18n();
  const stores = useStores();
  const [open, setOpen] = useState(false);
  const [deciding, setDeciding] = useState(false);
  // A spawn step's child row names the target bot (§7.4) — the store has its display name.
  const botsList = stores.bots((state) => state.bots);
  const botNameOf = (id: string) => botsList.find((bot) => bot.id === id)?.name || id;
  // The approval this tool waits for, as “Needs you” holds it (its id there is
  // `approval.exec:<approvalId>`); open until the user decides.
  const attentionItems = stores.attention((state) => state.items);
  const approval =
    part.status === "waiting" && part.approvalId
      ? attentionItems.find((item) => item.id === `approval.exec:${part.approvalId}`)
      : undefined;

  const step: StepView = {
    id: `tool:${part.callId}`,
    kind: part.stepKind ?? "tool",
    toolName: part.name || undefined,
    title: part.title,
    target: part.target,
    startedAt: part.startedAt ?? 0,
    endedAt: part.endedAt,
    status: part.status === "running" ? "running" : "done",
    isError: part.status === "error",
    argsSummary: part.argsText || undefined,
  };
  // The call's own arguments word the line; with only the gateway's item (a run whose rows
  // this page does not read) its title does.
  const line = stepLineText(
    part.args !== null ? toolTextOf(part.name, part.args) : stepTextForStep(step),
    t,
  );
  const ms =
    part.startedAt === undefined
      ? 0
      : (part.status === "running" ? now : (part.endedAt ?? 0)) - part.startedAt;
  const duration = ms >= LEAST_DURATION_MS ? formatDuration(ms, t) : "";
  const decide = (action: "allow-once" | "deny") => {
    if (!approval) {
      return;
    }
    setDeciding(true);
    // The decision goes out when it is made — a row has no connection of its own to hold.
    const connection = getGatewayConnection();
    void runAttentionAction(
      <T,>(method: string, params?: unknown) => connection.request<T>(method, params),
      approval,
      action,
    )
      .catch(() => {})
      .finally(() => setDeciding(false));
  };

  // §7.4: a policy-refused cross-bot spawn gets its own hint card under the step; the args
  // write the target as agentId= (live capture 2026-12-20).
  const spawnRefused =
    part.name === "sessions_spawn" && output.includes("not allowed for sessions_spawn");
  const spawnTarget =
    part.name === "sessions_spawn"
      ? (/(?:^|[,\s])agent(?:Id)?[= ]([^\s,]+)/.exec(part.argsText)?.[1] ?? null)
      : null;
  const StepIcon = CATEGORY_ICONS[stepCategory(step)] ?? Circle;
  const result = part.result ?? "";

  return (
    <div
      className={`run-step is-${part.status}${part.isError ? " is-error" : ""}`}
      data-testid="run-step"
    >
      <button
        type="button"
        className="run-step__row"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="run-step__icon" aria-hidden="true">
          <StepIcon />
        </span>
        <span className="run-step__line">{line}</span>
        <span className="run-step__meta">
          {part.status === "running" ? (
            <>
              <span className="run-step__live" aria-hidden="true" />
              {duration || t("work.toolRunning")}
            </>
          ) : part.status === "error" ? (
            <>
              <X aria-hidden="true" />
              {t("work.toolFailed")}
            </>
          ) : part.status === "waiting" ? (
            <Clock aria-hidden="true" />
          ) : (
            <>
              <Check aria-hidden="true" />
              {duration}
            </>
          )}
        </span>
      </button>
      {part.status === "waiting" ? (
        <div className="run-step__approval" data-testid="run-step-approval">
          <span className="run-step__approval-state">
            {approval?.status === "open" || !approval
              ? t("work.toolWaiting")
              : t("work.approvalHandled")}
          </span>
          {approval?.status === "open" ? (
            <>
              <button
                type="button"
                className="btn"
                data-testid="work-allow-once"
                disabled={deciding}
                onClick={() => decide("allow-once")}
              >
                {t("card.allowOnce")}
              </button>
              <button
                type="button"
                className="btn"
                data-testid="work-deny"
                disabled={deciding}
                onClick={() => decide("deny")}
              >
                {t("card.deny")}
              </button>
            </>
          ) : null}
          {!approval ? (
            <button
              type="button"
              className="run-step__approval-open"
              data-testid="work-approval-open"
              onClick={() =>
                appRouter.navigate("inbox", {
                  item: `approval.exec:${part.approvalId ?? ""}`,
                })
              }
            >
              {t("work.approvalOpen")} →
            </button>
          ) : null}
        </div>
      ) : null}
      {spawnRefused ? (
        <div className="spawn-refused-card" data-testid="spawn-refused-card">
          <span>{t("run.spawnRefused", { bot: botId ?? "" })}</span>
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
      {open ? (
        <div className="run-step__detail" data-testid="run-step-detail">
          {part.argsText ? <div className="run-step__args">{part.argsText}</div> : null}
          {output ? (
            <pre className="run-step__output">{output.split("\n").slice(0, 20).join("\n")}</pre>
          ) : result ? (
            <pre className={`run-step__output${part.isError ? " run-step__output--error" : ""}`}>
              {result.split("\n").slice(0, 20).join("\n")}
            </pre>
          ) : part.isError ? (
            <pre className="run-step__output run-step__output--error">{t("run.noOutput")}</pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
