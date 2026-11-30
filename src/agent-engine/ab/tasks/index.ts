/**
 * The A/B task set in run order: twelve single-file data tasks, seven
 * multi-file tasks and five code tasks. See `docs/agent-engine/README.md`.
 */

import { CODE_TASKS } from "./code.js";
import { DATA_TASKS_A } from "./data-a.js";
import { DATA_TASKS_B } from "./data-b.js";
import { MULTI_TASKS } from "./multi.js";
import { MIN_TOOL_CALLS, type AbTask, type CheckResult } from "./types.js";

export const AB_TASKS: readonly AbTask[] = [
  ...DATA_TASKS_A,
  ...DATA_TASKS_B,
  ...MULTI_TASKS,
  ...CODE_TASKS,
];

export function findTask(id: string): AbTask {
  const task = AB_TASKS.find((entry) => entry.id === id);
  if (task === undefined) {
    throw new Error(`unknown A/B task ${id}`);
  }
  return task;
}

/**
 * A round succeeds when its deliverables pass their check. The tasks are built
 * so that a round needs at least three tool calls when the files are read and
 * written one by one; a model may take a shortcut through the shell and need
 * fewer, and no deliverable exists unless a tool wrote it, so a passing round
 * always ran the loop. Rounds under three calls are counted and reported.
 */
export function isRoundSuccess(params: { checksOk: boolean }): boolean {
  return params.checksOk;
}

export { MIN_TOOL_CALLS };
export type { AbTask, CheckResult };
