import type { AcpInitializeResult } from "kaijibot/plugin-sdk/acp-runtime";

/**
 * Whether the agent we reached is one this backend can run a chat on.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), MIT License,
 * Copyright (c) 2026 Lovecast Inc. — src/main/antigravity/acp/antigravity-host-acp.ts
 */

export const ANTIGRAVITY_ACP_SERVER_NAME = "Antigravity ACP Server";

/** The oldest agy shown to run a chat on the home it is given (checked by Orca on 1.5.5, 1.5.13 and 1.5.16). */
export const ANTIGRAVITY_ACP_MINIMUM_VERSION = "1.5.5";

export type AntigravityCompatCode =
  | "AGENT_NAME"
  | "AGENT_VERSION"
  | "PROTOCOL_VERSION"
  | "LOAD_SESSION"
  | "RESUME"
  | "LIST"
  | "SYSTEM_PROMPT_APPEND";

export type AntigravityCompatResult =
  | { ok: true; version: string }
  | { ok: false; code: AntigravityCompatCode; reason: string };

/** Dotted numbers only: 1.6.7 > 1.5.5 > 1.5; anything else is not a version. */
export function compareVersions(left: string, right: string): number | null {
  const parse = (value: string) => {
    if (!/^\d+(?:\.\d+)*$/.test(value)) {
      return null;
    }
    return value.split(".").map(Number);
  };
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) {
    return null;
  }
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) {
      return Math.sign(difference);
    }
  }
  return 0;
}

/** The bot's identity rides the system prompt; an agent that cannot take one cannot carry it. */
export function takesSystemPrompt(initialized: AcpInitializeResult): boolean {
  const fromCapabilities = (initialized.capabilities as { _meta?: unknown })._meta;
  const reads = (meta: unknown): boolean => {
    if (typeof meta !== "object" || meta === null) {
      return false;
    }
    const antigravity = (meta as { antigravity?: unknown }).antigravity;
    if (typeof antigravity !== "object" || antigravity === null) {
      return false;
    }
    return (antigravity as { systemPrompt?: { append?: unknown } }).systemPrompt?.append === true;
  };
  // Antigravity puts its extensions under the capability's own _meta; an answer's top-level _meta is accepted too.
  return reads(fromCapabilities) || reads(initialized.meta);
}

export function checkAntigravityCompatibility(
  initialized: AcpInitializeResult,
): AntigravityCompatResult {
  const info = initialized.agentInfo;
  if (info?.name !== ANTIGRAVITY_ACP_SERVER_NAME) {
    return {
      ok: false,
      code: "AGENT_NAME",
      reason: `it answers as "${info?.name ?? "an unnamed agent"}", not "${ANTIGRAVITY_ACP_SERVER_NAME}"`,
    };
  }
  const version = info.version ?? "";
  const compared = compareVersions(version, ANTIGRAVITY_ACP_MINIMUM_VERSION);
  if (compared === null || compared < 0) {
    return {
      ok: false,
      code: "AGENT_VERSION",
      reason: `its version "${version}" is not ${ANTIGRAVITY_ACP_MINIMUM_VERSION} or later`,
    };
  }
  if (initialized.protocolVersion !== 1) {
    return {
      ok: false,
      code: "PROTOCOL_VERSION",
      reason: `it speaks protocol version ${initialized.protocolVersion}`,
    };
  }
  const capabilities = initialized.capabilities as {
    loadSession?: unknown;
    sessionCapabilities?: { resume?: unknown; list?: unknown };
  };
  if (capabilities.loadSession !== true) {
    return { ok: false, code: "LOAD_SESSION", reason: "it cannot load a saved session" };
  }
  if (!capabilities.sessionCapabilities?.resume) {
    return { ok: false, code: "RESUME", reason: "it cannot resume a saved session" };
  }
  if (!capabilities.sessionCapabilities?.list) {
    return {
      ok: false,
      code: "LIST",
      reason: "it cannot list sessions, which is how a sign-in is checked",
    };
  }
  if (!takesSystemPrompt(initialized)) {
    return {
      ok: false,
      code: "SYSTEM_PROMPT_APPEND",
      reason: "it cannot take a system prompt, so the bot's identity could not ride on one",
    };
  }
  return { ok: true, version };
}
