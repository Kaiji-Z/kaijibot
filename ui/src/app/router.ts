import { useSyncExternalStore } from "react";

// Router (spec 9.6). No router library: seven fixed routes, one level deep, resolved from the
// page's own address. `createRouter` is the part that touches the browser; `useRoute` binds it
// to React.

export const ROUTES = ["", "inbox", "bot", "room", "activity", "system", "settings"] as const;

export type Route = (typeof ROUTES)[number];

export type Location = {
  /** The directory of the app in the page's address, with leading and trailing slash (`/`, `/panel/`). */
  dir: string;
  route: Route;
  params: Record<string, string>;
  /**
   * The last segment of the path was neither a route nor empty (an unknown page, or the
   * Launcher's seed page). It shows the home page; the shell replaces the address with the
   * app's directory, because the page's assets are relative to it.
   */
  unknown: boolean;
};

const ROUTE_SET: ReadonlySet<string> = new Set(ROUTES);

// Deep-link inputs of the fragment (spec 9.6). They are read once at startup and then live in
// the query, so `navigate` does not carry them along; `token` never travels further.
const ONE_SHOT_HASH_PARAMS = ["token", "session", "attention", "inbox"];

export function isRoute(segment: string): segment is Route {
  return ROUTE_SET.has(segment);
}

/**
 * `baseDir("/bot")` → `/`; `baseDir("/panel/bot")` → `/panel/`; `baseDir("/panel/")` → `/panel/`.
 * A route is one segment on top of the directory; anything else is a file inside its directory.
 */
export function baseDir(pathname: string): string {
  const endsWithSlash = pathname.endsWith("/");
  const trimmed = pathname.replace(/^\/+|\/+$/g, "");
  if (!trimmed) {
    return "/";
  }
  const segments = trimmed.split("/");
  const last = segments[segments.length - 1] ?? "";
  const kept = isRoute(last) || !endsWithSlash ? segments.slice(0, -1) : segments;
  return kept.length > 0 ? `/${kept.join("/")}/` : "/";
}

export function resolveLocation(pathname: string, search: string): Location {
  // A path that ends in a slash has no route segment: it is the home page of that directory.
  const hasSegment = pathname !== "/" && !pathname.endsWith("/");
  const segment = hasSegment
    ? (pathname
        .replace(/^\/+|\/+$/g, "")
        .split("/")
        .pop() ?? "")
    : "";
  return {
    dir: baseDir(pathname),
    route: isRoute(segment) ? segment : "",
    params: Object.fromEntries(
      new URLSearchParams(search.startsWith("?") ? search.slice(1) : search),
    ),
    unknown: segment !== "" && !isRoute(segment),
  };
}

/** The address of `route` with `params` under `dir`. `agent:main:main` becomes `agent%3Amain%3Amain`. */
export function buildRouteUrl(
  dir: string,
  route: Route,
  params: Record<string, string> = {},
): string {
  const search = new URLSearchParams(params).toString();
  return `${dir}${route}${search ? `?${search}` : ""}`;
}

/** The fragment `navigate` writes after the new address: what is left of the page's fragment. */
export function carriedHash(hash: string): string {
  const rest = new URLSearchParams(hash.replace(/^#/, ""));
  for (const name of ONE_SHOT_HASH_PARAMS) {
    rest.delete(name);
  }
  const text = rest.toString();
  return text ? `#${text}` : "";
}

/**
 * The routes that open as a page of their own over the app's front (the phone and the narrow
 * layout): a bot's conversation, and one room. Everything else — the home page, inbox, activity,
 * system, settings, the room list — is a tab: the front itself.
 */
export function opensAsPage(route: Route, params: Record<string, string>): boolean {
  return route === "bot" || (route === "room" && params.id !== undefined);
}

/**
 * How the app writes the browser's history.
 *
 * - `stack`: every navigation is an entry and the back button retraces them — what a browser's
 *   own back button is for.
 * - `shell`: the app is the whole screen of a host (an Android app's WebView) whose back button
 *   means 「up」, not 「retrace」. There the history is the app's shape, one entry per level: a
 *   tab change replaces the address, a conversation opens over the front as one entry, and
 *   going back to where the page opened from pops it. Written the `stack` way, every tab tapped
 *   and every conversation switched was another entry, so the host had no way to tell a page
 *   opened over another one from the third tab the user had tapped: system back retraced them
 *   all and left the user inside the page (2026-12-25). The host's rule is the page on screen
 *   (`android/.../core/PageBack.kt`); this keeps what lies beneath it honest.
 */
export type HistoryMode = "stack" | "shell";

/** Android's WebView names itself with the `wv` token: `…; wv) AppleWebKit/537.36 …`. */
export function historyModeFor(userAgent: string): HistoryMode {
  return /\bwv\b/.test(userAgent) ? "shell" : "stack";
}

/** What the shell mode writes on an entry that opened over another one: where it opened from. */
type PageMarker = { kaijiPage: true; kaijiFrom: string };

function pageMarkerOf(state: unknown): PageMarker | null {
  if (typeof state !== "object" || state === null) {
    return null;
  }
  const record: Record<string, unknown> = { ...(state as Record<string, unknown>) };
  if (record.kaijiPage !== true) {
    return null;
  }
  return {
    kaijiPage: true,
    kaijiFrom: typeof record.kaijiFrom === "string" ? record.kaijiFrom : "",
  };
}

/** The entry's own state, without the marker: what a page's entry keeps when it stops being one. */
function withoutMarker(state: unknown): unknown {
  if (typeof state !== "object" || state === null) {
    return state;
  }
  const rest: Record<string, unknown> = { ...state };
  delete rest.kaijiPage;
  delete rest.kaijiFrom;
  return Object.keys(rest).length > 0 ? rest : null;
}

/** An address without its fragment: the part that says which page it is. */
function pagePart(url: string): string {
  const hash = url.indexOf("#");
  return hash < 0 ? url : url.slice(0, hash);
}

type RouterHost = Pick<Window, "location" | "history" | "addEventListener" | "removeEventListener">;

export type Router = {
  readonly location: Location;
  subscribe: (listener: () => void) => () => void;
  navigate: (
    route: Route,
    params?: Record<string, string>,
    options?: { replace?: boolean },
  ) => void;
};

export function createRouter(host: RouterHost, options: { history?: HistoryMode } = {}): Router {
  const historyMode = options.history ?? "stack";
  const listeners = new Set<() => void>();
  let cached: { key: string; location: Location } | null = null;
  const location = (): Location => {
    const key = `${host.location.pathname}?${host.location.search}`;
    if (cached?.key === key) {
      return cached.location;
    }
    const next = resolveLocation(host.location.pathname, host.location.search);
    cached = { key, location: next };
    return next;
  };
  const notify = () => {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };
  const onPopState = () => {
    cached = null;
    notify();
  };
  return {
    get location() {
      return location();
    },
    subscribe(listener) {
      if (listeners.size === 0) {
        host.addEventListener("popstate", onPopState);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          host.removeEventListener("popstate", onPopState);
        }
      };
    },
    navigate(route, params = {}, options = {}) {
      // The directory of the app as this page resolved it (not re-read from a seed address).
      const url = buildRouteUrl(location().dir, route, params) + carriedHash(host.location.hash);
      const state: unknown = host.history.state;
      if (options.replace) {
        // The entry stays what it was (a page's entry included); only the address changes.
        host.history.replaceState(state, "", url);
        notify();
        return;
      }
      if (historyMode === "shell") {
        const marker = pageMarkerOf(state);
        if (opensAsPage(route, params)) {
          // A page opens over the front as one entry. Over another page — another conversation,
          // another room — it takes that page's place: the front is still what lies beneath.
          const overAPage = marker !== null || opensAsPage(location().route, location().params);
          if (overAPage) {
            host.history.replaceState(state, "", url);
          } else {
            const openedFrom = host.location.pathname + host.location.search;
            const marked = state !== null && typeof state === "object" ? { ...state } : {};
            host.history.pushState({ ...marked, kaijiPage: true, kaijiFrom: openedFrom }, "", url);
          }
          notify();
          return;
        }
        // A tab is the front. Off a page, back to the very front it opened from, the page's
        // entry is popped (the pop arrives as a popstate, which notifies). Any other way off a
        // page — the home arrow of a conversation that opened from the inbox — takes the page's
        // place: the history says the page's entry is the front now.
        if (marker !== null && marker.kaijiFrom === pagePart(url)) {
          host.history.back();
          return;
        }
        host.history.replaceState(marker !== null ? withoutMarker(state) : state, "", url);
        notify();
        return;
      }
      host.history.pushState(state, "", url);
      notify();
    },
  };
}

export const appRouter = createRouter(window, {
  history: historyModeFor(window.navigator.userAgent),
});

export function navigate(
  route: Route,
  params?: Record<string, string>,
  options?: { replace?: boolean },
): void {
  appRouter.navigate(route, params, options);
}

/** The current route; re-renders on `navigate` and on the back and forward buttons. */
export function useRoute(): Location {
  return useSyncExternalStore(
    (listener) => appRouter.subscribe(listener),
    () => appRouter.location,
    () => appRouter.location,
  );
}
