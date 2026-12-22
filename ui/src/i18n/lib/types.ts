// src/i18n/lib/types.ts at 9753371c8e.
export type TranslationMap = { [key: string]: string | TranslationMap };

/** English and Chinese only (operator decision 2026-12-22); the other locales were English
 *  fallbacks in all but name. */
export type Locale = "en" | "zh-CN";

export interface I18nConfig {
  locale: Locale;
  fallbackLocale: Locale;
  translations: Record<Locale, TranslationMap>;
}
