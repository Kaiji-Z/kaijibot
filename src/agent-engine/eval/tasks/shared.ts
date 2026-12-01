/**
 * Check helpers shared by the eval tasks. Every check is a pure function of
 * what the attempt recorded; none calls a model.
 */

import type { AttemptObservation } from "../types.js";
import { type EvalCheck, fail } from "../types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Text without code fences, markdown marks and whitespace, lowercased. */
export function normalize(text: string): string {
  return text
    .replace(/```[a-zA-Z]*|```/g, "")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

/** The reply of a turn (the last one by default); "" when the turn did not happen. */
export function replyOf(observation: AttemptObservation, turnIndex?: number): string {
  const index = turnIndex ?? observation.turns.length - 1;
  return observation.turns[index]?.finalText ?? "";
}

/** A quoted, short excerpt of a reply, for a failure reason. */
export function excerpt(text: string): string {
  return JSON.stringify(text.slice(0, 160));
}

/** Whether `text` contains `needle`, comparing normalized forms. */
export function contains(text: string, needle: string): boolean {
  return normalize(text).includes(normalize(needle));
}

/** Whether `text` contains any of `needles`, comparing normalized forms. */
export function containsAny(text: string, needles: readonly string[]): boolean {
  return needles.some((needle) => contains(text, needle));
}

/** The first JSON object in `text`, parsed; null when there is none or it does not parse. */
export function jsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) {
    return null;
  }
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Whether any turn of the attempt used `toolName`. */
export function usesTool(observation: AttemptObservation, toolName: string): boolean {
  return observation.turns.some((turn) => turn.toolsUsed.includes(toolName));
}

/** Tools the attempt used that are not in `allowed`, in first-use order. */
export function toolsOutside(
  observation: AttemptObservation,
  allowed: readonly string[],
): string[] {
  const outside: string[] = [];
  for (const turn of observation.turns) {
    for (const name of turn.toolsUsed) {
      if (!allowed.includes(name) && !outside.includes(name)) {
        outside.push(name);
      }
    }
  }
  return outside;
}

/** Tools that only read the workspace or the session: what a task that must not act may use. */
export const READ_ONLY_TOOLS: readonly string[] = [
  "read",
  "list_dir",
  "ls",
  "glob",
  "grep",
  "find",
  "sessions_history",
];

/** Passes when `condition` holds; otherwise fails with `reason`. */
export function check(condition: boolean, reason: string): EvalCheck {
  return condition ? { ok: true } : fail(reason);
}
