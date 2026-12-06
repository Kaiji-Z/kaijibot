/**
 * Type declarations for postinstall-bundled-plugins.mjs exports used in tests.
 *
 * The source file is ESM JavaScript (no TypeScript), so these hand-written
 * declarations are necessary for tsgo to pass.
 */

/**
 * Install lark-cli skills (~28 lark-* SKILL.md files) to ~/.agents/skills/.
 *
 * Uses dependency injection via `params` for testability.
 */
export function installLarkCliSkills(params?: Record<string, unknown>): void;

/**
 * Strip global npm config flags from the environment object to prevent
 * nested npm calls from being affected by the parent's global install context.
 */
export function createNestedNpmInstallEnv(
  env?: Record<string, string | undefined>,
): Record<string, string | undefined>;

/**
 * Discover runtime dependencies declared by the bundled plugin manifests under
 * dist/extensions (one directory per plugin).
 */
export function discoverBundledPluginRuntimeDeps(params?: Record<string, unknown>): Array<{
  name: string;
  version: string;
  sentinelPath: string;
  pluginIds: string[];
}>;

/**
 * Whether this file is Node's entry point, compared by real path (symlink and junction safe).
 */
export function isMainEntry(params?: {
  argv1?: string;
  moduleUrl?: string;
  realpathSync?: (path: string) => string;
}): boolean;

/**
 * Install bundled plugin runtime deps that are missing from an installed package
 * root. Non-fatal: failures are reported through `params.log.warn`.
 */
export function runBundledPluginPostinstall(params?: Record<string, unknown>): void;

/**
 * Locate an installed package the way Node resolves it for code inside `startDir`
 * (the nearest `node_modules/<name>` walking up). Returns the package directory or
 * null when nothing resolves.
 */
export function resolveInstalledDepDir(params: {
  startDir: string;
  depName: string;
  existsSync?: (path: string) => boolean;
}): string | null;

/**
 * Bundled runtime deps that at least one declaring plugin cannot resolve.
 */
export function findUnresolvableBundledPluginRuntimeDeps(params?: Record<string, unknown>): Array<{
  name: string;
  version: string;
  sentinelPath: string;
  pluginIds: string[];
}>;
