/**
 * File and process helpers for A/B fixtures and checks. Fixtures are throwaway
 * test data, so plain synchronous writes are fine here (the product's atomic
 * write helpers are for persistent state).
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { nodeBinary } from "./node-bin.js";

export function readText(dir: string, rel: string): string {
  return fs.readFileSync(path.join(dir, rel), "utf8");
}

export function readJson(dir: string, rel: string): unknown {
  return JSON.parse(readText(dir, rel)) as unknown;
}

export function writeText(dir: string, rel: string, content: string): void {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

export function fileExists(dir: string, rel: string): boolean {
  return fs.existsSync(path.join(dir, rel));
}

export function sha256Text(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function sha256File(dir: string, rel: string): string {
  return sha256Text(readText(dir, rel));
}

export type CommandResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

/** Runs `node <script>` inside `dir` with the Node binary, also when the driver itself runs under bun. */
export function runNode(
  dir: string,
  script: string,
  timeoutMs = 30_000,
  args: readonly string[] = [],
): CommandResult {
  const result = spawnSync(nodeBinary(), [script, ...args], {
    cwd: dir,
    encoding: "utf8",
    timeout: timeoutMs,
    env: { ...process.env, NO_COLOR: "1" },
  });
  return {
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    timedOut: result.error?.name === "TimeoutError",
  };
}

/** CRLF → LF, trailing blanks on each line and trailing blank lines removed. */
export function normalizeLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  for (;;) {
    const last = lines[lines.length - 1];
    if (typeof last !== "string" || last.trim() !== "") {
      break;
    }
    lines.pop();
  }
  return lines.map((line) => line.replace(/\s+$/, ""));
}

/** CRLF → LF, trailing whitespace removed. */
export function normalizeText(text: string): string {
  return text.replace(/\r\n/g, "\n").trimEnd();
}

/** Reads a deliverable as normalized lines; a missing file is a reason, not a throw. */
export function readLines(
  dir: string,
  rel: string,
): { ok: true; lines: string[] } | { ok: false; reason: string } {
  if (!fileExists(dir, rel)) {
    return { ok: false, reason: `${rel} is missing` };
  }
  return { ok: true, lines: normalizeLines(readText(dir, rel)) };
}

/** Reads a deliverable as a JSON value; missing or malformed files are reasons. */
export function readJsonValue(
  dir: string,
  rel: string,
): { ok: true; value: unknown } | { ok: false; reason: string } {
  if (!fileExists(dir, rel)) {
    return { ok: false, reason: `${rel} is missing` };
  }
  try {
    return { ok: true, value: JSON.parse(readText(dir, rel)) as unknown };
  } catch (error) {
    return { ok: false, reason: `${rel} is not valid JSON: ${String(error)}` };
  }
}

export function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}

export function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Parses a simple CSV with no quoting. */
export function parseCsv(text: string): { header: string[]; rows: string[][] } {
  const [headerLine = "", ...rest] = normalizeLines(text);
  return { header: headerLine.split(","), rows: rest.map((line) => line.split(",")) };
}

export function formatDecimals(value: number, decimals: number): string {
  return value.toFixed(decimals);
}
