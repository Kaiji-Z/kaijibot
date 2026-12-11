import path from "node:path";
import { createVitestRunSpecs } from "./test-projects.test-support.mjs";

/**
 * Pure logic of scripts/regression-flag-diff.mjs (VERIFICATION.md §4), kept
 * separate so it can be unit-tested without spawning vitest.
 */

export class FlagDiffError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "FlagDiffError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Args.
// ---------------------------------------------------------------------------
const SET_KEY_RE = /^[a-zA-Z_][\w]*(:?\.[a-zA-Z_][\w]*)*$/;

/**
 * Coerce a `--set` value: "true"/"false" become booleans, digit strings become
 * numbers, anything else stays a string. Config values are JSON, so the two
 * temp configs need real JSON scalars, not strings-that-look-like-booleans.
 */
export function coerceFlagDiffSetValue(rawValue) {
  const value = String(rawValue);
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  if (value === "null") {
    return null;
  }
  if (/^-?\d+(\.\d+)?$/.test(value)) {
    return Number(value);
  }
  return value;
}

export function parseFlagDiffArgs(argv) {
  const positional = [];
  let flagPath = "cognitive.enabled";
  const sets = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--flag") {
      flagPath = argv[i + 1] ?? "";
      i += 1;
    } else if (argv[i] === "--set") {
      const pair = argv[i + 1] ?? "";
      i += 1;
      const eq = pair.indexOf("=");
      if (eq <= 0) {
        throw new FlagDiffError(
          "invalid_set_pair",
          `Invalid --set pair: "${pair}" (expected <config.path>=<value>)`,
        );
      }
      const key = pair.slice(0, eq);
      if (!SET_KEY_RE.test(key)) {
        throw new FlagDiffError("invalid_set_pair", `Invalid --set path: "${key}"`);
      }
      sets.push({ key, value: coerceFlagDiffSetValue(pair.slice(eq + 1)) });
    } else {
      positional.push(argv[i]);
    }
  }
  if (!SET_KEY_RE.test(flagPath)) {
    throw new FlagDiffError("invalid_flag_path", `Invalid --flag path: "${flagPath}"`);
  }
  return { target: positional[0] ?? "src/cognitive", flagPath, sets };
}

// ---------------------------------------------------------------------------
// Config resolution (mirrors src/config: KAIJIBOT_CONFIG_PATH > KAIJIBOT_HOME).
// ---------------------------------------------------------------------------
export function resolveRealConfigPath(env = process.env) {
  if (env.KAIJIBOT_CONFIG_PATH?.trim()) {
    return env.KAIJIBOT_CONFIG_PATH.trim();
  }
  const home = env.KAIJIBOT_HOME?.trim() || env.HOME || "";
  return path.join(home, ".kaijibot", "kaijibot.json");
}

/** Deep-merge a flag override into a config object, creating intermediate objects. */
export function setFlagByPath(config, flagPath, enabled) {
  const clone = structuredClone(config);
  const parts = flagPath.split(".");
  let node = clone;
  for (let i = 0; i < parts.length - 1; i++) {
    node[parts[i]] = { ...node[parts[i]] };
    node = node[parts[i]];
  }
  node[parts[parts.length - 1]] = enabled;
  return clone;
}

export function getFlagByPath(config, flagPath) {
  let node = config;
  for (const part of flagPath.split(".")) {
    if (node === null || typeof node !== "object") {
      return undefined;
    }
    node = node[part];
  }
  return node;
}

// ---------------------------------------------------------------------------
// Vitest invocation.
// ---------------------------------------------------------------------------
/**
 * Vitest run specs for one target, routed exactly like `pnpm test <target>`
 * (same lane configs and include-file mechanism) and pinned to the temp config
 * of one flag side. Each spec reports JSON to its own `outputFile`.
 */
export function createFlagDiffRunSpecs({
  target,
  outputFile,
  configPath,
  baseEnv,
  cwd = process.cwd(),
  tempDir,
}) {
  const specs = createVitestRunSpecs([target, "--reporter=json", `--outputFile=${outputFile}`], {
    baseEnv,
    cwd,
    tempDir,
  });
  return specs.map((spec, index) => {
    const specOutputFile = index === 0 ? outputFile : `${outputFile}.${index}`;
    return {
      ...spec,
      outputFile: specOutputFile,
      env: { ...spec.env, KAIJIBOT_CONFIG_PATH: configPath },
      pnpmArgs: spec.pnpmArgs.map((arg) =>
        arg === `--outputFile=${outputFile}` ? `--outputFile=${specOutputFile}` : arg,
      ),
    };
  });
}

/** Merges the vitest JSON reports of several run specs into one report. */
export function mergeReports(reports) {
  return {
    testResults: reports.flatMap((report) => report?.testResults ?? []),
    numTotalTests: reports.reduce((sum, report) => sum + (report?.numTotalTests ?? 0), 0),
  };
}

// ---------------------------------------------------------------------------
// Result parsing + diffing.
// ---------------------------------------------------------------------------
/** Map of `file :: fullName` → status ("passed"|"failed"|"skipped"|"..."). */
export function flattenResults(report) {
  const out = new Map();
  for (const file of report?.testResults ?? []) {
    for (const assertion of file.assertionResults ?? []) {
      out.set(`${file.name} :: ${assertion.fullName}`, assertion.status ?? "unknown");
    }
  }
  return out;
}

/** A test the run did not execute: skipped, pending or todo in the vitest JSON report. */
export function isSkippedStatus(status) {
  return status === "skipped" || status === "pending" || status === "todo";
}

export function classifyDiff(onResults, offResults) {
  const regression = [];
  const featureOnly = [];
  const alwaysBroken = [];
  let stablePassed = 0;
  let stableFailed = 0;
  let skippedBoth = 0;

  const allKeys = new Set([...onResults.keys(), ...offResults.keys()]);
  for (const key of allKeys) {
    const on = onResults.get(key);
    const off = offResults.get(key);
    const onPass = on === "passed";
    const offPass = off === "passed";
    if (offPass && !onPass) {
      regression.push({ key, off, on });
    } else if (onPass && !offPass) {
      featureOnly.push({ key, off, on });
    } else if (onPass && offPass) {
      stablePassed += 1;
    } else if (isSkippedStatus(on) && isSkippedStatus(off)) {
      skippedBoth += 1;
    } else if (!onPass && !offPass) {
      alwaysBroken.push({ key, off, on });
    } else {
      stableFailed += 1;
    }
  }
  return { regression, featureOnly, alwaysBroken, stablePassed, stableFailed, skippedBoth };
}

function countExecuted(results) {
  let executed = 0;
  for (const status of results.values()) {
    if (!isSkippedStatus(status)) {
      executed += 1;
    }
  }
  return executed;
}

/**
 * A diff only means something when both sides actually executed tests. An
 * unmatched target, a wrong lane or a run where everything is skipped would
 * otherwise print "no regressions" while having proven nothing.
 */
export function assertComparableRuns(onResults, offResults, { target, flagPath }) {
  const onExecuted = countExecuted(onResults);
  const offExecuted = countExecuted(offResults);
  const side =
    onExecuted === 0 && offExecuted === 0
      ? "either run"
      : onExecuted === 0
        ? "the flag=on run"
        : "the flag=off run";
  if (onExecuted === 0 || offExecuted === 0) {
    throw new FlagDiffError(
      "no_tests_executed",
      `${side} executed no tests for target "${target}" (${flagPath} on: ${onExecuted}, off: ${offExecuted}). ` +
        "Check that the target names test files the router can find.",
    );
  }
}
