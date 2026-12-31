import { Fragment } from "react";
import { appRouter, useRoute } from "../../app/router.ts";
import { METHOD_NOTES } from "../../gateway/method-notes.ts";
import { useI18n } from "../../i18n/index.ts";
import {
  GROUP_LABEL_KEYS,
  SECTION_METHODS,
  sectionById,
  sectionDescriptionKey,
  sectionsOf,
  SYSTEM_GROUPS,
} from "./system-sections.ts";

// The 系统 tab's details column (spec §14.3): what the open section is for, and the gateway
// methods its screens call — each one a button that opens the console with the method's name
// in the address (the console picks it and drops the param). With no section open: the groups
// and their sections, as a table of contents. The methods sit folded behind a developer's
// disclosure since 2027-01-01 (the 系统 page review): 「相关方法」 stood open beside every
// page, for whoever came to check a version.

export function SystemInspector() {
  const { t, locale } = useI18n();
  const route = useRoute();
  const current = sectionById(route.params.section);

  if (!current) {
    return (
      <div className="inspector" data-testid="inspector-system">
        <h2 className="inspector__title">{t("system.title")}</h2>
        {SYSTEM_GROUPS.map((group) => (
          <Fragment key={group}>
            <h3 className="inspector__subtitle">{t(GROUP_LABEL_KEYS[group])}</h3>
            <ul className="inspector__list">
              {sectionsOf(group).map((entry) => (
                <li key={entry.id}>
                  <span>{t(entry.labelKey)}</span>
                </li>
              ))}
            </ul>
          </Fragment>
        ))}
        <p className="inspector__note">{t("insp.systemPick")}</p>
      </div>
    );
  }

  const methods = SECTION_METHODS[current.id] ?? [];
  const summaryOf = (name: string): string => {
    const note = METHOD_NOTES[name];
    if (!note) {
      return "";
    }
    return locale.startsWith("zh") ? note.zh : note.en;
  };
  return (
    <div className="inspector" data-testid="inspector-system" data-section={current.id}>
      <h2 className="inspector__title">{t(current.labelKey)}</h2>
      <p className="inspector__text" data-testid="inspector-system-desc">
        {t(sectionDescriptionKey(current.id))}
      </p>
      {methods.length === 0 ? (
        <p className="inspector__note">{t("insp.systemConsoleNote")}</p>
      ) : (
        <details className="inspector__methods-fold" data-testid="inspector-system-methods">
          <summary
            className="inspector__fold-summary"
            data-testid="inspector-system-methods-summary"
          >
            {t("insp.systemMethodsFold")}
          </summary>
          <h3 className="inspector__subtitle">{t("insp.systemMethods")}</h3>
          <ul className="inspector__methods">
            {methods.map((name) => {
              const danger = METHOD_NOTES[name]?.danger === true;
              return (
                <li key={name}>
                  <button
                    type="button"
                    className="inspector__method"
                    data-testid={`inspector-method-${name}`}
                    data-danger={danger ? "true" : undefined}
                    onClick={() =>
                      appRouter.navigate("system", { section: "console", method: name })
                    }
                  >
                    <span className="inspector__mono inspector__method-name">{name}</span>
                    {danger ? (
                      <span className="inspector__method-danger">{t("insp.systemDanger")}</span>
                    ) : null}
                    <span className="inspector__method-note">{summaryOf(name)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {current.id !== "console" ? (
        <button
          type="button"
          className="btn"
          data-testid="inspector-system-console"
          onClick={() => appRouter.navigate("system", { section: "console" })}
        >
          {t("insp.systemOpenConsole")}
        </button>
      ) : null}
    </div>
  );
}
