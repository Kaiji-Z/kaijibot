import {
  Blocks,
  Bot,
  Brain,
  ChartColumn,
  ChevronRight,
  Clock,
  Cpu,
  Download,
  Gauge,
  HeartPulse,
  History,
  KeyRound,
  ListChecks,
  MessagesSquare,
  Mic,
  MonitorSmartphone,
  Network,
  Plug,
  Puzzle,
  ScrollText,
  Server,
  Shield,
  SlidersHorizontal,
  Sparkles,
  SquareTerminal,
  Users,
  type LucideIcon,
} from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { NavRow, NavSectionTitle } from "../../app/pane-nav.tsx";
import { appRouter, useRoute } from "../../app/router.ts";
import { useI18n } from "../../i18n/index.ts";
import {
  FOLDED_GROUP,
  GROUP_LABEL_KEYS,
  QUICK_SECTIONS,
  sectionById,
  sectionsOf,
  SYSTEM_GROUPS,
} from "./system-sections.ts";

// The 系统 tab's selector (spec §14.3): the groups and their sections. Which section is open is
// the address's (`?section=`), which the page's body and the details column follow. The phone and
// the narrow layout have no selector column: there the page lists the sections first and opens
// one as a page of its own. 2027-01-01 (the 系统 page review): 常用 stands first, and the
// developer pages sit under a 高级 fold that opens by itself when one of them is the open page.

const SECTION_ICONS: Readonly<Record<string, LucideIcon>> = {
  overview: Gauge,
  bots: Bot,
  models: Cpu,
  usage: ChartColumn,
  tasks: ListChecks,
  skills: Puzzle,
  cognitive: Brain,
  users: Users,
  cron: Clock,
  history: History,
  dialogues: MessagesSquare,
  config: SlidersHorizontal,
  update: Download,
  wizard: Sparkles,
  devices: MonitorSmartphone,
  coordination: Network,
  channels: Plug,
  voice: Mic,
  security: Shield,
  plugins: Blocks,
  heartbeat: HeartPulse,
  nodes: Server,
  secrets: KeyRound,
  logs: ScrollText,
  console: SquareTerminal,
};

/** A section's icon; a section this build has no icon for shows its initial. */
export function sectionTile(id: string): ReactNode {
  const Icon = SECTION_ICONS[id];
  return Icon ? <Icon /> : id.slice(0, 1).toUpperCase();
}

export function SystemNav() {
  const { t } = useI18n();
  const route = useRoute();
  const current = sectionById(route.params.section)?.id ?? null;
  // 高级 stands open from the start when one of its pages is the open one.
  const [advancedAsked, setAdvancedAsked] = useState(false);
  const advancedOpen = advancedAsked || sectionById(current)?.group === FOLDED_GROUP;
  const pick = (id: string) => appRouter.navigate("system", { section: id });
  const row = (entry: { id: string; labelKey: string }) => (
    <NavRow
      testId={`system-section-${entry.id}`}
      active={entry.id === current}
      onPick={() => pick(entry.id)}
      tile={sectionTile(entry.id)}
      name={t(entry.labelKey)}
    />
  );
  return (
    <div className="pane-nav" data-testid="system-nav">
      <div className="pane-nav__section" data-testid="system-nav-group">
        <NavSectionTitle title={t("system.group.quick")} />
        {QUICK_SECTIONS.map((id) => {
          const entry = sectionById(id);
          return entry ? (
            <NavRow
              key={entry.id}
              testId={`system-quick-${entry.id}`}
              active={entry.id === current}
              onPick={() => pick(entry.id)}
              tile={sectionTile(entry.id)}
              name={t(entry.labelKey)}
            />
          ) : null;
        })}
      </div>
      {SYSTEM_GROUPS.filter((group) => group !== FOLDED_GROUP).map((group) => (
        <div className="pane-nav__section" key={group} data-testid="system-nav-group">
          <NavSectionTitle title={t(GROUP_LABEL_KEYS[group])} />
          {sectionsOf(group).map((entry) => (
            <Fragment key={entry.id}>{row(entry)}</Fragment>
          ))}
        </div>
      ))}
      <div className="pane-nav__section" data-testid="system-nav-group">
        <button
          type="button"
          className="pane-nav__fold"
          data-testid="system-advanced-toggle"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedAsked((value) => !value)}
        >
          <ChevronRight
            className="pane-nav__fold-chevron"
            size={16}
            aria-hidden
            data-open={advancedOpen ? "true" : undefined}
          />
          {t(GROUP_LABEL_KEYS[FOLDED_GROUP])}
        </button>
        {advancedOpen ? (
          <div className="pane-nav__fold-rows" data-testid="system-advanced-rows">
            {sectionsOf(FOLDED_GROUP).map((entry) => (
              <Fragment key={entry.id}>{row(entry)}</Fragment>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
