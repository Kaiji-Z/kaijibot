import { useMemo, useState } from "react";
import { navigate, useRoute } from "../../app/router.ts";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import { NewRoomDrawer } from "./RoomDrawers.tsx";
import { RoomPage } from "./RoomPage.tsx";

// The rooms surface (spec §5.7): without an id the route shows the list (name, member avatars)
// plus 新建房间; with one it shows the room. The room records live in the coordination store
// (coordination.get / coordination.changed — already wired app-wide).

export function RoomsPage() {
  const { params } = useRoute();
  if (params.id) {
    return <RoomPage roomId={params.id} />;
  }
  return <RoomList />;
}

function RoomList() {
  const { t } = useI18n();
  const stores = useStores();
  const connection = useGatewayConnection();
  const bots = stores.bots();
  const rooms = stores.coordination((state) => state.rooms);
  const [creating, setCreating] = useState(false);
  const nameOf = useMemo(() => {
    const map = new Map(bots.bots.map((bot) => [bot.id, bot.name || bot.id]));
    return (id: string) => map.get(id) ?? id;
  }, [bots.bots]);

  return (
    <section className="page page-rooms" data-route="room">
      <header className="page-rooms__header">
        <span className="page-rooms__title">{t("nav.rooms")}</span>
        <button
          type="button"
          className="btn btn--primary"
          data-testid="rooms-new"
          onClick={() => setCreating(true)}
        >
          {t("room.new")}
        </button>
      </header>
      {rooms.length === 0 ? (
        <p className="page-rooms__empty" data-testid="rooms-empty">
          {t("room.empty")}
        </p>
      ) : (
        <div className="page-rooms__list" data-testid="rooms-list">
          {rooms.map((room) => (
            <a
              key={room.id}
              className="room-card"
              href={`room?id=${encodeURIComponent(room.id)}`}
              data-testid={`room-card-${room.id}`}
              onClick={(event) => {
                // Intercepted so the SPA navigates instead of reloading the page.
                event.preventDefault();
                navigate("room", { id: room.id });
              }}
            >
              <span className="room-card__name">{room.name}</span>
              <span className="room-card__members">
                {room.memberAgentIds.map((id) => (
                  <span key={id} aria-hidden className="room-card__avatar">
                    {(nameOf(id) || id).slice(0, 1).toUpperCase()}
                  </span>
                ))}
              </span>
              <span className="room-card__count">
                {t("room.count", { count: String(room.memberAgentIds.length) })}
              </span>
            </a>
          ))}
        </div>
      )}
      <NewRoomDrawer
        open={creating}
        onOpenChange={setCreating}
        request={connection.request}
        botChoices={bots.bots.map((bot) => ({ id: bot.id, name: bot.name || bot.id }))}
        onCreated={(room) => {
          setCreating(false);
          navigate("room", { id: room.id });
        }}
      />
    </section>
  );
}
