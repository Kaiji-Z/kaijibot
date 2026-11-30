/**
 * Readers and comparisons shared by the task checks. A missing or malformed
 * deliverable is a reason, never a throw: a failed task must produce a row.
 */

import { readJsonValue, readLines } from "../task-fs.js";
import { fail, type CheckResult } from "./types.js";

export type Loaded<T> = { ok: true; value: T } | { ok: false; reason: string };

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Two-space-indented JSON with a trailing newline: the fixture and reference-solution format. */
export function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Reads a fixture that must hold a JSON object; fixtures are ours, so a wrong shape may throw. */
export function loadRecord(dir: string, rel: string): Record<string, unknown> {
  const json = readJsonValue(dir, rel);
  if (!json.ok) {
    throw new Error(json.reason);
  }
  if (!isPlainObject(json.value)) {
    throw new Error(`${rel} must hold a JSON object`);
  }
  return json.value;
}

/** Reads a fixture that must hold a JSON array. */
export function loadArray(dir: string, rel: string): unknown[] {
  const json = readJsonValue(dir, rel);
  if (!json.ok) {
    throw new Error(json.reason);
  }
  if (!Array.isArray(json.value)) {
    throw new Error(`${rel} must hold a JSON array`);
  }
  return json.value;
}

/** Recursively sorts object keys so JSON equality is structural. */
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .toSorted()
        .map((key) => [key, canonical(record[key])]),
    );
  }
  return value;
}

export function readNumber(dir: string, rel: string): Loaded<number> {
  const lines = readLines(dir, rel);
  if (!lines.ok) {
    return lines;
  }
  const text = lines.lines.join("").trim();
  const value = Number(text);
  if (text === "" || !Number.isFinite(value)) {
    return { ok: false, reason: `${rel} is not a number: "${text}"` };
  }
  return { ok: true, value };
}

export function readSingleLine(dir: string, rel: string): Loaded<string> {
  const lines = readLines(dir, rel);
  if (!lines.ok) {
    return lines;
  }
  const nonEmpty = lines.lines.map((line) => line.trim()).filter((line) => line !== "");
  if (nonEmpty.length !== 1) {
    return {
      ok: false,
      reason: `${rel} must hold exactly one non-empty line, got ${nonEmpty.length}`,
    };
  }
  const [only] = nonEmpty;
  return { ok: true, value: only };
}

export function readRecord(dir: string, rel: string): Loaded<Record<string, unknown>> {
  const json = readJsonValue(dir, rel);
  if (!json.ok) {
    return json;
  }
  if (json.value === null || typeof json.value !== "object" || Array.isArray(json.value)) {
    return { ok: false, reason: `${rel} must hold a JSON object` };
  }
  return { ok: true, value: json.value as Record<string, unknown> };
}

export function readStringArray(dir: string, rel: string): Loaded<string[]> {
  const json = readJsonValue(dir, rel);
  if (!json.ok) {
    return json;
  }
  if (!Array.isArray(json.value) || json.value.some((entry) => typeof entry !== "string")) {
    return { ok: false, reason: `${rel} must hold a JSON array of strings` };
  }
  return { ok: true, value: json.value as string[] };
}

export function closeTo(actual: number, expected: number, tolerance: number): boolean {
  return Math.abs(actual - expected) <= tolerance + 1e-9;
}

export function checkNumber(
  dir: string,
  rel: string,
  expected: number,
  tolerance: number,
): CheckResult {
  const actual = readNumber(dir, rel);
  if (!actual.ok) {
    return fail(actual.reason);
  }
  if (!closeTo(actual.value, expected, tolerance)) {
    return fail(`${rel}: expected ${expected}, got ${actual.value}`);
  }
  return { ok: true };
}

export function checkSingleLine(dir: string, rel: string, expected: string): CheckResult {
  const actual = readSingleLine(dir, rel);
  if (!actual.ok) {
    return fail(actual.reason);
  }
  if (actual.value !== expected) {
    return fail(`${rel}: expected "${expected}", got "${actual.value}"`);
  }
  return { ok: true };
}

export function checkLines(dir: string, rel: string, expected: readonly string[]): CheckResult {
  const actual = readLines(dir, rel);
  if (!actual.ok) {
    return fail(actual.reason);
  }
  if (actual.lines.length !== expected.length) {
    return fail(`${rel}: expected ${expected.length} line(s), got ${actual.lines.length}`);
  }
  for (let index = 0; index < expected.length; index += 1) {
    const want = expected[index];
    const got = actual.lines[index];
    if (want !== got) {
      return fail(`${rel} line ${index + 1}: expected "${want}", got "${got}"`);
    }
  }
  return { ok: true };
}

export function checkJsonEquals(dir: string, rel: string, expected: unknown): CheckResult {
  const actual = readJsonValue(dir, rel);
  if (!actual.ok) {
    return fail(actual.reason);
  }
  if (JSON.stringify(canonical(actual.value)) !== JSON.stringify(canonical(expected))) {
    return fail(
      `${rel}: expected ${JSON.stringify(canonical(expected))}, got ${JSON.stringify(canonical(actual.value))}`,
    );
  }
  return { ok: true };
}

/** Compares an array field inside a parsed record against expected numbers. */
export function numberArrayField(
  record: Record<string, unknown>,
  field: string,
  expected: readonly number[],
  tolerance: number,
): string | null {
  const actual = record[field];
  if (!Array.isArray(actual) || actual.length !== expected.length) {
    return `${field}: expected an array of ${expected.length} numbers`;
  }
  for (let index = 0; index < expected.length; index += 1) {
    const want = expected[index];
    const got = actual[index];
    if (typeof want !== "number" || typeof got !== "number" || !closeTo(got, want, tolerance)) {
      return `${field}[${index}]: expected ${String(want)}, got ${String(got)}`;
    }
  }
  return null;
}
