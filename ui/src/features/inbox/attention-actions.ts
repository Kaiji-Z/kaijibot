import { appRouter } from "../../app/router.ts";
import type { AttentionItem } from "../../domain/types.ts";
import type { ApprovalDecision } from "../../rpc/approvals.ts";
import { resolveExecApproval, resolvePluginApproval } from "../../rpc/approvals.ts";
import { ackAttentionItem, type GatewayRequest } from "../../rpc/attention.ts";
import {
  approveDevicePair,
  approveNodePair,
  rejectDevicePair,
  rejectNodePair,
} from "../../rpc/devices.ts";

// The per-kind action table of spec §5.5. One dispatch + one presentation helper per concern,
// so the inbox page and the home strip render and act identically.

export type AttentionActionId =
  | "allow-once"
  | "allow-always"
  | "deny"
  | "allow"
  | "approve"
  | "reject"
  | "ack"
  | "view"
  | "view-result"
  | "back-to-sender";

/** Kinds that need a decision (§4.5 levels); the notifications module gates these separately. */
export const MUST_HANDLE_KINDS = new Set([
  "approval.exec",
  "approval.plugin",
  "pairing",
  "question",
]);

/** Open items in display order (§5.5): must-handle first, newest first within a group. */
export function sortOpenAttention(items: AttentionItem[]): AttentionItem[] {
  return items.toSorted((a, b) => {
    const aMust = MUST_HANDLE_KINDS.has(a.kind) ? 1 : 0;
    const bMust = MUST_HANDLE_KINDS.has(b.kind) ? 1 : 0;
    if (aMust !== bMust) {
      return bMust - aMust;
    }
    return b.createdAt - a.createdAt;
  });
}

/** Actions every kind offers, in display order; the empty kind renders none. */
export function actionsForItem(item: AttentionItem): AttentionActionId[] {
  switch (item.kind) {
    case "approval.exec":
      return execApprovalActions();
    case "approval.plugin":
      return ["allow", "reject"];
    case "pairing":
      return item.detail.source === "node" ? ["approve", "reject"] : ["approve", "reject"];
    case "question":
      // The answer card (options + free input) lands with T3.5 (§8.8).
      return [];
    case "run.error":
      return ["view", "ack"];
    case "run.done":
      // N1: a completion notice carries 「知道了」; opening it still counts as seen (openSeen).
      return ["view", "ack"];
    case "handoff.done":
      return ["view-result", "back-to-sender", "ack"];
    default:
      return [];
  }
}

const EXEC_APPROVAL_DECISION_OF: Partial<Record<AttentionActionId, ApprovalDecision>> = {
  "allow-once": "allow-once",
  "allow-always": "allow-always",
  deny: "deny",
};

/** A pending command's buttons, narrowed to the decisions the gateway allows for it. Under
 *  请求批准 allow-always is not among them (the resolve would be rejected), so the card does not
 *  draw it. No answer yet — or a lookup that failed — keeps every button. */
export function execApprovalActions(allowed?: readonly ApprovalDecision[]): AttentionActionId[] {
  const base: AttentionActionId[] = ["allow-once", "deny", "allow-always"];
  if (!allowed) {
    return base;
  }
  const narrowed = base.filter((action) => {
    const decision = EXEC_APPROVAL_DECISION_OF[action];
    return decision !== undefined && allowed.includes(decision);
  });
  return narrowed.length > 0 ? narrowed : base;
}

/** The id to look a pending command up by (exec.approval.get); null for every other item and for
 *  a command already resolved. */
export function pendingExecApprovalIdOf(item: AttentionItem): string | null {
  if (item.kind !== "approval.exec" || item.status !== "open") {
    return null;
  }
  return typeof item.detail.approvalId === "string" ? item.detail.approvalId : item.id;
}

/** Runs one action; a rejected promise leaves the card in place (§5.5 failure rule). */
export function runAttentionAction(
  request: GatewayRequest,
  item: AttentionItem,
  action: AttentionActionId,
): Promise<void> {
  switch (action) {
    case "allow-once":
      return resolveExecApproval(request, {
        id: approvalIdOf(item),
        decision: "allow-once",
      });
    case "allow-always":
      return resolveExecApproval(request, {
        id: approvalIdOf(item),
        decision: "allow-always",
      });
    case "deny":
      return item.kind === "approval.plugin"
        ? resolvePluginApproval(request, { id: approvalIdOf(item), decision: "deny" })
        : resolveExecApproval(request, { id: approvalIdOf(item), decision: "deny" });
    case "allow":
      return resolvePluginApproval(request, { id: approvalIdOf(item), decision: "allow-once" });
    case "approve":
      return item.detail.source === "node"
        ? approveNodePair(request, requestIdOf(item))
        : approveDevicePair(request, requestIdOf(item));
    case "reject":
      // The label is shared: a plugin's 拒绝 resolves the plugin approval, a pairing's 拒绝
      // rejects the device/node request.
      if (item.kind === "approval.plugin") {
        return resolvePluginApproval(request, { id: approvalIdOf(item), decision: "deny" });
      }
      return item.detail.source === "node"
        ? rejectNodePair(request, requestIdOf(item))
        : rejectDevicePair(request, requestIdOf(item));
    case "ack":
      return ackAttentionItem(request, item.id).then(() => undefined);
    case "view":
    case "view-result":
    case "back-to-sender": {
      const botId = navBotId(item, action);
      if (botId) {
        appRouter.navigate("bot", { id: botId });
      }
      return Promise.resolve();
    }
    default:
      return Promise.resolve();
  }
}

function approvalIdOf(item: AttentionItem): string {
  return typeof item.detail.approvalId === "string" ? item.detail.approvalId : item.id;
}

function requestIdOf(item: AttentionItem): string {
  return typeof item.detail.requestId === "string" ? item.detail.requestId : item.id;
}

function navBotId(item: AttentionItem, action: AttentionActionId): string | undefined {
  if (action === "view") {
    return item.agentId;
  }
  // handoff.done: the result lives with the receiving bot, the note with the sender.
  const to = typeof item.detail.toAgentId === "string" ? item.detail.toAgentId : undefined;
  const from = typeof item.detail.fromAgentId === "string" ? item.detail.fromAgentId : undefined;
  return action === "back-to-sender" ? (from ?? to) : (to ?? from);
}

/** run.done counts as seen the moment it is opened (§5.5). */
export function openSeen(item: AttentionItem): boolean {
  return item.kind === "run.done" && item.status === "open";
}

/** The i18n key of the card title, per kind (+ pairing source). */
export function titleKeyOf(item: AttentionItem): string {
  switch (item.kind) {
    case "approval.exec":
      return "card.title.approvalExec";
    case "approval.plugin":
      return "card.title.approvalPlugin";
    case "pairing":
      return item.detail.source === "node" ? "card.title.pairingNode" : "card.title.pairingDevice";
    case "question":
      return "card.title.question";
    case "run.error":
      return "card.title.runError";
    case "run.done":
      return "card.title.runDone";
    case "handoff.done":
      return "card.title.handoffDone";
    default:
      return "card.title.runError";
  }
}

/** The monospace detail lines under the title (command / package / device / error). An open
 *  question is drawn by the question card with its 「它要你选：」 line (N2), so the card leaves
 *  it out here — the question is on the card once. */
export function detailLinesOf(
  item: AttentionItem,
  opts: { questionDrawnElsewhere?: boolean } = {},
): string[] {
  const lines: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === "string" && value.trim()) {
      lines.push(value);
    }
  };
  switch (item.kind) {
    case "approval.exec":
      push(item.detail.command);
      push(typeof item.detail.cwd === "string" && item.detail.cwd ? item.detail.cwd : undefined);
      break;
    case "approval.plugin":
      push(item.detail.pluginId);
      push(item.detail.packageName);
      break;
    case "pairing":
      push(item.detail.displayName);
      push(item.detail.platform);
      push(item.detail.clientId);
      break;
    case "question":
      push(opts.questionDrawnElsewhere ? undefined : item.detail.question);
      break;
    case "run.error":
      push(item.detail.errorMessage);
      break;
    case "run.done":
      push(item.detail.preview);
      break;
    case "handoff.done":
      push(item.detail.handoffId);
      break;
    default:
      break;
  }
  return lines;
}
