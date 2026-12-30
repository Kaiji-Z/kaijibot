import type { GatewayRequest } from "./attention.ts";

// The approval-resolve wrappers (spec §5.5 action table). Param shapes are pinned against
// `src/gateway/protocol/schema/exec-approvals.ts` (`{id, decision}`) and
// plugin-approvals.ts (same); the decision vocabulary is the gateway's
// ("allow-once" | "allow-always" | "deny").

export type ApprovalDecision = "allow-once" | "allow-always" | "deny";

function isApprovalDecision(value: unknown): value is ApprovalDecision {
  return value === "allow-once" || value === "allow-always" || value === "deny";
}

export async function resolveExecApproval(
  request: GatewayRequest,
  params: { id: string; decision: ApprovalDecision },
): Promise<void> {
  await request("exec.approval.resolve", { id: params.id, decision: params.decision });
}

export async function resolvePluginApproval(
  request: GatewayRequest,
  params: { id: string; decision: ApprovalDecision },
): Promise<void> {
  await request("plugin.approval.resolve", { id: params.id, decision: params.decision });
}

export type ExecApprovalInfo = {
  /** The decisions the gateway will accept for this command; undefined when it did not say. */
  allowedDecisions?: readonly ApprovalDecision[];
  /** When the gateway stops waiting. */
  expiresAtMs?: number;
};

/** What the gateway allows for one pending command (exec.approval.get) — the source of truth
 *  for which buttons a card draws. Under 请求批准 allow-always is not among them and a resolve
 *  with it is rejected, so the card must not offer it. */
export async function fetchExecApprovalInfo(
  request: GatewayRequest,
  id: string,
): Promise<ExecApprovalInfo> {
  const res = (await request("exec.approval.get", { id })) as Record<string, unknown> | null;
  const allowed = Array.isArray(res?.allowedDecisions)
    ? res.allowedDecisions.filter(isApprovalDecision)
    : [];
  return {
    allowedDecisions: allowed.length > 0 ? allowed : undefined,
    expiresAtMs: typeof res?.expiresAtMs === "number" ? res.expiresAtMs : undefined,
  };
}
