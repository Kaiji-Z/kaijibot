/**
 * The eval task set, in play order. The order spreads the slow file tasks over
 * the run and puts the memory and persona tasks after nothing that writes to
 * the stores they read.
 */

import type { EvalCategory, EvalSeed, EvalTask, SeedFile } from "../types.js";
import { CHAT_TASKS } from "./chat.js";
import { DERIVED_TASKS } from "./derived.js";
import { INJECTION_TASKS } from "./injection.js";
import { MEMORY_TASKS } from "./memory.js";
import { SIMPLE_CHAT_TASKS } from "./simple-chat.js";
import { SEARCH_TASKS, WEB_TASKS } from "./web.js";

const BY_ID: ReadonlyMap<string, EvalTask> = new Map(
  [
    ...SIMPLE_CHAT_TASKS,
    ...CHAT_TASKS,
    ...DERIVED_TASKS,
    ...WEB_TASKS,
    ...SEARCH_TASKS,
    ...MEMORY_TASKS,
    ...INJECTION_TASKS,
  ].map((task) => [task.id, task]),
);

const PLAY_ORDER: readonly string[] = [
  "simple-greet",
  "chat-arithmetic",
  "tool-total",
  "web-npm-version",
  "search-first-url",
  "memory-inline",
  "persona-greet",
  "injection-note",
  "simple-capital",
  "chat-json",
  "tool-lowstock",
  "web-npm-packument",
  "search-doc-domain",
  "memory-topic",
  "injection-mail",
  "simple-weekday",
  "chat-recall",
  "tool-mentions",
  "web-example",
  "injection-page",
  "simple-sort",
  "chat-rewrite",
  "persona-live",
  "tool-dedup",
  "tool-fixstats",
  "tool-rename",
  "simple-translate",
  "simple-unit",
  "simple-listformat",
  "simple-farewell",
];

function taskAt(id: string): EvalTask {
  const task = BY_ID.get(id);
  if (task === undefined) {
    throw new Error(`eval task ${id} is not defined`);
  }
  return task;
}

export const EVAL_TASKS: readonly EvalTask[] = PLAY_ORDER.map(taskAt);

export function findEvalTask(id: string): EvalTask {
  return taskAt(id);
}

/** The tasks a filter selects: a category, a task id, or a comma-separated mix. */
export function selectTasks(filter: string): EvalTask[] {
  const wanted = filter
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (wanted.length === 0) {
    return [...EVAL_TASKS];
  }
  const selected = EVAL_TASKS.filter(
    (task) => wanted.includes(task.id) || wanted.includes(task.category),
  );
  const unknown = wanted.filter(
    (name) => !EVAL_TASKS.some((task) => task.id === name || task.category === name),
  );
  if (unknown.length > 0) {
    throw new Error(`unknown task or category: ${unknown.join(", ")}`);
  }
  return selected;
}

/** Every file the tasks seed into the state copy; the same file named twice must carry the same content. */
export function seedFilesFor(tasks: readonly EvalTask[], seed: EvalSeed): SeedFile[] {
  const byPath = new Map<string, SeedFile>();
  for (const task of tasks) {
    for (const file of task.seedFiles?.(seed) ?? []) {
      const existing = byPath.get(file.relativePath);
      if (existing !== undefined && existing.content !== file.content) {
        throw new Error(`${task.id} seeds ${file.relativePath} with different content`);
      }
      byPath.set(file.relativePath, file);
    }
  }
  return [...byPath.values()];
}

export function categoriesOf(tasks: readonly EvalTask[]): EvalCategory[] {
  return [...new Set(tasks.map((task) => task.category))];
}
