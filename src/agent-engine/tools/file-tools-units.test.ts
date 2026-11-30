/**
 * The pieces the ported file tools are built from, pinned without pi:
 * truncation, the line diff and its unified patch, edit matching, image type
 * detection and image resizing. `pi-reference.test.ts`, which compared the
 * tools that use them with the real pi tools, retired with the loop-layer
 * packages.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyEditsToNormalizedContent,
  detectLineEnding,
  fuzzyFindText,
  generateDiffString,
  normalizeForFuzzyMatch,
  normalizeToLF,
  restoreLineEndings,
  stripBom,
} from "./edit-diff.js";
import {
  detectSupportedImageMimeType,
  detectSupportedImageMimeTypeFromFile,
} from "./image-mime.js";
import { formatDimensionNote, resizeImage } from "./image-resize.js";
import { createUnifiedPatch, diffLines, tokenizeLines } from "./line-diff.js";
import { formatSize, truncateHead, truncateLine, truncateTail } from "./truncate.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const GIF_1X1 = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const SOLID = { width: 8, height: 6, channels: 3, background: "#c0ffee" } as const;

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeRoot(files: Record<string, string | Buffer>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "kaijibot-file-tools-"));
  roots.push(root);
  for (const [relative, content] of Object.entries(files)) {
    await writeFile(path.join(root, relative), content);
  }
  return root;
}

function solidImage(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { ...SOLID, width, height } })
    .png()
    .toBuffer();
}

function numberedLines(from: number, to: number): string {
  return Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}\n`).join("");
}

describe("truncation", () => {
  it("returns content inside both limits untouched", () => {
    expect(truncateHead("a\nb\nc\n")).toEqual({
      content: "a\nb\nc\n",
      truncated: false,
      truncatedBy: null,
      totalLines: 3,
      totalBytes: 6,
      outputLines: 3,
      outputBytes: 6,
      lastLinePartial: false,
      firstLineExceedsLimit: false,
      maxLines: 2000,
      maxBytes: 51_200,
    });
  });

  it("cuts after complete lines at the line limit", () => {
    expect(truncateHead("a\nb\nc\nd\n", { maxLines: 2 })).toMatchObject({
      content: "a\nb",
      truncated: true,
      truncatedBy: "lines",
      totalLines: 4,
      totalBytes: 8,
      outputLines: 2,
      outputBytes: 3,
      lastLinePartial: false,
      firstLineExceedsLimit: false,
      maxLines: 2,
    });
  });

  it("cuts after the last complete line that fits the byte limit", () => {
    expect(truncateHead("aaaa\nbbbb\ncccc\n", { maxBytes: 9 })).toMatchObject({
      content: "aaaa\nbbbb",
      truncated: true,
      truncatedBy: "bytes",
      totalLines: 3,
      totalBytes: 15,
      outputLines: 2,
      outputBytes: 9,
    });
    // A line is never cut inside a multibyte character
    expect(truncateHead("ab你\nx\n", { maxBytes: 5 })).toMatchObject({
      content: "ab你",
      truncatedBy: "bytes",
    });
  });

  it("reports a first line that alone exceeds the byte limit", () => {
    expect(truncateHead(`${"x".repeat(51_201)}\ny\n`)).toMatchObject({
      content: "",
      truncated: true,
      truncatedBy: "bytes",
      totalLines: 2,
      totalBytes: 51_204,
      outputLines: 0,
      outputBytes: 0,
      firstLineExceedsLimit: true,
    });
  });

  it("keeps the tail and may cut its first line at a character boundary", () => {
    expect(truncateTail("a\nb\nc\nd\n", { maxLines: 2 })).toMatchObject({
      content: "c\nd",
      truncated: true,
      truncatedBy: "lines",
      totalLines: 4,
      totalBytes: 8,
      outputLines: 2,
      outputBytes: 3,
      lastLinePartial: false,
    });
    expect(truncateTail(`head\n${"z".repeat(20)}\n`, { maxBytes: 10 })).toMatchObject({
      content: "z".repeat(10),
      truncatedBy: "bytes",
      outputLines: 1,
      outputBytes: 10,
      lastLinePartial: true,
    });
    expect(truncateTail(`x\n${"你".repeat(5)}\n`, { maxBytes: 7 })).toMatchObject({
      content: "你你",
      truncatedBy: "bytes",
      outputBytes: 6,
      lastLinePartial: true,
    });
  });

  it("truncates one line to 500 characters and formats sizes", () => {
    expect(truncateLine("short")).toEqual({ text: "short", wasTruncated: false });
    expect(truncateLine("x".repeat(501))).toEqual({
      text: `${"x".repeat(500)}... [truncated]`,
      wasTruncated: true,
    });
    expect([0, 1023, 1024, 1536, 51_200, 1_048_576, 4_718_592].map(formatSize)).toEqual([
      "0B",
      "1023B",
      "1.0KB",
      "1.5KB",
      "50.0KB",
      "1.0MB",
      "4.5MB",
    ]);
  });
});

describe("line diff", () => {
  it("splits text into line tokens", () => {
    expect(tokenizeLines("a\nb\r\nc\n")).toEqual(["a\n", "b\r\n", "c\n"]);
    expect(tokenizeLines("a")).toEqual(["a"]);
    expect(tokenizeLines("a\n")).toEqual(["a\n"]);
    expect(tokenizeLines("")).toEqual([]);
  });

  it("reports unchanged, added and removed runs in document order", () => {
    expect(diffLines("", "")).toEqual([]);
    // Equal texts are one unchanged run; only empty texts give no change at all
    expect(diffLines("a\nb\n", "a\nb\n")).toEqual([{ type: "unchanged", value: "a\nb\n" }]);
    expect(diffLines("a\n", "a\nb\n")).toEqual([
      { type: "unchanged", value: "a\n" },
      { type: "added", value: "b\n" },
    ]);
    expect(diffLines("a\nb\n", "a\n")).toEqual([
      { type: "unchanged", value: "a\n" },
      { type: "removed", value: "b\n" },
    ]);
    expect(diffLines("a\nb\nc\n", "a\nB\nc\n")).toEqual([
      { type: "unchanged", value: "a\n" },
      { type: "removed", value: "b\n" },
      { type: "added", value: "B\n" },
      { type: "unchanged", value: "c\n" },
    ]);
  });

  it("renders a unified patch with four lines of context", () => {
    expect(createUnifiedPatch("f.txt", "one\ntwo\nthree\n", "one\nTWO\nthree\n")).toBe(
      "--- f.txt\n+++ f.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n",
    );
    expect(createUnifiedPatch("f.txt", "a\n", "")).toBe(
      "--- f.txt\n+++ f.txt\n@@ -1,1 +0,0 @@\n-a\n",
    );
    // A last line without a newline is marked the way patch tools expect
    expect(createUnifiedPatch("f.txt", "a\nb", "a\nB")).toBe(
      "--- f.txt\n+++ f.txt\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+B\n\\ No newline at end of file\n",
    );
    // Changes less than eight lines apart share one hunk
    const near = createUnifiedPatch(
      "f.txt",
      "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n",
      "1\nTWO\n3\nFOUR\n5\n6\n7\n8\n9\n10\n",
    );
    expect(near).toBe(
      "--- f.txt\n+++ f.txt\n@@ -1,8 +1,8 @@\n 1\n-2\n+TWO\n 3\n-4\n+FOUR\n 5\n 6\n 7\n 8\n",
    );
    // Changes further apart get a hunk each
    const far = createUnifiedPatch(
      "f.txt",
      numberedLines(1, 20),
      `${numberedLines(1, 1)}TWO\n${numberedLines(3, 18)}NINETEEN\nline 20\n`,
    );
    expect(far).toBe(
      "--- f.txt\n+++ f.txt\n@@ -1,6 +1,6 @@\n line 1\n-line 2\n+TWO\n line 3\n line 4\n line 5\n line 6\n@@ -15,6 +15,6 @@\n line 15\n line 16\n line 17\n line 18\n-line 19\n+NINETEEN\n line 20\n",
    );
  });

  it("keeps a replaced block of 1000 lines exact", () => {
    const oldText = numberedLines(1, 3000);
    const newText = `${numberedLines(1, 1000)}replaced\n${numberedLines(2001, 3000)}`;
    const lines = createUnifiedPatch("f.txt", oldText, newText).split("\n");
    // The file headers start with the change markers too
    expect(lines.filter((line) => line.startsWith("-") && !line.startsWith("---"))).toHaveLength(
      1000,
    );
    expect(lines.filter((line) => line.startsWith("+") && !line.startsWith("+++"))).toEqual([
      "+replaced",
    ]);
    // Four lines of context on each side and one hunk header
    expect(lines.filter((line) => line.startsWith(" ") || line.startsWith("@@"))).toHaveLength(9);
  });

  it("falls back to one replacement when the search would run too long", () => {
    const oldText = Array.from({ length: 2000 }, (_, index) => `old ${index}\n`).join("");
    const newText = Array.from({ length: 2000 }, (_, index) => `new ${index}\n`).join("");
    expect(diffLines(oldText, newText)).toEqual([
      { type: "removed", value: oldText },
      { type: "added", value: newText },
    ]);
    const patch = createUnifiedPatch("f.txt", oldText, newText).split("\n");
    expect(patch.filter((line) => line.startsWith("-old "))).toHaveLength(2000);
    expect(patch.filter((line) => line.startsWith("+new "))).toHaveLength(2000);
    expect(patch.filter((line) => line.startsWith("@@"))).toEqual(["@@ -1,2000 +1,2000 @@"]);
  });
});

describe("edit matching", () => {
  it("detects, normalizes and restores line endings", () => {
    expect(detectLineEnding("a\r\nb\n")).toBe("\r\n");
    expect(detectLineEnding("a\nb\r\n")).toBe("\n");
    expect(detectLineEnding("abc")).toBe("\n");
    expect(normalizeToLF("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
    expect(restoreLineEndings("a\nb\n", "\r\n")).toBe("a\r\nb\r\n");
    expect(stripBom("\uFEFFa\n")).toEqual({ bom: "\uFEFF", text: "a\n" });
    expect(stripBom("a\n")).toEqual({ bom: "", text: "a\n" });
  });

  it("normalizes text for fuzzy matching", () => {
    expect(normalizeForFuzzyMatch("a \u201Cb\u201D  \n\tc\u2013d\u00A0e\n")).toBe(
      'a "b"\n\tc-d e\n',
    );
  });

  it("finds text exactly, fuzzily or not at all", () => {
    const content = "he said \u201Chello\u201D\n";
    const quoted = 'he said "hello"';
    expect(fuzzyFindText("abc", "b")).toEqual({
      found: true,
      index: 1,
      matchLength: 1,
      usedFuzzyMatch: false,
      contentForReplacement: "abc",
    });
    expect(fuzzyFindText(content, quoted)).toEqual({
      found: true,
      index: 0,
      matchLength: quoted.length,
      usedFuzzyMatch: true,
      contentForReplacement: 'he said "hello"\n',
    });
    expect(fuzzyFindText(content, "missing")).toEqual({
      found: false,
      index: -1,
      matchLength: 0,
      usedFuzzyMatch: false,
      contentForReplacement: content,
    });
  });

  it("applies every edit against the original content, whatever their order", () => {
    const content = "a\nb\nc\nd\n";
    expect(applyEditsToNormalizedContent(content, [{ oldText: "a", newText: "A" }], "f")).toEqual({
      baseContent: content,
      newContent: "A\nb\nc\nd\n",
    });
    expect(
      applyEditsToNormalizedContent(
        content,
        [
          { oldText: "c", newText: "C" },
          { oldText: "a", newText: "A" },
        ],
        "f",
      ).newContent,
    ).toBe("A\nb\nC\nd\n");
  });

  it("names the edit that failed", () => {
    const apply = (content: string, edits: Array<{ oldText: string; newText: string }>) =>
      applyEditsToNormalizedContent(content, edits, "f");
    const one = [{ oldText: "x", newText: "y" }];
    const two = [
      { oldText: "a", newText: "b" },
      { oldText: "x", newText: "y" },
    ];
    expect(() => apply("a\n", [{ oldText: "", newText: "y" }])).toThrow(
      "oldText must not be empty in f.",
    );
    expect(() =>
      apply("a\n", [
        { oldText: "a", newText: "b" },
        { oldText: "", newText: "y" },
      ]),
    ).toThrow("edits[1].oldText must not be empty in f.");
    expect(() => apply("a\n", one)).toThrow(
      "Could not find the exact text in f. The old text must match exactly including all whitespace and newlines.",
    );
    expect(() => apply("a\n", two)).toThrow(
      "Could not find edits[1] in f. The oldText must match exactly including all whitespace and newlines.",
    );
    expect(() => apply("same\nsame\n", [{ oldText: "same", newText: "other" }])).toThrow(
      "Found 2 occurrences of the text in f. The text must be unique. Please provide more context to make it unique.",
    );
    expect(() =>
      apply("same\nsame\n", [
        { oldText: "same", newText: "other" },
        { oldText: "x", newText: "y" },
      ]),
    ).toThrow(
      "Found 2 occurrences of edits[0] in f. Each oldText must be unique. Please provide more context to make it unique.",
    );
    expect(() =>
      apply("a\nb\n", [
        { oldText: "a\nb", newText: "x" },
        { oldText: "b\n", newText: "y" },
      ]),
    ).toThrow(
      "edits[0] and edits[1] overlap in f. Merge them into one edit or target disjoint regions.",
    );
    expect(() => apply("a\n", [{ oldText: "a", newText: "a" }])).toThrow(
      "No changes made to f. The replacement produced identical content. This might indicate an issue with special characters or the text not existing as expected.",
    );
    expect(() =>
      apply("a\nb\n", [
        { oldText: "a", newText: "a" },
        { oldText: "b", newText: "b" },
      ]),
    ).toThrow("No changes made to f. The replacements produced identical content.");
  });

  it("renders a diff with line numbers and names the first changed line", () => {
    expect(generateDiffString("a\nb\nc\n", "a\nB\nc\n")).toEqual({
      diff: " 1 a\n-2 b\n+2 B\n 3 c",
      firstChangedLine: 2,
    });
    // Context between two changes collapses to four lines on each side
    expect(
      generateDiffString(
        numberedLines(1, 30),
        `${numberedLines(1, 1)}TWO\n${numberedLines(3, 28)}NINETEEN\nline 30\n`,
      ),
    ).toEqual({
      diff: "  1 line 1\n- 2 line 2\n+ 2 TWO\n  3 line 3\n  4 line 4\n  5 line 5\n  6 line 6\n    ...\n 25 line 25\n 26 line 26\n 27 line 27\n 28 line 28\n-29 line 29\n+29 NINETEEN\n 30 line 30",
      firstChangedLine: 2,
    });
  });
});

describe("image type detection", () => {
  it("recognizes the four supported types by their first bytes", async () => {
    expect(detectSupportedImageMimeType(PNG_1X1)).toBe("image/png");
    expect(detectSupportedImageMimeType(GIF_1X1)).toBe("image/gif");
    expect(detectSupportedImageMimeType(await sharp({ create: SOLID }).jpeg().toBuffer())).toBe(
      "image/jpeg",
    );
    expect(detectSupportedImageMimeType(await sharp({ create: SOLID }).webp().toBuffer())).toBe(
      "image/webp",
    );
  });

  it("rejects text, truncated signatures, JPEG XL files and animated PNGs", () => {
    expect(detectSupportedImageMimeType(Buffer.from("not an image\n"))).toBeNull();
    expect(detectSupportedImageMimeType(PNG_1X1.subarray(0, 6))).toBeNull();
    expect(
      detectSupportedImageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xf7, 0, 0, 0, 0])),
    ).toBeNull();
    // Signature, an IHDR chunk, then an animation control chunk before any image data
    const chunk = (type: string, data: number[]) => {
      const body = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length);
      return Buffer.concat([length, body, Buffer.alloc(4)]);
    };
    const header = [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0];
    const animated = Buffer.concat([
      PNG_1X1.subarray(0, 8),
      chunk("IHDR", header),
      chunk("acTL", [0, 0, 0, 1, 0, 0, 0, 0]),
      chunk("IDAT", []),
    ]);
    expect(detectSupportedImageMimeType(animated)).toBeNull();
    // Image data before any animation control chunk: a still image
    const still = Buffer.concat([PNG_1X1.subarray(0, 8), chunk("IHDR", header), chunk("IDAT", [])]);
    expect(detectSupportedImageMimeType(still)).toBe("image/png");
  });

  it("detects the type from a file", async () => {
    const root = await makeRoot({ "dot.png": PNG_1X1, "text.txt": "not an image\n" });
    expect(await detectSupportedImageMimeTypeFromFile(path.join(root, "dot.png"))).toBe(
      "image/png",
    );
    expect(await detectSupportedImageMimeTypeFromFile(path.join(root, "text.txt"))).toBeNull();
  });
});

describe("image resize", () => {
  it("returns an image inside the limits as it is", async () => {
    const result = await resizeImage(PNG_1X1, "image/png");
    expect(result).toEqual({
      data: PNG_1X1.toString("base64"),
      mimeType: "image/png",
      originalWidth: 1,
      originalHeight: 1,
      width: 1,
      height: 1,
      wasResized: false,
    });
    if (!result) {
      throw new Error("unreachable: the result was asserted above");
    }
    expect(formatDimensionNote(result)).toBeUndefined();
  });

  it("scales a wide image down to 2000 pixels and keeps it a PNG", async () => {
    const result = await resizeImage(await solidImage(2400, 20), "image/png");
    if (!result) {
      throw new Error("the image was not resized");
    }
    expect(result).toMatchObject({
      mimeType: "image/png",
      originalWidth: 2400,
      originalHeight: 20,
      width: 2000,
      height: 17,
      wasResized: true,
    });
    const decoded = await sharp(Buffer.from(result.data, "base64")).metadata();
    expect([decoded.width, decoded.height]).toEqual([2000, 17]);
    expect(formatDimensionNote(result)).toBe(
      "[Image: original 2400x20, displayed at 2000x17. Multiply coordinates by 1.20 to map to original image.]",
    );
  });

  it("honors narrower limits", async () => {
    const result = await resizeImage(await solidImage(400, 300), "image/png", {
      maxWidth: 200,
      maxHeight: 200,
    });
    expect(result).toMatchObject({ width: 200, height: 150, wasResized: true });
  });

  it("returns null for input it cannot decode or that is too large to decode", async () => {
    expect(await resizeImage(Buffer.from("not an image"), "image/png")).toBeNull();
    // Above the 25 million input pixels the media module accepts
    expect(await resizeImage(await solidImage(6000, 4200), "image/png")).toBeNull();
  });
});
