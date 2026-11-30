/**
 * Reads the settings of the embedded pi agent — the global
 * `<agentDir>/settings.json`, merged with the project `<cwd>/.pi/settings.json`
 * — ported from pi-coding-agent 0.79.4 (`dist/core/settings-manager.js`, MIT
 * License, Copyright Mario Zechner, https://github.com/earendil-works/pi).
 * `settings.test.ts` pins its behavior; the comparison with pi's own class
 * retired with the loop-layer packages.
 *
 * pi's terminal-only settings (theme, editor, tree view, analytics) are part
 * of the file and travel through unchanged; the engine reads what an agent
 * run reads.
 */

import { normalizePath } from "./paths.js";
import { FileSettingsStorage, InMemorySettingsStorage } from "./settings-storage.js";
import type {
  DefaultThinkingLevel,
  PackageSource,
  Settings,
  SettingsError,
  SettingsManagerCreateOptions,
  SettingsScope,
  SettingsStorage,
  SteeringMode,
  ThinkingBudgetsSettings,
  TransportSetting,
} from "./settings-types.js";

const DEFAULT_HTTP_IDLE_TIMEOUT_MS = 300_000;

type SettingsRecord = Record<string, unknown>;
type SettingsField = keyof Settings;

interface SettingsLoad {
  settings: Settings;
  error: Error | null;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * pi's test for a value it merges one level deep: any non-null object that is
 * not an array.
 */
function isPlainObject(value: unknown): value is SettingsRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Merges `overrides` over `base`: nested objects merge one level deep, every other value is replaced. */
function deepMergeSettings(base: Settings, overrides: Settings): Settings {
  const baseRecord: SettingsRecord = { ...base };
  const result: SettingsRecord = { ...base };
  for (const key of Object.keys(overrides)) {
    const overrideValue = (overrides as SettingsRecord)[key];
    if (overrideValue === undefined) {
      continue;
    }
    const baseValue = baseRecord[key];
    result[key] =
      isPlainObject(overrideValue) && isPlainObject(baseValue)
        ? { ...baseValue, ...overrideValue }
        : overrideValue;
  }
  return result as Settings;
}

/** `0` for "disabled"; a blank, a negative or a non-number carries no timeout. */
function parseHttpIdleTimeoutMs(value: unknown): number | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.toLowerCase() === "disabled") {
      return 0;
    }
    if (trimmed.length === 0) {
      return undefined;
    }
    return parseHttpIdleTimeoutMs(Number(trimmed));
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.floor(value);
}

function parseTimeoutSetting(value: unknown, settingName: string): number | undefined {
  const timeoutMs = parseHttpIdleTimeoutMs(value);
  if (timeoutMs !== undefined) {
    return timeoutMs;
  }
  if (value !== undefined) {
    throw new Error(`Invalid ${settingName} setting: ${String(value)}`);
  }
  return undefined;
}

/**
 * Moves the legacy field shapes to the current format, in place: `queueMode`,
 * the `websockets` flag, the `skills` object and `retry.maxDelayMs`.
 */
function migrateSettingsRecord(settings: SettingsRecord): void {
  if ("queueMode" in settings && !("steeringMode" in settings)) {
    settings.steeringMode = settings.queueMode;
    delete settings.queueMode;
  }
  if (!("transport" in settings) && typeof settings.websockets === "boolean") {
    settings.transport = settings.websockets ? "websocket" : "sse";
    delete settings.websockets;
  }
  if ("skills" in settings && isPlainObject(settings.skills)) {
    const skillsSettings = settings.skills;
    if (
      skillsSettings.enableSkillCommands !== undefined &&
      settings.enableSkillCommands === undefined
    ) {
      settings.enableSkillCommands = skillsSettings.enableSkillCommands;
    }
    if (
      Array.isArray(skillsSettings.customDirectories) &&
      skillsSettings.customDirectories.length > 0
    ) {
      settings.skills = skillsSettings.customDirectories;
    } else {
      delete settings.skills;
    }
  }
  if ("retry" in settings && isPlainObject(settings.retry)) {
    const retrySettings = settings.retry;
    // pi accepts any non-null object here, an array included
    const providerValue = retrySettings.provider;
    const providerSettings =
      typeof providerValue === "object" && providerValue !== null
        ? (providerValue as SettingsRecord)
        : undefined;
    if (
      typeof retrySettings.maxDelayMs === "number" &&
      (providerSettings?.maxRetryDelayMs === undefined ||
        providerSettings?.maxRetryDelayMs === null)
    ) {
      retrySettings.provider = {
        ...providerSettings,
        maxRetryDelayMs: retrySettings.maxDelayMs,
      };
    }
    delete retrySettings.maxDelayMs;
  }
}

function migrateParsedSettings(parsed: unknown): SettingsRecord {
  const record = parsed as SettingsRecord;
  migrateSettingsRecord(record);
  return record;
}

function loadFromStorage(
  storage: SettingsStorage,
  scope: SettingsScope,
  projectTrusted: boolean,
): Settings {
  if (scope === "project" && !projectTrusted) {
    return {};
  }
  const held: { content?: string } = {};
  storage.withLock(scope, (current) => {
    held.content = current;
    return undefined;
  });
  const content = held.content;
  if (!content) {
    return {};
  }
  const parsed: unknown = JSON.parse(content);
  return migrateParsedSettings(parsed) as Settings;
}

function tryLoadFromStorage(
  storage: SettingsStorage,
  scope: SettingsScope,
  projectTrusted: boolean,
): SettingsLoad {
  try {
    return {
      settings: loadFromStorage(storage, scope, projectTrusted),
      error: null,
    };
  } catch (error) {
    return { settings: {}, error: toError(error) };
  }
}

function cloneModifiedNestedFields(
  source: Map<SettingsField, Set<string>>,
): Map<SettingsField, Set<string>> {
  const snapshot = new Map<SettingsField, Set<string>>();
  for (const [key, value] of source) {
    snapshot.set(key, new Set(value));
  }
  return snapshot;
}

export class SettingsManager {
  private readonly storage: SettingsStorage;
  private globalSettings: Settings;
  private projectSettings: Settings;
  /** The merged view the getters read: global settings, project settings, then overrides. */
  private settings: Settings;
  private readonly projectTrusted: boolean;
  private globalSettingsLoadError: Error | null;
  private projectSettingsLoadError: Error | null;
  /** Global fields modified during this run; a write persists these and no others. */
  private readonly modifiedFields = new Set<SettingsField>();
  private readonly modifiedNestedFields = new Map<SettingsField, Set<string>>();
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly errors: SettingsError[] = [];

  private constructor(params: {
    storage: SettingsStorage;
    globalSettings: Settings;
    projectSettings: Settings;
    globalLoadError: Error | null;
    projectLoadError: Error | null;
    errors: SettingsError[];
    projectTrusted: boolean;
  }) {
    this.storage = params.storage;
    this.globalSettings = params.globalSettings;
    this.projectSettings = params.projectSettings;
    this.projectTrusted = params.projectTrusted;
    this.globalSettingsLoadError = params.globalLoadError;
    this.projectSettingsLoadError = params.projectLoadError;
    this.errors = [...params.errors];
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
  }

  /** Loads the settings files of a workspace. */
  static create(
    cwd: string,
    agentDir: string,
    options?: SettingsManagerCreateOptions,
  ): SettingsManager {
    return SettingsManager.fromStorage(new FileSettingsStorage(cwd, agentDir), options);
  }

  /** Reads both settings from an arbitrary storage. */
  static fromStorage(
    storage: SettingsStorage,
    options: SettingsManagerCreateOptions = {},
  ): SettingsManager {
    const projectTrusted = options.projectTrusted ?? true;
    const globalLoad = tryLoadFromStorage(storage, "global", true);
    const projectLoad = tryLoadFromStorage(storage, "project", projectTrusted);
    const errors: SettingsError[] = [];
    if (globalLoad.error) {
      errors.push({ scope: "global", error: globalLoad.error });
    }
    if (projectLoad.error) {
      errors.push({ scope: "project", error: projectLoad.error });
    }
    return new SettingsManager({
      storage,
      globalSettings: globalLoad.settings,
      projectSettings: projectLoad.settings,
      globalLoadError: globalLoad.error,
      projectLoadError: projectLoad.error,
      errors,
      projectTrusted,
    });
  }

  /** A manager over a prepared snapshot; it reads and writes no file. */
  static inMemory(settings: Partial<Settings> = {}): SettingsManager {
    const storage = new InMemorySettingsStorage();
    const initialSettings = structuredClone(settings) as Settings;
    migrateSettingsRecord(initialSettings as unknown as SettingsRecord);
    storage.withLock("global", () => JSON.stringify(initialSettings, null, 2));
    return SettingsManager.fromStorage(storage);
  }

  getGlobalSettings(): Settings {
    return structuredClone(this.globalSettings);
  }

  getProjectSettings(): Settings {
    return structuredClone(this.projectSettings);
  }

  /**
   * Reads both settings again. Overrides applied with `applyOverrides` are
   * dropped, as they are in pi.
   */
  async reload(): Promise<void> {
    await this.writeQueue;
    const globalLoad = tryLoadFromStorage(this.storage, "global", true);
    if (globalLoad.error) {
      this.globalSettingsLoadError = globalLoad.error;
      this.recordError("global", globalLoad.error);
    } else {
      this.globalSettings = globalLoad.settings;
      this.globalSettingsLoadError = null;
    }
    this.modifiedFields.clear();
    this.modifiedNestedFields.clear();
    const projectLoad = tryLoadFromStorage(this.storage, "project", this.projectTrusted);
    if (projectLoad.error) {
      this.projectSettingsLoadError = projectLoad.error;
      this.recordError("project", projectLoad.error);
    } else {
      this.projectSettings = projectLoad.settings;
      this.projectSettingsLoadError = null;
    }
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
  }

  /** Applies additional overrides on top of the current settings. */
  applyOverrides(overrides: Partial<Settings>): void {
    this.settings = deepMergeSettings(this.settings, overrides);
  }

  private markModified(field: SettingsField, nestedKey?: string): void {
    this.modifiedFields.add(field);
    if (nestedKey) {
      let nested = this.modifiedNestedFields.get(field);
      if (!nested) {
        nested = new Set();
        this.modifiedNestedFields.set(field, nested);
      }
      nested.add(nestedKey);
    }
  }

  private recordError(scope: SettingsScope, error: unknown): void {
    this.errors.push({ scope, error: toError(error) });
  }

  private enqueueWrite(task: () => void): void {
    this.writeQueue = this.writeQueue
      .then(() => {
        task();
        this.modifiedFields.clear();
        this.modifiedNestedFields.clear();
      })
      .catch((error: unknown) => {
        this.recordError("global", error);
      });
  }

  /**
   * Writes the modified fields of the snapshot into the global file's current
   * content, so fields this run never touched are kept as the file has them.
   */
  private persistScopedSettings(
    snapshotSettings: Settings,
    modifiedFields: Set<SettingsField>,
    modifiedNestedFields: Map<SettingsField, Set<string>>,
  ): void {
    this.storage.withLock("global", (current) => {
      const currentFileSettings: SettingsRecord = current
        ? migrateParsedSettings(JSON.parse(current))
        : {};
      const mergedSettings: SettingsRecord = { ...currentFileSettings };
      for (const field of modifiedFields) {
        const value = (snapshotSettings as SettingsRecord)[field];
        const nestedModified = modifiedNestedFields.get(field);
        if (nestedModified && typeof value === "object" && value !== null) {
          const baseNested = currentFileSettings[field];
          // pi spreads whatever the file holds for the field; a missing value starts from an empty object
          const mergedNested: SettingsRecord = { ...(baseNested as object | null | undefined) };
          for (const nestedKey of nestedModified) {
            mergedNested[nestedKey] = (value as SettingsRecord)[nestedKey];
          }
          mergedSettings[field] = mergedNested;
        } else {
          mergedSettings[field] = value;
        }
      }
      return JSON.stringify(mergedSettings, null, 2);
    });
  }

  private save(): void {
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
    if (this.globalSettingsLoadError) {
      // Nothing was loaded from the file: do not overwrite it
      return;
    }
    const snapshotGlobalSettings = structuredClone(this.globalSettings);
    const modifiedFields = new Set(this.modifiedFields);
    const modifiedNestedFields = cloneModifiedNestedFields(this.modifiedNestedFields);
    this.enqueueWrite(() => {
      this.persistScopedSettings(snapshotGlobalSettings, modifiedFields, modifiedNestedFields);
    });
  }

  /** Resolves once every queued write has reached the storage. */
  async flush(): Promise<void> {
    await this.writeQueue;
  }

  /** Returns the errors collected so far and forgets them. */
  drainErrors(): SettingsError[] {
    const drained = [...this.errors];
    this.errors.length = 0;
    return drained;
  }

  getSessionDir(): string | undefined {
    const sessionDir = this.settings.sessionDir;
    return sessionDir ? normalizePath(sessionDir) : sessionDir;
  }

  getDefaultProvider(): string | undefined {
    return this.settings.defaultProvider;
  }

  getDefaultModel(): string | undefined {
    return this.settings.defaultModel;
  }

  getDefaultThinkingLevel(): DefaultThinkingLevel | undefined {
    return this.settings.defaultThinkingLevel;
  }

  getSteeringMode(): SteeringMode {
    return this.settings.steeringMode || "one-at-a-time";
  }

  getFollowUpMode(): SteeringMode {
    return this.settings.followUpMode || "one-at-a-time";
  }

  getTransport(): TransportSetting {
    return this.settings.transport ?? "auto";
  }

  getHideThinkingBlock(): boolean {
    return this.settings.hideThinkingBlock ?? false;
  }

  getShellPath(): string | undefined {
    return this.settings.shellPath;
  }

  getShellCommandPrefix(): string | undefined {
    return this.settings.shellCommandPrefix;
  }

  getEnableInstallTelemetry(): boolean {
    return this.settings.enableInstallTelemetry ?? true;
  }

  getPackages(): PackageSource[] {
    return [...(this.settings.packages ?? [])];
  }

  getExtensionPaths(): string[] {
    return [...(this.settings.extensions ?? [])];
  }

  getSkillPaths(): string[] {
    return [...(this.settings.skills ?? [])];
  }

  getPromptTemplatePaths(): string[] {
    return [...(this.settings.prompts ?? [])];
  }

  getEnableSkillCommands(): boolean {
    return this.settings.enableSkillCommands ?? true;
  }

  getEnabledModels(): string[] | undefined {
    return this.settings.enabledModels;
  }

  getCompactionEnabled(): boolean {
    return this.settings.compaction?.enabled ?? true;
  }

  getCompactionReserveTokens(): number {
    return this.settings.compaction?.reserveTokens ?? 16384;
  }

  getCompactionKeepRecentTokens(): number {
    return this.settings.compaction?.keepRecentTokens ?? 20000;
  }

  getCompactionSettings(): {
    enabled: boolean;
    reserveTokens: number;
    keepRecentTokens: number;
  } {
    return {
      enabled: this.getCompactionEnabled(),
      reserveTokens: this.getCompactionReserveTokens(),
      keepRecentTokens: this.getCompactionKeepRecentTokens(),
    };
  }

  getBranchSummarySettings(): { reserveTokens: number; skipPrompt: boolean } {
    return {
      reserveTokens: this.settings.branchSummary?.reserveTokens ?? 16384,
      skipPrompt: this.settings.branchSummary?.skipPrompt ?? false,
    };
  }

  getBranchSummarySkipPrompt(): boolean {
    return this.settings.branchSummary?.skipPrompt ?? false;
  }

  getRetryEnabled(): boolean {
    return this.settings.retry?.enabled ?? true;
  }

  getRetrySettings(): { enabled: boolean; maxRetries: number; baseDelayMs: number } {
    return {
      enabled: this.getRetryEnabled(),
      maxRetries: this.settings.retry?.maxRetries ?? 3,
      baseDelayMs: this.settings.retry?.baseDelayMs ?? 2000,
    };
  }

  getHttpIdleTimeoutMs(): number {
    return (
      parseTimeoutSetting(this.settings.httpIdleTimeoutMs, "httpIdleTimeoutMs") ??
      DEFAULT_HTTP_IDLE_TIMEOUT_MS
    );
  }

  getProviderRetrySettings(): {
    timeoutMs?: number;
    maxRetries?: number;
    maxRetryDelayMs: number;
  } {
    return {
      timeoutMs: this.settings.retry?.provider?.timeoutMs,
      maxRetries: this.settings.retry?.provider?.maxRetries,
      maxRetryDelayMs: this.settings.retry?.provider?.maxRetryDelayMs ?? 60000,
    };
  }

  getWebSocketConnectTimeoutMs(): number | undefined {
    return parseTimeoutSetting(
      this.settings.websocketConnectTimeoutMs,
      "websocketConnectTimeoutMs",
    );
  }

  getThinkingBudgets(): ThinkingBudgetsSettings | undefined {
    return this.settings.thinkingBudgets;
  }

  getImageAutoResize(): boolean {
    return this.settings.images?.autoResize ?? true;
  }

  getBlockImages(): boolean {
    return this.settings.images?.blockImages ?? false;
  }

  /** Persists `compaction.enabled` in the global settings file. */
  setCompactionEnabled(enabled: boolean): void {
    this.globalSettings.compaction ??= {};
    this.globalSettings.compaction.enabled = enabled;
    this.markModified("compaction", "enabled");
    this.save();
  }
}
