export type LoopLayerImport = {
  /** The module specifier as written, subpath included. */
  specifier: string;
  /** 1-based line of the import. */
  line: number;
  /** True when the import loads nothing at runtime. */
  typeOnly: boolean;
};

export type SourceUsage = {
  imports: LoopLayerImport[];
  /** At least one import loads a loop-layer module at runtime. */
  valueImport: boolean;
  /** The text names pi's `SessionManager`. */
  referencesSessionManager: boolean;
  /** The text mocks a loop-layer package with `vi.mock`. */
  mocksLoopLayer: boolean;
};

export type UsageEntry = SourceUsage & {
  /** Path from the repo root, `/`-separated. */
  file: string;
};

export type UsageGate =
  | "sessionManagerOutsideRunner"
  | "valueImportsOutsideRunner"
  | "importingFilesOutsidePiPath"
  | "mockingTestFiles";

export type UsageSummary = {
  counters: Record<UsageGate, number>;
  files: Record<UsageGate, string[]>;
};

export function analyzeSource(content: string, fileName: string): SourceUsage;

export function collectUsage(repoRoot: string): Promise<UsageEntry[]>;

export function summarizeUsage(entries: readonly UsageEntry[]): UsageSummary;
