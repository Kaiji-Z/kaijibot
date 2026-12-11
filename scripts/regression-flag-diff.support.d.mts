export type FlagDiffRunSpec = {
  config: string;
  env: NodeJS.ProcessEnv;
  includeFilePath: string | null;
  includePatterns: string[] | null;
  pnpmArgs: string[];
  watchMode: boolean;
  outputFile: string;
};

export type FlagDiffClassification = {
  regression: Array<{ key: string; off: string | undefined; on: string | undefined }>;
  featureOnly: Array<{ key: string; off: string | undefined; on: string | undefined }>;
  alwaysBroken: Array<{ key: string; off: string | undefined; on: string | undefined }>;
  stablePassed: number;
  stableFailed: number;
  skippedBoth: number;
};

export class FlagDiffError extends Error {
  code: string;
  constructor(code: string, message: string);
}

export function parseFlagDiffArgs(argv: string[]): {
  target: string;
  flagPath: string;
  sets: Array<{ key: string; value: boolean | number | string | null }>;
};

export function coerceFlagDiffSetValue(rawValue: string): boolean | number | string | null;

export function resolveRealConfigPath(env?: NodeJS.ProcessEnv): string;

export function setFlagByPath<T>(config: T, flagPath: string, value: unknown): T;

export function getFlagByPath(config: unknown, flagPath: string): unknown;

export function createFlagDiffRunSpecs(params: {
  target: string;
  outputFile: string;
  configPath: string;
  baseEnv: NodeJS.ProcessEnv;
  cwd?: string;
  tempDir?: string;
}): FlagDiffRunSpec[];

export function mergeReports(reports: unknown[]): { testResults: unknown[]; numTotalTests: number };

export function flattenResults(report: unknown): Map<string, string>;

export function isSkippedStatus(status: string | undefined): boolean;

export function classifyDiff(
  onResults: Map<string, string>,
  offResults: Map<string, string>,
): FlagDiffClassification;

export function assertComparableRuns(
  onResults: Map<string, string>,
  offResults: Map<string, string>,
  params: { target: string; flagPath: string },
): void;
