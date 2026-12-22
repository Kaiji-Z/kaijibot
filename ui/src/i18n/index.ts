// The i18n runtime of the new app: types and the manager are copied from ui/src/i18n/lib
// (without the Lit controller); `useI18n` is the React binding.
export * from "./lib/types.ts";
export * from "./lib/translate.ts";
// translate.ts re-exports SUPPORTED_LOCALES and isSupportedLocale already; a second star export
// of the same names from registry.ts would cancel both, so only the rest comes from here.
export { DEFAULT_LOCALE, resolveNavigatorLocale } from "./lib/registry.ts";
export * from "./useI18n.ts";
