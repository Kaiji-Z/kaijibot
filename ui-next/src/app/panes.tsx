import { ConversationNav } from "../features/conversations/ConversationNav.tsx";
import {
  BotInspector,
  OverviewInspector,
  RoomInspector,
} from "../features/conversations/Inspectors.tsx";
import { useI18n } from "../i18n/index.ts";
import { useStores } from "../state/stores-context.tsx";
import type { Location, Route } from "./router.ts";

// The shell's two side columns (spec §14.1): which tab a route belongs to, what the left
// column offers to choose from under that tab, and what the right column says about what the
// middle column has open. Both follow the address — nothing here keeps a selection of its own.

export type TabId = "home" | "inbox" | "activity" | "system" | "settings";

/** The tab a route opens under. A bot's conversation and a room are the 对话 tab. */
export function tabOf(route: Route): TabId {
  return route === "" || route === "bot" || route === "room" ? "home" : route;
}

/** True when the tab has something to say in the details column. */
export function hasInspector(tab: TabId): boolean {
  return tab === "home";
}

export function PaneSelector({ route }: { route: Location }) {
  const { t } = useI18n();
  if (tabOf(route.route) !== "home") {
    return (
      <div className="pane-placeholder" data-testid={`pane-selector-${route.route || "home"}`}>
        <span className="pane-placeholder__title">{t(`nav.${route.route}`)}</span>
      </div>
    );
  }
  return <ConversationNav route={route} />;
}

export function PaneInspector({ route }: { route: Location }) {
  if (tabOf(route.route) !== "home") {
    return null;
  }
  if (route.route === "bot") {
    const botId = route.params.id ?? "";
    return (
      <BotInspector botId={botId} sessionKey={route.params.session ?? `agent:${botId}:main`} />
    );
  }
  if (route.route === "room" && route.params.id !== undefined) {
    return <RoomInspectorFor id={route.params.id} />;
  }
  return <OverviewInspector />;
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
