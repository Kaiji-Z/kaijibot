#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { runAsScript } from "./lib/ts-guard-utils.mjs";

/**
 * A release-notes file without its YAML frontmatter — the part GitHub shows
 * as the Release body. The files under docs/release-notes/ open with a
 * frontmatter block for the docs site (summary, read_when, title); published
 * as-is, those keys showed up as the first lines of every Release.
 *
 * Only a block that OPENS the file and closes counts. Notes with no frontmatter
 * go through untouched, and so do notes whose fence is left open — a broken
 * header must never cost the notes themselves.
 *
 * Usage:
 *   node scripts/release-notes-body.mjs docs/release-notes/v2026.12.28.md [body.md]
 * (writes to the second path, or to stdout without one)
 */

const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

export function releaseNotesBody(markdown) {
  const text = String(markdown);
  const block = FRONTMATTER.exec(text);
  if (!block) {
    return text;
  }
  return text.slice(block[0].length).replace(/^(?:[ \t]*\r?\n)+/, "");
}

function main() {
  const [notesPath, outPath] = process.argv.slice(2);
  if (!notesPath || notesPath.startsWith("-")) {
    console.error("usage: node scripts/release-notes-body.mjs <notes.md> [body.md]");
    process.exitCode = 2;
    return Promise.resolve();
  }
  const body = releaseNotesBody(readFileSync(notesPath, "utf8"));
  if (outPath) {
    writeFileSync(outPath, body);
  } else {
    process.stdout.write(body);
  }
  return Promise.resolve();
}

runAsScript(import.meta.url, main);
