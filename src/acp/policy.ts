import type { KaijiBotConfig } from "../config/config.js";
import { normalizeAgentId } from "../routing/session-key.js";
import { AcpRuntimeError } from "./runtime/errors.js";

const ACP_DISABLED_MESSAGE = "ACP is disabled by policy (`acp.enabled=false`).";
const ACP_DISPATCH_DISABLED_MESSAGE =
  "ACP dispatch is disabled by policy (`acp.dispatch.enabled=false`).";

export type AcpDispatchPolicyState = "enabled" | "acp_disabled" | "dispatch_disabled";

export function isAcpEnabledByPolicy(cfg: KaijiBotConfig): boolean {
  return cfg.acp?.enabled !== false;
}

export function resolveAcpDispatchPolicyState(cfg: KaijiBotConfig): AcpDispatchPolicyState {
  if (!isAcpEnabledByPolicy(cfg)) {
    return "acp_disabled";
  }
  // ACP dispatch is enabled unless explicitly disabled.
  if (cfg.acp?.dispatch?.enabled === false) {
    return "dispatch_disabled";
  }
  return "enabled";
}

export function isAcpDispatchEnabledByPolicy(cfg: KaijiBotConfig): boolean {
  return resolveAcpDispatchPolicyState(cfg) === "enabled";
}

export function resolveAcpDispatchPolicyMessage(cfg: KaijiBotConfig): string | null {
  const state = resolveAcpDispatchPolicyState(cfg);
  if (state === "acp_disabled") {
    return ACP_DISABLED_MESSAGE;
  }
  if (state === "dispatch_disabled") {
    return ACP_DISPATCH_DISABLED_MESSAGE;
  }
  return null;
}

export function resolveAcpDispatchPolicyError(cfg: KaijiBotConfig): AcpRuntimeError | null {
  const message = resolveAcpDispatchPolicyMessage(cfg);
  if (!message) {
    return null;
  }
  return new AcpRuntimeError("ACP_DISPATCH_DISABLED", message);
}

/**
 * Whether a bot itself is configured to run a vendor's agent (`agents.list[].runtime.type =
 * "acp"`) and ACP answers its conversations here — so its conversations' default is the vendor's
 * agent and no model of KaijiBot's own is. A bot whose ACP is switched off by policy answers on
 * the embedded loop, where its default model is its default; `resolveAcpConversation`
 * (control-plane/agent-default.ts) reads the same two settings for a conversation.
 */
export function isAcpConfiguredAgent(cfg: KaijiBotConfig, agentId: string): boolean {
  if (resolveAcpDispatchPolicyMessage(cfg)) {
    return false;
  }
  // The comparison `resolveAgentAcpRuntimeDefault` makes for the same setting.
  const normalized = agentId.trim().toLowerCase();
  return (
    cfg.agents?.list?.some(
      (agent) => agent.runtime?.type === "acp" && agent.id?.trim().toLowerCase() === normalized,
    ) ?? false
  );
}

export function isAcpAgentAllowedByPolicy(cfg: KaijiBotConfig, agentId: string): boolean {
  const allowed = (cfg.acp?.allowedAgents ?? [])
    .map((entry) => normalizeAgentId(entry))
    .filter(Boolean);
  if (allowed.length === 0) {
    return true;
  }
  return allowed.includes(normalizeAgentId(agentId));
}

export function resolveAcpAgentPolicyError(
  cfg: KaijiBotConfig,
  agentId: string,
): AcpRuntimeError | null {
  if (isAcpAgentAllowedByPolicy(cfg, agentId)) {
    return null;
  }
  return new AcpRuntimeError(
    "ACP_SESSION_INIT_FAILED",
    `ACP agent "${normalizeAgentId(agentId)}" is not allowed by policy.`,
  );
}
