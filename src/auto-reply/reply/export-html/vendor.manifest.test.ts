import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The session HTML export (/export) inlines these two libraries when the command runs, so they
// must live in the source tree and be carried into dist/ by scripts/copy-export-html-templates.ts.
// The blanket `vendor/` ignore rule once kept them out of the repository and /export failed with
// ENOENT in every build. The digests are of the files as published on npm: marked@15.0.4
// (marked.min.js) and @highlightjs/cdn-assets@11.9.0 (highlight.min.js). An upgrade changes both
// the version mark and the digest on purpose.
const vendorDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "vendor");

describe("export-html vendor libraries", () => {
  it.each([
    {
      file: "marked.min.js",
      versionMark: "marked v15.0.4",
      licenseMark: "MIT",
      sha256: "74c9f2e02c180c3e6caa09881a0b24032c86473af90acb1c87b6dc7255d491dd",
    },
    {
      file: "highlight.min.js",
      versionMark: "Highlight.js v11.9.0",
      licenseMark: "BSD-3-Clause",
      sha256: "837a6fa5b0c736b52bbde2b2b6190f305da3fc9ed41681db5321507057b5c846",
    },
  ])("$file is tracked at its verified version", (expected) => {
    const bytes = fs.readFileSync(path.join(vendorDir, expected.file));
    const source = bytes.toString("utf8");

    expect(source).toContain(expected.versionMark);
    expect(source).toContain(expected.licenseMark);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(expected.sha256);
  });

  it("names every file the export embeds", () => {
    // commands-export-session.ts reads exactly these two names; anything else in the directory
    // would still be copied into dist/, so keep the directory to the pair.
    expect(fs.readdirSync(vendorDir).toSorted()).toEqual(["highlight.min.js", "marked.min.js"]);
  });
});
