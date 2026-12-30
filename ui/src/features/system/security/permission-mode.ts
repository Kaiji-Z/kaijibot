// P1 (.goal/SPEC-needs-you-activity.md §3 阶段一): the two command-permission modes are presets
// over the existing exec-approval keys — no new config value. 完全访问 asks nothing (security
// full, ask off); 请求批准 asks before every command and drops it unanswered (ask always,
// askFallback deny); anything else reads as 自定义. The mode that actually applies is the
// stricter of the policy file and kaijibot.json's tools.exec, the same rule
// resolveExecPolicyScopeSnapshot applies (src/infra/exec-approvals-effective.ts).

export type PermissionMode = "full" | "ask" | "custom";

export type ExecPolicyValues = {
  security: string;
  ask: string;
  askFallback: string;
};

/** The modes a user can pick; 自定义 is only ever read, never written. */
export type PickableMode = Exclude<PermissionMode, "custom">;

/** The pickable modes in display order. */
export const PICKABLE_MODES: readonly PickableMode[] = ["full", "ask"];

/** What a pick writes. 完全访问 only turns asking off — with no question the fallback is never
 *  consulted, so the stored value is left alone. Security is never touched by either mode. */
export const MODE_PRESETS: Record<PickableMode, Partial<ExecPolicyValues>> = {
  full: { ask: "off" },
  ask: { ask: "always", askFallback: "deny" },
};

export function modeOf(values: ExecPolicyValues): PermissionMode {
  // 完全访问 needs security=full too: a deny or allowlist level blocks commands without asking.
  if (values.ask === "off" && values.security === "full") {
    return "full";
  }
  if (values.ask === "always" && values.askFallback === "deny") {
    return "ask";
  }
  return "custom";
}

const SECURITY_RANK: Record<string, number> = { deny: 0, allowlist: 1, full: 2 };
const ASK_RANK: Record<string, number> = { off: 0, "on-miss": 1, always: 2 };

/** An unknown value ranks as the gateway's default for the field (missing keys land here). */
function rank(value: string, table: Record<string, number>, fallback: number): number {
  const known = table[value];
  return known === undefined ? fallback : known;
}

/** The stricter of two security levels: deny < allowlist < full. */
export function minSecurity(a: string, b: string): string {
  const ra = rank(a, SECURITY_RANK, 2);
  const rb = rank(b, SECURITY_RANK, 2);
  return ra <= rb ? a : b;
}

/** The stricter of two ask levels: off < on-miss < always. */
export function maxAsk(a: string, b: string): string {
  const ra = rank(a, ASK_RANK, 0);
  const rb = rank(b, ASK_RANK, 0);
  return ra >= rb ? a : b;
}

/** kaijibot.json's `tools.exec` — the "requested" policy of the stricter-of rule. */
export type RequestedExecPolicy = {
  security?: string;
  ask?: string;
};

const DEFAULT_SECURITY = "full";
const DEFAULT_ASK = "off";

/** The values that actually apply once kaijibot.json's tools.exec is taken into account (the
 *  stricter of the two on each axis); undefined while that config is unknown. The caller reads
 *  the mode off them with modeOf — they may land on no mode at all, e.g. a file that never asks
 *  with a config that always asks leaves the fallback at its permissive default. */
export function effectiveValuesOf(
  saved: ExecPolicyValues,
  requested: RequestedExecPolicy | undefined,
): ExecPolicyValues | undefined {
  if (!requested) {
    return undefined;
  }
  const security = minSecurity(requested.security ?? DEFAULT_SECURITY, saved.security);
  const ask = maxAsk(requested.ask ?? DEFAULT_ASK, saved.ask);
  const askFallback = minSecurity(security, saved.askFallback);
  return { security, ask, askFallback };
}

/** The defaults the gateway fills in for a policy file that omits them. */
export function execPolicyValuesOf(defaults: {
  security?: string;
  ask?: string;
  askFallback?: string;
}): ExecPolicyValues {
  return {
    security: defaults.security ?? DEFAULT_SECURITY,
    ask: defaults.ask ?? DEFAULT_ASK,
    askFallback: defaults.askFallback ?? DEFAULT_SECURITY,
  };
}

/** Reads `tools.exec` {security, ask} out of a config.get snapshot's `resolved`; a value outside
 *  the gateway's vocabulary is dropped so it cannot outrank a real one. Call it only once the
 *  snapshot has arrived — an answered config with no tools.exec is `{}`, an unanswered one is
 *  left `undefined` in the caller. */
export function requestedExecPolicyOf(resolved: Record<string, unknown>): RequestedExecPolicy {
  const tools = resolved?.tools;
  if (!tools || typeof tools !== "object" || Array.isArray(tools)) {
    return {};
  }
  const exec = (tools as Record<string, unknown>).exec;
  if (!exec || typeof exec !== "object" || Array.isArray(exec)) {
    return {};
  }
  const { security, ask } = exec as Record<string, unknown>;
  return {
    ...(typeof security === "string" && security in SECURITY_RANK ? { security } : {}),
    ...(typeof ask === "string" && ask in ASK_RANK ? { ask } : {}),
  };
}
