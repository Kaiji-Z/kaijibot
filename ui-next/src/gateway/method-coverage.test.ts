import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CONSOLE_ONLY, METHOD_NOTES } from "./method-notes.ts";

// §9.13 mechanical check 1: every BASE_METHODS name has a note, and is EITHER referenced as a
// method name somewhere in ui-next/src (a dedicated screen) OR listed in CONSOLE_ONLY with a
// binding reason. BASE_METHODS lives in the root gateway source; the ui-next package has no
// cross-package import, so the test reads that one file's text (the spec's sanctioned fallback
// for exactly this situation).

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

function baseMethods(): string[] {
  const source = readFileSync(path.join(REPO_ROOT, "src/gateway/server-methods-list.ts"), "utf8");
  const block = source.match(/const BASE_METHODS = \[([\s\S]*?)\];/);
  if (!block) {
    throw new Error("BASE_METHODS not found in server-methods-list.ts");
  }
  const names = [...block[1].matchAll(/"([a-z][a-zA-Z0-9.:-]+)"/g)].map((m) => m[1]);
  return [...new Set(names)];
}

function uiNextSources(dir: string, skip: RegExp): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...uiNextSources(full, skip));
    } else if (/\.tsx?$/.test(entry) && !skip.test(full)) {
      out.push(full);
    }
  }
  return out;
}

describe("method-coverage (§9.13)", () => {
  const methods = baseMethods();

  it("the parsed method list is not vacuously small", () => {
    // A refactor of server-methods-list.ts that defeated the regex would otherwise make every
    // check below pass against an empty list (review finding). 148 at the time of writing.
    expect(methods.length).toBeGreaterThanOrEqual(120);
  });

  it("every BASE_METHODS name has a note entry", () => {
    const missing = methods.filter((name) => !(name in METHOD_NOTES));
    expect(missing).toEqual([]);
    expect(Object.keys(METHOD_NOTES).length).toBeGreaterThanOrEqual(methods.length);
  });

  it("every name is referenced by a dedicated screen or in CONSOLE_ONLY with a reason", () => {
    // The notes table itself must not count as a reference.
    const skip = /(method-notes\.ts|method-coverage\.test\.ts)$/;
    const sources = uiNextSources(path.join(REPO_ROOT, "ui-next/src"), skip);
    const haystacks = sources.map((file) => {
      const text = readFileSync(file, "utf8");
      return { file, text };
    });
    const referenced = new Set<string>();
    for (const name of methods) {
      const quoted = [`"${name}"`, `'${name}'`, "`" + name + "`"];
      if (haystacks.some(({ text }) => quoted.some((q) => text.includes(q)))) {
        referenced.add(name);
      }
    }
    const uncovered = methods.filter((name) => !referenced.has(name) && !(name in CONSOLE_ONLY));
    if (uncovered.length > 0) {
      throw new Error(
        `methods with neither a screen nor a CONSOLE_ONLY reason: ${uncovered.join(", ")}`,
      );
    }
    // Every CONSOLE_ONLY entry must carry a real reason (not just whitespace).
    for (const [name, reason] of Object.entries(CONSOLE_ONLY)) {
      expect(reason.zh.trim().length, `CONSOLE_ONLY[${name}].zh`).toBeGreaterThan(8);
      expect(reason.en.trim().length, `CONSOLE_ONLY[${name}].en`).toBeGreaterThan(8);
    }
  });

  it("CONSOLE_ONLY has no ghost entries (every name is a real method)", () => {
    const known = new Set(methods);
    const ghosts = Object.keys(CONSOLE_ONLY).filter((name) => !known.has(name));
    expect(ghosts).toEqual([]);
  });
});
