import { Info } from "lucide-react";
import type { ReplyMeta } from "../../../domain/reply-meta.ts";
import { useI18n } from "../../../i18n/index.ts";

// The per-reply metadata line (operator request 2026-12-25): the model stays visible in the
// bubble's footer, the details (thinking level, token spend, context occupancy, cost) fold
// away behind a ⓘ until it is clicked. Every part the reply's rows do not carry is left out.
//
// What the ⓘ folds out is a block of the page's own flow UNDER the footer (`ReplyMetaDetails`,
// its open state held by the bubble): it pushes the conversation down and covers nothing. The
// first cut floated it over the footer with `position: absolute` — it covered the ⓘ itself, so
// it could not be clicked shut, and it wrapped into a narrow column (browser, 2026-12-25).

/** `11.6k`, `200k`, `520` — one decimal at most, and none when it is a whole thousand. */
function formatCount(n: number): string {
  if (n >= 1000) {
    return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(n);
}

/** Whether there is anything to fold out behind the ⓘ. */
function hasDetails(meta: ReplyMeta): boolean {
  return (
    meta.thinkingLevel !== undefined ||
    meta.inputTokens !== undefined ||
    meta.outputTokens !== undefined ||
    meta.contextTokens !== undefined ||
    meta.costUsd !== undefined
  );
}

/** Whether the reply has a line at all: a model to name, or details to fold out. */
export function hasReplyMeta(meta: ReplyMeta | undefined): meta is ReplyMeta {
  return Boolean(meta && (meta.model || hasDetails(meta)));
}

/** The footer's line: the model, and the ⓘ that folds the details out (the bubble holds the state). */
export function ReplyMetaLine({
  meta,
  open,
  onToggle,
}: {
  meta: ReplyMeta;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const model = meta.model ? (meta.provider ? `${meta.provider}/${meta.model}` : meta.model) : null;
  return (
    <span className="bubble__meta">
      {model ? <span className="bubble__meta-model">{model}</span> : null}
      {hasDetails(meta) ? (
        <button
          type="button"
          className="bubble__meta-toggle"
          aria-expanded={open}
          aria-label={t("info.replyMetaToggle")}
          data-testid="reply-meta-toggle"
          onClick={onToggle}
        >
          <Info size={12} aria-hidden="true" />
        </button>
      ) : null}
    </span>
  );
}

/** What the ⓘ folded out: one muted line per fact, under the reply. */
export function ReplyMetaDetails({ meta }: { meta: ReplyMeta }) {
  const { t } = useI18n();
  const pct =
    meta.contextTokens !== undefined &&
    typeof meta.contextWindow === "number" &&
    meta.contextWindow > 0
      ? Math.min(100, Math.round((meta.contextTokens / meta.contextWindow) * 100))
      : null;
  const tokens = [
    meta.inputTokens !== undefined
      ? t("replyMeta.tokensIn", { n: formatCount(meta.inputTokens) })
      : null,
    meta.outputTokens !== undefined
      ? t("replyMeta.tokensOut", { n: formatCount(meta.outputTokens) })
      : null,
    meta.cacheReadTokens
      ? t("replyMeta.cacheRead", { n: formatCount(meta.cacheReadTokens) })
      : null,
  ].filter(Boolean);
  return (
    <div className="bubble__meta-details" data-testid="reply-meta-details">
      {meta.thinkingLevel ? (
        <span className="bubble__meta-row">
          {t("replyMeta.thinking")}: {meta.thinkingLevel}
        </span>
      ) : null}
      {tokens.length > 0 ? (
        <span className="bubble__meta-row">
          {t("replyMeta.tokens")}: {tokens.join(" · ")}
        </span>
      ) : null}
      {meta.contextTokens !== undefined ? (
        <span className="bubble__meta-row">
          {t("replyMeta.context")}: {formatCount(meta.contextTokens)}
          {typeof meta.contextWindow === "number" && meta.contextWindow > 0
            ? ` / ${formatCount(meta.contextWindow)} (${pct}%)`
            : ""}
          {pct !== null ? (
            <span className="bubble__meta-bar" aria-hidden="true">
              <span className="bubble__meta-bar-fill" style={{ width: `${pct}%` }} />
            </span>
          ) : null}
        </span>
      ) : null}
      {meta.costUsd !== undefined ? (
        <span className="bubble__meta-row">
          {t("replyMeta.cost")}: ${meta.costUsd.toFixed(4)}
        </span>
      ) : null}
    </div>
  );
}
