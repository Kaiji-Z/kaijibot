/**
 * Type declarations for npm-runner.mjs exports used in tests.
 *
 * The source file is ESM JavaScript (no TypeScript), so this hand-written
 * declaration is necessary for tsgo to pass.
 */

/**
 * The environment for an `npm install` a script runs inside a staging directory: the outer
 * install's `global` / `location` / `prefix` settings and any allow-scripts policy are
 * removed, everything else is kept.
 */
export function createNestedNpmInstallEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
