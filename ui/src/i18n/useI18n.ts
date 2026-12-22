import { useMemo, useSyncExternalStore } from "react";
import { i18n, t } from "./lib/translate.ts";
import type { Locale } from "./lib/types.ts";

export type I18n = {
  t: (key: string, params?: Record<string, string>) => string;
  locale: Locale;
  setLocale: (locale: Locale) => Promise<void>;
};

/** `t`, the current locale and `setLocale`; re-renders when the locale changes. */
export function useI18n(): I18n {
  const locale = useSyncExternalStore(
    (listener) => i18n.subscribe(listener),
    () => i18n.getLocale(),
    () => i18n.getLocale(),
  );
  return useMemo(
    () => ({ t, locale, setLocale: (next: Locale) => i18n.setLocale(next) }),
    [locale],
  );
}
