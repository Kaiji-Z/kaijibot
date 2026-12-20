import { CircleCheck } from "lucide-react";
import { useMemo, useState } from "react";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { useI18n } from "../../i18n/index.ts";
import { ackAttentionItem } from "../../rpc/attention.ts";
import { useStores } from "../../state/stores-context.tsx";
import { sortOpenAttention } from "./attention-actions.ts";
import { AttentionCard } from "./AttentionCard.tsx";

// The “needs you” inbox (spec §5.5): “等你处理” first (must-handle before notices, newest
// first), “已处理” (acknowledged/resolved within 24 h) folded by default. “全部标为已确认”
// only ever touches the notice kinds — approvals and pairings need their own action.

const DONE_WINDOW_MS = 24 * 60 * 60 * 1000;

const NOTICES = new Set(["run.error", "run.done", "handoff.done"]);

export function InboxPage() {
  const { t } = useI18n();
  const stores = useStores();
  const connection = useGatewayConnection();
  const items = stores.attention((state) => state.items);
  const [showDone, setShowDone] = useState(false);
  const [ackError, setAckError] = useState<string | null>(null);
  const [acking, setAcking] = useState(false);

  const { open, done } = useMemo(() => {
    const now = Date.now();
    return {
      open: sortOpenAttention(items.filter((item) => item.status === "open")),
      done: items.filter(
        (item) => item.status !== "open" && now - item.updatedAt <= DONE_WINDOW_MS,
      ),
    };
  }, [items]);

  const ackAll = async () => {
    setAckError(null);
    setAcking(true);
    try {
      const noticeIds = items.filter((item) => item.status === "open" && NOTICES.has(item.kind));
      for (const item of noticeIds) {
        await ackAttentionItem((method, params) => connection.request(method, params), item.id);
      }
    } catch (err) {
      setAckError(String(err).slice(0, 200));
    } finally {
      setAcking(false);
    }
  };

  return (
    <section className="page-inbox" data-testid="page-inbox">
      <header className="page-inbox__head">
        <h1 className="page-inbox__title">{t("inbox.title")}</h1>
        {open.some((item) => NOTICES.has(item.kind)) ? (
          <button
            type="button"
            className="btn"
            data-testid="inbox-ack-all"
            disabled={acking || connection.status !== "connected"}
            onClick={() => void ackAll()}
          >
            {t("inbox.ackAll")}
          </button>
        ) : null}
      </header>
      {ackError ? (
        <p className="page-inbox__error" role="alert">
          {ackError}
        </p>
      ) : null}
      {open.length === 0 && done.length === 0 ? (
        <p className="page-inbox__empty" data-testid="inbox-empty">
          <span className="page-inbox__empty-icon" aria-hidden>
            <CircleCheck size={26} />
          </span>
          {t("inbox.empty")}
        </p>
      ) : (
        <>
          <div className="page-inbox__group" data-testid="inbox-open">
            {open.map((item) => (
              <AttentionCard key={item.id} item={item} />
            ))}
          </div>
          {done.length > 0 ? (
            <div className="page-inbox__done">
              <button
                type="button"
                className="page-inbox__done-toggle"
                data-testid="inbox-done-toggle"
                onClick={() => setShowDone((value) => !value)}
              >
                {t("inbox.showDone", { count: String(done.length) })}
              </button>
              {showDone ? (
                <div className="page-inbox__group" data-testid="inbox-done-list">
                  {done.map((item) => (
                    <AttentionCard key={item.id} item={item} />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
