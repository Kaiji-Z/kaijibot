import { normalizeOptionalString } from "./string-coerce.ts";

// The gateway WebSocket address. A page served by the gateway connects to its own origin, as the
// old UI does (deriveDefaultGatewayUrl in ui/src/ui/storage.ts:75-89 at 9753371c8e). The old
// branch that sent a Vite dev page to <hostname>:18789 is deliberately not kept: 18789 is the
// production port, and the dev server proxies /ws to the isolated gateway (vite.config.ts).

export type GatewayUrlInput = {
  /** `location.protocol` */
  protocol: string;
  /** `location.host` */
  host: string;
  /** The directory of the current page (router `dir`), for example `/` or `/panel/`. */
  baseDir: string;
  /** `import.meta.env.DEV`: the page is served by the Vite dev server, not by the gateway. */
  dev: boolean;
  /** `?gatewayUrl=` or `#gatewayUrl=`; wins over the default when it is a `ws:` / `wss:` URL. */
  override?: unknown;
};

/** Returns the normalized `ws:` / `wss:` URL, or null when `raw` is missing or not such a URL. */
export function normalizeGatewayUrlOverride(raw: unknown): string | null {
  const trimmed = normalizeOptionalString(raw);
  if (!trimmed) {
    return null;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "ws:" && url.protocol !== "wss:") {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

function normalizeBaseDir(baseDir: string): string {
  const trimmed = baseDir.trim();
  if (!trimmed || trimmed === "/") {
    return "/";
  }
  const withLeadingSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeadingSlash.endsWith("/") ? withLeadingSlash : `${withLeadingSlash}/`;
}

export function resolveGatewayUrl(input: GatewayUrlInput): string {
  const override = normalizeGatewayUrlOverride(input.override);
  if (override) {
    return override;
  }
  const wsProtocol = input.protocol === "https:" ? "wss:" : "ws:";
  if (input.dev) {
    return `${wsProtocol}//${input.host}/ws`;
  }
  return `${wsProtocol}//${input.host}${normalizeBaseDir(input.baseDir)}`;
}

// A `gatewayUrl` from the address bar is kept for the tab (sessionStorage), so that a reload of a
// debugging session keeps its gateway while a new tab is back on the page's own origin.
const GATEWAY_URL_OVERRIDE_KEY = "kaijibot.control.gateway-url.v1";

export function loadGatewayUrlOverride(): string | null {
  try {
    return normalizeGatewayUrlOverride(sessionStorage.getItem(GATEWAY_URL_OVERRIDE_KEY));
  } catch {
    return null;
  }
}

export function saveGatewayUrlOverride(url: string | null): void {
  try {
    const normalized = normalizeGatewayUrlOverride(url);
    if (normalized) {
      sessionStorage.setItem(GATEWAY_URL_OVERRIDE_KEY, normalized);
    } else {
      sessionStorage.removeItem(GATEWAY_URL_OVERRIDE_KEY);
    }
  } catch {
    // best-effort
  }
}
