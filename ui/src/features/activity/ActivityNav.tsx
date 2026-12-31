import {
  BookOpen,
  CircleX,
  Columns3,
  GitBranch,
  Hand,
  Layers,
  MessageSquare,
  Rows3,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useSyncExternalStore } from "react";
import { NavRow, NavSectionTitle } from "../../app/pane-nav.tsx";
import { appRouter, useRoute } from "../../app/router.ts";
import type { Bot } from "../../domain/types.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import {
  categoryLabelKey,
  patchActivityParams,
  readActivityParams,
  sameActivityParams,
  WALL_CATEGORIES,
  writeActivityParams,
  type ActivityParams,
  type ActivityView,
} from "./activity-params.ts";
import { wallRowsOf, type WallCategory } from "./derive.ts";

// The 动态 tab's selector (spec §14.3): the view — the diary (the default since 2026-12-30,
// D1), the board (the default until then), the event wall, the timeline — the categories (the
// wall's) with how many events each has under the bot filter, and the bot filter itself; all of
// it in the address, so a link, a reload and the back button all land on the same view. The phone and the narrow layout have no selector column: there the
// page's header carries the same controls (ActivityViewSwitch, ActivityFilters), writing the
// same address.

const CATEGORY_ICONS: Record<WallCategory, LucideIcon> = {
  tool: Wrench,
  message: MessageSquare,
  subtask: GitBranch,
  approval: Hand,
  error: CircleX,
};

/** The view and filters as the address has them, and the one way to change them. */
export function useActivityControls() {
  const route = useRoute();
  const stores = useStores();
  const bots = stores.bots((state) => state.bots);
  const parsed = readActivityParams(route.params);
  // A bot the list no longer has (a stale link) filters nothing.
  const current: ActivityParams =
    parsed.bot !== "*" && !bots.some((bot) => bot.id === parsed.bot)
      ? { ...parsed, bot: "*" }
      : parsed;
  const set = useCallback(
    (patch: Partial<ActivityParams>) => {
      const merged: ActivityParams = { ...current, ...patch };
      // A row or a card the new filter hides is let go.
      if (patch.category !== undefined || patch.bot !== undefined) {
        if (patch.row === undefined) {
          merged.row = null;
        }
        if (patch.item === undefined) {
          merged.item = null;
        }
      }
      const next = patchActivityParams(current, merged);
      if (sameActivityParams(next, current)) {
        return;
      }
      appRouter.navigate("activity", writeActivityParams(route.params, next));
    },
    [current, route.params],
  );
  return { current, set, bots };
}

/** The page header's view switch (phone and narrow). */
export function ActivityViewSwitch({ view }: { view: ActivityView }) {
  const { t } = useI18n();
  const { set } = useActivityControls();
  return (
    <div className="activity-tabs" role="tablist">
      <button
        type="button"
        role="tab"
        aria-selected={view === "diary"}
        data-testid="activity-view-diary"
        onClick={() => set({ view: "diary" })}
      >
        {t("activity.viewDiary")}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === "board"}
        data-testid="activity-view-board"
        onClick={() => set({ view: "board" })}
      >
        {t("activity.viewBoard")}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === "wall"}
        data-testid="activity-view-wall"
        onClick={() => set({ view: "wall" })}
      >
        {t("activity.viewWall")}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === "timeline"}
        data-testid="activity-view-timeline"
        onClick={() => set({ view: "timeline" })}
      >
        {t("activity.viewTimeline")}
      </button>
    </div>
  );
}

/** The page header's filters (phone and narrow): the bot, then — on the wall alone — the
 *  categories. The board and the timeline have no kinds, but every view narrows by bot. */
export function ActivityFilters({
  bots,
  current,
  categories = true,
}: {
  bots: readonly Bot[];
  current: ActivityParams;
  categories?: boolean;
}) {
  const { t } = useI18n();
  const { set } = useActivityControls();
  return (
    <div className="activity-filters">
      <span className="select-wrap">
        <select
          className="activity-filter-bot"
          data-testid="activity-filter-bot"
          value={current.bot}
          onChange={(event) => set({ bot: event.target.value })}
          aria-label={t("activity.filterBot")}
        >
          <option value="*">{t("activity.filterAllBots")}</option>
          {bots.map((bot) => (
            <option key={bot.id} value={bot.id}>
              {bot.name}
            </option>
          ))}
        </select>
      </span>
      {categories ? (
        <div className="activity-filter-cats" role="group">
          <button
            type="button"
            className={current.category === "*" ? "is-active" : ""}
            data-testid="activity-filter-cat-all"
            onClick={() => set({ category: "*" })}
          >
            {t("activity.catAll")}
          </button>
          {WALL_CATEGORIES.map((category) => (
            <button
              key={category}
              type="button"
              className={current.category === category ? "is-active" : ""}
              data-testid={`activity-filter-cat-${category}`}
              onClick={() => set({ category })}
            >
              {t(categoryLabelKey(category))}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function ActivityNav() {
  const { t } = useI18n();
  const stores = useStores();
  const { current, set, bots } = useActivityControls();
  // The counts follow the buffer; the buffer is not a store, so its version is subscribed here.
  useSyncExternalStore(stores.activity.subscribe, stores.activity.version);
  const rows = wallRowsOf(stores.activity.items()).filter(
    (row) => current.bot === "*" || row.botId === current.bot,
  );
  const countOf = (category: WallCategory | "*"): number =>
    category === "*" ? rows.length : rows.filter((row) => row.category === category).length;

  return (
    <div className="pane-nav" data-testid="activity-nav">
      <div className="pane-nav__section">
        <NavSectionTitle title={t("activity.navView")} />
        <NavRow
          testId="activity-view-diary"
          active={current.view === "diary"}
          onPick={() => set({ view: "diary" })}
          tile={<BookOpen />}
          name={t("activity.viewDiary")}
        />
        <NavRow
          testId="activity-view-board"
          active={current.view === "board"}
          onPick={() => set({ view: "board" })}
          tile={<Columns3 />}
          name={t("activity.viewBoard")}
        />
        <NavRow
          testId="activity-view-wall"
          active={current.view === "wall"}
          onPick={() => set({ view: "wall" })}
          tile={<Rows3 />}
          name={t("activity.viewWall")}
        />
        <NavRow
          testId="activity-view-timeline"
          active={current.view === "timeline"}
          onPick={() => set({ view: "timeline" })}
          tile={<Layers />}
          name={t("activity.viewTimeline")}
        />
      </div>
      {/* The kinds narrow the wall alone; the diary, the board and the timeline have no use for them. */}
      {current.view === "wall" ? (
        <div className="pane-nav__section">
          <NavSectionTitle title={t("activity.navCategory")} />
          <NavRow
            testId="activity-filter-cat-all"
            active={current.category === "*"}
            onPick={() => set({ category: "*" })}
            tile={<Layers />}
            name={t("activity.catAll")}
            tail={countOf("*")}
          />
          {WALL_CATEGORIES.map((category) => {
            const Icon = CATEGORY_ICONS[category];
            return (
              <NavRow
                key={category}
                testId={`activity-filter-cat-${category}`}
                active={current.category === category}
                onPick={() => set({ category })}
                tile={<Icon />}
                name={t(categoryLabelKey(category))}
                tail={countOf(category)}
              />
            );
          })}
        </div>
      ) : null}
      <div className="pane-nav__section">
        <NavSectionTitle title={t("activity.filterBot")} />
        <span className="select-wrap pane-nav__select">
          <select
            className="activity-filter-bot"
            data-testid="activity-filter-bot"
            value={current.bot}
            onChange={(event) => set({ bot: event.target.value })}
            aria-label={t("activity.filterBot")}
          >
            <option value="*">{t("activity.filterAllBots")}</option>
            {bots.map((bot) => (
              <option key={bot.id} value={bot.id}>
                {bot.name}
              </option>
            ))}
          </select>
        </span>
      </div>
    </div>
  );
}
