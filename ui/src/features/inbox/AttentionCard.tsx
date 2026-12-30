import {
  ArrowRightLeft,
  Bell,
  Blocks,
  CircleCheck,
  CircleQuestionMark,
  CircleX,
  Link2,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { formatWaited } from "../../domain/bot-status.ts";
import type { AttentionItem, AttentionKind } from "../../domain/types.ts";
import { useI18n } from "../../i18n/index.ts";
import type { GatewayRequest } from "../../rpc/attention.ts";
import { detailLinesOf, pendingExecApprovalIdOf, titleKeyOf } from "./attention-actions.ts";
import { AttentionActions } from "./AttentionActions.tsx";
import { expiryOutcomeOf, fetchExpiryPolicy, type ExpiryOutcome } from "./exec-expiry.ts";

// One “needs you” entry (spec §5.5): type icon, bot name, title, detail, relative time,
// per-kind actions. Failure keeps the card in place and shows the error inline.
//
// N2 (.goal/SPEC-needs-you-activity.md §3) — the card's lines: the type word with 「已等 X」
// that moves every minute; why it stopped; the content once; the buttons, and for a command
// what happens at its deadline by the setting that applies.
//
// N3 — the head is the way into the drawer: with `onOpen` it is one button (the phone's tap on
// the card); the buttons below decide where the card stands.

/** The kind's icon: what is being asked of the user, drawn in the kind's color by the CSS. */
export const KIND_ICONS: Record<AttentionKind, LucideIcon> = {
  "approval.exec": SquareTerminal,
  "approval.plugin": Blocks,
  pairing: Link2,
  question: CircleQuestionMark,
  "run.error": CircleX,
  "run.done": CircleCheck,
  "handoff.done": ArrowRightLeft,
};

/** `Date.now()`, read again every minute on the minute, so 「已等」 moves while the card is up. */
function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // The first tick lands on the next minute boundary; the cards on a page turn together.
    let timer = window.setTimeout(
      function tick() {
        setNow(Date.now());
        timer = window.setTimeout(tick, 60_000);
      },
      60_000 - (Date.now() % 60_000),
    );
    return () => window.clearTimeout(timer);
  }, []);
  return now;
}

const EXPIRY_KEY: Record<ExpiryOutcome, string> = {
  stops: "card.expiryStops",
  runs: "card.expiryRuns",
  list: "card.expiryList",
};

/** What happens to an open command nobody answers (N2), by the setting that applies —
 *  `undefined` until the policy is read, and for good when it cannot be: then the card says
 *  nothing about the deadline rather than guessing. */
function useExpiryOutcome(
  item: AttentionItem,
  request?: GatewayRequest,
): ExpiryOutcome | undefined {
  const connection = useGatewayConnection();
  const connectionRequest = connection.request;
  const approvalId = pendingExecApprovalIdOf(item);
  const open = item.status === "open";
  const [outcome, setOutcome] = useState<ExpiryOutcome | undefined>(undefined);
  useEffect(() => {
    if (!approvalId || !open) {
      setOutcome(undefined);
      return;
    }
    const effectiveRequest: GatewayRequest =
      request ?? ((method, params) => connectionRequest(method, params));
    let cancelled = false;
    fetchExpiryPolicy(effectiveRequest)
      .then((policy) => {
        if (!cancelled) {
          setOutcome(expiryOutcomeOf(policy, item.agentId));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [approvalId, open, item.agentId, request, connectionRequest]);
  return outcome;
}

export type AttentionCardProps = {
  item: AttentionItem;
  /** Overrides the connected singleton (tests). */
  request?: GatewayRequest;
  /** Fires for actions that navigate (view / view-result / back-to-sender / run.done open). */
  onNavigate?: () => void;
  /** The ?item= deep link's target: drawn with the highlight ring. */
  highlighted?: boolean;
  /** Offered when the shell can show this item's full context: names the item in the address
   *  and opens the details (the phone's bottom drawer, the narrow layout's side page, the
   *  medium layout's sheet — the wide column is usually standing already). */
  onInspect?: () => void;
  /** N3: a tap on the card's head. The page decides what it means — a decision opens in the
   *  drawer, a notice on the phone is confirmed by it. Without it the head is plain text. */
  onOpen?: () => void;
};

export function AttentionCard({
  item,
  request,
  onNavigate,
  highlighted,
  onInspect,
  onOpen,
}: AttentionCardProps) {
  const { t } = useI18n();
  // A kind this build does not know still gets a card; the bell stands in for its icon.
  const KindIcon = KIND_ICONS[item.kind] ?? Bell;
  const now = useMinuteNow();
  const expiry = useExpiryOutcome(item, request);
  // An open question is on the card once: the question card draws it with its 「它要你选：」.
  const questionDrawnElsewhere = item.kind === "question" && item.status === "open";
  const detail = detailLinesOf(item, { questionDrawnElsewhere });

  const heading = (
    <>
      <span className="attention-card__title">
        {t(titleKeyOf(item))}
        {item.agentId ? <span className="attention-card__bot"> · {item.agentId}</span> : null}
      </span>
      <span className="attention-card__time" data-testid="attention-waited">
        {t("card.waited", { duration: formatWaited(now - item.createdAt, t) })}
      </span>
    </>
  );

  return (
    <div
      className={`attention-card attention-card--${item.status}${highlighted ? " is-highlighted" : ""}`}
      data-testid="attention-card"
      data-kind={item.kind}
      // The deep link's anchor (?item=<id>, spec 9.6 step 3): item ids carry colons, which an
      // id attribute allows; lookups go through getElementById, never a CSS selector.
      id={`attention-${item.id}`}
    >
      <div className="attention-card__head">
        <span className="attention-card__icon" aria-hidden>
          <KindIcon size={17} />
        </span>
        {onOpen ? (
          <button
            type="button"
            className="attention-card__open"
            data-testid="attention-open"
            title={t("card.openDetails")}
            onClick={onOpen}
          >
            {heading}
          </button>
        ) : (
          heading
        )}
      </div>
      {detail.length > 0 ? <pre className="attention-card__detail">{detail.join("\n")}</pre> : null}
      {expiry ? (
        <p className="attention-card__expiry" data-testid="attention-expiry">
          {t(EXPIRY_KEY[expiry])}
        </p>
      ) : null}
      <AttentionActions
        item={item}
        request={request}
        onNavigate={onNavigate}
        trailing={
          onInspect ? (
            <button
              type="button"
              className="btn"
              data-testid="attention-inspect"
              onClick={onInspect}
            >
              {t("shell.details")}
            </button>
          ) : null
        }
      />
    </div>
  );
}
