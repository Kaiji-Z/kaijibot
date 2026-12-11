#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
/**
 * Flag-based regression comparison (VERIFICATION.md §4).
 *
 * Runs the SAME test suite twice — once with the flag ENABLED (flag=on) and
 * once with it DISABLED (flag=off) — then diffs the per-test results to
 * surface "what silently broke" when the feature is active.
 *
 * Mechanism: toggles the flag path via two temp configs pointed at by
 * `KAIJIBOT_CONFIG_PATH`, leaving the operator's real config untouched. Vitest
 * is invoked with `--reporter=json` so results are parsed deterministically
 * (no fragile stdout scraping).
 *
 * The target is routed exactly like `pnpm test <target>` (same lane config and
 * include-file mechanism), so any path the test router accepts works here. A
 * run where either side executes no tests is reported as an error (exit 2),
 * never as "no regressions".
 *
 * Classification (the §4 signal):
 *   REGRESSION      — PASS(off) + FAIL(on): the feature broke a test that
 *                     passed in baseline. This is the critical output.
 *   FEATURE-ONLY    — PASS(on) + FAIL(off): test only passes WITH the feature
 *                     (expected for flag-dependent tests).
 *   STABLE          — same status both runs.
 *   ALWAYS-BROKEN   — FAIL both runs (pre-existing, independent of the flag).
 *
 * Usage:
 *   node scripts/regression-flag-diff.mjs [target] [--flag <config.path>]
 *   node scripts/regression-flag-diff.mjs src/cognitive/insight
 *   node scripts/regression-flag-diff.mjs src/cognitive --flag cognitive.evolution.enabled
 *
 * The flag path defaults to `cognitive.enabled`. Any dotted config path
 * pointing at a boolean can be toggled (e.g. cognitive.correction.enabled).
 *
 * Exit code: 1 if any REGRESSION found, 2 if the comparison could not be made,
 * else 0.
 */
import os from "node:os";
import path from "node:path";
import {
  FlagDiffError,
  assertComparableRuns,
  classifyDiff,
  createFlagDiffRunSpecs,
  flattenResults,
  getFlagByPath,
  mergeReports,
  parseFlagDiffArgs,
  resolveRealConfigPath,
  setFlagByPath,
} from "./regression-flag-diff.support.mjs";
import { writeVitestIncludeFile } from "./test-projects.test-support.mjs";

async function readJsonMaybe(filePath) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return {};
  }
}

function cleanupVitestRunSpec(spec) {
  if (!spec.includeFilePath) {
    return;
  }
  try {
    fs.rmSync(spec.includeFilePath, { force: true });
  } catch {
    // Best-effort cleanup for temp include lists.
  }
}

/** Runs one vitest spec; the JSON report lands in `spec.outputFile`. */
function runVitestSpec(spec) {
  if (spec.includeFilePath && spec.includePatterns) {
    writeVitestIncludeFile(spec.includeFilePath, spec.includePatterns);
  }
  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", spec.pnpmArgs, {
      env: spec.env,
      stdio: ["inherit", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    // Swallow stdout (JSON reporter writes to file; noisy progress goes to stdout).
    child.stdout.on("data", () => {});
    child.on("error", (err) => {
      cleanupVitestRunSpec(spec);
      reject(err);
    });
    child.on("exit", () => {
      cleanupVitestRunSpec(spec);
      resolve({ stderr });
    });
  });
}

/** Runs the target once with the given config-path env override. */
async function runVitestWithConfig({ configPath, target, outputFile, env }) {
  const specs = createFlagDiffRunSpecs({ target, outputFile, configPath, baseEnv: env });
  for (const spec of specs) {
    await runVitestSpec(spec);
  }
  const reports = [];
  for (const spec of specs) {
    try {
      reports.push(JSON.parse(await readFile(spec.outputFile, "utf8")));
    } catch {
      throw new FlagDiffError(
        "no_report",
        `vitest wrote no JSON report for target "${target}" (expected ${spec.outputFile})`,
      );
    }
  }
  return mergeReports(reports);
}

// ---------------------------------------------------------------------------
// Main.
// ---------------------------------------------------------------------------
async function main() {
  const { target, flagPath, sets } = parseFlagDiffArgs(process.argv.slice(2));
  const realConfigPath = resolveRealConfigPath();
  const baseConfig = await readJsonMaybe(realConfigPath);

  if (getFlagByPath(baseConfig, flagPath) === false) {
    console.warn(`⚠️  Real config has ${flagPath}=false; the "off" run will match baseline.`);
  }

  const workDir = await mkdtemp(path.join(os.tmpdir(), "kaiji-flagdiff-"));
  const onConfigPath = path.join(workDir, "on.json");
  const offConfigPath = path.join(workDir, "off.json");
  const onOutput = path.join(workDir, "on-results.json");
  const offOutput = path.join(workDir, "off-results.json");

  // --set pins extra config values in BOTH temp configs (e.g. pin
  // agents.defaults.thinkingDefault=auto so the boolean flag toggles routing
  // against a fixed enum value).
  const applySets = (config) =>
    sets.reduce((acc, { key, value }) => setFlagByPath(acc, key, value), config);
  await writeFile(
    onConfigPath,
    JSON.stringify(applySets(setFlagByPath(baseConfig, flagPath, true)), null, 2),
  );
  await writeFile(
    offConfigPath,
    JSON.stringify(applySets(setFlagByPath(baseConfig, flagPath, false)), null, 2),
  );

  console.log(`Flag-regression diff — target: ${target}, flag: ${flagPath}`);
  if (sets.length > 0) {
    console.log(
      `Pinned (--set): ${sets.map(({ key, value }) => `${key}=${JSON.stringify(value)}`).join(", ")}`,
    );
  }
  console.log(`Real config: ${realConfigPath}`);
  console.log(`Temp configs: ${workDir}\n`);

  let exitCode = 0;
  try {
    console.log(`▶ Run 1/2: ${flagPath} ENABLED (flag=on)…`);
    const onReport = await runVitestWithConfig({
      configPath: onConfigPath,
      target,
      outputFile: onOutput,
      env: process.env,
    });
    console.log(`▶ Run 2/2: ${flagPath} DISABLED (flag=off)…\n`);
    const offReport = await runVitestWithConfig({
      configPath: offConfigPath,
      target,
      outputFile: offOutput,
      env: process.env,
    });

    const onResults = flattenResults(onReport);
    const offResults = flattenResults(offReport);
    assertComparableRuns(onResults, offResults, { target, flagPath });
    const diff = classifyDiff(onResults, offResults);

    const totalOn = onReport.numTotalTests ?? 0;
    const totalOff = offReport.numTotalTests ?? 0;
    console.log("━".repeat(60));
    console.log(`Tests run: ${totalOn} (on) / ${totalOff} (off)`);
    console.log(`Stable: ${diff.stablePassed} pass, ${diff.stableFailed} same-status-non-pass`);
    console.log(
      `Feature-only (pass-on / fail-off): ${diff.featureOnly.length}  ← expected for flag-dependent suites`,
    );
    console.log(`Skipped on both sides: ${diff.skippedBoth}`);
    console.log(`Always-broken (fail both): ${diff.alwaysBroken.length}`);
    console.log(`🔴 REGRESSIONS (pass-off / fail-on): ${diff.regression.length}`);

    if (diff.regression.length > 0) {
      console.log("\n## REGRESSIONS — tests the feature broke:");
      for (const r of diff.regression) {
        console.log(`  • ${r.key}  [${r.off} → ${r.on}]`);
      }
    }
    if (diff.featureOnly.length > 0 && process.env.FLAGDIFF_VERBOSE === "1") {
      console.log("\n## Feature-only (verbose):");
      for (const f of diff.featureOnly) {
        console.log(`  • ${f.key}  [${f.off} → ${f.on}]`);
      }
    }
    console.log("━".repeat(60));
    console.log(
      diff.regression.length === 0
        ? `✅ No regressions introduced by ${flagPath}=on.`
        : `❌ ${diff.regression.length} regression(s) — see above.`,
    );
    exitCode = diff.regression.length === 0 ? 0 : 1;
  } catch (err) {
    if (err instanceof FlagDiffError) {
      console.error(`Flag-regression diff could not be completed: ${err.message}`);
    } else {
      console.error("Flag-regression diff failed:", err);
    }
    exitCode = 2;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
  process.exit(exitCode);
}

main();
