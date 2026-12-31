import { ChevronRight } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { PagePlaceholder } from "../../app/PagePlaceholder.tsx";
import { pageHasOwnHeading } from "../../app/panes.tsx";
import { appRouter, useRoute } from "../../app/router.ts";
import { useLayout } from "../../app/useLayout.ts";
import { useI18n } from "../../i18n/index.ts";
import { ModelConfigPanel } from "../model-config/ModelConfigPanel.tsx";
import { BotsSection } from "./bots/BotsSection.tsx";
import { ChannelsSection } from "./channels/ChannelsSection.tsx";
import { CognitiveSection } from "./cognitive/CognitiveSection.tsx";
import { ConfigSection } from "./config/ConfigSection.tsx";
import { ConsoleSection } from "./console/ConsoleSection.tsx";
import { CoordinationSection } from "./coordination/CoordinationSection.tsx";
import { CronSection } from "./cron/CronSection.tsx";
import { DevicesSection } from "./devices/DevicesSection.tsx";
import { DialoguesSection } from "./dialogues/DialoguesSection.tsx";
import { HeartbeatSection } from "./heartbeat/HeartbeatSection.tsx";
import { HistorySection } from "./history/HistorySection.tsx";
import { LogsSection } from "./logs/LogsSection.tsx";
import { NodesSection } from "./nodes/NodesSection.tsx";
import { OverviewSection } from "./overview/OverviewSection.tsx";
import { PluginsSection } from "./plugins/PluginsSection.tsx";
import { SecretsSection } from "./secrets/SecretsSection.tsx";
import { SecuritySection } from "./security/SecuritySection.tsx";
import { SkillsSection } from "./skills/SkillsSection.tsx";
import {
  DEFAULT_SECTION,
  FOLDED_GROUP,
  GROUP_LABEL_KEYS,
  QUICK_SECTIONS,
  sectionById,
  sectionsOf,
  SYSTEM_GROUPS,
  type SystemSection,
} from "./system-sections.ts";
import { sectionTile } from "./SystemNav.tsx";
import { TasksSection } from "./tasks/TasksSection.tsx";
import { UpdateSection } from "./update/UpdateSection.tsx";
import { UsageSection } from "./usage/UsageSection.tsx";
import { UsersSection } from "./users/UsersSection.tsx";
import { VoiceSection } from "./voice/VoiceSection.tsx";
import { WizardSection } from "./wizard/WizardSection.tsx";

// The system page (spec §5.9, §14.3): sub-sections under `/system?section=<id>`; the list of
// sections is system-sections.ts. Landed: overview, devices, logs (T3.4), coordination (T4.5),
// bots / models / usage / tasks / skills (T5.2), the sections of T5.3–T5.6 and the wizard (T5.8).
// The page is the section's body. From 960 px the shell's selector column (SystemNav) lists the
// sections beside it; on the phone and the narrow layout the page lists them first — the 常用
// row, then a title above each group — and opens one as a page. The way back is the top bar's,
// the same button on every page (AppShell): the page's own used to read as a filter (「全部分区」)
// and nobody took it for 「back」 (2026-12-27).
//
// 2027-01-01 (the 系统 page review, the operator's pick): the list leads with 常用 — what a person
// opens most days — and the developer pages (config, console) stand folded under 高级 at the end.
// The build-time note that ended the list (「其余分区随后续卡片到来。」 — "cards" named the spec's
// task cards) is gone.

function SectionBody({ section }: { section: string | null }) {
  if (section === "overview") {
    return <OverviewSection />;
  }
  if (section === "bots") {
    return <BotsSection />;
  }
  if (section === "models") {
    return <ModelConfigPanel />;
  }
  if (section === "usage") {
    return <UsageSection />;
  }
  if (section === "tasks") {
    return <TasksSection />;
  }
  if (section === "skills") {
    return <SkillsSection />;
  }
  if (section === "cognitive") {
    return <CognitiveSection />;
  }
  if (section === "users") {
    return <UsersSection />;
  }
  if (section === "cron") {
    return <CronSection />;
  }
  if (section === "history") {
    return <HistorySection />;
  }
  if (section === "dialogues") {
    return <DialoguesSection />;
  }
  if (section === "config") {
    return <ConfigSection />;
  }
  if (section === "update") {
    return <UpdateSection />;
  }
  if (section === "devices") {
    return <DevicesSection />;
  }
  if (section === "coordination") {
    return <CoordinationSection />;
  }
  if (section === "logs") {
    return <LogsSection />;
  }
  if (section === "channels") {
    return <ChannelsSection />;
  }
  if (section === "voice") {
    return <VoiceSection />;
  }
  if (section === "security") {
    return <SecuritySection />;
  }
  if (section === "plugins") {
    return <PluginsSection />;
  }
  if (section === "heartbeat") {
    return <HeartbeatSection />;
  }
  if (section === "nodes") {
    return <NodesSection />;
  }
  if (section === "secrets") {
    return <SecretsSection />;
  }
  if (section === "console") {
    return <ConsoleSection />;
  }
  if (section === "wizard") {
    return <WizardSection />;
  }
  return <PagePlaceholder />;
}

/** A section's row in the list: its icon, its name and the way in. */
function SectionRow({ entry, onPick }: { entry: SystemSection; onPick: (id: string) => void }) {
  const { t } = useI18n();
  return (
    <button
      key={entry.id}
      type="button"
      className="system-section-item"
      data-testid={`system-section-${entry.id}`}
      onClick={() => onPick(entry.id)}
    >
      <span className="system-section-item__icon" aria-hidden>
        {sectionTile(entry.id)}
      </span>
      <span className="system-section-item__label">{t(entry.labelKey)}</span>
      <ChevronRight className="system-section-item__chevron" size={18} aria-hidden />
    </button>
  );
}

export function SystemPage() {
  const { t } = useI18n();
  const layout = useLayout();
  const route = useRoute();
  // The URL is the single source of truth for the open section: a duplicated useState went
  // stale on back/forward and on a ?section= deep link opened mid-session (review finding).
  const section = route.params.section ?? null;
  // Without a selector column (the phone and the narrow layout) the page lists the sections
  // first and opens one as a page of its own.
  const listFirst = layout === "phone" || layout === "narrow";
  const current = sectionById(section);
  // 高级's fold in the list: closed until asked.
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // Arriving without a section where the selector column stands beside the page opens the first
  // one: the list is already in view, and the middle would hold only its placeholder. The address
  // is replaced, so Back leaves the tab instead of returning to an empty page.
  useEffect(() => {
    if (!listFirst && !section) {
      appRouter.navigate("system", { section: DEFAULT_SECTION }, { replace: true });
    }
  }, [listFirst, section]);

  const openSection = (id: string) => {
    appRouter.navigate("system", { section: id });
  };

  if (listFirst && !current) {
    // First level: the section list. The heading only where the topbar has no tab title
    // (spec §14.2: from 960 the topbar names the tab) — and then it is the page's alone.
    return (
      <section className="page-system" data-testid="page-system">
        {pageHasOwnHeading("system", layout) ? (
          <h1 className="page-system__title">{t("system.title")}</h1>
        ) : null}
        <div className="system-section-list" data-testid="system-section-list">
          <p className="system-subnav__group-title">{t("system.group.quick")}</p>
          <div className="system-quick" data-testid="system-quick" role="group">
            {QUICK_SECTIONS.map((id) => {
              const entry = sectionById(id);
              if (!entry) {
                return null;
              }
              return (
                <button
                  key={entry.id}
                  type="button"
                  className="system-quick__item"
                  data-testid={`system-quick-${entry.id}`}
                  onClick={() => openSection(entry.id)}
                >
                  <span className="system-quick__icon" aria-hidden>
                    {sectionTile(entry.id)}
                  </span>
                  <span className="system-quick__label">{t(entry.labelKey)}</span>
                </button>
              );
            })}
          </div>
          {SYSTEM_GROUPS.filter((group) => group !== FOLDED_GROUP).map((group) => (
            <Fragment key={group}>
              <p className="system-subnav__group-title">{t(GROUP_LABEL_KEYS[group])}</p>
              {sectionsOf(group).map((entry) => (
                <SectionRow key={entry.id} entry={entry} onPick={openSection} />
              ))}
            </Fragment>
          ))}
          <button
            type="button"
            className="system-advanced-toggle"
            data-testid="system-advanced-toggle"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((value) => !value)}
          >
            <ChevronRight
              className="system-advanced-toggle__chevron"
              size={18}
              aria-hidden
              data-open={advancedOpen ? "true" : undefined}
            />
            {t(GROUP_LABEL_KEYS[FOLDED_GROUP])}
          </button>
          {advancedOpen ? (
            <div className="system-advanced-rows" data-testid="system-advanced-rows">
              {sectionsOf(FOLDED_GROUP).map((entry) => (
                <SectionRow key={entry.id} entry={entry} onPick={openSection} />
              ))}
            </div>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <section className="page-system" data-testid="page-system">
      {pageHasOwnHeading("system", layout) ? (
        <h1 className="page-system__title">{current ? t(current.labelKey) : t("system.title")}</h1>
      ) : null}
      <div className="system-layout" data-layout={layout}>
        <div className="system-content">
          <SectionBody section={section} />
        </div>
      </div>
    </section>
  );
}
