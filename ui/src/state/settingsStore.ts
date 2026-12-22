import { create, type StoreApi, type UseBoundStore } from "zustand";
import {
  parseThemeSelection,
  resolveColorScheme,
  resolveTheme,
  type ThemeMode,
  type ThemeName,
} from "../app/theme.ts";
import { normalizeGatewayTokenScope } from "../gateway/token-store.ts";
import { getSafeLocalStorage } from "../local-storage.ts";
import { useConnectionStore } from "./connectionStore.ts";

// Client settings of the new app (spec 9.5). The theme lives where the old UI keeps it — the
// same key, the same shape (ui/src/ui/storage.ts) — so that the theme startup script of
// index.html and the old app read what this store writes (spec 9.9). The other fields of the
// stored object are left alone: they belong to the old app while the two coexist.

/** The key without a scope. The startup script of index.html reads it before the app loads. */
export const SETTINGS_KEY = "kaijibot.control.settings.v1";
const SETTINGS_KEY_PREFIX = "kaijibot.control.settings.v1:";

/** Whatever a stored settings object holds; only `theme` and `themeMode` are read here. */
export type PersistedSettings = Record<string, unknown>;

/** The page's base text size. Every type tier is in rem, so it moves the whole app. */
export type TextSize = "small" | "medium" | "large";

const TEXT_SIZES: ReadonlySet<string> = new Set(["small", "medium", "large"]);

export function parseTextSize(raw: unknown): TextSize {
  return typeof raw === "string" && TEXT_SIZES.has(raw) ? (raw as TextSize) : "medium";
}

const TEXT_SIZE_PX: Record<TextSize, number> = { small: 16, medium: 17, large: 18 };

/** Puts the text size on the page: the root's font size, which the rem scale follows. */
export function applyTextSizeToDocument(root: HTMLElement, size: TextSize): void {
  root.style.setProperty("--text-base", `${TEXT_SIZE_PX[size]}px`);
}

export type SettingsPatch = {
  theme?: ThemeName;
  themeMode?: ThemeMode;
  /** The notification switches of spec §5.10 (master, must-handle, reminders). */
  notifyEnabled?: boolean;
  notifyMustHandle?: boolean;
  notifyReminders?: boolean;
  textSize?: TextSize;
};

type SettingsStorage = Pick<Storage, "getItem" | "setItem">;

/** Where a scope's settings are read from, in order: its own entry, `default`, the shared key. */
function settingsReadKeys(scope: string): string[] {
  return [`${SETTINGS_KEY_PREFIX}${scope}`, `${SETTINGS_KEY_PREFIX}default`, SETTINGS_KEY];
}

/** Where a scope's settings are written: the scoped entry and the shared key, same content. */
export function settingsWriteKeys(scope: string): string[] {
  return [`${SETTINGS_KEY_PREFIX}${scope}`, SETTINGS_KEY];
}

export function readPersistedSettings(
  storage: SettingsStorage | null,
  scope: string,
): PersistedSettings {
  for (const key of settingsReadKeys(scope)) {
    const raw = storage?.getItem(key);
    if (!raw) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as PersistedSettings;
      }
    } catch {
      // A broken entry is the same as none; the next key gets its chance.
    }
  }
  return {};
}

export function writePersistedSettings(
  storage: SettingsStorage | null,
  scope: string,
  patch: SettingsPatch,
): void {
  // The object already stored is the base, so the old app's fields survive.
  const merged = JSON.stringify({ ...readPersistedSettings(storage, scope), ...patch });
  for (const key of settingsWriteKeys(scope)) {
    try {
      storage?.setItem(key, merged);
    } catch {
      // Best effort: a full or blocked storage must not stop the change on screen.
    }
  }
}

const THEME_MODES: ReadonlySet<string> = new Set(["system", "light", "dark"]);

export function parseThemeMode(raw: unknown): ThemeMode {
  return typeof raw === "string" && THEME_MODES.has(raw) ? (raw as ThemeMode) : "system";
}

/** Puts the theme on the page the way the old UI does (ui/src/ui/app-settings.ts). */
export function applyThemeToDocument(root: HTMLElement, theme: ThemeName, mode: ThemeMode): void {
  const colorScheme = resolveColorScheme(theme, mode);
  root.dataset.theme = resolveTheme(theme, mode);
  root.dataset.themeMode = colorScheme;
  root.style.colorScheme = colorScheme;
}

export type SettingsState = {
  theme: ThemeName;
  themeMode: ThemeMode;
  notifyEnabled: boolean;
  notifyMustHandle: boolean;
  notifyReminders: boolean;
  textSize: TextSize;
  setTheme: (theme: ThemeName) => void;
  setThemeMode: (mode: ThemeMode) => void;
  setNotifyEnabled: (value: boolean) => void;
  setNotifyMustHandle: (value: boolean) => void;
  setNotifyReminders: (value: boolean) => void;
  setTextSize: (size: TextSize) => void;
};

export type SettingsStoreDeps = {
  read: () => PersistedSettings;
  write: (patch: SettingsPatch) => void;
  /** Called with the starting theme once and after every change. */
  apply?: (theme: ThemeName, mode: ThemeMode) => void;
  /** Called with the starting text size once and after every change. */
  applyTextSize?: (size: TextSize) => void;
};

/** Booleans persist loosely (old app fields share the object); anything else is the default. */
function parseBoolSetting(raw: unknown, fallback: boolean): boolean {
  return typeof raw === "boolean" ? raw : fallback;
}

export function createSettingsStore(
  deps: SettingsStoreDeps,
): UseBoundStore<StoreApi<SettingsState>> {
  const stored = deps.read();
  const store = create<SettingsState>()((set) => ({
    theme: parseThemeSelection(stored.theme as string | null | undefined),
    themeMode: parseThemeMode(stored.themeMode),
    notifyEnabled: parseBoolSetting(stored.notifyEnabled, true),
    notifyMustHandle: parseBoolSetting(stored.notifyMustHandle, true),
    notifyReminders: parseBoolSetting(stored.notifyReminders, true),
    textSize: parseTextSize(stored.textSize),
    setTheme: (theme) => {
      set({ theme });
      sync();
    },
    setThemeMode: (themeMode) => {
      set({ themeMode });
      sync();
    },
    setNotifyEnabled: (notifyEnabled) => {
      set({ notifyEnabled });
      sync();
    },
    setNotifyMustHandle: (notifyMustHandle) => {
      set({ notifyMustHandle });
      sync();
    },
    setNotifyReminders: (notifyReminders) => {
      set({ notifyReminders });
      sync();
    },
    // Its own write: the text size is this app's field, not one the old app shares.
    setTextSize: (textSize) => {
      set({ textSize });
      deps.write({ textSize });
      deps.applyTextSize?.(textSize);
    },
  }));
  const sync = () => {
    const state = store.getState();
    deps.write({
      theme: state.theme,
      themeMode: state.themeMode,
      notifyEnabled: state.notifyEnabled,
      notifyMustHandle: state.notifyMustHandle,
      notifyReminders: state.notifyReminders,
    });
    deps.apply?.(state.theme, state.themeMode);
  };
  const { theme, themeMode, textSize } = store.getState();
  deps.apply?.(theme, themeMode);
  deps.applyTextSize?.(textSize);
  return store;
}

/** The scope of the page's gateway; the page's own address until the gateway is known. */
function settingsScope(): string {
  const gatewayUrl = useConnectionStore.getState().gatewayUrl || window.location.href;
  return normalizeGatewayTokenScope(gatewayUrl);
}

const browserSettingsDeps: SettingsStoreDeps = {
  read: () => readPersistedSettings(getSafeLocalStorage(), settingsScope()),
  write: (patch) => writePersistedSettings(getSafeLocalStorage(), settingsScope(), patch),
  apply: (theme, themeMode) => applyThemeToDocument(document.documentElement, theme, themeMode),
  applyTextSize: (size) => applyTextSizeToDocument(document.documentElement, size),
};

export const browserSettingsStore = createSettingsStore(browserSettingsDeps);

// In `system` mode the page follows the OS while it is open.
if (typeof window.matchMedia === "function") {
  try {
    const query = window.matchMedia("(prefers-color-scheme: light)");
    query.addEventListener("change", () => {
      const { theme, themeMode } = browserSettingsStore.getState();
      if (themeMode === "system") {
        applyThemeToDocument(document.documentElement, theme, themeMode);
      }
    });
  } catch {
    // Without a working matchMedia the mode is read once per change, which is enough.
  }
}
