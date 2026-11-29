/**
 * The ported file tools against the real pi tools (pi-coding-agent 0.79.4).
 *
 * pi is the reference for as long as it is installed: both implementations get
 * the same call on identical directories and must answer the same way and
 * leave the same files behind. This file retires together with the loop-layer
 * packages; `file-tools.test.ts` and `file-tools-units.test.ts` then keep the
 * behavior pinned without pi.
 */

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import {
  createEditTool as piCreateEditTool,
  createReadTool as piCreateReadTool,
  createWriteTool as piCreateWriteTool,
  formatSize as piFormatSize,
  truncateHead as piTruncateHead,
  truncateLine as piTruncateLine,
  truncateTail as piTruncateTail,
} from "../../agents/pi-embedded-runner/pi-reference.test-support.js";
import { createEditTool } from "./edit.js";
import { createReadTool } from "./read.js";
import { formatSize, truncateHead, truncateLine, truncateTail } from "./truncate.js";
import { createWriteTool } from "./write.js";

/** Stands in for the directory a call runs in; every occurrence is replaced per run. */
const ROOT_MARKER = "<root>";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const GIF_1X1 = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

type FileContent = string | Buffer;
type ToolName = "read" | "write" | "edit";
type Case = [name: string, files: Record<string, FileContent> | undefined, args: unknown];

const factories: Record<
  ToolName,
  { pi: (cwd: string) => unknown; port: (cwd: string) => unknown }
> = {
  read: { pi: piCreateReadTool, port: createReadTool },
  write: { pi: piCreateWriteTool, port: createWriteTool },
  edit: { pi: piCreateEditTool, port: createEditTool },
};

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeRoot(files?: Record<string, FileContent>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "kaijibot-file-tools-"));
  roots.push(root);
  if (files) {
    for (const [relative, content] of Object.entries(files)) {
      const target = path.join(root, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }
  }
  return root;
}

/** A tool of either implementation, with its argument type erased for the comparison. */
interface DrivableTool {
  name: string;
  label: string | undefined;
  description: string;
  parameters: unknown;
  execute: (
    toolCallId: string,
    args: unknown,
    signal?: AbortSignal,
    onUpdate?: never,
    ctx?: unknown,
  ) => Promise<unknown>;
}

function build(factory: (cwd: string) => unknown, root: string): DrivableTool {
  return factory(root) as unknown as DrivableTool;
}

type Outcome = { status: "returned"; value: unknown } | { status: "threw"; message: string };

async function drive(
  tool: DrivableTool,
  args: unknown,
  signal?: AbortSignal,
  ctx?: unknown,
): Promise<Outcome> {
  try {
    return {
      status: "returned",
      value: await tool.execute("call-1", args, signal, undefined, ctx),
    };
  } catch (error) {
    return { status: "threw", message: error instanceof Error ? error.message : String(error) };
  }
}

/** Replaces the root marker in every string of the arguments with the run's directory. */
function substitute(value: unknown, root: string): unknown {
  if (typeof value === "string") {
    return value.split(ROOT_MARKER).join(root);
  }
  if (Array.isArray(value)) {
    return value.map((item) => substitute(item, root));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        substitute(item, root),
      ]),
    );
  }
  return value;
}

/** The outcome as comparable text, with the directory it ran in reduced to the marker. */
function render(outcome: Outcome, root: string): string {
  return JSON.stringify(outcome, null, 2).split(root).join(ROOT_MARKER);
}

/** Every file under `root`, by relative path, with its bytes in base64. */
async function treeOf(root: string): Promise<Record<string, string>> {
  const entries: Array<[string, string]> = [];
  const walk = async (relative: string): Promise<void> => {
    for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(child);
      } else {
        entries.push([child, (await readFile(path.join(root, child))).toString("base64")]);
      }
    }
  };
  await walk("");
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

interface Comparison {
  tool: ToolName;
  /** Files that exist before the call, created in both directories. */
  files?: Record<string, FileContent>;
  args: unknown;
  signal?: AbortSignal;
  /** What pi passes to a tool about the run it executes in. */
  ctx?: unknown;
}

/**
 * Runs the call through pi's tool and through the port, each in its own copy
 * of `files`, and requires the same answer and the same files afterwards.
 * Returns pi's answer for further assertions.
 */
async function expectSame(comparison: Comparison): Promise<Outcome> {
  const piRoot = await makeRoot(comparison.files);
  const portRoot = await makeRoot(comparison.files);
  const piOutcome = await drive(
    build(factories[comparison.tool].pi, piRoot),
    substitute(comparison.args, piRoot),
    comparison.signal,
    comparison.ctx,
  );
  const portOutcome = await drive(
    build(factories[comparison.tool].port, portRoot),
    substitute(comparison.args, portRoot),
    comparison.signal,
    comparison.ctx,
  );
  const label = `${comparison.tool} ${JSON.stringify(comparison.args).slice(0, 160)}`;
  expect(render(portOutcome, portRoot), `${label}: answer`).toBe(render(piOutcome, piRoot));
  expect(await treeOf(portRoot), `${label}: files`).toEqual(await treeOf(piRoot));
  return JSON.parse(render(piOutcome, piRoot)) as Outcome;
}

interface AnswerBlock {
  type: string;
  text?: unknown;
  data?: unknown;
  mimeType?: unknown;
}

function answerBlocks(outcome: Outcome): AnswerBlock[] {
  if (outcome.status !== "returned") {
    throw new Error(`the tool threw instead of answering: ${outcome.message}`);
  }
  const value = outcome.value;
  if (!value || typeof value !== "object" || !("content" in value)) {
    throw new Error("the tool returned no content");
  }
  return value.content as AnswerBlock[];
}

function textBlocks(outcome: Outcome): string[] {
  return answerBlocks(outcome)
    .filter((block) => block.type === "text")
    .map((block) => String(block.text));
}

function imageBlock(outcome: Outcome): { data: string; mimeType: string } {
  const block = answerBlocks(outcome).find((item) => item.type === "image");
  if (!block || typeof block.data !== "string" || typeof block.mimeType !== "string") {
    throw new Error("the tool returned no image");
  }
  return { data: block.data, mimeType: block.mimeType };
}

function expectSameDefinition(tool: ToolName): void {
  const pi = build(factories[tool].pi, process.cwd());
  const port = build(factories[tool].port, process.cwd());
  expect([port.name, port.label, port.description, JSON.stringify(port.parameters)]).toEqual([
    pi.name,
    pi.label,
    pi.description,
    JSON.stringify(pi.parameters),
  ]);
}

/** Lines `from` to `to` inclusive, each with its newline; `width` pads every line. */
function numberedLines(from: number, to: number, width = 0): string {
  return Array.from(
    { length: to - from + 1 },
    (_, index) => `line ${from + index}${"x".repeat(width)}\n`,
  ).join("");
}

const TEN_LINES = numberedLines(1, 10);

describe("the read tool against pi", () => {
  it("exposes the same name, label, description and schema", () => {
    expectSameDefinition("read");
  });

  it.each<Case>([
    ["a small file", { "a.txt": "hello\nworld\n" }, { path: "a.txt" }],
    ["an absolute path", { "a.txt": "hello\nworld\n" }, { path: `${ROOT_MARKER}/a.txt` }],
    [
      "a leading @ and a unicode space in the name",
      { "a b.txt": "x\n" },
      { path: "@a\u00A0b.txt" },
    ],
    ["a file under a directory", { "sub/dir/a.txt": "x\n" }, { path: "sub/dir/a.txt" }],
    ["a file past the line limit", { "long.txt": numberedLines(1, 2500) }, { path: "long.txt" }],
    [
      "a file past the byte limit",
      { "wide.txt": numberedLines(1, 300, 300) },
      { path: "wide.txt" },
    ],
    [
      "a first line past the byte limit",
      { "huge-line.txt": `${"x".repeat(60_000)}\nsecond\n` },
      { path: "huge-line.txt" },
    ],
    ["offset and limit", { "a.txt": TEN_LINES }, { path: "a.txt", offset: 3, limit: 2 }],
    ["a limit below the end", { "a.txt": TEN_LINES }, { path: "a.txt", limit: 4 }],
    ["a limit that reaches the end", { "a.txt": TEN_LINES }, { path: "a.txt", limit: 10 }],
    ["an offset on the last line", { "a.txt": TEN_LINES }, { path: "a.txt", offset: 10 }],
    ["an offset on the empty tail", { "a.txt": TEN_LINES }, { path: "a.txt", offset: 11 }],
    ["an offset past the end", { "a.txt": TEN_LINES }, { path: "a.txt", offset: 12 }],
    ["an offset far past the end", { "a.txt": TEN_LINES }, { path: "a.txt", offset: 500 }],
    ["an empty file", { "empty.txt": "" }, { path: "empty.txt" }],
    ["a file without a final newline", { "a.txt": "hello\nworld" }, { path: "a.txt" }],
    ["a file with CRLF line endings", { "a.txt": "hello\r\nworld\r\n" }, { path: "a.txt" }],
    ["a file with a BOM and multibyte text", { "a.txt": "\uFEFF你好\n世界\n" }, { path: "a.txt" }],
    ["a missing file", undefined, { path: "nope.txt" }],
    ["a directory", { "sub/.keep": "" }, { path: "sub" }],
    ["a text file with an image extension", { "text.png": "not an image\n" }, { path: "text.png" }],
  ])("reads %s the same way", async (_name, files, args) => {
    await expectSame({ tool: "read", files, args });
  });

  it("passes a small image of every supported type through unchanged", async () => {
    const solid = { width: 8, height: 6, channels: 3, background: "#c0ffee" } as const;
    const jpeg = await sharp({ create: solid }).jpeg().toBuffer();
    const webp = await sharp({ create: solid }).webp().toBuffer();
    const images: Array<[string, string, Buffer]> = [
      ["png", "dot.png", PNG_1X1],
      ["gif", "dot.gif", GIF_1X1],
      ["jpeg", "dot.jpg", jpeg],
      ["webp", "dot.webp", webp],
    ];
    for (const [type, name, bytes] of images) {
      const outcome = await expectSame({
        tool: "read",
        files: { [name]: bytes },
        args: { path: name },
      });
      expect(textBlocks(outcome), type).toEqual([`Read image file [image/${type}]`]);
      expect(imageBlock(outcome).data, type).toBe(bytes.toString("base64"));
    }
  });

  it("never notes a model without image input, like pi's agent tool", async () => {
    // pi's tool definition has that note, but its agent tool is wrapped without
    // the run context, so the note cannot reach a caller of `createReadTool`
    const outcome = await expectSame({
      tool: "read",
      files: { "dot.png": PNG_1X1 },
      args: { path: "dot.png" },
      ctx: { model: { input: ["text"] } },
    });
    expect(textBlocks(outcome)).toEqual(["Read image file [image/png]"]);
    expect(answerBlocks(outcome)).toHaveLength(2);
  });

  it("resizes an oversized image to the same size and type", async () => {
    const wide = await sharp({
      create: { width: 2400, height: 20, channels: 3, background: "#336699" },
    })
      .png()
      .toBuffer();
    const files = { "wide.png": wide };
    const piOutcome = await drive(build(piCreateReadTool, await makeRoot(files)), {
      path: "wide.png",
    });
    const portOutcome = await drive(build(createReadTool, await makeRoot(files)), {
      path: "wide.png",
    });
    // The encoders differ (Photon in pi, sharp here), so the bytes are not compared
    expect(textBlocks(piOutcome)[0]).toContain("original 2400x20, displayed at 2000x");
    expect(textBlocks(portOutcome)).toEqual(textBlocks(piOutcome));
    const piImage = imageBlock(piOutcome);
    const portImage = imageBlock(portOutcome);
    expect(portImage.mimeType).toBe(piImage.mimeType);
    const dimensions = async (image: { data: string }): Promise<Array<number | undefined>> => {
      const metadata = await sharp(Buffer.from(image.data, "base64")).metadata();
      return [metadata.width, metadata.height];
    };
    expect(await dimensions(portImage)).toEqual(await dimensions(piImage));
  });

  it("rejects a call that is already aborted", async () => {
    const outcome = await expectSame({
      tool: "read",
      files: { "a.txt": "x\n" },
      args: { path: "a.txt" },
      signal: AbortSignal.abort(),
    });
    expect(outcome).toEqual({ status: "threw", message: "Operation aborted" });
  });
});

describe("the write tool against pi", () => {
  it("exposes the same name, label, description and schema", () => {
    expectSameDefinition("write");
  });

  it.each<Case>([
    ["a new file in new directories", undefined, { path: "deep/er/file.txt", content: "hello\n" }],
    [
      "over a longer file",
      { "a.txt": "old content that is longer\n" },
      { path: "a.txt", content: "new\n" },
    ],
    ["an empty file", undefined, { path: "empty.txt", content: "" }],
    ["multibyte content", undefined, { path: "u.txt", content: "你好，世界\n" }],
    ["an absolute path", undefined, { path: `${ROOT_MARKER}/abs.txt`, content: "x" }],
  ])("writes %s the same way", async (_name, files, args) => {
    const outcome = await expectSame({ tool: "write", files, args });
    const content = (args as { content: string }).content;
    // pi counts characters here, not bytes; the port does the same
    expect(textBlocks(outcome)).toEqual([
      `Successfully wrote ${content.length} bytes to ${(args as { path: string }).path}`,
    ]);
  });

  it("rejects a call that is already aborted and leaves the file alone", async () => {
    const outcome = await expectSame({
      tool: "write",
      files: { "a.txt": "old\n" },
      args: { path: "a.txt", content: "new\n" },
      signal: AbortSignal.abort(),
    });
    expect(outcome).toEqual({ status: "threw", message: "Operation aborted" });
  });
});

const EDIT_DOC = { "doc.txt": "alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\neta\ntheta\n" };

function edits(...pairs: Array<[oldText: string, newText: string]>) {
  return pairs.map(([oldText, newText]) => ({ oldText, newText }));
}

describe("the edit tool against pi", () => {
  it("exposes the same name, label, description and schema", () => {
    expectSameDefinition("edit");
  });

  it.each<Case>([
    ["one replacement", EDIT_DOC, { path: "doc.txt", edits: edits(["gamma", "GAMMA"]) }],
    [
      "two distant replacements",
      EDIT_DOC,
      { path: "doc.txt", edits: edits(["beta", "BETA"], ["theta", "THETA"]) },
    ],
    [
      "two neighboring replacements",
      EDIT_DOC,
      { path: "doc.txt", edits: edits(["beta", "BETA"], ["gamma", "GAMMA"]) },
    ],
    [
      "two replacements in reverse document order",
      EDIT_DOC,
      { path: "doc.txt", edits: edits(["theta", "THETA"], ["beta", "BETA"]) },
    ],
    [
      "a multiline replacement",
      EDIT_DOC,
      { path: "doc.txt", edits: edits(["gamma\ndelta\n", "GAMMA\n"]) },
    ],
    ["a deletion", EDIT_DOC, { path: "doc.txt", edits: edits(["delta\n", ""]) }],
    ["an insertion", EDIT_DOC, { path: "doc.txt", edits: edits(["alpha\n", "alpha\ninserted\n"]) }],
    [
      "an insertion at the end",
      EDIT_DOC,
      { path: "doc.txt", edits: edits(["theta\n", "theta\nmore\n"]) },
    ],
    ["the first line", EDIT_DOC, { path: "doc.txt", edits: edits(["alpha", "ALPHA"]) }],
    [
      "CRLF line endings",
      { "crlf.txt": "a\r\nb\r\nc\r\n" },
      { path: "crlf.txt", edits: edits(["b", "B"]) },
    ],
    [
      "CRLF inside the replacement text",
      EDIT_DOC,
      { path: "doc.txt", edits: edits(["beta\r\n", "B\r\n"]) },
    ],
    [
      "a file that starts with a BOM",
      { "bom.txt": "\uFEFFa\nb\n" },
      { path: "bom.txt", edits: edits(["b", "B"]) },
    ],
    [
      "a file without a final newline",
      { "nonl.txt": "a\nb\nc" },
      { path: "nonl.txt", edits: edits(["c", "C"]) },
    ],
    [
      "a file without a final newline gains one",
      { "nonl.txt": "a\nb\nc" },
      { path: "nonl.txt", edits: edits(["c", "C\n"]) },
    ],
    [
      "mixed line endings",
      { "mix.txt": "a\r\nb\nc\r\n" },
      { path: "mix.txt", edits: edits(["b", "B"]) },
    ],
    [
      "a match that needs the fuzzy fallback",
      { "q.txt": "he said \u201Chello\u201D\n" },
      { path: "q.txt", edits: edits(['he said "hello"', 'he said "hi"']) },
    ],
    [
      "a fuzzy fallback with two equally good candidates",
      { "f.txt": "foo (a)\nfoo (b)\n" },
      { path: "f.txt", edits: edits(["foo (c)", "foo (x)"]) },
    ],
    [
      "a match that is not unique",
      { "dup.txt": "same\nmiddle\nsame\n" },
      { path: "dup.txt", edits: edits(["same", "other"]) },
    ],
    [
      "a failed match after a good one",
      EDIT_DOC,
      { path: "doc.txt", edits: edits(["beta", "BETA"], ["nope", "x"]) },
    ],
    [
      "overlapping edits",
      EDIT_DOC,
      { path: "doc.txt", edits: edits(["beta\ngamma", "x"], ["gamma\ndelta", "y"]) },
    ],
    [
      "an edit inside another",
      EDIT_DOC,
      { path: "doc.txt", edits: edits(["beta", "x"], ["a\nbeta\ngamma", "y"]) },
    ],
    ["an empty oldText", EDIT_DOC, { path: "doc.txt", edits: edits(["", "x"]) }],
    ["an edit that changes nothing", EDIT_DOC, { path: "doc.txt", edits: edits(["beta", "beta"]) }],
    ["no edits", EDIT_DOC, { path: "doc.txt", edits: [] }],
    ["a missing file", undefined, { path: "nope.txt", edits: edits(["a", "b"]) }],
    [
      "a replaced block of 100 lines in a 3000-line file",
      { "big.txt": numberedLines(1, 3000) },
      { path: "big.txt", edits: edits([numberedLines(1001, 1100), "replaced\n"]) },
    ],
    [
      "a replaced block of 1000 lines in a 3000-line file",
      { "big.txt": numberedLines(1, 3000) },
      { path: "big.txt", edits: edits([numberedLines(1001, 2000), "replaced\n"]) },
    ],
  ])("edits %s the same way", async (_name, files, args) => {
    await expectSame({ tool: "edit", files, args });
  });

  it("rejects a call that is already aborted and leaves the file alone", async () => {
    const outcome = await expectSame({
      tool: "edit",
      files: EDIT_DOC,
      args: { path: "doc.txt", edits: edits(["beta", "BETA"]) },
      signal: AbortSignal.abort(),
    });
    expect(outcome).toEqual({ status: "threw", message: "Operation aborted" });
  });

  it("leaves the same file and details after 150 random exact edits", async () => {
    const random = createRandom(20261129);
    for (let round = 0; round < 150; round++) {
      // Every line is unique, so every replaced range is unique in the file
      const lineCount = 4 + Math.floor(random() * 60);
      const lines = Array.from(
        { length: lineCount },
        (_, index) => `${" ".repeat(index % 4)}line ${round}.${index} x`,
      );
      // Up to four ranges, always separated by at least one untouched line
      const ranges: Array<{ start: number; end: number }> = [];
      let cursor = Math.floor(random() * 3);
      while (cursor < lineCount && ranges.length < 4) {
        const end = Math.min(cursor + 1 + Math.floor(random() * 3), lineCount);
        ranges.push({ start: cursor, end });
        cursor = end + 1 + Math.floor(random() * 6);
      }
      const outcome = await expectSame({
        tool: "edit",
        files: { "r.txt": `${lines.join("\n")}\n` },
        args: {
          path: "r.txt",
          edits: ranges.map(({ start, end }, index) => ({
            oldText: `${lines.slice(start, end).join("\n")}\n`,
            newText: Array.from(
              { length: Math.floor(random() * 3) },
              (_, line) => `new ${round}.${index}.${line}\n`,
            ).join(""),
          })),
        },
      });
      expect(outcome.status, `round ${round}`).toBe("returned");
    }
  });
});

/** A 31-bit linear congruential generator (Park–Miller); enough for test data. */
function createRandom(seed: number): () => number {
  let state = seed % 2_147_483_647;
  if (state <= 0) {
    state += 2_147_483_646;
  }
  return () => {
    state = (state * 16_807) % 2_147_483_647;
    return (state - 1) / 2_147_483_646;
  };
}

describe("the truncation helpers against pi", () => {
  const inputs: Array<[string, string]> = [
    ["empty", ""],
    ["one newline", "\n"],
    ["one line without a newline", "a"],
    ["one line", "a\n"],
    ["CRLF lines", "a\r\nb\r\n"],
    ["past the line limit", numberedLines(1, 2500)],
    ["past the byte limit", numberedLines(1, 300, 300)],
    ["a first line past the byte limit", `${"x".repeat(60_000)}\nsecond\n`],
    ["a line at the byte limit", `${"x".repeat(51_200)}\nsecond\n`],
    ["a line one byte past the limit", `${"x".repeat(51_201)}\nsecond\n`],
    ["multibyte text past the byte limit", `${"你".repeat(20_000)}\n`],
    ["a multibyte line at the byte limit", `${"你".repeat(17_066)}x\nnext\n`],
    ["the last line cut by the byte limit", `${"y".repeat(51_190)}\n0123456789\nlast\n`],
    ["long lines without a final newline", numberedLines(1, 40, 600).trimEnd()],
  ];
  const optionSets = [undefined, { maxLines: 3 }, { maxBytes: 40 }, { maxLines: 3, maxBytes: 40 }];

  it.each(inputs)("truncates from the head the same way: %s", (_name, text) => {
    for (const options of optionSets) {
      expect(JSON.stringify(truncateHead(text, options)), JSON.stringify(options)).toBe(
        JSON.stringify(piTruncateHead(text, options)),
      );
    }
  });

  it.each(inputs)("truncates from the tail the same way: %s", (_name, text) => {
    for (const options of optionSets) {
      expect(JSON.stringify(truncateTail(text, options)), JSON.stringify(options)).toBe(
        JSON.stringify(piTruncateTail(text, options)),
      );
    }
  });

  it.each([
    ["short", "short line"],
    ["at the limit", "x".repeat(500)],
    ["past the limit", "x".repeat(501)],
    ["far past the limit", "x".repeat(5_000)],
    ["multibyte at the limit", "你".repeat(500)],
    ["multibyte past the byte limit", "你".repeat(1_000)],
  ])("truncates one line the same way: %s", (_name, line) => {
    expect(JSON.stringify(truncateLine(line))).toBe(JSON.stringify(piTruncateLine(line)));
  });

  it("formats sizes the same way", () => {
    const sizes = [
      0, 1, 512, 1023, 1024, 1025, 1536, 51_200, 51_201, 1_048_576, 4_718_591, 4_718_592,
    ];
    for (const size of sizes) {
      expect(formatSize(size), String(size)).toBe(piFormatSize(size));
    }
  });
});
