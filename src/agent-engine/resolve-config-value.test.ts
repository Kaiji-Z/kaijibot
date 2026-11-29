/**
 * Config value resolution on its own: the `$VAR`, `${VAR}`, `$$`, `$!` and
 * `!command` syntax of `models.json` and `auth.json`.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearConfigValueCache,
  getConfigValueEnvVarName,
  getConfigValueEnvVarNames,
  isCommandConfigValue,
  isConfigValueConfigured,
  resolveConfigValue,
  resolveConfigValueOrThrow,
  resolveConfigValueUncached,
  resolveHeaders,
  resolveHeadersOrThrow,
} from "./resolve-config-value.js";

const SET_VAR = "KAIJIBOT_RESOLVE_CONFIG_VALUE_SET";
const UNSET_VAR = "KAIJIBOT_RESOLVE_CONFIG_VALUE_UNSET";
const OTHER_UNSET_VAR = "KAIJIBOT_RESOLVE_CONFIG_VALUE_OTHER_UNSET";

const roots: string[] = [];
let savedSetVar: string | undefined;

beforeEach(() => {
  savedSetVar = process.env[SET_VAR];
  process.env[SET_VAR] = "resolved";
  delete process.env[UNSET_VAR];
  delete process.env[OTHER_UNSET_VAR];
  clearConfigValueCache();
});

afterEach(async () => {
  if (savedSetVar === undefined) {
    delete process.env[SET_VAR];
  } else {
    process.env[SET_VAR] = savedSetVar;
  }
  clearConfigValueCache();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("config value references", () => {
  it("names the one environment variable a value is, and nothing else", () => {
    expect(getConfigValueEnvVarName(`$${SET_VAR}`)).toBe(SET_VAR);
    expect(getConfigValueEnvVarName(`\${${SET_VAR}}`)).toBe(SET_VAR);
    expect(getConfigValueEnvVarName(`pre-$${SET_VAR}`)).toBeUndefined();
    expect(getConfigValueEnvVarName(`$${SET_VAR}-$${UNSET_VAR}`)).toBeUndefined();
    expect(getConfigValueEnvVarName("literal")).toBeUndefined();
    expect(getConfigValueEnvVarName("!echo hi")).toBeUndefined();
  });

  it("lists every environment variable a value names, each once, and none for a command", () => {
    expect(
      getConfigValueEnvVarNames(
        `pre-$${SET_VAR} \${${UNSET_VAR}} again$${SET_VAR} $$ $! $-not-a-name`,
      ),
    ).toEqual([SET_VAR, UNSET_VAR]);
    expect(getConfigValueEnvVarNames("!echo $HOME")).toEqual([]);
  });

  it("tells a command from a template", () => {
    expect(isCommandConfigValue("!echo hi")).toBe(true);
    expect(isCommandConfigValue("!$VAR")).toBe(true);
    expect(isCommandConfigValue("$!literal")).toBe(false);
    expect(isCommandConfigValue("$VAR")).toBe(false);
  });

  it("knows whether every variable a value names is set", () => {
    expect(isConfigValueConfigured(`$${SET_VAR}`)).toBe(true);
    expect(isConfigValueConfigured(`$${SET_VAR}$${UNSET_VAR}`)).toBe(false);
    expect(isConfigValueConfigured("literal")).toBe(true);
    expect(isConfigValueConfigured(`!echo $${UNSET_VAR}`)).toBe(true);
  });
});

describe("resolveConfigValue", () => {
  it("interpolates set variables and resolves nothing when one is missing", () => {
    expect(resolveConfigValue(`$${SET_VAR}`)).toBe("resolved");
    expect(resolveConfigValue(`pre-\${${SET_VAR}}-post`)).toBe("pre-resolved-post");
    expect(resolveConfigValue(`$${UNSET_VAR}`)).toBeUndefined();
    expect(resolveConfigValue(`$${SET_VAR}$${UNSET_VAR}`)).toBeUndefined();
  });

  it("keeps a dollar sign that names nothing, and the $$ and $! escapes", () => {
    expect(resolveConfigValue("price: 5$")).toBe("price: 5$");
    expect(resolveConfigValue("a$$b")).toBe("a$b");
    expect(resolveConfigValue("a$!b")).toBe("a!b");
    expect(resolveConfigValue("${not a name}")).toBe("${not a name}");
    expect(resolveConfigValue("${unclosed")).toBe("${unclosed");
    expect(resolveConfigValue("$-not-a-name")).toBe("$-not-a-name");
    expect(resolveConfigValue("")).toBe("");
  });

  it("runs a command and takes its stdout, once per command", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "kaijibot-resolve-config-"));
    roots.push(root);
    const counterFile = path.join(root, "counter");
    const command = `!cat ${counterFile}`;

    await writeFile(counterFile, "first\n");
    expect(resolveConfigValue(command)).toBe("first");

    await writeFile(counterFile, "second\n");
    // The first run's result is cached for the lifetime of the process
    expect(resolveConfigValue(command)).toBe("first");
    expect(resolveConfigValueUncached(command)).toBe("second");

    clearConfigValueCache();
    expect(resolveConfigValue(command)).toBe("second");
  });

  it("resolves a failed command, or an empty one, to nothing", () => {
    expect(resolveConfigValue("!exit 3")).toBeUndefined();
    expect(resolveConfigValue("!printf ''")).toBeUndefined();
  });
});

describe("resolveConfigValueOrThrow", () => {
  it("resolves what resolves", () => {
    expect(resolveConfigValueOrThrow(`$${SET_VAR}`, "the key")).toBe("resolved");
  });

  it("names the command that produced nothing", () => {
    expect(() => resolveConfigValueOrThrow("!exit 3", 'API key for provider "x"')).toThrow(
      'Failed to resolve API key for provider "x" from shell command: exit 3',
    );
  });

  it("names the environment variables that are missing", () => {
    expect(() => resolveConfigValueOrThrow(`$${UNSET_VAR}`, "the key")).toThrow(
      `Failed to resolve the key from environment variable: ${UNSET_VAR}`,
    );
    expect(() => resolveConfigValueOrThrow(`$${UNSET_VAR}-$${OTHER_UNSET_VAR}`, "the key")).toThrow(
      `Failed to resolve the key from environment variables: ${UNSET_VAR}, ${OTHER_UNSET_VAR}`,
    );
  });
});

describe("header resolution", () => {
  it("leaves out a header that does not resolve", () => {
    expect(
      resolveHeaders({
        "X-Set": `$${SET_VAR}`,
        "X-Unset": `$${UNSET_VAR}`,
        "X-Literal": "literal",
      }),
    ).toEqual({ "X-Set": "resolved", "X-Literal": "literal" });
    expect(resolveHeaders({ "X-Unset": `$${UNSET_VAR}` })).toBeUndefined();
  });

  it("fails on a header that does not resolve, naming the header", () => {
    expect(() => resolveHeadersOrThrow({ "X-Unset": `$${UNSET_VAR}` }, 'provider "p"')).toThrow(
      `Failed to resolve provider "p" header "X-Unset" from environment variable: ${UNSET_VAR}`,
    );
    expect(resolveHeadersOrThrow(undefined, "x")).toBeUndefined();
  });
});
