import { useState, useSyncExternalStore } from "react";
import {
  themeDisplayName,
  VALID_THEME_NAMES,
  type ThemeMode,
  type ThemeName,
} from "../../app/theme.ts";
import { useI18n } from "../../i18n/index.ts";
import { browserSettingsStore, type SettingsState } from "../../state/settingsStore.ts";
import {
  notificationPermissionNow,
  requestNotificationPermission,
} from "../notifications/install.ts";
import { CoordinatorSection } from "./coordinator.tsx";

// The settings page (spec §5.10). This card lands the first two sections — appearance (theme
// three-choice + light/dark/system, effective at once) and notifications (master switch, the
// must-handle and reminder sub-switches, the browser permission row). The other sections
// (language, connection, orchestrator, about) come with the later cards.

/** The Launcher hosts this page in a webview whose notifications follow the system settings. */
function inLauncher(): boolean {
  return typeof navigator !== "undefined" && navigator.userAgent.includes("KaijiBotLauncher");
}

function useSettingsState(): SettingsState {
  return useSyncExternalStore(
    browserSettingsStore.subscribe,
    () => browserSettingsStore.getState(),
    () => browserSettingsStore.getState(),
  );
}

function Switch({
  checked,
  label,
  testId,
  onChange,
  disabled,
}: {
  checked: boolean;
  label: string;
  testId: string;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={checked ? "switch switch--on" : "switch"}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      data-testid={testId}
    />
  );
}

function Choice<T extends string>({
  options,
  current,
  onPick,
  labelOf,
  groupLabel,
}: {
  options: readonly T[];
  current: T;
  onPick: (next: T) => void;
  labelOf: (option: T) => string;
  groupLabel: string;
}) {
  return (
    <div className="settings-choices" role="radiogroup" aria-label={groupLabel}>
      {options.map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={option === current}
          className={option === current ? "settings-choice settings-choice--on" : "settings-choice"}
          onClick={() => onPick(option)}
        >
          {labelOf(option)}
        </button>
      ))}
    </div>
  );
}

export function SettingsPage() {
  const { t } = useI18n();
  const settings = useSettingsState();
  const [permission, setPermission] = useState(() => notificationPermissionNow());
  const launcher = inLauncher();

  const request = () => {
    void requestNotificationPermission().then((next) => setPermission(next));
  };

  return (
    <section className="page-settings" data-testid="page-settings">
      <header className="page-settings__head">
        <h1 className="page-settings__title">{t("settings.title")}</h1>
      </header>

      <div className="settings-section" data-testid="settings-appearance">
        <h2 className="settings-section__title">{t("settings.appearance")}</h2>
        <div className="settings-row">
          <span className="settings-row__label">{t("settings.theme")}</span>
          <Choice
            options={[...VALID_THEME_NAMES] as ThemeName[]}
            current={settings.theme}
            onPick={(theme) => browserSettingsStore.getState().setTheme(theme)}
            labelOf={themeDisplayName}
            groupLabel={t("settings.theme")}
          />
        </div>
        <div className="settings-row">
          <span className="settings-row__label">{t("settings.modeLabel")}</span>
          <Choice
            options={["system", "light", "dark"] as ThemeMode[]}
            current={settings.themeMode}
            onPick={(mode) => browserSettingsStore.getState().setThemeMode(mode)}
            labelOf={(mode) => t(`settings.mode.${mode}`)}
            groupLabel={t("settings.modeLabel")}
          />
        </div>
      </div>

      <div className="settings-section" data-testid="settings-notifications">
        <h2 className="settings-section__title">{t("settings.notifications")}</h2>
        <div className="settings-row">
          <span className="settings-row__label">{t("settings.notifyMaster")}</span>
          <Switch
            checked={settings.notifyEnabled}
            label={t("settings.notifyMaster")}
            testId="settings-notify-master"
            onChange={(value) => browserSettingsStore.getState().setNotifyEnabled(value)}
          />
        </div>
        <div className="settings-row">
          <span className="settings-row__label">{t("settings.notifyMust")}</span>
          <Switch
            checked={settings.notifyMustHandle}
            label={t("settings.notifyMust")}
            testId="settings-notify-must"
            disabled={!settings.notifyEnabled}
            onChange={(value) => browserSettingsStore.getState().setNotifyMustHandle(value)}
          />
        </div>
        <div className="settings-row">
          <span className="settings-row__label">{t("settings.notifyReminders")}</span>
          <Switch
            checked={settings.notifyReminders}
            label={t("settings.notifyReminders")}
            testId="settings-notify-reminders"
            disabled={!settings.notifyEnabled}
            onChange={(value) => browserSettingsStore.getState().setNotifyReminders(value)}
          />
        </div>
        {launcher ? (
          <p className="settings-row__note" data-testid="settings-notify-launcher">
            {t("settings.notifyLauncherNote")}
          </p>
        ) : (
          <div className="settings-row">
            <span className="settings-row__label">{t("settings.notifyPermission")}</span>
            <span className="settings-row__value" data-testid="settings-notify-permission">
              {t(`settings.permission.${permission}`)}
            </span>
            {permission === "default" ? (
              <button
                type="button"
                className="btn"
                data-testid="settings-notify-request"
                onClick={request}
              >
                {t("settings.requestPermission")}
              </button>
            ) : null}
          </div>
        )}
      </div>

      <CoordinatorSection />
    </section>
  );
}
