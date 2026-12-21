import { CircleCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRoute } from "../../app/router.ts";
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
  const { params } = useRoute();
  const items = stores.attention((state) => state.items);
  const attentionLoaded = stores.attention((state) => state.loaded);
  const [showDone, setShowDone] = useState(false);
  const [ackError, setAckError] = useState<string | null>(null);
  const [acking, setAcking] = useState(false);
  // The deep link's target (spec 9.6 step 3): ?item=<id> highlights and scrolls to the card.
  const targetId = params.item ?? null;
  const ackedTargetRef = useRef<string | null>(null);

  const { open, done } = useMemo(() => {
    const now = Date.now();
    return {
      open: sortOpenAttention(items.filter((item) => item.status === "open")),
      done: items.filter(
        (item) => item.status !== "open" && now - item.updatedAt <= DONE_WINDOW_MS,
      ),
    };
  }, [items]);

  const target = targetId ? (items.find((item) => item.id === targetId) ?? null) : null;
  const targetIsDone = target?.status !== "open" && target != null;

  // The deep-linked notice is confirmed by opening the inbox (§4.5's contract: tapping the
  // notification means seen) — only the notice kinds; approvals and questions stay open.
  useEffect(() => {
    if (!target || target.status !== "open" || !NOTICES.has(target.kind)) {
      return;
    }
    if (ackedTargetRef.current === target.id || connection.status !== "connected") {
      return;
    }
    ackedTargetRef.current = target.id;
    void ackAttentionItem((method, reqParams) => connection.request(method, reqParams), target.id)
      .then(() => undefined)
      .catch(() => {
        ackedTargetRef.current = null;
      });
  }, [target, connection]);

  // Scroll the target card into view once it is on the page; unfold the done group for it.
  useEffect(() => {
    if (!targetId || !attentionLoaded) {
      return;
    }
    if (targetIsDone) {
      setShowDone(true);
    }
    // The card may arrive with a later attention pull; retry on the next render pass.
    const timer = window.setTimeout(() => {
      const element = document.getElementById(`attention-${targetId}`);
      element?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [targetId, targetIsDone, attentionLoaded, items]);

  const ackAll = async () => {
    setAckError(null);
    setAcking(true);
    const failures: string[] = [];
    try {
      const noticeIds = items.filter((item) => item.status === "open" && NOTICES.has(item.kind));
      for (const item of noticeIds) {
        // One refused ack must not stop the others — every remaining notice still gets its
        // chance, and the failures surface together (review finding).
        try {
          await ackAttentionItem(
            (method, reqParams) => connection.request(method, reqParams),
            item.id,
          );
        } catch (err) {
          failures.push(String(err).slice(0, 120));
        }
      }
    } finally {
      if (failures.length > 0) {
        setAckError(failures.join("；").slice(0, 200));
      }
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
        attentionLoaded ? (
          <p className="page-inbox__empty" data-testid="inbox-empty">
            <span className="page-inbox__empty-icon" aria-hidden>
              <CircleCheck size={26} />
            </span>
            {t("inbox.empty")}
          </p>
        ) : (
          // Before the first attention pull (or while it runs) the list is UNKNOWN, not empty.
          <p className="page-inbox__empty" data-testid="inbox-loading">
            {t("inbox.loading")}
          </p>
        )
      ) : (
        <>
          <div className="page-inbox__group" data-testid="inbox-open">
            {open.map((item) => (
              <AttentionCard key={item.id} item={item} highlighted={item.id === targetId} />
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
                    <AttentionCard key={item.id} item={item} highlighted={item.id === targetId} />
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
