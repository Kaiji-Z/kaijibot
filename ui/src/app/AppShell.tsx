import {
  ArrowLeft,
  Bell,
  Home,
  LayoutGrid,
  PanelRight,
  Radio,
  Settings,
  Users,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { AsciiLogo } from "../components/AsciiLogo.tsx";
import { cn } from "../components/cn.ts";
import { installCodeCopyHandler } from "../components/code-copy.ts";
import { Sheet } from "../components/Sheet.tsx";
import { attentionBadgeOf } from "../features/inbox/inbox-groups.ts";
import { InboxDecisionFooter, useOpenInboxItem } from "../features/inbox/InboxDecisionFooter.tsx";
import { UserEntrance } from "../features/users/UserEntrance.tsx";
import { useI18n } from "../i18n/index.ts";
import { useStores } from "../state/stores-context.tsx";
import { entranceNeeded } from "../state/uiUserStore.ts";
import { hasDetailsColumn, hasSelectorColumn } from "./breakpoints.ts";
import { connectionWord } from "./connection-label.ts";
import { ConnectionStatusBadge } from "./ConnectionStatusBadge.tsx";
import { installHostBack, useHostDismiss } from "./host-back.ts";
import { launcherBridge } from "./launcher-bridge.ts";
import { PANE_LIMITS, panePrefsStore, usePanePrefs, type PaneSide } from "./pane-prefs.ts";
import {
  PaneInspector,
  PaneSelector,
  hasInspector,
  pageHasOwnHeading,
  tabOf,
  type TabId,
} from "./panes.tsx";
import { appRouter, closesPageScroll, useRoute, type BackTarget, type Route } from "./router.ts";
import { ShellContext } from "./shell-context.tsx";
import { useGatewayConnection } from "./useGatewayConnection.ts";
import { useLayout } from "./useLayout.ts";
import { UserMenu } from "./UserMenu.tsx";

// The app shell (spec §14): a left column of tabs with the active tab's selector under them
// (from 960 px; an icon rail from 600; a bottom tab bar on the phone), the work column in the
// middle, and a details column on the right from 1280 px. A bot's conversation and a room are
// the 对话 tab; on the phone and the narrow layout they open as pages. The page header (every
// width) carries the page's one way back (the operator's navigation rule, 2026-12-27: one
// button, in one place, returning to the screen the page opened from) and the connection word.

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

function NavButton({ item, current }: { item: NavItem; current: string }) {
  const { t } = useI18n();
  const stores = useStores();
  // N1: the number is the decisions waiting; a failed run is only pointed at, with a dot.
  // Two primitives, not the object the helper returns: a fresh object from a selector would
  // re-render on every store change (zustand compares by identity).
  const openCount = stores.attention((state) => attentionBadgeOf(state.items).decisions);
  const errorCount = stores.attention((state) => attentionBadgeOf(state.items).errors);
  const badgeRef = useRef<HTMLSpanElement | null>(null);
  const dotRef = useRef<HTMLSpanElement | null>(null);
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
  useEffect(() => {
    if (!item.badge || !dotRef.current) {
      return;
    }
    const span = dotRef.current;
    span.hidden = errorCount <= 0;
  }, [item.badge, errorCount]);
  const label = t(item.labelKey);
  const Icon = item.icon;
  // A tab is the open one when the route belongs to it (a bot's conversation is the 对话 tab).
  const active = tabOf(item.route) === current;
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
        <>
          <span
            className="nav-item__badge"
            data-testid="nav-inbox-badge"
            ref={badgeRef}
            hidden
            aria-label={
              openCount > 0 ? t("inbox.badgeAria", { count: String(openCount) }) : undefined
            }
          />
          <span
            className="nav-item__dot"
            data-testid="nav-inbox-dot"
            ref={dotRef}
            hidden
            role="img"
            aria-label={
              errorCount > 0 ? t("inbox.dotAria", { count: String(errorCount) }) : undefined
            }
          />
        </>
      ) : null}
    </a>
  );
}

/** The strip between two columns: drag it (or focus it and use ← →) to move the edge. */
function PaneResizeHandle({ side }: { side: PaneSide }) {
  const { t } = useI18n();
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; width: number } | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    start.current = {
      x: event.clientX,
      width: panePrefsStore.get()[side] ?? PANE_LIMITS[side].fallback,
    };
    setDragging(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const from = start.current;
    if (!from) {
      return;
    }
    const dx = event.clientX - from.x;
    panePrefsStore.setWidth(side, side === "left" ? from.width + dx : from.width - dx);
  };
  const onPointerUp = () => {
    start.current = null;
    setDragging(false);
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (direction === 0) {
      return;
    }
    event.preventDefault();
    const step = (event.shiftKey ? 48 : 16) * direction;
    const current = panePrefsStore.get()[side] ?? PANE_LIMITS[side].fallback;
    panePrefsStore.setWidth(side, side === "left" ? current + step : current - step);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t(side === "left" ? "shell.resizeLeft" : "shell.resizeRight")}
      tabIndex={0}
      className={cn("pane-resize", dragging && "is-dragging")}
      data-testid={`resize-${side}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
    />
  );
}

/** The page's one way back: the arrow, then the name of the tab it returns to (「房间」 for the room list). */
function TopbarBack({ back }: { back: BackTarget }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className="app-topbar__back"
      aria-label={t("shell.back")}
      data-testid="topbar-back"
      onClick={() => appRouter.back()}
    >
      <ArrowLeft className="app-topbar__back-icon" aria-hidden />
      <span className="app-topbar__back-word">
        {t(back.name === "rooms" ? "nav.rooms" : `nav.${back.name}`)}
      </span>
    </button>
  );
}

/** Everything the pages render lands inside this shell. */
export type AppShellProps = { children?: React.ReactNode };

export function AppShell({ children }: AppShellProps) {
  const layout = useLayout();
  const prefs = usePanePrefs();
  const { t } = useI18n();
  const route = useRoute();
  const tab = tabOf(route.route);
  const stores = useStores();
  // U3 (.goal/SPEC-needs-you-activity.md §3): more than one registered name and none remembered
  // for this connection's user asks who is using before the shell is drawn; with one name (or
  // the gateway's switch off) the shell opens exactly as before.
  const showEntrance = stores.uiUser((state) => entranceNeeded(state));
  // The bar's user control stands whenever the gateway named a user — one name too, since the
  // first other name is added from its menu (2026-12-31: behind "more than one name" it was, and
  // a fresh install had no way to add a second one).
  const showUserMenu = stores.uiUser((state) => state.current !== null);
  // The header names the connection word (`lost`, `restarting`, …): a long one makes a narrow
  // bar give way — the brand and the back button's word stand down (styles/index.css).
  const word = connectionWord(useGatewayConnection());
  const compact = layout === "phone";
  const rail = layout === "narrow";
  const selectorColumn = hasSelectorColumn(layout);
  // The details of what the middle column has open (every tab has some, spec §14.3): a standing
  // column on the wide layout, open or closed as remembered per tab; a sheet over the work
  // column's right edge on the medium layout — closed until the header asks for it, and not
  // remembered.
  const columnar = hasDetailsColumn(layout);
  const sheeted = layout === "medium";
  // The phone and the narrow layout have no standing column either: their details are drawers
  // (spec §14.2) — the phone's is the bottom sheet, the narrow layout's the same over-the-edge
  // side page the medium layout uses. Not remembered: a drawer covers the work, and a new tab
  // opens with it closed.
  const drawerLayout = compact || rail;
  const railOpen = columnar && hasInspector(tab) && (prefs.rail?.[tab] ?? true);
  const [sheets, setSheets] = useState<Partial<Record<TabId, boolean>>>({});
  const sheetOpen = sheeted && hasInspector(tab) && (sheets[tab] ?? false);
  // The drawer belongs to the tab that opened it: the next tab starts closed because it is no
  // longer that tab's — derived here, not reset in an effect. An effect keyed on the tab would
  // also close a drawer the page asks for in the same commit as the tab change (N3: the inbox
  // opens its drawer for a deep link on arrival, and from the home strip that is a tab change).
  const [drawerState, setDrawerState] = useState<{ tab: TabId | null; open: boolean }>({
    tab: null,
    open: false,
  });
  const setDrawer = useCallback((open: boolean) => setDrawerState({ tab, open }), [tab]);
  const drawerOpen =
    drawerLayout && hasInspector(tab) && drawerState.open && drawerState.tab === tab;
  // N3 (.goal/SPEC-needs-you-activity.md §3): on the inbox the drawer's footer is the open item
  // the address names, and the drawer goes with that item — handled from the footer, from the
  // card under it or from another screen. Nothing stays open over a card that is gone.
  const openInboxItem = useOpenInboxItem(route);
  const drawerDecidedRef = useRef(false);
  useEffect(() => {
    if (openInboxItem) {
      drawerDecidedRef.current = true;
      return;
    }
    if (drawerDecidedRef.current && drawerOpen) {
      setDrawer(false);
    }
    drawerDecidedRef.current = false;
  }, [openInboxItem, drawerOpen, setDrawer]);
  const setSheet = useCallback(
    (open: boolean) => setSheets((current) => ({ ...current, [tab]: open })),
    [tab],
  );
  // One delegated listener serves the copy button of every code block, on every page.
  useEffect(() => installCodeCopyHandler(document), []);
  // Esc closes the side page — unless one of the page's own dialogs is open; that takes the key.
  // (The phone's drawer is the Sheet, which takes its own Esc.)
  const sidePageOpen = sheetOpen || drawerOpen;
  // The host's back key closes what lies on top before it goes up a page (host-back.ts): this
  // side page is the shell's own; the sheets are a dialog's.
  useEffect(() => installHostBack(), []);
  const closeSidePage = () => {
    if (sheeted) {
      setSheet(false);
    } else {
      setDrawer(false);
    }
  };
  useHostDismiss(sidePageOpen, closeSidePage);
  useEffect(() => {
    if (!sidePageOpen) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector('[role="dialog"]')) {
        if (sheeted) {
          setSheet(false);
        } else {
          setDrawer(false);
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [sidePageOpen, sheeted, setSheet]);
  const openInspector = useCallback(() => {
    if (columnar) {
      if (!railOpen) {
        panePrefsStore.setRail(tab, true);
      }
    } else if (sheeted) {
      setSheet(true);
    } else {
      setDrawer(true);
    }
  }, [columnar, sheeted, railOpen, tab, setSheet]);
  // The window's name says where the user is (tab lists, history, screen readers). The name is
  // built by the render and the effect follows the words: `t` is one stable function, and a
  // saved language arrives after the first render — keyed on `t`, the window kept the English
  // name of a Chinese page for good.
  const windowTitle = `${showEntrance ? t("user.gateTitle") : t(`nav.${tab}`)} · ${t("shell.brand")}`;
  useEffect(() => {
    document.title = windowTitle;
  }, [windowTitle]);
  // A conversation page (a bot, one room) closes the page scroll: its timeline scrolls inside.
  const scrollLocked = closesPageScroll(route.route, route.params);
  // The page's one way back. It returns to the screen the page opened from and names that
  // screen's tab. On the phone and the narrow layout every page has one: the list it came from
  // is not in view. From 960 px a tab's lists stand beside its pages, so inside a tab there is
  // nothing to return to — only a page opened from another tab's screen (a section the
  // composer's model picker opens) keeps the button there.
  const back = appRouter.backTarget();
  const backShown =
    back !== null &&
    (drawerLayout || (back.overAnother && (back.name === "rooms" ? "home" : back.name) !== tab));
  // The launcher's own front screen is one press away wherever the launcher hosts the page.
  const home = launcherBridge();
  const shellInfo = useMemo(
    () => ({ railManaged: columnar || sheeted || drawerLayout, openInspector }),
    [columnar, sheeted, drawerLayout, openInspector],
  );
  if (showEntrance) {
    return <UserEntrance />;
  }
  return (
    <ShellContext.Provider value={shellInfo}>
      <div
        className="app-shell"
        data-layout={layout}
        data-tab={tab}
        data-rail={railOpen ? "open" : sidePageOpen ? "sheet" : undefined}
        style={
          {
            "--pane-left": `${prefs.left ?? PANE_LIMITS.left.fallback}px`,
            "--pane-right": `${prefs.right ?? PANE_LIMITS.right.fallback}px`,
          } as React.CSSProperties
        }
      >
        <a href="#main" className="skip-link">
          {t("shell.skipToContent")}
        </a>
        {/* The wide layouts' nav is the left column, so it comes before the work. The phone's
            tab bar stands at the bottom of the screen and is drawn after the page (below), where
            Tab reaches it in the order it is seen. */}
        {compact ? null : (
          <div className={cn("side-col", rail && "side-col--rail")}>
            <nav className="side-nav" aria-label={t("shell.tabs")}>
              {/* The name in ASCII art, where the old Control UI's sidebar had it; the icon rail
                  has room for its first letter alone. */}
              <div className="side-nav__brand">
                <AsciiLogo mark={rail} />
              </div>
              <div className="side-nav__items">
                {SIDE_ITEMS.map((item) => (
                  <NavButton key={item.route} item={item} current={tab} />
                ))}
              </div>
            </nav>
            {selectorColumn ? (
              <div className="side-nav__selector">
                <PaneSelector route={route} />
              </div>
            ) : null}
          </div>
        )}
        {selectorColumn && hasDetailsColumn(layout) ? <PaneResizeHandle side="left" /> : null}
        {/* A conversation page closes the page scroll: its timeline scrolls inside instead. */}
        <main
          id="main"
          className="app-main"
          data-testid="app-main"
          data-scroll={scrollLocked ? "lock" : undefined}
        >
          <header
            className="app-topbar"
            data-connection-word={word}
            data-launcher={home ? "true" : undefined}
            data-user-menu={showUserMenu ? "true" : undefined}
            data-testid="app-topbar"
          >
            {compact || rail ? (
              // Every page opens as a page of its own here, and the top bar's button is its way
              // back. The phone and the narrow layout show no tab title: the page's heading is
              // said for screen readers only — except where the page carries a visible one of its
              // own (then that one is THE heading).
              <>
                {pageHasOwnHeading(tab, layout) ? null : (
                  <h1 className="visually-hidden">{t(`nav.${tab}`)}</h1>
                )}
                {backShown && back ? (
                  <TopbarBack back={back} />
                ) : compact ? (
                  <span className="app-topbar__brand">
                    <AsciiLogo />
                  </span>
                ) : null}
              </>
            ) : (
              <>
                {backShown && back ? <TopbarBack back={back} /> : null}
                <h1 className="app-topbar__title">{t(`nav.${tab}`)}</h1>
              </>
            )}
            <ConnectionStatusBadge />
            {/* U3: who is using — the switch menu, standing while the gateway named a user (one
                name too: the first other name is added from it). */}
            <UserMenu />
            {/* The details' switch: the wide layout's column (open or closed as remembered), the
                medium layout's sheet, the narrow layout's drawer — or the phone's bottom sheet.
                Every layout has some detail to show (spec §14.3). */}
            {(columnar || sheeted || drawerLayout) && hasInspector(tab) ? (
              <button
                type="button"
                className="app-topbar__rail"
                aria-label={t("shell.details")}
                title={t("shell.details")}
                aria-pressed={railOpen || sheetOpen || drawerOpen}
                data-testid="rail-toggle"
                onClick={() => {
                  if (columnar) {
                    panePrefsStore.setRail(tab, !railOpen);
                  } else if (sheeted) {
                    setSheet(!sheetOpen);
                  } else {
                    setDrawer(!drawerOpen);
                  }
                }}
              >
                <PanelRight className="app-topbar__rail-icon" aria-hidden />
              </button>
            ) : null}
            {/* Inside the launcher, its own front screen (where the gateway is) is one press away
                from every page and every width; a browser has no such screen and shows nothing. */}
            {home ? (
              <button
                type="button"
                className="app-topbar__home"
                aria-label={t("shell.launcherHome")}
                title={t("shell.launcherHome")}
                data-testid="topbar-home"
                onClick={home.showHome}
              >
                <LayoutGrid className="app-topbar__home-icon" aria-hidden />
              </button>
            ) : null}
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
        {/* The phone's bottom tab bar (spec 5.2), after the page: Tab walks top down. */}
        {compact ? (
          <nav className="tab-bar" aria-label={t("shell.tabs")}>
            {TAB_ITEMS.map((item) => (
              <NavButton key={item.route} item={item} current={tab} />
            ))}
          </nav>
        ) : null}
        {railOpen ? <PaneResizeHandle side="right" /> : null}
        {railOpen ? (
          <aside className="detail-rail" data-testid="detail-rail">
            <PaneInspector route={route} />
          </aside>
        ) : null}
        {sheetOpen || (rail && drawerOpen) ? (
          // The medium layout's details — and the narrow layout's drawer (spec §14.2): the same
          // side page over the work column's right edge. It covers, it does not squeeze — the
          // work keeps its width, and the page stays usable beside it.
          <aside
            className="detail-sheet"
            data-testid="detail-sheet"
            aria-label={t("shell.details")}
          >
            <div className="detail-sheet__head">
              <button
                type="button"
                className="app-topbar__rail"
                aria-label={t("shell.closeDetails")}
                title={t("shell.closeDetails")}
                data-testid="detail-sheet-close"
                onClick={() => {
                  if (sheeted) {
                    setSheet(false);
                  } else {
                    setDrawer(false);
                  }
                }}
              >
                <X className="app-topbar__rail-icon" aria-hidden />
              </button>
            </div>
            <div className="detail-sheet__body">
              <PaneInspector route={route} />
            </div>
          </aside>
        ) : null}
        {compact && drawerOpen ? (
          // The phone's details (spec §14.2): the bottom sheet — the existing one, with its own
          // backdrop, Esc and focus handling. On the inbox its footer is the open item's own
          // decision (N3), and a decision closes it.
          <Sheet
            open={drawerOpen}
            onOpenChange={setDrawer}
            side="bottom"
            title={t("shell.details")}
            footer={
              openInboxItem ? (
                <InboxDecisionFooter item={openInboxItem} onResolved={() => setDrawer(false)} />
              ) : undefined
            }
          >
            <PaneInspector route={route} />
          </Sheet>
        ) : null}
      </div>
    </ShellContext.Provider>
  );
}
