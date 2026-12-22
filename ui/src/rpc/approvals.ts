import type { GatewayRequest } from "./attention.ts";

// The approval-resolve wrappers (spec §5.5 action table). Param shapes are pinned against
// `src/gateway/protocol/schema/exec-approvals.ts` (`{id, decision}`) and
// `plugin-approvals.ts` (same); the decision vocabulary is the gateway's
// ("allow-once" | "allow-always" | "deny").

export type ApprovalDecision = "allow-once" | "allow-always" | "deny";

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
