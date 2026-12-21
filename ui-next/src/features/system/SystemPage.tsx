import { ChevronRight } from "lucide-react";
import { Fragment, useEffect, useRef } from "react";
import { PagePlaceholder } from "../../app/PagePlaceholder.tsx";
import { appRouter, useRoute } from "../../app/router.ts";
import { useLayout } from "../../app/useLayout.ts";
import { useI18n } from "../../i18n/index.ts";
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
import { ModelsSection } from "./models/ModelsSection.tsx";
import { NodesSection } from "./nodes/NodesSection.tsx";
import { OverviewSection } from "./overview/OverviewSection.tsx";
import { PluginsSection } from "./plugins/PluginsSection.tsx";
import { SecretsSection } from "./secrets/SecretsSection.tsx";
import { SecuritySection } from "./security/SecuritySection.tsx";
import { SkillsSection } from "./skills/SkillsSection.tsx";
import { TasksSection } from "./tasks/TasksSection.tsx";
import { UpdateSection } from "./update/UpdateSection.tsx";
import { UsageSection } from "./usage/UsageSection.tsx";
import { VoiceSection } from "./voice/VoiceSection.tsx";
import { WizardSection } from "./wizard/WizardSection.tsx";

// The system page (spec §5.9): sub-sections under `/system?section=<id>`. Landed so far:
// overview, devices, logs (T3.4), coordination (T4.5) and bots / models / usage / tasks /
// skills (T5.2); the other sections of §5.9 stay on the placeholder until their cards land.
// Phone: the section list first (a title above each group of sections), then the section;
// desktop: a left sub-nav beside the content.

type SystemGroup = "everyday" | "automation" | "maintenance" | "access" | "diagnostics";

type SystemSection = {
  id: string;
  labelKey: string;
  group: SystemGroup;
};

// The groups in the order of the list and of the sub-nav.
const GROUPS: readonly SystemGroup[] = [
  "everyday",
  "automation",
  "maintenance",
  "access",
  "diagnostics",
];

const GROUP_LABEL_KEYS: Record<SystemGroup, string> = {
  everyday: "system.group.everyday",
  automation: "system.group.automation",
  maintenance: "system.group.maintenance",
  access: "system.group.access",
  diagnostics: "system.group.diagnostics",
};

const SECTIONS: readonly SystemSection[] = [
  { id: "overview", labelKey: "system.section.overview", group: "everyday" },
  { id: "bots", labelKey: "system.section.bots", group: "everyday" },
  { id: "models", labelKey: "system.section.models", group: "everyday" },
  { id: "usage", labelKey: "system.section.usage", group: "everyday" },
  { id: "tasks", labelKey: "system.section.tasks", group: "everyday" },
  { id: "skills", labelKey: "system.section.skills", group: "everyday" },
  { id: "cognitive", labelKey: "system.section.cognitive", group: "everyday" },
  { id: "cron", labelKey: "system.section.cron", group: "automation" },
  { id: "history", labelKey: "system.section.history", group: "automation" },
  { id: "dialogues", labelKey: "system.section.dialogues", group: "automation" },
  { id: "config", labelKey: "system.section.config", group: "maintenance" },
  { id: "update", labelKey: "system.section.update", group: "maintenance" },
  { id: "wizard", labelKey: "system.section.wizard", group: "maintenance" },
  { id: "devices", labelKey: "system.section.devices", group: "access" },
  { id: "coordination", labelKey: "system.section.coordination", group: "access" },
  { id: "channels", labelKey: "system.section.channels", group: "access" },
  { id: "voice", labelKey: "system.section.voice", group: "access" },
  { id: "security", labelKey: "system.section.security", group: "access" },
  { id: "plugins", labelKey: "system.section.plugins", group: "access" },
  { id: "heartbeat", labelKey: "system.section.heartbeat", group: "access" },
  { id: "nodes", labelKey: "system.section.nodes", group: "access" },
  { id: "secrets", labelKey: "system.section.secrets", group: "access" },
  { id: "logs", labelKey: "system.section.logs", group: "diagnostics" },
  { id: "console", labelKey: "system.section.console", group: "diagnostics" },
];

function sectionsOf(group: SystemGroup): readonly SystemSection[] {
  return SECTIONS.filter((entry) => entry.group === group);
}

function SectionBody({ section }: { section: string | null }) {
  if (section === "overview") {
    return <OverviewSection />;
  }
  if (section === "bots") {
    return <BotsSection />;
  }
  if (section === "models") {
    return <ModelsSection />;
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

export function SystemPage() {
  const { t } = useI18n();
  const layout = useLayout();
  const route = useRoute();
  // The URL is the single source of truth for the open section: a duplicated useState went
  // stale on back/forward and on a ?section= deep link opened mid-session (review finding).
  const section = route.params.section ?? null;
  const compact = layout === "phone";
  const current = SECTIONS.find((entry) => entry.id === section) ?? null;

  const openSection = (id: string) => {
    appRouter.navigate("system", { section: id });
  };

  const closeSection = () => {
    appRouter.navigate("system", {});
  };

  const subnavRef = useRef<HTMLElement | null>(null);
  const activeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    // On a phone the sub-nav is one strip of chips: keep the active chip in view. The strip
    // scrolls itself; scrollIntoView would also move every ancestor that can scroll (the page).
    const nav = subnavRef.current;
    const chip = activeRef.current;
    if (compact && nav && chip && nav.scrollWidth > nav.clientWidth) {
      const delta = chip.getBoundingClientRect().left - nav.getBoundingClientRect().left;
      nav.scrollLeft += delta - (nav.clientWidth - chip.offsetWidth) / 2;
    }
  }, [compact, current]);

  if (compact && !current) {
    // Phone first level: the section list.
    return (
      <section className="page-system" data-testid="page-system">
        <h1 className="page-system__title">{t("system.title")}</h1>
        <div className="system-section-list" data-testid="system-section-list">
          {GROUPS.map((group) => (
            <Fragment key={group}>
              <p className="system-subnav__group-title">{t(GROUP_LABEL_KEYS[group])}</p>
              {sectionsOf(group).map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="system-section-item"
                  data-testid={`system-section-${entry.id}`}
                  onClick={() => openSection(entry.id)}
                >
                  {t(entry.labelKey)}
                  <ChevronRight className="system-section-item__chevron" size={18} aria-hidden />
                </button>
              ))}
            </Fragment>
          ))}
        </div>
        <p className="system-more-note">{t("system.moreComing")}</p>
      </section>
    );
  }

  return (
    <section className="page-system" data-testid="page-system">
      <h1 className="page-system__title">{current ? t(current.labelKey) : t("system.title")}</h1>
      <div className="system-layout" data-layout={layout}>
        <nav className="system-subnav" aria-label={t("system.title")} ref={subnavRef}>
          {GROUPS.map((group) => (
            <Fragment key={group}>
              <p className="system-subnav__group-title">{t(GROUP_LABEL_KEYS[group])}</p>
              {sectionsOf(group).map((entry) => (
                <button
                  key={entry.id}
                  ref={entry.id === section ? activeRef : undefined}
                  type="button"
                  aria-current={entry.id === section ? "true" : undefined}
                  className={
                    entry.id === section
                      ? "system-subnav__item system-subnav__item--on"
                      : "system-subnav__item"
                  }
                  data-testid={`system-section-${entry.id}`}
                  onClick={() => openSection(entry.id)}
                >
                  {t(entry.labelKey)}
                </button>
              ))}
            </Fragment>
          ))}
        </nav>
        <div className="system-content">
          {compact && current ? (
            <button
              type="button"
              className="btn system-back"
              data-testid="system-back"
              onClick={closeSection}
            >
              {t("system.back")}
            </button>
          ) : null}
          <SectionBody section={section} />
        </div>
      </div>
    </section>
  );
}
