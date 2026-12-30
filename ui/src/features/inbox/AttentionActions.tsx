import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import type { AttentionItem } from "../../domain/types.ts";
import { useI18n } from "../../i18n/index.ts";
import type { ApprovalDecision } from "../../rpc/approvals.ts";
import { fetchExecApprovalInfo } from "../../rpc/approvals.ts";
import type { GatewayRequest } from "../../rpc/attention.ts";
import { describeActionError } from "./action-error.ts";
import {
  actionsForItem,
  execApprovalActions,
  openSeen,
  pendingExecApprovalIdOf,
  runAttentionAction,
  type AttentionActionId,
} from "./attention-actions.ts";
import { COMPLETION_KINDS } from "./inbox-groups.ts";
import { QuestionCard } from "./question-card.tsx";

// What the user can do about one “needs you” entry (spec §5.5): the question's options and
// free input, or the kind's buttons. A failure keeps the entry in place and shows the error
// inline. One component for the card and — N3 (.goal/SPEC-needs-you-activity.md §3) — for the
// phone's drawer, which pins the same buttons at its bottom.

export const ACTION_LABEL_KEYS: Record<AttentionActionId, string> = {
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

export type AttentionActionsProps = {
  item: AttentionItem;
  /** Overrides the connected singleton (tests). */
  request?: GatewayRequest;
  /** Fires for actions that navigate (view / view-result / back-to-sender). */
  onNavigate?: () => void;
  /** Fires once an action has gone through — a decision, an answer, a confirm (N3: the phone's
   *  drawer closes on it). Not for a failure. */
  onResolved?: () => void;
  /** Starts the test ids: `attention` on the card, `drawer` in the drawer, so the two never
   *  share one when both are on screen. */
  idPrefix?: string;
  /** Drawn after the buttons when there are some, alone in their row when there are none. */
  trailing?: ReactNode;
};

export function AttentionActions({
  item,
  request,
  onNavigate,
  onResolved,
  idPrefix = "attention",
  trailing,
}: AttentionActionsProps) {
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
      onResolved?.();
    } catch (err) {
      // Said in the reader's words first (N4), the raw reason after.
      setError(describeActionError(err, t));
    } finally {
      setBusy(false);
    }
  };

  // A command's buttons follow what the gateway allows for it (P1); every other kind its table.
  const allowedDecisions = useExecApprovalAllowedDecisions(item, request);
  const actions =
    item.kind === "approval.exec" ? execApprovalActions(allowedDecisions) : actionsForItem(item);

  return (
    <>
      {error ? (
        <p className="attention-card__error" role="alert" data-testid={`${idPrefix}-error`}>
          {error}
        </p>
      ) : null}
      {item.kind === "question" && item.status === "open" ? (
        // §8.8: the question answers in place — options plus a free input, no generic actions.
        <QuestionCard item={item} request={request} onAnswered={onResolved} />
      ) : null}
      {item.kind !== "question" && actions.length > 0 ? (
        <div className="attention-card__actions">
          {actions.map((action) => (
            <button
              key={action}
              type="button"
              className="btn"
              data-testid={`${idPrefix}-${action}`}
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
          {trailing}
        </div>
      ) : trailing ? (
        <div className="attention-card__actions">{trailing}</div>
      ) : null}
    </>
  );
}
