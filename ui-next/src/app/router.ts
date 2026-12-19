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

export function createRouter(host: RouterHost): Router {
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
      const state = host.history.state;
      if (options.replace) {
        host.history.replaceState(state, "", url);
      } else {
        host.history.pushState(state, "", url);
      }
      notify();
    },
  };
}

export const appRouter = createRouter(window);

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
