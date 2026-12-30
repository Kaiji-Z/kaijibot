import { CircleCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { hasSelectorColumn } from "../../app/breakpoints.ts";
import { pageHasOwnHeading } from "../../app/panes.tsx";
import { appRouter, useRoute } from "../../app/router.ts";
import { useShell } from "../../app/shell-context.tsx";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { useLayout } from "../../app/useLayout.ts";
import type { AttentionItem } from "../../domain/types.ts";
import { useI18n } from "../../i18n/index.ts";
import { ackAttentionItem } from "../../rpc/attention.ts";
import { useStores } from "../../state/stores-context.tsx";
import { AttentionCard } from "./AttentionCard.tsx";
import { COMPLETION_KINDS, partitionOpen, splitAttention } from "./inbox-groups.ts";

// The “needs you” inbox (spec §5.5, §14.3): the decisions first (must-handle, newest first),
// then — N1 (.goal/SPEC-needs-you-activity.md §3) — the failed runs in a group of their own and
// the completion notices folded under 「今天完成」 with a 「知道了」 on each; “已处理”
// (acknowledged/resolved within 24 h) folded by default. “全部标为已确认” only ever touches the
// notice kinds — approvals and pairings need their own action; the failed runs also have their
// own 「都算了」 (N3), which leaves the completions alone.
//
// N3: a tap on a card's head opens the item — a decision in the drawer (on the phone the link
// from a notification opens it by itself), a notice on the phone is confirmed by the tap.
//
// From 960 px the shell's selector column lists the items and carries the fold of “已处理”
// (InboxNav reads and moves the same store); the page's own toggle stays for the phone and the
// narrow layout, which have no selector column.

const NOTICES = new Set(["run.error", "run.done", "handoff.done"]);

export function InboxPage() {
  const { t } = useI18n();
  const stores = useStores();
  const connection = useGatewayConnection();
  const layout = useLayout();
  const { params } = useRoute();
  const items = stores.attention((state) => state.items);
  const attentionLoaded = stores.attention((state) => state.loaded);
  // Where the selector column stands, it carries the fold of “已处理”; elsewhere the page does.
  const ownFold = !hasSelectorColumn(layout);
  // The same layouts also have no tab title in the topbar: the page keeps its own heading
  // there, and it is then the only one (the shell's stays out).
  const ownTitle = pageHasOwnHeading("inbox", layout);
  const showDone = stores.inbox((state) => state.doneOpen);
  const setDoneOpen = stores.inbox((state) => state.setDoneOpen);
  const showCompleted = stores.inbox((state) => state.completedOpen);
  const setCompletedOpen = stores.inbox((state) => state.setCompletedOpen);
  const [ackError, setAckError] = useState<string | null>(null);
  const [acking, setAcking] = useState(false);
  // The deep link's target (spec 9.6 step 3): ?item=<id> highlights and scrolls to the card.
  const targetId = params.item ?? null;
  const ackedTargetRef = useRef<string | null>(null);
  const shell = useShell();
  // N3: the drawer was asked for this item already — by a deep link or by the tap that named
  // it — so the effect below does not ask a second time for the same one.
  const openedForRef = useRef<string | null>(null);
  // A card's 详情 names the item in the address and opens the details beside (or over) the list.
  const inspect = (id: string) => {
    openedForRef.current = id;
    appRouter.navigate("inbox", id === targetId ? {} : { item: id });
    shell.openInspector();
  };

  const { open, done } = splitAttention(items);
  const { decisions, errors, completions } = partitionOpen(open);

  const target = targetId ? (items.find((item) => item.id === targetId) ?? null) : null;
  const targetIsDone = target?.status !== "open" && target != null;
  const isPhone = layout === "phone";

  // N3 (.goal/SPEC-needs-you-activity.md §3): a tap on a card. A decision opens in the drawer
  // with its buttons at the bottom; a notice on the phone is confirmed by the tap — there is
  // nothing to decide, and a drawer must not stay open over a card that is gone. When the
  // confirm is refused the notice opens like a decision, where its button and the error are.
  const tap = (item: AttentionItem) => {
    if (isPhone && item.status === "open" && NOTICES.has(item.kind)) {
      void ackAttentionItem((method, reqParams) => connection.request(method, reqParams), item.id)
        .then(() => undefined)
        .catch(() => inspect(item.id));
      return;
    }
    inspect(item.id);
  };

  // A deep link to an open decision on the phone opens the drawer by itself (N3): the user
  // arrives from the notification to the buttons, not to the list. Asked for once per item —
  // the drawer is then the user's to close, and a later attention change must not reopen it.
  useEffect(() => {
    if (!isPhone || !target || target.status !== "open" || NOTICES.has(target.kind)) {
      return;
    }
    if (openedForRef.current === target.id) {
      return;
    }
    openedForRef.current = target.id;
    shell.openInspector();
  }, [isPhone, target, shell]);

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
  const scrolledForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!targetId) {
      // Picked again later, it is looked for again.
      scrolledForRef.current = null;
      return;
    }
    if (!attentionLoaded) {
      return;
    }
    // The two folds open for the card they hide: “已处理” for a handled one, 「今天完成」 for a
    // completion notice still waiting for its 「知道了」.
    if (targetIsDone) {
      setDoneOpen(true);
    }
    if (target?.status === "open" && COMPLETION_KINDS.has(target.kind)) {
      setCompletedOpen(true);
    }
    // The card may arrive with a later attention pull, so the scroll waits until it exists —
    // and runs ONCE per target. This effect re-runs on every attention change, and each new
    // event (an approval elsewhere, an ack from another tab) used to pull the reader back to
    // the card (review 2026-12-23).
    if (scrolledForRef.current === targetId) {
      return;
    }
    const timer = window.setTimeout(() => {
      const element = document.getElementById(`attention-${targetId}`);
      if (!element) {
        return;
      }
      scrolledForRef.current = targetId;
      element.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [targetId, target, targetIsDone, attentionLoaded, items, setDoneOpen, setCompletedOpen]);

  const cardOf = (item: AttentionItem) => (
    <AttentionCard
      key={item.id}
      item={item}
      highlighted={item.id === targetId}
      onInspect={() => inspect(item.id)}
      onOpen={() => tap(item)}
    />
  );

  /** Confirms each of `targets` by its own call — one refused ack must not stop the others,
   *  every remaining one still gets its chance, and the failures surface together. */
  const ackItems = async (targets: AttentionItem[]) => {
    setAckError(null);
    setAcking(true);
    const failures: string[] = [];
    try {
      for (const item of targets) {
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
  const ackAll = () =>
    ackItems(items.filter((item) => item.status === "open" && NOTICES.has(item.kind)));
  // 「都算了」 is the failed runs' own: the header's 「全部标为已确认」 would take the
  // completions along with them (N3).
  const ackErrors = () => ackItems(errors);

  return (
    <section className="page-inbox" data-testid="page-inbox">
      <header className="page-inbox__head">
        {/* The tab title stands in the topbar from 960 px (spec §14.2); the page names it again
            only where the topbar has none (the phone and the narrow layout). */}
        {ownTitle ? <h1 className="page-inbox__title">{t("inbox.title")}</h1> : null}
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
          {decisions.length > 0 ? (
            <div className="page-inbox__group" data-testid="inbox-open">
              {decisions.map(cardOf)}
            </div>
          ) : null}
          {errors.length > 0 ? (
            // A failed run waits for no decision: it stands apart, named by how many there are,
            // and can be let go of together — 「都算了」 touches the failed runs only.
            <section className="page-inbox__section" data-testid="inbox-errors">
              <div className="page-inbox__heading-row">
                <h2 className="page-inbox__heading" data-testid="inbox-errors-title">
                  {t("inbox.groupErrors", { count: String(errors.length) })}
                </h2>
                <button
                  type="button"
                  className="btn"
                  data-testid="inbox-errors-dismiss"
                  disabled={acking || connection.status !== "connected"}
                  onClick={() => void ackErrors()}
                >
                  {t("inbox.dismissErrors")}
                </button>
              </div>
              <div className="page-inbox__group">{errors.map(cardOf)}</div>
            </section>
          ) : null}
          {completions.length > 0 ? (
            <div className="page-inbox__done" data-testid="inbox-completed">
              {/* As with “已处理”: where the selector column stands, its toggle moves this fold. */}
              {ownFold ? (
                <button
                  type="button"
                  className="page-inbox__done-toggle"
                  data-testid="inbox-completed-toggle"
                  aria-expanded={showCompleted}
                  onClick={() => setCompletedOpen(!showCompleted)}
                >
                  {t("inbox.showCompleted", { count: String(completions.length) })}
                </button>
              ) : null}
              {showCompleted ? (
                <div className="page-inbox__group" data-testid="inbox-completed-list">
                  {completions.map(cardOf)}
                </div>
              ) : null}
            </div>
          ) : null}
          {done.length > 0 ? (
            <div className="page-inbox__done">
              {ownFold ? (
                <button
                  type="button"
                  className="page-inbox__done-toggle"
                  data-testid="inbox-done-toggle"
                  aria-expanded={showDone}
                  onClick={() => setDoneOpen(!showDone)}
                >
                  {t("inbox.showDone", { count: String(done.length) })}
                </button>
              ) : null}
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
