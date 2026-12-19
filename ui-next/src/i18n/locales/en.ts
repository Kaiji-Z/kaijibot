import type { TranslationMap } from "../lib/types.ts";

// The source locale (spec 9.8). scripts/control-ui-i18n.ts (`--app ui-next`) derives the other
// eleven locale files from it and zh-CN.ts is written by hand. Before adding a key, look it up in
// spec appendix A: one meaning, one key.

export const en: TranslationMap = {
  languages: {
    en: "English",
    zhCN: "简体中文 (Simplified Chinese)",
    zhTW: "繁體中文 (Traditional Chinese)",
    ptBR: "Português (Brazilian Portuguese)",
    de: "Deutsch (German)",
    es: "Español (Spanish)",
    jaJP: "日本語 (Japanese)",
    ko: "한국어 (Korean)",
    fr: "Français (French)",
    tr: "Türkçe (Turkish)",
    uk: "Українська (Ukrainian)",
    id: "Bahasa Indonesia (Indonesian)",
    pl: "Polski (Polish)",
  },
  nav: {
    home: "Home",
    inbox: "Needs you",
    activity: "Activity",
    system: "System",
    settings: "Settings",
    rooms: "Rooms",
  },
  connection: {
    connected: "Connected",
    connecting: "Connecting",
    lost: "Connection lost",
    authFailed: "Authentication failed — pair this device again",
    restarting: "The gateway is restarting",
    oldGateway: "This gateway is older; coordination features are unavailable",
    retryIn: "{seconds}s",
  },
  page: {
    bot: "bot {id}",
    room: "Room {id}",
  },
  action: {
    retry: "Retry",
    close: "Close",
    cancel: "Cancel",
    confirm: "OK",
  },
  shell: {
    brand: "KaijiBot",
    skipToContent: "Skip to content",
    needsYou: "Needs you",
    tabs: "Main navigation",
    infoPanel: "Details",
  },
};
