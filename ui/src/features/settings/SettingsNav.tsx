import { NavRow } from "../../app/pane-nav.tsx";
import { appRouter, useRoute } from "../../app/router.ts";
import { useShell } from "../../app/shell-context.tsx";
import { useI18n } from "../../i18n/index.ts";
import { hasSettingsSection, SETTINGS_SECTIONS } from "./settings-sections.ts";

// The 设置 tab's selector (spec §14.3): the page's six groups. A row's click puts its group at
// the top of the page (the page follows the address); as the page is scrolled, the row of the
// group at the top lights up (the page writes the address). 关于 lives in the details column
// from 960 px: its row shows that column instead of scrolling.

export function SettingsNav() {
  const { t } = useI18n();
  const route = useRoute();
  const shell = useShell();
  const active = route.params.section ?? null;
  return (
    <div className="pane-nav" data-testid="settings-nav">
      <div className="pane-nav__section">
        {SETTINGS_SECTIONS.map((entry) => {
          const Icon = entry.icon;
          return (
            <NavRow
              key={entry.id}
              testId={`settings-nav-${entry.id}`}
              active={active === entry.id}
              onPick={() => {
                appRouter.navigate("settings", { section: entry.id });
                if (!hasSettingsSection(entry.id)) {
                  shell.openInspector();
                }
              }}
              tile={<Icon />}
              name={t(entry.labelKey)}
            />
          );
        })}
      </div>
    </div>
  );
}
