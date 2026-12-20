import { useState } from "react";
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
// Phone: the section list first, then the section; desktop: a left sub-nav beside the content.

type SystemSection = {
  id: string;
  labelKey: string;
};

const SECTIONS: readonly SystemSection[] = [
  { id: "overview", labelKey: "system.section.overview" },
  { id: "bots", labelKey: "system.section.bots" },
  { id: "models", labelKey: "system.section.models" },
  { id: "usage", labelKey: "system.section.usage" },
  { id: "tasks", labelKey: "system.section.tasks" },
  { id: "skills", labelKey: "system.section.skills" },
  { id: "cognitive", labelKey: "system.section.cognitive" },
  { id: "cron", labelKey: "system.section.cron" },
  { id: "history", labelKey: "system.section.history" },
  { id: "dialogues", labelKey: "system.section.dialogues" },
  { id: "config", labelKey: "system.section.config" },
  { id: "update", labelKey: "system.section.update" },
  { id: "devices", labelKey: "system.section.devices" },
  { id: "coordination", labelKey: "system.section.coordination" },
  { id: "logs", labelKey: "system.section.logs" },
  { id: "channels", labelKey: "system.section.channels" },
  { id: "voice", labelKey: "system.section.voice" },
  { id: "security", labelKey: "system.section.security" },
  { id: "plugins", labelKey: "system.section.plugins" },
  { id: "heartbeat", labelKey: "system.section.heartbeat" },
  { id: "nodes", labelKey: "system.section.nodes" },
  { id: "secrets", labelKey: "system.section.secrets" },
  { id: "console", labelKey: "system.section.console" },
  { id: "wizard", labelKey: "system.section.wizard" },
];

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
  const [section, setSection] = useState<string | null>(() => route.params.section ?? null);
  const compact = layout === "phone";
  const current = SECTIONS.find((entry) => entry.id === section) ?? null;

  const openSection = (id: string) => {
    setSection(id);
    appRouter.navigate("system", { section: id });
  };

  const closeSection = () => {
    setSection(null);
    appRouter.navigate("system", {});
  };

  if (compact && !current) {
    // Phone first level: the section list.
    return (
      <section className="page-system" data-testid="page-system">
        <h1 className="page-system__title">{t("system.title")}</h1>
        <div className="system-section-list" data-testid="system-section-list">
          {SECTIONS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="system-section-item"
              data-testid={`system-section-${entry.id}`}
              onClick={() => openSection(entry.id)}
            >
              {t(entry.labelKey)}
            </button>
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
        <nav className="system-subnav" aria-label={t("system.title")}>
          {SECTIONS.map((entry) => (
            <button
              key={entry.id}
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
