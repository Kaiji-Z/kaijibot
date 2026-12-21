import { Bell, Home, Radio, Settings, Users } from "lucide-react";
import { useEffect, useRef } from "react";
import { cn } from "../components/cn.ts";
import { installCodeCopyHandler } from "../components/code-copy.ts";
import { useI18n } from "../i18n/index.ts";
import { useStores } from "../state/stores-context.tsx";
import { ConnectionStatusBadge } from "./ConnectionStatusBadge.tsx";
import { appRouter, useRoute, type Route } from "./router.ts";
import { useLayout } from "./useLayout.ts";

// The app shell (spec 5.2): a left nav bar from 600 px, a bottom tab bar below it (four tabs,
// “Needs you” with a badge placeholder); both show an icon and a short label. The routes without
// a tab of their own (bot, room) open from a page and keep no tab marked. The page header (every
// width) carries the connection word.

type NavItem = {
  route: Route;
  labelKey: string;
  icon: typeof Home;
  /** The badge of “Needs you”; the count comes with the attention page (T3.2). */
  badge?: "attention";
};

const TAB_ITEMS: readonly NavItem[] = [
  { route: "", labelKey: "nav.home", icon: Home },
  { route: "inbox", labelKey: "nav.inbox", icon: Bell, badge: "attention" },
  { route: "activity", labelKey: "nav.activity", icon: Radio },
  { route: "system", labelKey: "nav.system", icon: Users },
];

const SIDE_ITEMS: readonly NavItem[] = [
  ...TAB_ITEMS,
  { route: "settings", labelKey: "nav.settings", icon: Settings },
];

function NavButton({ item, current }: { item: NavItem; current: Route }) {
  const { t } = useI18n();
  const stores = useStores();
  const openCount = stores.attention(
    (state) => state.items.filter((entry) => entry.status === "open").length,
  );
  const badgeRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!item.badge || !badgeRef.current) {
      return;
    }
    const span = badgeRef.current;
    if (openCount > 0) {
      span.textContent = String(Math.min(openCount, 99));
      span.hidden = false;
    } else {
      span.textContent = "";
      span.hidden = true;
    }
  }, [item.badge, openCount]);
  const label = t(item.labelKey);
  const Icon = item.icon;
  const active = item.route === current;
  return (
    <a
      href={`${appRouter.location.dir}${item.route}`}
      onClick={(event) => {
        event.preventDefault();
        appRouter.navigate(item.route);
      }}
      aria-current={active ? "page" : undefined}
      className={cn("nav-item", active && "nav-item--active")}
      data-nav={item.route || "home"}
      data-testid={item.badge ? "nav-inbox" : undefined}
    >
      <Icon className="nav-item__icon" aria-hidden />
      <span className="nav-item__label">{label}</span>
      {item.badge ? (
        <span
          className="nav-item__badge"
          data-testid="nav-inbox-badge"
          ref={badgeRef}
          hidden
          aria-label={
            openCount > 0 ? t("inbox.badgeAria", { count: String(openCount) }) : undefined
          }
        />
      ) : null}
    </a>
  );
}

/** Everything the pages render lands inside this shell. */
export type AppShellProps = { children?: React.ReactNode };

export function AppShell({ children }: AppShellProps) {
  const layout = useLayout();
  const { t } = useI18n();
  const route = useRoute();
  const current = route.route;
  const compact = layout === "phone";
  // One delegated listener serves the copy button of every code block, on every page.
  useEffect(() => installCodeCopyHandler(document), []);
  // A conversation page (a bot, one room) closes the page scroll: its timeline scrolls inside.
  const scrollLocked = current === "bot" || (current === "room" && route.params.id !== undefined);
  return (
    <div className="app-shell" data-layout={layout}>
      <a href="#main" className="skip-link">
        {t("shell.skipToContent")}
      </a>
      {compact ? (
        <nav className="tab-bar" aria-label={t("shell.tabs")}>
          {TAB_ITEMS.map((item) => (
            <NavButton key={item.route} item={item} current={current} />
          ))}
        </nav>
      ) : (
        <nav className="side-nav" aria-label={t("shell.tabs")}>
          <div className="side-nav__brand">{t("shell.brand")}</div>
          <div className="side-nav__items">
            {SIDE_ITEMS.map((item) => (
              <NavButton key={item.route} item={item} current={current} />
            ))}
          </div>
        </nav>
      )}
      {/* A conversation page closes the page scroll: its timeline scrolls inside instead. */}
      <main
        id="main"
        className="app-main"
        data-testid="app-main"
        data-scroll={scrollLocked ? "lock" : undefined}
      >
        <header className="app-topbar">
          {compact ? <span className="app-topbar__brand">{t("shell.brand")}</span> : null}
          <ConnectionStatusBadge />
          {/* The phone tab bar carries four tabs (spec 5.2); settings rides in the top bar. */}
          {compact ? (
            <button
              type="button"
              className="app-topbar__settings"
              aria-label={t("nav.settings")}
              title={t("nav.settings")}
              data-testid="topbar-settings"
              onClick={() => appRouter.navigate("settings")}
            >
              <Settings className="app-topbar__settings-icon" aria-hidden />
            </button>
          ) : null}
        </header>
        {children}
      </main>
    </div>
  );
}
