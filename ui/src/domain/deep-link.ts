import { normalizeGatewayUrlOverride } from "../gateway/gateway-url.ts";
import { normalizeOptionalString } from "../gateway/string-coerce.ts";

// Deep links (spec 9.6). Step 1 (`token`) and step 3 (`attention` / `inbox`) resolve at boot;
// step 2 (`session`) resolves in two halves: this file picks the target out of the hash now and
// the hello pull (state/initial-sync.ts) navigates once the sessions are known. The launcher
// opens `<page>#token=<deviceToken>&session=<key>`, and the gateway itself injects `#token=`
// into the page it serves. Only `token` (and the debugging `gatewayUrl`) are taken out of the
// URL; everything else in the hash stays exactly as it was.

export type DeepLinkRedirect = { route: "inbox"; params: { item?: string } };

export type DeepLinkPlan = {
  /** The token from the URL, or null when there is none. */
  token: string | null;
  /** The token came from `?token=` — the legacy form; the fragment is preferred. */
  tokenFromQuery: boolean;
  /** A valid `ws:` / `wss:` URL from `gatewayUrl`, or null. */
  gatewayUrl: string | null;
  /** Where the app should open instead of the route in the address bar. */
  redirect: DeepLinkRedirect | null;
  /** What the hash keeps after `token` / `gatewayUrl` were taken out, without the leading `#`. */
  nextHash: string;
  /** What the query string keeps, without the leading `?`. */
  nextSearch: string;
  /** True when the address bar has to be rewritten (`nextHash` / `nextSearch` differ from now). */
  urlChanged: boolean;
};

function stripPrefix(value: string, prefix: string): string {
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

export function parseDeepLink(input: { hash: string; search: string }): DeepLinkPlan {
  const hashParams = new URLSearchParams(stripPrefix(input.hash, "#"));
  const searchParams = new URLSearchParams(stripPrefix(input.search, "?"));
  let urlChanged = false;

  // 1. The token. Fragment first; `?token=` stays as a one-time legacy fallback, as in the old UI
  //    (ui/src/ui/app-settings.ts:96-128).
  const hashTokenRaw = hashParams.get("token");
  const queryTokenRaw = searchParams.get("token");
  const token = normalizeOptionalString(hashTokenRaw ?? queryTokenRaw) ?? null;
  const tokenFromQuery = hashTokenRaw == null && queryTokenRaw != null;
  if (searchParams.has("token")) {
    searchParams.delete("token");
    urlChanged = true;
  }
  if (hashTokenRaw != null) {
    hashParams.delete("token");
    urlChanged = true;
  }

  // The debugging override of docs/web/control-ui.md ("dev server + remote gateway").
  const gatewayUrl = normalizeGatewayUrlOverride(
    searchParams.get("gatewayUrl") ?? hashParams.get("gatewayUrl"),
  );
  if (gatewayUrl) {
    if (searchParams.has("gatewayUrl")) {
      searchParams.delete("gatewayUrl");
      urlChanged = true;
    }
    if (hashParams.has("gatewayUrl")) {
      hashParams.delete("gatewayUrl");
      urlChanged = true;
    }
  }

  // 3. Something needs the user: open “needs you” on that item.
  let redirect: DeepLinkRedirect | null = null;
  const attention =
    normalizeOptionalString(hashParams.get("attention")) ??
    normalizeOptionalString(searchParams.get("attention"));
  const inboxRequested = hashParams.get("inbox") === "1" || searchParams.get("inbox") === "1";
  if (attention) {
    redirect = { route: "inbox", params: { item: attention } };
  } else if (inboxRequested) {
    redirect = { route: "inbox", params: {} };
  }

  return {
    token,
    tokenFromQuery,
    gatewayUrl,
    redirect,
    nextHash: hashParams.toString(),
    nextSearch: searchParams.toString(),
    urlChanged,
  };
}

export type DeepLinkApplierDeps = {
  /** Keeps the token for the next connection (gateway/token-store.ts). */
  saveToken: (token: string) => void;
  /** `history.replaceState` with the query and the hash to show. */
  replaceUrl: (next: { search: string; hash: string }) => void;
  /** Called when the token arrived as `?token=`, which servers may log. */
  warnQueryToken: () => void;
};

/** Performs the side effects of a plan. Call it once, before the first render. */
export function applyDeepLink(plan: DeepLinkPlan, deps: DeepLinkApplierDeps): void {
  if (plan.token) {
    deps.saveToken(plan.token);
  }
  if (plan.tokenFromQuery) {
    deps.warnQueryToken();
  }
  if (plan.urlChanged) {
    deps.replaceUrl({
      search: plan.nextSearch ? `?${plan.nextSearch}` : "",
      hash: plan.nextHash ? `#${plan.nextHash}` : "",
    });
  }
}

// ── Step 2: `session=<key>` (resolved after the hello pull knows the bots) ─────────────────

export type SessionRedirect = {
  route: "bot";
  params: { session: string; id?: string };
};

/**
 * The `session=<key>` of the hash, as the bot page should open it (spec 9.6 step 2): a key of the
 * shape `agent:<id>:…` carries its bot in the key itself; any other key (a room, a channel
 * session) opens the bot page without an id and the page resolves it from the key. `null` when
 * the hash has no session.
 */
export function resolveSessionRedirect(hash: string): SessionRedirect | null {
  const session = new URLSearchParams(hash.replace(/^#/, "")).get("session");
  const trimmed = normalizeOptionalString(session);
  if (!trimmed) {
    return null;
  }
  const match = /^agent:([^:]+):/.exec(trimmed);
  return match
    ? { route: "bot", params: { id: match[1], session: trimmed } }
    : { route: "bot", params: { session: trimmed } };
}
