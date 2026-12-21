import { useI18n } from "../../i18n/index.ts";
import { useConnectionStore } from "../../state/connectionStore.ts";

/** 关于 (§5.10): the server + protocol versions from the hello frame and the docs link. On the
 *  page for the phone and the narrow layout; in the details column from 960 px. */
export function AboutSection() {
  const { t } = useI18n();
  const serverVersion = useConnectionStore((state) => state.serverVersion);
  const protocol = useConnectionStore((state) => state.protocol);
  return (
    <div className="settings-section" id="settings-about" data-testid="settings-about">
      <h2 className="settings-section__title">{t("settings.about")}</h2>
      <div className="settings-row">
        <span className="settings-row__label">{t("settings.serverVersion")}</span>
        <span className="settings-row__value">{serverVersion ?? "—"}</span>
      </div>
      <div className="settings-row">
        <span className="settings-row__label">{t("settings.protocolVersion")}</span>
        <span className="settings-row__value">{protocol ? `v${protocol}` : "—"}</span>
      </div>
      <div className="settings-row">
        <span className="settings-row__label">{t("settings.docs")}</span>
        <a
          className="settings-docs-link"
          href="https://github.com/Kaiji-Z/kaijibot"
          target="_blank"
          rel="noreferrer"
        >
          {t("settings.docsLink")}
        </a>
      </div>
    </div>
  );
}
