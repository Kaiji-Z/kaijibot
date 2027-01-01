import type { AcpPermissionAsk, AcpPermissionAsker } from "kaijibot/plugin-sdk/acp-runtime";

/**
 * Puts a permission request to the gateway's plugin-approval chain
 * (`plugin.approval.request`) and brings back the operator's decision — the
 * same road the embedded loop takes for a command that needs approval
 * (`bash-tools.exec-approval-request.ts`). The chain decides who approves
 * and where the card lands (the conversation's own route, the Control UI's
 * needs-you list, `/approve`); this only carries the question and the answer.
 */

/** How long the operator has, as for any plugin approval. */
export const PERMISSION_APPROVAL_TIMEOUT_MS = 120_000;

export type GatewayCaller = (
  method: string,
  opts: { timeoutMs: number },
  params: unknown,
  extra?: { expectFinal?: boolean },
) => Promise<unknown>;

const DECISIONS = ["allow-once", "allow-always", "deny"] as const;

export function createGatewayPermissionAsker(deps: {
  call: GatewayCaller;
  timeoutMs?: number;
}): AcpPermissionAsker {
  const timeoutMs = deps.timeoutMs ?? PERMISSION_APPROVAL_TIMEOUT_MS;
  return async (ask: AcpPermissionAsk) => {
    try {
      const result = (await deps.call(
        "plugin.approval.request",
        // The call outlives the approval's own wait, so a timeout reads as "nobody decided".
        { timeoutMs: timeoutMs + 15_000 },
        { pluginId: "antigravity", ...ask, timeoutMs },
        { expectFinal: true },
      )) as { decision?: unknown } | null;
      const decision = result?.decision;
      return typeof decision === "string" && (DECISIONS as readonly string[]).includes(decision)
        ? (decision as (typeof DECISIONS)[number])
        : null;
    } catch {
      return null;
    }
  };
}

/** The gateway caller, loaded when first needed so the plugin's entry stays light. */
export function loadGatewayCaller(): Promise<GatewayCaller> {
  return import("kaijibot/plugin-sdk/approval-gateway-runtime").then(
    (module) => module.callGatewayTool,
  );
}
