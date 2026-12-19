import { cn } from "../components/cn.ts";
import { useI18n } from "../i18n/index.ts";
import { useRoute } from "./router.ts";

// The placeholder the shell shows until each page is built (T2 onward): the page's title and a
// few skeleton lines, nothing invented (spec P6: no facts that are not from the gateway).

const PAGE_TITLE_KEYS: Partial<Record<string, string>> = {
  "": "nav.home",
  inbox: "nav.inbox",
  activity: "nav.activity",
  system: "nav.system",
  settings: "nav.settings",
};

export function PagePlaceholder() {
  const { route, params } = useRoute();
  const { t } = useI18n();
  const titleKey = PAGE_TITLE_KEYS[route];
  const title = titleKey
    ? t(titleKey)
    : route === "bot"
      ? t("page.bot", { id: params.id ?? "" })
      : route === "room"
        ? t("page.room", { id: params.id ?? "" })
        : t("nav.home");
  return (
    <section className="page-placeholder" data-route={route || "home"}>
      <h1 className="page-placeholder__title">{title}</h1>
      <div aria-hidden className="page-placeholder__skeleton">
        {[0, 1, 2, 3, 4].map((row) => (
          <div
            key={row}
            className="page-placeholder__row"
            style={{ width: `${88 - row * 9}%`, animationDelay: `${row * 80}ms` }}
          />
        ))}
      </div>
    </section>
  );
}
