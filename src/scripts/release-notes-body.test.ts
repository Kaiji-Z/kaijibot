import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

const { releaseNotesBody } = await import("../../scripts/release-notes-body.mjs");

describe("release-notes-body: the GitHub Release body", () => {
  it("drops the frontmatter of a real notes file and keeps everything after it", () => {
    const body = releaseNotesBody(read("docs/release-notes/v2026.12.28.md"));
    expect(body.startsWith("# v2026.12.28\n")).toBe(true);
    expect(body).not.toContain("read_when");
    expect(body).not.toContain('summary: "Release notes');
    expect(body.endsWith("\n")).toBe(true);
    // Everything after the closing fence survives untouched.
    const notes = read("docs/release-notes/v2026.12.28.md");
    const fenceEnd = notes.indexOf("\n---\n", 4) + "\n---\n".length;
    expect(releaseNotesBody(notes)).toBe(notes.slice(fenceEnd).replace(/^\n+/, ""));
  });

  it("leaves notes without frontmatter as they are", () => {
    const notes = "# v1\n\n- one\n";
    expect(releaseNotesBody(notes)).toBe(notes);
  });

  it("never eats notes whose frontmatter fence is left open", () => {
    const notes = "---\nsummary: broken\n\n# v1\n\n- one\n";
    expect(releaseNotesBody(notes)).toBe(notes);
  });

  it("does not mistake a later horizontal rule for the closing fence", () => {
    const body = releaseNotesBody("---\ntitle: t\n---\n\n# v1\n\nintro\n\n---\n\nmore\n");
    expect(body).toBe("# v1\n\nintro\n\n---\n\nmore\n");
  });

  it("publish-tarball.yml builds the Release body through the script", () => {
    const workflow = YAML.parse(read(".github/workflows/publish-tarball.yml")) as {
      jobs: Record<string, { steps: Array<Record<string, unknown>> }>;
    };
    const stepLines = workflow.jobs["upload-tarball"].steps
      .map((step) => (typeof step.run === "string" ? step.run : ""))
      .join("\n");
    expect(stepLines).toMatch(
      /node scripts\/release-notes-body\.mjs "docs\/release-notes\/\$\{TAG\}\.md" > "\$NOTES_FILE"/,
    );
    expect(stepLines).toContain(
      'gh release create "$TAG" "$TARBALL" --title "$TAG" --notes-file "$NOTES_FILE"',
    );
  });
});
