#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CI_CHECK_STEPS, runCiChecks } from "./check-ci.support.mjs";
import { runAsScript } from "./lib/ts-guard-utils.mjs";

/**
 * Runs the CI Check job's steps on this machine, in CI's order, and stops at
 * the first failure the way the job does. `release.sh` runs it before it bumps
 * the version, so a commit CI would reject never gets a tag: the v2026.12.28
 * tag went out with the Check job red on a step `pnpm check` does not include.
 *
 * `pnpm check` alone is not enough — it is only the first step of the job.
 *
 * Usage:
 *   node scripts/check-ci.mjs          run every step (also: pnpm check:ci)
 *   node scripts/check-ci.mjs --list   print the steps and exit
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function main() {
  if (process.argv.includes("--list")) {
    for (const step of CI_CHECK_STEPS) {
      console.log(step);
    }
    return Promise.resolve();
  }

  console.log(`CI Check job, ${CI_CHECK_STEPS.length} steps:`);
  const result = runCiChecks(CI_CHECK_STEPS, {
    log: console.log,
    spawn: (command) =>
      spawnSync(command, {
        cwd: repoRoot,
        env: process.env,
        shell: true,
        stdio: "inherit",
      }),
  });
  if (result.ok) {
    console.log(`\n✅ every step passed (${result.ran.length}/${CI_CHECK_STEPS.length}).`);
    return Promise.resolve();
  }
  const index = result.ran.indexOf(result.failed);
  const notRun = CI_CHECK_STEPS.length - result.ran.length;
  console.error(`\n❌ step ${index + 1}/${CI_CHECK_STEPS.length} failed: ${result.failed}`);
  if (notRun > 0) {
    console.error(`   the ${notRun} step(s) after it were not run, as in the job.`);
  }
  console.error("   fix that step before releasing; CI runs the same ones after the tag.");
  process.exitCode = 1;
  return Promise.resolve();
}

runAsScript(import.meta.url, main);
