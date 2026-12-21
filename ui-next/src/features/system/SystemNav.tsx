import {
  Blocks,
  Bot,
  Brain,
  ChartColumn,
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
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { NavRow, NavSectionTitle } from "../../app/pane-nav.tsx";
import { appRouter, useRoute } from "../../app/router.ts";
import { useI18n } from "../../i18n/index.ts";
import { GROUP_LABEL_KEYS, sectionById, sectionsOf, SYSTEM_GROUPS } from "./system-sections.ts";

// The 系统 tab's selector (spec §14.3): the five groups and their twenty-four sections. Which
// section is open is the address's (`?section=`), which the page's body and the details column
// follow. The phone and the narrow layout have no selector column: there the page lists the
// sections first and opens one as a page of its own.

const SECTION_ICONS: Readonly<Record<string, LucideIcon>> = {
  overview: Gauge,
  bots: Bot,
  models: Cpu,
  usage: ChartColumn,
  tasks: ListChecks,
  skills: Puzzle,
  cognitive: Brain,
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
  return (
    <div className="pane-nav" data-testid="system-nav">
      {SYSTEM_GROUPS.map((group) => (
        <div className="pane-nav__section" key={group} data-testid="system-nav-group">
          <NavSectionTitle title={t(GROUP_LABEL_KEYS[group])} />
          {sectionsOf(group).map((entry) => (
            <NavRow
              key={entry.id}
              testId={`system-section-${entry.id}`}
              active={entry.id === current}
              onPick={() => appRouter.navigate("system", { section: entry.id })}
              tile={sectionTile(entry.id)}
              name={t(entry.labelKey)}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
