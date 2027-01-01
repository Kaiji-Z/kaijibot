import { describe, expect, it } from "vitest";
import type { KaijiBotConfig } from "../config/config.js";
import {
  isAcpAgentAllowedByPolicy,
  isAcpConfiguredAgent,
  isAcpDispatchEnabledByPolicy,
  isAcpEnabledByPolicy,
  resolveAcpAgentPolicyError,
  resolveAcpDispatchPolicyError,
  resolveAcpDispatchPolicyMessage,
  resolveAcpDispatchPolicyState,
} from "./policy.js";

describe("acp policy", () => {
  it("names the bots that are configured to run a vendor's agent", () => {
    const cfg = {
      agents: {
        list: [
          { id: "main", runtime: { type: "acp" } },
          { id: "emb", model: { primary: "zai/glm" } },
          { id: "old", runtime: { type: "embedded" } },
        ],
      },
    } satisfies KaijiBotConfig;
    expect(isAcpConfiguredAgent(cfg, "main")).toBe(true);
    expect(isAcpConfiguredAgent(cfg, "MAIN")).toBe(true);
    expect(isAcpConfiguredAgent(cfg, "emb")).toBe(false);
    expect(isAcpConfiguredAgent(cfg, "old")).toBe(false);
    expect(isAcpConfiguredAgent(cfg, "nobody")).toBe(false);
    expect(isAcpConfiguredAgent({} satisfies KaijiBotConfig, "main")).toBe(false);
  });

  it("reads such a bot as one of the embedded loop while ACP dispatch is off by policy", () => {
    const cfg = {
      acp: { enabled: false },
      agents: { list: [{ id: "main", runtime: { type: "acp" } }] },
    } satisfies KaijiBotConfig;
    expect(isAcpConfiguredAgent(cfg, "main")).toBe(false);
    const dispatchOff = {
      acp: { dispatch: { enabled: false } },
      agents: { list: [{ id: "main", runtime: { type: "acp" } }] },
    } satisfies KaijiBotConfig;
    expect(isAcpConfiguredAgent(dispatchOff, "main")).toBe(false);
  });

  it("treats ACP + ACP dispatch as enabled by default", () => {
    const cfg = {} satisfies KaijiBotConfig;
    expect(isAcpEnabledByPolicy(cfg)).toBe(true);
    expect(isAcpDispatchEnabledByPolicy(cfg)).toBe(true);
    expect(resolveAcpDispatchPolicyState(cfg)).toBe("enabled");
  });

  it("reports ACP disabled state when acp.enabled is false", () => {
    const cfg = {
      acp: {
        enabled: false,
      },
    } satisfies KaijiBotConfig;
    expect(isAcpEnabledByPolicy(cfg)).toBe(false);
    expect(resolveAcpDispatchPolicyState(cfg)).toBe("acp_disabled");
    expect(resolveAcpDispatchPolicyMessage(cfg)).toContain("acp.enabled=false");
    expect(resolveAcpDispatchPolicyError(cfg)?.code).toBe("ACP_DISPATCH_DISABLED");
  });

  it("reports dispatch-disabled state when dispatch gate is false", () => {
    const cfg = {
      acp: {
        enabled: true,
        dispatch: {
          enabled: false,
        },
      },
    } satisfies KaijiBotConfig;
    expect(isAcpDispatchEnabledByPolicy(cfg)).toBe(false);
    expect(resolveAcpDispatchPolicyState(cfg)).toBe("dispatch_disabled");
    expect(resolveAcpDispatchPolicyMessage(cfg)).toContain("acp.dispatch.enabled=false");
  });

  it("applies allowlist filtering for ACP agents", () => {
    const cfg = {
      acp: {
        allowedAgents: ["Codex", "claude-code", "kimi"],
      },
    } satisfies KaijiBotConfig;
    expect(isAcpAgentAllowedByPolicy(cfg, "codex")).toBe(true);
    expect(isAcpAgentAllowedByPolicy(cfg, "claude-code")).toBe(true);
    expect(isAcpAgentAllowedByPolicy(cfg, "KIMI")).toBe(true);
    expect(isAcpAgentAllowedByPolicy(cfg, "gemini")).toBe(false);
    expect(resolveAcpAgentPolicyError(cfg, "gemini")?.code).toBe("ACP_SESSION_INIT_FAILED");
    expect(resolveAcpAgentPolicyError(cfg, "codex")).toBeNull();
  });
});
