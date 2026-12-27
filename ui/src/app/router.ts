import { useSyncExternalStore } from "react";

// Router (spec 9.6). No router library: seven fixed routes, one level deep, resolved from the
// page's own address. `createRouter` is the part that touches the browser; `useRoute` binds it
// to React.
//
// The navigation rule (the operator's decisions of 2026-12-27): a tab is the front, its list is
// what it shows, and one item of a list — a conversation, a room, a section — opens over it as
// a page. A page of another kind opens over the page on screen. Every page's entry remembers the
// screen it opened from, and 「back」 — the top bar's button and the host's back key alike —
// returns there; a page landed on directly (a notification, a reload) goes to its own list.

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
 * The pages that open over another screen: a bot's conversation, the room list, one room, and
 * one section of the system page. Everything else — the home page, inbox, activity, the section
 * list, settings — is a tab: the front itself.
 */
export type PageKind = "conversation" | "room-list" | "room" | "section";

export function pageKindOf(route: Route, params: Record<string, string>): PageKind | null {
  if (route === "bot") {
    return "conversation";
  }
  if (route === "room") {
    return params.id !== undefined ? "room" : "room-list";
  }
  if (route === "system") {
    return params.section !== undefined ? "section" : null;
  }
  return null;
}

export function opensAsPage(route: Route, params: Record<string, string>): boolean {
  return pageKindOf(route, params) !== null;
}

/**
 * The pages whose content scrolls inside itself — a conversation's and a room's timeline — so
 * the shell closes the page scroll for them. The lists and a section are pages for the history
 * and scroll with the page.
 */
export function closesPageScroll(route: Route, params: Record<string, string>): boolean {
  return route === "bot" || (route === "room" && params.id !== undefined);
}

/**
 * How the app writes the browser's history.
 *
 * - `stack`: every navigation is an entry and the back button retraces them — what a browser's
 *   own back button is for.
 * - `shell`: the app is the whole screen of a host (an Android app's WebView) whose back button
 *   means 「up」, not 「retrace」. There the history is the app's shape, one entry per level: a
 *   tab change replaces the address, a page opens over another screen as one entry, another page
 *   of the same kind takes the page's place, and going back to where a page opened from pops it.
 *   Written the `stack` way, every tab tapped and every conversation switched was another entry,
 *   so the host had no way to tell a page opened over another one from the third tab the user
 *   had tapped: system back retraced them all and left the user inside the page (2026-12-25).
 *   The host's rule is the page on screen (`android/.../core/PageBack.kt`); this keeps what lies
 *   beneath it honest.
 */
export type HistoryMode = "stack" | "shell";

/** Android's WebView names itself with the `wv` token: `…; wv) AppleWebKit/537.36 …`. */
export function historyModeFor(userAgent: string): HistoryMode {
  return /\bwv\b/.test(userAgent) ? "shell" : "stack";
}

/**
 * What a page's entry remembers. `kaijiFrom`: the screen the page opened from, as the page's own
 * address — where 「back」 goes. `kaijiSteps`: how many entries back that screen is: one, or more
 * in a browser, where another page of the same kind opened over it is one entry more.
 */
type PageMarker = { kaijiPage: true; kaijiFrom: string; kaijiSteps: number };

function pageMarkerOf(state: unknown): PageMarker | null {
  if (typeof state !== "object" || state === null) {
    return null;
  }
  const record: Record<string, unknown> = { ...(state as Record<string, unknown>) };
  if (record.kaijiPage !== true) {
    return null;
  }
  const steps =
    typeof record.kaijiSteps === "number" && record.kaijiSteps >= 1
      ? Math.floor(record.kaijiSteps)
      : 1;
  return {
    kaijiPage: true,
    kaijiFrom: typeof record.kaijiFrom === "string" ? record.kaijiFrom : "",
    kaijiSteps: steps,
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
  delete rest.kaijiSteps;
  return Object.keys(rest).length > 0 ? rest : null;
}

/** An address without its fragment: the part that says which page it is. */
function pagePart(url: string): string {
  const hash = url.indexOf("#");
  return hash < 0 ? url : url.slice(0, hash);
}

/** What the back button calls the screen it returns to: a tab's own name, 「房间」 for the room list. */
export type BackName = "home" | "inbox" | "activity" | "system" | "settings" | "rooms";

/** Where 「back」 goes from the page on screen, and what the button calls it. */
export type BackTarget = {
  name: BackName;
  route: Route;
  params: Record<string, string>;
  /**
   * The screen lies beneath this page in the history: back pops to it. Otherwise the page was
   * landed on directly, and back goes to its own list in the page's place.
   */
  overAnother: boolean;
};

function backNameOf(route: Route, params: Record<string, string>): BackName {
  if (route === "room" && params.id === undefined) {
    return "rooms";
  }
  if (route === "" || route === "bot" || route === "room") {
    return "home";
  }
  return route;
}

/** Where a page goes when nothing lies beneath it: the list it is an item of. */
function ownListOf(kind: Exclude<PageKind, null>): BackTarget {
  if (kind === "section") {
    return { name: "system", route: "system", params: {}, overAnother: false };
  }
  if (kind === "room") {
    return { name: "rooms", route: "room", params: {}, overAnother: false };
  }
  return { name: "home", route: "", params: {}, overAnother: false };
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
  /**
   * The page's own back button. It returns to the screen the page opened from — the entry
   * beneath it — and, for a page landed on directly, to the list it is an item of. Nothing on a
   * tab's front.
   */
  back: () => void;
  /** Where 「back」 goes from the page on screen; `null` on a tab's front. */
  backTarget: () => BackTarget | null;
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
  const navigate: Router["navigate"] = (route, params = {}, options = {}) => {
    // The directory of the app as this page resolved it (not re-read from a seed address).
    const url = buildRouteUrl(location().dir, route, params) + carriedHash(host.location.hash);
    const state: unknown = host.history.state;
    if (options.replace) {
      // The entry stays what it was (a page's entry included); only the address changes.
      host.history.replaceState(state, "", url);
      notify();
      return;
    }
    const marker = pageMarkerOf(state);
    const onAPage = pageKindOf(location().route, location().params);
    // In the shell, going back to the screen this page opened from — the tab it opened from,
    // its list, the page it was opened over — pops the page's entry (the pop arrives as a
    // popstate, which notifies). Only from a page: an entry that shows a tab is the front,
    // whatever state it still carries. A browser pushes as always: there every navigation is
    // an entry, and a conversation switched to again is not the way back.
    if (
      historyMode === "shell" &&
      marker !== null &&
      onAPage !== null &&
      marker.kaijiFrom === pagePart(url)
    ) {
      host.history.back();
      return;
    }
    const kind = pageKindOf(route, params);
    // A page landed on directly has nothing beneath it: the list it is an item of takes its
    // place instead of opening over it — back from the list must not return to the page.
    if (
      marker === null &&
      onAPage !== null &&
      kind !== null &&
      kind !== onAPage &&
      ownListOf(onAPage).route === route &&
      Object.keys(params).length === 0
    ) {
      host.history.replaceState(state, "", url);
      notify();
      return;
    }
    if (historyMode === "shell") {
      if (kind === null) {
        // A tab is the front. Any other way off a page — the home arrow of a conversation that
        // opened from the inbox — takes the page's place: the history says the page's entry is
        // the front now.
        host.history.replaceState(marker !== null ? withoutMarker(state) : state, "", url);
        notify();
        return;
      }
      if (onAPage === kind) {
        // Another page of the same kind — another conversation, another section — takes this
        // one's place: the front is still what lies beneath.
        host.history.replaceState(state, "", url);
      } else {
        // Over the front, or over a page of another kind (a section opened from a room): one
        // entry more, remembering what it opened from.
        const marked = state !== null && typeof state === "object" ? { ...state } : {};
        host.history.pushState(
          {
            ...marked,
            kaijiPage: true,
            kaijiFrom: host.location.pathname + host.location.search,
            kaijiSteps: 1,
          },
          "",
          url,
        );
      }
      notify();
      return;
    }
    if (kind !== null) {
      // A browser retraces every navigation, so another page of the same kind opened over this
      // one is one entry more — and one step further from the screen the level opened from.
      const pushed: PageMarker =
        marker !== null && onAPage === kind
          ? { kaijiPage: true, kaijiFrom: marker.kaijiFrom, kaijiSteps: marker.kaijiSteps + 1 }
          : {
              kaijiPage: true,
              kaijiFrom: host.location.pathname + host.location.search,
              kaijiSteps: 1,
            };
      host.history.pushState(pushed, "", url);
      notify();
      return;
    }
    host.history.pushState(marker !== null ? withoutMarker(state) : state, "", url);
    notify();
  };
  const backTarget = (): BackTarget | null => {
    const here = location();
    const kind = pageKindOf(here.route, here.params);
    if (kind === null) {
      return null;
    }
    const marker = pageMarkerOf(host.history.state);
    if (marker !== null) {
      const from = pagePart(marker.kaijiFrom);
      const query = from.indexOf("?");
      const openedFrom = resolveLocation(
        query < 0 ? from : from.slice(0, query),
        query < 0 ? "" : from.slice(query),
      );
      if (!openedFrom.unknown) {
        return {
          name: backNameOf(openedFrom.route, openedFrom.params),
          route: openedFrom.route,
          params: openedFrom.params,
          overAnother: true,
        };
      }
    }
    return ownListOf(kind);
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
    navigate,
    back() {
      if (backTarget() === null) {
        return;
      }
      const marker = pageMarkerOf(host.history.state);
      if (marker !== null) {
        host.history.go(-marker.kaijiSteps);
        return;
      }
      const own = ownListOf(pageKindOf(location().route, location().params) ?? "conversation");
      navigate(own.route, own.params);
    },
    backTarget,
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
