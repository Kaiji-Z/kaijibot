import { mainSessionKeyFor } from "../domain/ui-user.ts";
import { ActivityInspector } from "../features/activity/ActivityInspector.tsx";
import { ActivityNav } from "../features/activity/ActivityNav.tsx";
import { ConversationNav } from "../features/conversations/ConversationNav.tsx";
import {
  BotInspector,
  OverviewInspector,
  RoomInspector,
} from "../features/conversations/Inspectors.tsx";
import { InboxInspector } from "../features/inbox/InboxInspector.tsx";
import { InboxNav } from "../features/inbox/InboxNav.tsx";
import { SettingsInspector } from "../features/settings/SettingsInspector.tsx";
import { SettingsNav } from "../features/settings/SettingsNav.tsx";
import { SystemInspector } from "../features/system/SystemInspector.tsx";
import { SystemNav } from "../features/system/SystemNav.tsx";
import { useI18n } from "../i18n/index.ts";
import { useStores } from "../state/stores-context.tsx";
import { useCurrentUiUser } from "../state/uiUserStore.ts";
import { hasSelectorColumn, type LayoutKind } from "./breakpoints.ts";
import type { Location, Route } from "./router.ts";

// The shell's two side columns (spec §14.1): which tab a route belongs to, what the left
// column offers to choose from under that tab, and what the right column says about what the
// middle column has open. Both follow the address — nothing here keeps a selection of its own.

export type TabId = "home" | "inbox" | "activity" | "system" | "settings";

/** The tab a route opens under. A bot's conversation and a room are the 对话 tab. */
export function tabOf(route: Route): TabId {
  return route === "" || route === "bot" || route === "room" ? "home" : route;
}

/** The tabs whose page carries its own visible heading where the topbar shows no tab title
 *  (the phone and the narrow layout). */
const PAGES_WITH_OWN_HEADING: ReadonlySet<TabId> = new Set([
  "inbox",
  "activity",
  "system",
  "settings",
]);

/**
 * Whether the page names itself on this layout. The page shows its heading exactly when this is
 * true, and the shell's own heading stays out then — one rule for both sides, so a heading walk
 * never reads the same name twice (accessibility scan 2026-12-23, live at 390 px).
 */
export function pageHasOwnHeading(tab: TabId, layout: LayoutKind): boolean {
  return !hasSelectorColumn(layout) && PAGES_WITH_OWN_HEADING.has(tab);
}

/** True when the tab has something to say in the details column — every tab has (spec §14.3). */
export function hasInspector(tab: TabId): boolean {
  return (
    tab === "home" ||
    tab === "inbox" ||
    tab === "activity" ||
    tab === "system" ||
    tab === "settings"
  );
}

export function PaneSelector({ route }: { route: Location }) {
  switch (tabOf(route.route)) {
    case "home":
      return <ConversationNav route={route} />;
    case "inbox":
      return <InboxNav />;
    case "activity":
      return <ActivityNav />;
    case "system":
      return <SystemNav />;
    case "settings":
      return <SettingsNav />;
    default:
      return null;
  }
}

export function PaneInspector({ route }: { route: Location }) {
  const tab = tabOf(route.route);
  const currentUser = useCurrentUiUser();
  if (tab === "home") {
    if (route.route === "bot") {
      const botId = route.params.id ?? "";
      return (
        <BotInspector
          botId={botId}
          sessionKey={route.params.session ?? mainSessionKeyFor(botId, currentUser)}
        />
      );
    }
    if (route.route === "room" && route.params.id !== undefined) {
      return <RoomInspectorFor id={route.params.id} />;
    }
    return <OverviewInspector />;
  }
  switch (tab) {
    case "inbox":
      return <InboxInspector />;
    case "activity":
      return <ActivityInspector />;
    case "system":
      return <SystemInspector />;
    case "settings":
      return <SettingsInspector />;
    default:
      return null;
  }
}

function RoomInspectorFor({ id }: { id: string }) {
  const { t } = useI18n();
  const rooms = useStores().coordination((state) => state.rooms);
  const room = rooms.find((entry) => entry.id === id);
  if (!room) {
    return (
      <div className="inspector" data-testid="inspector-room">
        <p className="inspector__note">{t("room.missing")}</p>
      </div>
    );
  }
  return <RoomInspector room={room} />;
}
