/**
 * Config values that may be a shell command, an environment variable or a
 * literal — the `!command`, `$VAR`, `${VAR}`, `$$` and `$!` syntax of
 * `models.json` and `auth.json` — ported from pi-coding-agent 0.79.4
 * (`dist/core/resolve-config-value.js`, with the shell lookup of
 * `dist/utils/shell.js`; MIT License, Copyright Mario Zechner,
 * https://github.com/earendil-works/pi).
 */

import { execSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

type ConfigPart = { type: "literal"; value: string } | { type: "env"; name: string };
type ConfigReference =
  | { type: "command"; config: string }
  | { type: "template"; parts: ConfigPart[] };

const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_VAR_NAME_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]*/;
const COMMAND_TIMEOUT_MS = 10_000;

/** Shell command results, kept for the lifetime of the process. */
const commandResultCache = new Map<string, string | undefined>();

function appendLiteral(parts: ConfigPart[], value: string): void {
  if (!value) {
    return;
  }
  const previousPart = parts[parts.length - 1];
  if (previousPart?.type === "literal") {
    previousPart.value += value;
    return;
  }
  parts.push({ type: "literal", value });
}

function parseConfigValueTemplate(config: string): ConfigPart[] {
  const parts: ConfigPart[] = [];
  let index = 0;
  while (index < config.length) {
    const dollarIndex = config.indexOf("$", index);
    if (dollarIndex < 0) {
      appendLiteral(parts, config.slice(index));
      break;
    }
    appendLiteral(parts, config.slice(index, dollarIndex));
    const nextChar = config[dollarIndex + 1];
    // `$$` and `$!` escape a literal `$` and `!`
    if (nextChar === "$" || nextChar === "!") {
      appendLiteral(parts, nextChar);
      index = dollarIndex + 2;
      continue;
    }
    if (nextChar === "{") {
      const endIndex = config.indexOf("}", dollarIndex + 2);
      if (endIndex < 0) {
        appendLiteral(parts, "$");
        index = dollarIndex + 1;
        continue;
      }
      const name = config.slice(dollarIndex + 2, endIndex);
      if (ENV_VAR_NAME_RE.test(name)) {
        parts.push({ type: "env", name });
      } else {
        appendLiteral(parts, config.slice(dollarIndex, endIndex + 1));
      }
      index = endIndex + 1;
      continue;
    }
    const match = config.slice(dollarIndex + 1).match(ENV_VAR_NAME_PREFIX_RE);
    if (match) {
      parts.push({ type: "env", name: match[0] });
      index = dollarIndex + 1 + match[0].length;
      continue;
    }
    appendLiteral(parts, "$");
    index = dollarIndex + 1;
  }
  return parts;
}

function parseConfigValueReference(config: string): ConfigReference {
  if (config.startsWith("!")) {
    return { type: "command", config };
  }
  return { type: "template", parts: parseConfigValueTemplate(config) };
}

function resolveEnvConfigValue(name: string): string | undefined {
  return process.env[name] || undefined;
}

function getTemplateEnvVarNames(parts: ConfigPart[]): string[] {
  const names: string[] = [];
  for (const part of parts) {
    if (part.type !== "env" || names.includes(part.name)) {
      continue;
    }
    names.push(part.name);
  }
  return names;
}

function resolveTemplate(parts: ConfigPart[]): string | undefined {
  let resolved = "";
  for (const part of parts) {
    if (part.type === "literal") {
      resolved += part.value;
      continue;
    }
    const envValue = resolveEnvConfigValue(part.name);
    if (envValue === undefined) {
      return undefined;
    }
    resolved += envValue;
  }
  return resolved;
}

/** The one environment variable a value names, when it names exactly one. */
export function getConfigValueEnvVarName(config: string): string | undefined {
  const reference = parseConfigValueReference(config);
  if (reference.type !== "template") {
    return undefined;
  }
  return reference.parts.length === 1 && reference.parts[0]?.type === "env"
    ? reference.parts[0].name
    : undefined;
}

/** Every environment variable a value names, each once, in order. */
export function getConfigValueEnvVarNames(config: string): string[] {
  const reference = parseConfigValueReference(config);
  return reference.type === "template" ? getTemplateEnvVarNames(reference.parts) : [];
}

function getMissingConfigValueEnvVarNames(config: string): string[] {
  return getConfigValueEnvVarNames(config).filter(
    (name) => resolveEnvConfigValue(name) === undefined,
  );
}

/** Whether a value is a `!command`. */
export function isCommandConfigValue(config: string): boolean {
  return parseConfigValueReference(config).type === "command";
}

/** Whether every environment variable a value names is set. */
export function isConfigValueConfigured(config: string): boolean {
  return getMissingConfigValueEnvVarNames(config).length === 0;
}

/**
 * Resolves a config value (an API key, a header value, ...) to its actual
 * value: a leading `!` runs the rest as a shell command and takes its stdout
 * (cached); `$VAR` and `${VAR}` interpolate the environment variable; `$$`
 * and `$!` escape a literal; anything else is the literal.
 */
export function resolveConfigValue(config: string): string | undefined {
  const reference = parseConfigValueReference(config);
  if (reference.type === "command") {
    return executeCommand(reference.config);
  }
  return resolveTemplate(reference.parts);
}

/** `bash` on the Windows PATH (`where`), when the file it names exists. */
function findBashOnWindowsPath(): string | undefined {
  try {
    const result = spawnSync("where", ["bash.exe"], {
      encoding: "utf-8",
      timeout: 5000,
      windowsHide: true,
    });
    if (result.status === 0 && result.stdout) {
      const firstMatch = result.stdout.trim().split(/\r?\n/)[0];
      if (firstMatch && existsSync(firstMatch)) {
        return firstMatch;
      }
    }
  } catch {
    // No bash on the PATH
  }
  return undefined;
}

/**
 * The shell a command-backed value runs in on Windows (`dist/utils/shell.js`
 * without a configured `shellPath`): Git Bash from its known install
 * locations, then `bash.exe` on the PATH. Throws when there is none.
 */
function getWindowsShellConfig(): { shell: string; args: string[] } {
  const knownPaths: string[] = [];
  const programFiles = process.env.ProgramFiles;
  if (programFiles) {
    knownPaths.push(`${programFiles}\\Git\\bin\\bash.exe`);
  }
  const programFilesX86 = process.env["ProgramFiles(x86)"];
  if (programFilesX86) {
    knownPaths.push(`${programFilesX86}\\Git\\bin\\bash.exe`);
  }
  for (const knownPath of knownPaths) {
    if (existsSync(knownPath)) {
      return { shell: knownPath, args: ["-c"] };
    }
  }
  const bashOnPath = findBashOnWindowsPath();
  if (bashOnPath) {
    return { shell: bashOnPath, args: ["-c"] };
  }
  throw new Error(
    `No bash shell found. Options:\n` +
      `  1. Install Git for Windows: https://git-scm.com/download/win\n` +
      `  2. Add your bash to PATH (Cygwin, MSYS2, etc.)\n` +
      `  3. Set shellPath in settings.json\n\n` +
      `Searched Git Bash in:\n${knownPaths.map((p) => `  ${p}`).join("\n")}`,
  );
}

type CommandResult = { executed: boolean; value: string | undefined };

function executeWithConfiguredShell(command: string): CommandResult {
  try {
    const { shell, args } = getWindowsShellConfig();
    const result = spawnSync(shell, [...args, command], {
      encoding: "utf-8",
      timeout: COMMAND_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
      shell: false,
      windowsHide: true,
    });
    if (result.error) {
      return {
        executed: (result.error as NodeJS.ErrnoException).code !== "ENOENT",
        value: undefined,
      };
    }
    if (result.status !== 0) {
      return { executed: true, value: undefined };
    }
    const value = (result.stdout ?? "").trim();
    return { executed: true, value: value || undefined };
  } catch {
    return { executed: false, value: undefined };
  }
}

function executeWithDefaultShell(command: string): string | undefined {
  try {
    const output = execSync(command, {
      encoding: "utf-8",
      timeout: COMMAND_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return output.trim() || undefined;
  } catch {
    return undefined;
  }
}

function executeCommandUncached(commandConfig: string): string | undefined {
  const command = commandConfig.slice(1);
  if (process.platform !== "win32") {
    return executeWithDefaultShell(command);
  }
  const configuredResult = executeWithConfiguredShell(command);
  return configuredResult.executed ? configuredResult.value : executeWithDefaultShell(command);
}

function executeCommand(commandConfig: string): string | undefined {
  if (commandResultCache.has(commandConfig)) {
    return commandResultCache.get(commandConfig);
  }
  const result = executeCommandUncached(commandConfig);
  commandResultCache.set(commandConfig, result);
  return result;
}

/** `resolveConfigValue` without the command cache: the command runs again. */
export function resolveConfigValueUncached(config: string): string | undefined {
  const reference = parseConfigValueReference(config);
  if (reference.type === "command") {
    return executeCommandUncached(reference.config);
  }
  return resolveTemplate(reference.parts);
}

function describeMissingEnvVars(description: string, missingEnvVars: string[]): string {
  if (missingEnvVars.length === 1) {
    return `Failed to resolve ${description} from environment variable: ${missingEnvVars[0]}`;
  }
  return `Failed to resolve ${description} from environment variables: ${missingEnvVars.join(", ")}`;
}

/** `resolveConfigValueUncached`, throwing the reason a value did not resolve. */
export function resolveConfigValueOrThrow(config: string, description: string): string {
  const resolvedValue = resolveConfigValueUncached(config);
  if (resolvedValue !== undefined) {
    return resolvedValue;
  }
  const reference = parseConfigValueReference(config);
  if (reference.type === "command") {
    throw new Error(
      `Failed to resolve ${description} from shell command: ${reference.config.slice(1)}`,
    );
  }
  const missingEnvVars = getMissingConfigValueEnvVarNames(config);
  if (missingEnvVars.length > 0) {
    throw new Error(describeMissingEnvVars(description, missingEnvVars));
  }
  throw new Error(`Failed to resolve ${description}`);
}

/** Header values through `resolveConfigValue`; a header that does not resolve is left out. */
export function resolveHeaders(
  headers: Record<string, string>,
): Record<string, string> | undefined {
  if (!headers) {
    return undefined;
  }
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const resolvedValue = resolveConfigValue(value);
    if (resolvedValue) {
      resolved[key] = resolvedValue;
    }
  }
  return Object.keys(resolved).length > 0 ? resolved : undefined;
}

/** Header values through `resolveConfigValueOrThrow`; a header that does not resolve throws. */
export function resolveHeadersOrThrow(
  headers: Record<string, string> | undefined,
  description: string,
): Record<string, string> | undefined {
  if (!headers) {
    return undefined;
  }
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    resolved[key] = resolveConfigValueOrThrow(value, `${description} header "${key}"`);
  }
  return Object.keys(resolved).length > 0 ? resolved : undefined;
}

/** Empties the shell command cache. Exported for testing. */
export function clearConfigValueCache(): void {
  commandResultCache.clear();
}
