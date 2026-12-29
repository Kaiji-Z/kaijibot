/**
 * Pure logic of scripts/check-ci.mjs, kept separate so it can be unit-tested
 * without spawning pnpm.
 */

/**
 * The Check job of .github/workflows/ci.yml, step for step, after dependency
 * install — one list feeds the local release gate. A guard test in
 * src/scripts/check-ci.test.ts asserts that the workflow still says the same,
 * so the two cannot drift apart unnoticed: edit one, edit the other.
 */
export const CI_CHECK_STEPS = Object.freeze([
  "pnpm check",
  "pnpm format:check",
  "pnpm plugin-sdk:check-exports",
  "NODE_OPTIONS=--max-old-space-size=8192 pnpm plugin-sdk:api:check",
  "node scripts/check-doc-paths.mjs",
  "pnpm config:docs:check",
  "pnpm config:schema:check",
  "pnpm check:import-cycles",
  "pnpm docs:check-links",
]);

/**
 * The `run` commands of the workflow's Check job, in order, without the
 * dependency install that only means something on a runner.
 */
export function extractCiCheckRunSteps(workflow) {
  const steps = workflow?.jobs?.check?.steps;
  if (!Array.isArray(steps)) {
    throw new Error("the workflow has no `check` job with a `steps` list");
  }
  return steps
    .filter((step) => typeof step?.run === "string")
    .map((step) => step.run.trim())
    .filter((run) => !/^pnpm install\b/.test(run));
}

/**
 * Run the steps in order and stop at the first one that fails, the way the job
 * does (a failed step means the later ones never run). `spawn(command)` returns
 * the child's result; a status other than 0 — including a child that never
 * started — fails that step.
 */
export function runCiChecks(steps, { spawn, log = () => {} }) {
  const ran = [];
  for (const command of steps) {
    log(`\n▶ ${command}`);
    ran.push(command);
    if (spawn(command).status !== 0) {
      return { ok: false, ran, failed: command };
    }
  }
  return { ok: true, ran, failed: null };
}
