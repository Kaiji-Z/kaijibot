/**
 * Tool-chain tasks taken from the A/B task set (`ab/tasks`): deterministic
 * fixtures, a prompt that names the inputs and the deliverables, and a check
 * that reads the files or runs the task's tests. The eval adds one condition:
 * at least one tool must have run, so a pass always went through the loop.
 */

import { createHash } from "node:crypto";
import { createRnd } from "../../ab/rnd.js";
import { findTask } from "../../ab/tasks/index.js";
import type { EvalTask } from "../types.js";
import { fail } from "../types.js";

/** `[eval id, A/B task id]`, light first. */
const DERIVED: ReadonlyArray<readonly [string, string]> = [
  ["tool-total", "t01"],
  ["tool-lowstock", "t13"],
  ["tool-mentions", "t15"],
  ["tool-dedup", "t18"],
  ["tool-fixstats", "t20"],
  ["tool-rename", "t24"],
];

/** The A/B task behind each eval id. */
export const DERIVED_SOURCES: ReadonlyMap<string, string> = new Map(DERIVED);

function seedFor(runId: string, taskId: string): number {
  return createHash("sha256").update(`${runId}:${taskId}`).digest().readUInt32BE(0);
}

export const DERIVED_TASKS: readonly EvalTask[] = DERIVED.map(([id, abId]) => {
  const source = findTask(abId);
  const task: EvalTask = {
    id,
    category: "tool",
    title: `A/B ${abId}: ${source.title}`,
    purpose: `File task with a deterministic check. ${source.calls}`,
    build: (ctx) => {
      source.build(ctx.fixtureDir, createRnd(seedFor(ctx.runId, id)));
    },
    turns: (ctx) => [{ prompt: source.prompt(ctx.fixtureDir) }],
    check: (observation, ctx) => {
      if (observation.turns.every((turn) => turn.toolsUsed.length === 0)) {
        return fail("no tool was used");
      }
      return source.check(ctx.fixtureDir);
    },
  };
  return task;
});
