import { useState } from "react";
import { PagePlaceholder } from "../../app/PagePlaceholder.tsx";
import { appRouter, useRoute } from "../../app/router.ts";
import { useLayout } from "../../app/useLayout.ts";
import { useI18n } from "../../i18n/index.ts";
import { CoordinationSection } from "./coordination/CoordinationSection.tsx";
import { DevicesSection } from "./devices/DevicesSection.tsx";
import { LogsSection } from "./logs/LogsSection.tsx";
import { OverviewSection } from "./overview/OverviewSection.tsx";

// The system page (spec §5.9): sub-sections under `/system?section=<id>`. Landed so far:
// overview, devices, logs (T3.4) and coordination (T4.5); the other sections of §5.9 stay on
// the placeholder until their cards land. Phone: the section list first, then the section;
// desktop: a left sub-nav beside the content.

type SystemSection = {
  id: string;
  labelKey: string;
};

const SECTIONS: readonly SystemSection[] = [
  { id: "overview", labelKey: "system.section.overview" },
  { id: "devices", labelKey: "system.section.devices" },
  { id: "coordination", labelKey: "system.section.coordination" },
  { id: "logs", labelKey: "system.section.logs" },
];

function SectionBody({ section }: { section: string | null }) {
  if (section === "overview") {
    return <OverviewSection />;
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
