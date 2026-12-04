/**
 * The settings of the embedded pi agent — the content of the global
 * `<agentDir>/settings.json` and of the project `<cwd>/.pi/settings.json` —
 * ported from pi-coding-agent 0.79.4 (`dist/core/settings-manager.d.ts`, MIT
 * License, Copyright Mario Zechner, https://github.com/earendil-works/pi). The
 * engine reads the files pi's loop read, so existing settings keep applying.
 */

import type { Transport } from "@earendil-works/pi-ai/compat";

export interface CompactionSettings {
  enabled?: boolean;
  reserveTokens?: number;
  keepRecentTokens?: number;
}

export interface BranchSummarySettings {
  reserveTokens?: number;
  skipPrompt?: boolean;
}

export interface ProviderRetrySettings {
  timeoutMs?: number;
  maxRetries?: number;
  maxRetryDelayMs?: number;
}

export interface RetrySettings {
  enabled?: boolean;
  maxRetries?: number;
  baseDelayMs?: number;
  provider?: ProviderRetrySettings;
}

export interface TerminalSettings {
  showImages?: boolean;
  imageWidthCells?: number;
  clearOnShrink?: boolean;
  showTerminalProgress?: boolean;
}

export interface ImageSettings {
  autoResize?: boolean;
  blockImages?: boolean;
}

export interface ThinkingBudgetsSettings {
  minimal?: number;
  low?: number;
  medium?: number;
  high?: number;
}

export interface MarkdownSettings {
  codeBlockIndent?: string;
}

export interface WarningSettings {
  anthropicExtraUsage?: boolean;
}

export type DefaultProjectTrust = "ask" | "always" | "never";
export type TransportSetting = Transport;
export type SteeringMode = "all" | "one-at-a-time";
export type DefaultThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

/**
 * Package source for npm/git packages: a string loads all resources of the
 * package, an object selects which ones.
 */
export type PackageSource =
  | string
  | {
      source: string;
      extensions?: string[];
      skills?: string[];
      prompts?: string[];
      themes?: string[];
    };

/** One settings file. Fields the engine does not read travel through unchanged. */
export interface Settings {
  lastChangelogVersion?: string;
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: DefaultThinkingLevel;
  transport?: TransportSetting;
  steeringMode?: SteeringMode;
  followUpMode?: SteeringMode;
  theme?: string;
  compaction?: CompactionSettings;
  branchSummary?: BranchSummarySettings;
  retry?: RetrySettings;
  hideThinkingBlock?: boolean;
  shellPath?: string;
  quietStartup?: boolean;
  defaultProjectTrust?: DefaultProjectTrust;
  shellCommandPrefix?: string;
  npmCommand?: string[];
  collapseChangelog?: boolean;
  enableInstallTelemetry?: boolean;
  enableAnalytics?: boolean;
  trackingId?: string;
  packages?: PackageSource[];
  extensions?: string[];
  skills?: string[];
  prompts?: string[];
  themes?: string[];
  enableSkillCommands?: boolean;
  terminal?: TerminalSettings;
  images?: ImageSettings;
  enabledModels?: string[];
  doubleEscapeAction?: "fork" | "tree" | "none";
  treeFilterMode?: "default" | "no-tools" | "user-only" | "labeled-only" | "all";
  thinkingBudgets?: ThinkingBudgetsSettings;
  editorPaddingX?: number;
  autocompleteMaxVisible?: number;
  showHardwareCursor?: boolean;
  markdown?: MarkdownSettings;
  warnings?: WarningSettings;
  sessionDir?: string;
  httpIdleTimeoutMs?: number;
  websocketConnectTimeoutMs?: number;
}

/** The global settings (`<agentDir>/settings.json`) or the project settings (`<cwd>/.pi/settings.json`). */
export type SettingsScope = "global" | "project";

export interface SettingsManagerCreateOptions {
  /** Whether the project settings are read. On unless set to `false`. */
  projectTrusted?: boolean;
}

/** A place the two settings files live: a lock per scope around one read-modify-write. */
export interface SettingsStorage {
  /**
   * Runs `fn` under the lock of `scope` with the file's current text
   * (`undefined` when it has none) and writes the returned text back; a
   * return of `undefined` leaves the file as it is.
   */
  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void;
}

export interface SettingsError {
  scope: SettingsScope;
  error: Error;
}
