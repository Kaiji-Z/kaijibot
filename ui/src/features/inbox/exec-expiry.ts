import type { GatewayRequest } from "../../rpc/attention.ts";
import { fetchConfigSnapshot } from "../../rpc/config.ts";
import { fetchExecApprovals, type ExecApprovalsSnapshot } from "../../rpc/system-data.ts";
import {
  effectiveValuesOf,
  execPolicyValuesOf,
  requestedExecPolicyOf,
  type RequestedExecPolicy,
} from "../system/security/permission-mode.ts";

// N2 (.goal/SPEC-needs-you-activity.md §3): what happens to a command nobody answered when its
// time is up, written on its card beforehand. The card does not guess: it reads the policy file
// (exec.approvals.get) and kaijibot.json (config.get) and applies the gateway's own rule — the
// stricter of the two on each axis (src/infra/exec-approvals-effective.ts), an agent's own
// entry over the `*` entry over the defaults. The outcome is the effective askFallback:
// deny stops the command, full runs it, allowlist lets the listed commands run and stops the
// rest (resolveBaseExecApprovalDecision, src/agents/bash-tools.exec-host-shared.ts). A value
// this build does not know, or a lookup that fails, says nothing — the card keeps its buttons.

export type ExpiryOutcome = "stops" | "runs" | "list";

export type ExpiryPolicy = {
  file: ExecApprovalsSnapshot;
  /** kaijibot.json as config.get resolved it. */
  resolved: Record<string, unknown>;
};

const OUTCOME_BY_FALLBACK: Record<string, ExpiryOutcome> = {
  deny: "stops",
  full: "runs",
  allowlist: "list",
};

type PolicyField = "security" | "ask" | "askFallback";

/** One field for one agent: its own entry, else the `*` entry, else the file's defaults. */
function fieldOf(file: ExecApprovalsSnapshot, agentId: string | undefined, field: PolicyField) {
  const entry = (id: string): unknown => file.file.agents?.[id];
  const read = (value: unknown): string | undefined =>
    value &&
    typeof value === "object" &&
    typeof (value as Record<string, unknown>)[field] === "string"
      ? (value as Record<string, string>)[field]
      : undefined;
  return (
    (agentId ? read(entry(agentId)) : undefined) ?? read(entry("*")) ?? file.file.defaults?.[field]
  );
}

/** The config's tools.exec for one agent: its own under agents.list, else the global one. */
function requestedPolicyFor(
  resolved: Record<string, unknown>,
  agentId: string | undefined,
): RequestedExecPolicy {
  const list = resolved.agents && typeof resolved.agents === "object" ? resolved.agents : undefined;
  const agents = list && "list" in list && Array.isArray(list.list) ? list.list : [];
  const own = agents.find(
    (agent): agent is { id?: unknown; tools?: { exec?: unknown } } =>
      typeof agent === "object" &&
      agent !== null &&
      "id" in agent &&
      (agent as { id?: unknown }).id === agentId,
  );
  const ownExec = own?.tools?.exec;
  if (ownExec && typeof ownExec === "object" && !Array.isArray(ownExec)) {
    return requestedExecPolicyOf({ tools: { exec: ownExec } });
  }
  return requestedExecPolicyOf(resolved);
}

/** The outcome for one agent's command under `policy`; undefined when it cannot be told. */
export function expiryOutcomeOf(policy: ExpiryPolicy, agentId?: string): ExpiryOutcome | undefined {
  const saved = execPolicyValuesOf({
    security: fieldOf(policy.file, agentId, "security"),
    ask: fieldOf(policy.file, agentId, "ask"),
    askFallback: fieldOf(policy.file, agentId, "askFallback"),
  });
  const effective = effectiveValuesOf(saved, requestedPolicyFor(policy.resolved, agentId));
  if (!effective) {
    return undefined;
  }
  return OUTCOME_BY_FALLBACK[effective.askFallback];
}

// One round for every command card on a page: the two files do not differ between cards, so
// the cards that mount together share the lookup. Keyed by the request function — a test's
// stand-in and the live connection never share an answer.
const inFlight = new WeakMap<GatewayRequest, Promise<ExpiryPolicy>>();

export function fetchExpiryPolicy(request: GatewayRequest): Promise<ExpiryPolicy> {
  const running = inFlight.get(request);
  if (running) {
    return running;
  }
  const started = (async () => {
    const [file, config] = await Promise.all([
      fetchExecApprovals(request),
      fetchConfigSnapshot(request),
    ]);
    return { file, resolved: config.resolved ?? {} };
  })().finally(() => {
    inFlight.delete(request);
  });
  inFlight.set(request, started);
  return started;
}
