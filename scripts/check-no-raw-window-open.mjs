#!/usr/bin/env node

import { promises as fs } from "node:fs";
import path from "node:path";
import ts from "typescript";
import {
  isTestLikeTypeScriptFile,
  resolveRepoRoot,
  runAsScript,
  toLine,
  unwrapExpression,
} from "./lib/ts-guard-utils.mjs";

// The Control UI is a React app: sources are .ts and .tsx under ui/src.
const SCAN_ROOTS = [{ dirParts: ["ui", "src"], helper: "ui/src/open-external-url.ts" }];
const SKIPPED_TEST_SUFFIXES = [".browser.test.ts", ".node.test.ts", ".test.tsx"];
const REACT_SOURCE_SUFFIXES = [".ts", ".tsx", ".mts", ".cts"];

export function resolveScanDirs(repoRoot) {
  return SCAN_ROOTS.map((root) => path.join(repoRoot, ...root.dirParts));
}

function asPropertyAccess(expression) {
  if (ts.isPropertyAccessExpression(expression)) {
    return expression;
  }
  if (typeof ts.isPropertyAccessChain === "function" && ts.isPropertyAccessChain(expression)) {
    return expression;
  }
  return null;
}

function isRawWindowOpenCall(expression) {
  const propertyAccess = asPropertyAccess(unwrapExpression(expression));
  if (!propertyAccess || propertyAccess.name.text !== "open") {
    return false;
  }

  const receiver = unwrapExpression(propertyAccess.expression);
  return (
    ts.isIdentifier(receiver) && (receiver.text === "window" || receiver.text === "globalThis")
  );
}

export function findRawWindowOpenLines(content, fileName = "source.ts") {
  const sourceFile = ts.createSourceFile(fileName, content, ts.ScriptTarget.Latest, true);
  const lines = [];

  const visit = (node) => {
    if (ts.isCallExpression(node) && isRawWindowOpenCall(node.expression)) {
      lines.push(toLine(sourceFile, node.expression));
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return lines;
}

// collectTypeScriptFiles only collects .ts; the React app's sources are .ts and .tsx.
async function collectReactSourceFiles(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") {
        out.push(...(await collectReactSourceFiles(entryPath)));
      }
      continue;
    }
    if (
      !entry.isFile() ||
      !REACT_SOURCE_SUFFIXES.some((suffix) => entry.name.endsWith(suffix)) ||
      isTestLikeTypeScriptFile(entryPath, { extraTestSuffixes: SKIPPED_TEST_SUFFIXES })
    ) {
      continue;
    }
    out.push(entryPath);
  }
  return out;
}

/** Every `file:line` that calls window.open / globalThis.open outside the safe helpers. */
export async function collectViolations(repoRoot = resolveRepoRoot(import.meta.url)) {
  const [sourceDir] = resolveScanDirs(repoRoot);
  const allowedCallsites = new Set(
    SCAN_ROOTS.map((root) => path.join(repoRoot, ...root.helper.split("/"))),
  );
  const files = await collectReactSourceFiles(sourceDir);
  const violations = [];

  for (const filePath of files) {
    if (allowedCallsites.has(filePath)) {
      continue;
    }

    const content = await fs.readFile(filePath, "utf8");
    for (const line of findRawWindowOpenLines(content, filePath)) {
      violations.push(`${path.relative(repoRoot, filePath)}:${line}`);
    }
  }
  return violations;
}

export async function main() {
  const violations = await collectViolations();

  if (violations.length === 0) {
    return;
  }

  console.error("Found raw window.open usage outside safe helper:");
  for (const violation of violations) {
    console.error(`- ${violation}`);
  }
  console.error("Use openExternalUrlSafe(...) from ui/src/open-external-url.ts instead.");
  process.exit(1);
}

runAsScript(import.meta.url, main);
