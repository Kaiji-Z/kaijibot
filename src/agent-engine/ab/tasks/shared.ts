/**
 * Helpers and data shared by the file-task groups in this directory.
 */

import { fileExists, normalizeText, readText } from "../task-fs.js";
import { type CheckResult, fail } from "./types.js";

const T04_NAMES = [
  "Alice",
  "Benjamin",
  "Carla",
  "Dmitri",
  "Elena",
  "Farid",
  "Grace",
  "Hiro",
  "Ingrid",
  "Jamal",
  "Kira",
  "Liam",
  "Mei",
  "Noah",
  "Olga",
  "Pedro",
  "Quinn",
  "Rosa",
];

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function bump(counts: Map<string, number>, key: string): void {
  const previous = counts.get(key);
  counts.set(key, previous === undefined ? 1 : previous + 1);
}

function checkTextEquals(dir: string, rel: string, expected: string): CheckResult {
  if (!fileExists(dir, rel)) {
    return fail(`${rel} is missing`);
  }
  const actual = normalizeText(readText(dir, rel));
  if (actual !== expected) {
    return fail(`${rel}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
  return { ok: true };
}

export { T04_NAMES, sum, pad, bump, checkTextEquals };
