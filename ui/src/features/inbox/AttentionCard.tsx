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
import type { ApprovalDecision } from "../../rpc/approvals.ts";
import { fetchExecApprovalInfo } from "../../rpc/approvals.ts";
import type { GatewayRequest } from "../../rpc/attention.ts";
import {
  actionsForItem,
  detailLinesOf,
  execApprovalActions,
  openSeen,
  pendingExecApprovalIdOf,
  runAttentionAction,
  titleKeyOf,
  type AttentionActionId,
} from "./attention-actions.ts";
import { expiryOutcomeOf, fetchExpiryPolicy, type ExpiryOutcome } from "./exec-expiry.ts";
import { COMPLETION_KINDS } from "./inbox-groups.ts";
import { QuestionCard } from "./question-card.tsx";

// One “needs you” entry (spec §5.5): type icon, bot name, title, detail, relative time,
// per-kind actions. Failure keeps the card in place and shows the error inline.
//
// N2 (.goal/SPEC-needs-you-activity.md §3) — the card's lines: the type word with 「已等 X」
// that moves every minute; why it stopped; the content once; the buttons, and for a command
// what happens at its deadline by the setting that applies.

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

const ACTION_LABEL_KEYS: Record<AttentionActionId, string> = {
  "allow-once": "card.allowOnce",
  "allow-always": "card.allowAlways",
  deny: "card.deny",
  allow: "card.allow",
  approve: "card.approve",
  reject: "card.reject",
  ack: "card.ack",
  view: "card.view",
  "view-result": "card.viewResult",
  "back-to-sender": "card.backToSender",
};

/** What the gateway will accept for one pending command (P1): asked once per open command.
 *  `undefined` until it answers — and for good when the lookup fails — and the card then keeps
 *  every button. Under 请求批准 the answer leaves allow-always out. */
function useExecApprovalAllowedDecisions(
  item: AttentionItem,
  request?: GatewayRequest,
): readonly ApprovalDecision[] | undefined {
  const connection = useGatewayConnection();
  const connectionRequest = connection.request;
  const [allowed, setAllowed] = useState<readonly ApprovalDecision[] | undefined>(undefined);
  const approvalId = pendingExecApprovalIdOf(item);
  useEffect(() => {
    if (!approvalId) {
      setAllowed(undefined);
      return;
    }
    // The lookup is not an action: its failure shows nothing and changes nothing.
    const effectiveRequest: GatewayRequest =
      request ?? ((method, params) => connectionRequest(method, params));
    let cancelled = false;
    fetchExecApprovalInfo(effectiveRequest, approvalId)
      .then((info) => {
        if (!cancelled) {
          setAllowed(info.allowedDecisions);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [approvalId, request, connectionRequest]);
  return allowed;
}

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
};

export function AttentionCard({
  item,
  request,
  onNavigate,
  highlighted,
  onInspect,
}: AttentionCardProps) {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: AttentionActionId) => {
    if (busy) {
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const effectiveRequest: GatewayRequest =
        request ?? ((method, params) => connection.request(method, params));
      await runAttentionAction(effectiveRequest, item, action);
      if (action === "view" || action === "view-result" || action === "back-to-sender") {
        onNavigate?.();
      }
      if (openSeen(item)) {
        // run.done: opening it counts as confirming it (§5.5).
        const seenRequest: GatewayRequest =
          request ?? ((method, params) => connection.request(method, params));
        void seenRequest("attention.ack", { id: item.id }).catch(() => undefined);
      }
    } catch (err) {
      setError(String(err).slice(0, 200));
    } finally {
      setBusy(false);
    }
  };

  // A kind this build does not know still gets a card; the bell stands in for its icon.
  const KindIcon = KIND_ICONS[item.kind] ?? Bell;
  // A command's buttons follow what the gateway allows for it (P1); every other kind its table.
  const allowedDecisions = useExecApprovalAllowedDecisions(item, request);
  const actions =
    item.kind === "approval.exec" ? execApprovalActions(allowedDecisions) : actionsForItem(item);
  const now = useMinuteNow();
  const expiry = useExpiryOutcome(item, request);
  // An open question is on the card once: the question card draws it with its 「它要你选：」.
  const questionDrawnElsewhere = item.kind === "question" && item.status === "open";
  const detail = detailLinesOf(item, { questionDrawnElsewhere });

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
        <span className="attention-card__title">
          {t(titleKeyOf(item))}
          {item.agentId ? <span className="attention-card__bot"> · {item.agentId}</span> : null}
        </span>
        <span className="attention-card__time" data-testid="attention-waited">
          {t("card.waited", { duration: formatWaited(now - item.createdAt, t) })}
        </span>
      </div>
      {detail.length > 0 ? <pre className="attention-card__detail">{detail.join("\n")}</pre> : null}
      {expiry ? (
        <p className="attention-card__expiry" data-testid="attention-expiry">
          {t(EXPIRY_KEY[expiry])}
        </p>
      ) : null}
      {error ? (
        <p className="attention-card__error" role="alert" data-testid="attention-error">
          {error}
        </p>
      ) : null}
      {item.kind === "question" && item.status === "open" ? (
        // §8.8: the question answers in place — options plus a free input, no generic actions.
        <QuestionCard item={item} />
      ) : null}
      {item.kind !== "question" && actions.length > 0 ? (
        <div className="attention-card__actions">
          {actions.map((action) => (
            <button
              key={action}
              type="button"
              className="btn"
              data-testid={`attention-${action}`}
              disabled={busy || (!connected && request === undefined)}
              onClick={() => void run(action)}
            >
              {/* A completion's confirm reads 知道了; a failed run keeps the notice wording. */}
              {t(
                action === "ack" && COMPLETION_KINDS.has(item.kind)
                  ? "card.gotIt"
                  : ACTION_LABEL_KEYS[action],
              )}
            </button>
          ))}
          {onInspect ? (
            <button
              type="button"
              className="btn"
              data-testid="attention-inspect"
              onClick={onInspect}
            >
              {t("shell.details")}
            </button>
          ) : null}
        </div>
      ) : onInspect ? (
        <div className="attention-card__actions">
          <button type="button" className="btn" data-testid="attention-inspect" onClick={onInspect}>
            {t("shell.details")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
