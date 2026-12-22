// The gateway token of the current tab. Same keys and scope rule as ui/src/ui/storage.ts at
// 9753371c8e (tokenSessionKeyForGateway, normalizeGatewayTokenScope, loadSessionToken,
// persistSessionToken): sessionStorage, one entry per gateway scope, never in persisted settings.
// The old UI and the new one therefore share a token when they run in the same tab.
import { getSafeSessionStorage } from "../local-storage.ts";
import { normalizeOptionalString } from "./string-coerce.ts";

const TOKEN_SESSION_KEY_PREFIX = "kaijibot.control.token.v1:";
const LEGACY_TOKEN_SESSION_KEY = "kaijibot.control.token.v1";

export function normalizeGatewayTokenScope(gatewayUrl: string, pageHref?: string): string {
  const trimmed = normalizeOptionalString(gatewayUrl) ?? "";
  if (!trimmed) {
    return "default";
  }
  try {
    const base =
      pageHref ??
      (typeof location !== "undefined"
        ? `${location.protocol}//${location.host}${location.pathname || "/"}`
        : undefined);
    const parsed = base ? new URL(trimmed, base) : new URL(trimmed);
    const pathname =
      parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "") || parsed.pathname;
    return `${parsed.protocol}//${parsed.host}${pathname}`;
  } catch {
    return trimmed;
  }
}

function tokenSessionKeyForGateway(gatewayUrl: string): string {
  return `${TOKEN_SESSION_KEY_PREFIX}${normalizeGatewayTokenScope(gatewayUrl)}`;
}

export function loadGatewayToken(gatewayUrl: string): string {
  try {
    const storage = getSafeSessionStorage();
    if (!storage) {
      return "";
    }
    storage.removeItem(LEGACY_TOKEN_SESSION_KEY);
    return normalizeOptionalString(storage.getItem(tokenSessionKeyForGateway(gatewayUrl))) ?? "";
  } catch {
    return "";
  }
}

/** Part of 「重置设备身份」(§5.10): forget this tab's token; the next connect pairs anew. */
export function clearGatewayToken(gatewayUrl: string): void {
  try {
    getSafeSessionStorage()?.removeItem(tokenSessionKeyForGateway(gatewayUrl));
  } catch {
    // Best effort — a blocked storage still loses the token on the next page load.
  }
}

export function saveGatewayToken(gatewayUrl: string, token: string): void {
  try {
    const storage = getSafeSessionStorage();
    if (!storage) {
      return;
    }
    storage.removeItem(LEGACY_TOKEN_SESSION_KEY);
    const key = tokenSessionKeyForGateway(gatewayUrl);
    const normalized = normalizeOptionalString(token) ?? "";
    if (normalized) {
      storage.setItem(key, normalized);
    } else {
      storage.removeItem(key);
    }
  } catch {
    // best-effort
  }
}
