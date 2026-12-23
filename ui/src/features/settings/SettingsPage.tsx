import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { hasSelectorColumn } from "../../app/breakpoints.ts";
import { pageHasOwnHeading } from "../../app/panes.tsx";
import { appRouter, useRoute } from "../../app/router.ts";
import {
  themeDisplayName,
  VALID_THEME_NAMES,
  type ThemeMode,
  type ThemeName,
} from "../../app/theme.ts";
import { useLayout } from "../../app/useLayout.ts";
import { clearDeviceIdentity, loadOrCreateDeviceIdentity } from "../../gateway/device-identity.ts";
import { clearGatewayToken } from "../../gateway/token-store.ts";
import { useI18n } from "../../i18n/index.ts";
import { SUPPORTED_LOCALES } from "../../i18n/lib/registry.ts";
import type { Locale } from "../../i18n/lib/types.ts";
import { useConnectionStore } from "../../state/connectionStore.ts";
import { browserSettingsStore, type SettingsState } from "../../state/settingsStore.ts";
import {
  notificationPermissionNow,
  requestNotificationPermission,
} from "../notifications/install.ts";
import { AboutSection } from "./AboutSection.tsx";
import {
  scrollToSettingsSection,
  settingsJumpInProgress,
  settingsSection,
  settingsSectionAtTop,
} from "./settings-sections.ts";

// The settings page (spec §5.10): language, appearance (theme three-choice + light/dark/system,
// effective at once), notifications (master switch, the must-handle and reminder sub-switches,
// the browser permission row), the connection, and 关于.
//
// The groups are one long page. Which group is at the top is the address's (`?section=`): from
// 960 px the selector column (SettingsNav) lists the groups — a row's click scrolls here, and
// as the page scrolls the address follows, so the row of the group at the top lights up. 关于
// is in the details column there; the page keeps it for the phone and the narrow layout.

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

/** Locale code → the `languages.<key>` i18n label (zh-CN → zhCN). */
function languageKey(locale: string): string {
  return `languages.${locale.replace(/-/g, "")}`;
}

/** 连接 (§5.10): gateway URL, live status, device id + copy, and the identity reset. */
function ConnectionSection() {
  const { t } = useI18n();
  const gatewayUrl = useConnectionStore((state) => state.gatewayUrl);
  const status = useConnectionStore((state) => state.status);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    loadOrCreateDeviceIdentity().then((identity) => {
      if (alive) {
        setDeviceId(identity.deviceId);
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  const copy = () => {
    if (!deviceId) {
      return;
    }
    void navigator.clipboard.writeText(deviceId).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };

  const reset = () => {
    clearDeviceIdentity();
    clearGatewayToken(useConnectionStore.getState().gatewayUrl);
    setConfirming(false);
    // The next connect pairs from scratch; the page keeps working until then.
  };

  return (
    <div className="settings-section" id="settings-connection" data-testid="settings-connection">
      <h2 className="settings-section__title">{t("settings.connection")}</h2>
      <div className="settings-row">
        <span className="settings-row__label">{t("settings.gatewayUrl")}</span>
        <span className="settings-row__value">{gatewayUrl || "—"}</span>
      </div>
      <div className="settings-row">
        <span className="settings-row__label">{t("settings.status")}</span>
        <span className="settings-row__value" data-testid="settings-conn-status">
          {t(`settings.connStatus.${status}`)}
        </span>
      </div>
      <div className="settings-row">
        <span className="settings-row__label">{t("settings.deviceId")}</span>
        <span className="settings-row__value settings-row__value--mono">{deviceId ?? "…"}</span>
        <button type="button" className="btn" onClick={copy}>
          {copied ? t("settings.copied") : t("system.copy")}
        </button>
      </div>
      {confirming ? (
        <div className="settings-confirm" data-testid="settings-reset-confirm">
          <p>{t("settings.resetConfirm")}</p>
          <button
            type="button"
            className="btn btn--danger"
            data-testid="settings-reset-yes"
            onClick={reset}
          >
            {t("settings.resetYes")}
          </button>
          <button type="button" className="btn" onClick={() => setConfirming(false)}>
            {t("settings.resetNo")}
          </button>
        </div>
      ) : (
        <div className="settings-row">
          <span className="settings-row__label">{t("settings.resetIdentity")}</span>
          <button
            type="button"
            className="btn btn--danger"
            data-testid="settings-reset-identity"
            onClick={() => setConfirming(true)}
          >
            {t("settings.resetIdentity")}
          </button>
        </div>
      )}
    </div>
  );
}

/** 关于 (§5.10) lives in AboutSection.tsx: on this page for the phone and the narrow layout,
 *  in the details column from 960 px. */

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
  const { t, locale, setLocale } = useI18n();
  const settings = useSettingsState();
  const [permission, setPermission] = useState(() => notificationPermissionNow());
  const launcher = inLauncher();
  const layout = useLayout();
  const { params } = useRoute();
  // From 960 px 关于 is the details column's; the selector column stands there too.
  const aboutInColumn = hasSelectorColumn(layout);
  const sectionParam = settingsSection(params.section)?.id ?? null;

  // The address moves the page (a row's click, a link, the back button) — unless the page's
  // own scroll just wrote that address.
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (!sectionParam || sectionParam === followed.current) {
      return;
    }
    scrollToSettingsSection(sectionParam);
  }, [sectionParam]);

  // The page's scroll moves the address: the group at the top is the open one. Not while a
  // jump is under way — the groups passing by would each take the address in turn.
  useEffect(() => {
    const root = document.getElementById("main") ?? window;
    const onScroll = () => {
      if (settingsJumpInProgress()) {
        return;
      }
      const atTop = settingsSectionAtTop();
      if (atTop && atTop !== appRouter.location.params.section) {
        followed.current = atTop;
        appRouter.navigate("settings", { section: atTop }, { replace: true });
      }
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      root.removeEventListener("scroll", onScroll);
    };
  }, []);

  const request = () => {
    void requestNotificationPermission().then((next) => setPermission(next));
  };

  return (
    <section className="page-settings" id="settings-page" data-testid="page-settings">
      <header className="page-settings__head">
        {/* The topbar names the tab from 960 px (spec §14.2); the page keeps its heading for
            the phone and the narrow layout, whose topbar has none — there it is the only one. */}
        {pageHasOwnHeading("settings", layout) ? (
          <h1 className="page-settings__title">{t("settings.title")}</h1>
        ) : null}
      </header>

      <div className="settings-section" id="settings-language" data-testid="settings-language">
        <h2 className="settings-section__title">{t("settings.language")}</h2>
        <div className="settings-choices" role="radiogroup" aria-label={t("settings.language")}>
          {SUPPORTED_LOCALES.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={option === locale}
              className={
                option === locale ? "settings-choice settings-choice--on" : "settings-choice"
              }
              data-testid={`settings-lang-${option}`}
              onClick={() => void setLocale(option as Locale)}
            >
              {t(languageKey(option))}
            </button>
          ))}
        </div>
      </div>

      <div className="settings-section" id="settings-appearance" data-testid="settings-appearance">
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
        <div className="settings-row">
          <span className="settings-row__label">{t("settings.textSize")}</span>
          {/* A− / A+: the page's base size, in three steps. */}
          <div className="stepper" role="group" aria-label={t("settings.textSize")}>
            <button
              type="button"
              className="stepper__button"
              aria-label={t("settings.textSizeSmaller")}
              disabled={settings.textSize === "small"}
              data-testid="settings-text-smaller"
              onClick={() =>
                browserSettingsStore
                  .getState()
                  .setTextSize(settings.textSize === "large" ? "medium" : "small")
              }
            >
              A−
            </button>
            <span className="stepper__value" aria-live="polite" data-testid="settings-text-value">
              {t(`settings.textSizeStep.${settings.textSize}`)}
            </span>
            <button
              type="button"
              className="stepper__button"
              aria-label={t("settings.textSizeLarger")}
              disabled={settings.textSize === "large"}
              data-testid="settings-text-larger"
              onClick={() =>
                browserSettingsStore
                  .getState()
                  .setTextSize(settings.textSize === "small" ? "medium" : "large")
              }
            >
              A+
            </button>
          </div>
        </div>
      </div>

      <div
        className="settings-section"
        id="settings-notifications"
        data-testid="settings-notifications"
      >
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

      <ConnectionSection />
      {/* From 960 px the details column carries 关于 (SettingsInspector). */}
      {aboutInColumn ? null : <AboutSection />}
    </section>
  );
}
