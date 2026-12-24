/**
 * Behavior of the ported file tools (read, write, edit), of the queue that
 * serializes file mutations and of their path helpers, pinned without pi: the
 * comparison with the real pi tools (`pi-reference.test.ts`) retired with the
 * loop-layer packages.
 */

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEditTool } from "./edit.js";
import { withFileMutationQueue } from "./file-mutation-queue.js";
import {
  expandPath,
  pathExists,
  resolveReadPath,
  resolveReadPathAsync,
  resolveToCwd,
} from "./path-utils.js";
import { createReadTool } from "./read.js";
import { createWriteTool } from "./write.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeRoot(files: Record<string, string | Buffer> = {}): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "kaijibot-file-tools-"));
  roots.push(root);
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

/** The text of an answer that consists of exactly one text block. */
function onlyText(content: ReadonlyArray<{ type: string; text?: string }>): string {
  expect(content.map((block) => block.type)).toEqual(["text"]);
  const [block] = content;
  if (!block || block.type !== "text" || typeof block.text !== "string") {
    throw new Error("unreachable: the block was asserted to be a text block");
  }
  return block.text;
}

function numberedLines(count: number): string {
  return Array.from({ length: count }, (_, index) => `line ${index + 1}\n`).join("");
}

/** Lets timers and I/O callbacks run until `predicate` holds. */
async function until(predicate: () => boolean): Promise<void> {
  for (let ticks = 0; !predicate() && ticks < 200; ticks++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Starts a blocked mutation of `firstPath` and one of `secondPath`; the second must wait for the first. */
async function expectSerialized(firstPath: string, secondPath: string): Promise<void> {
  const label = `${firstPath} then ${secondPath}`;
  const events: string[] = [];
  let releaseFirst: () => void = () => {};
  const first = withFileMutationQueue(firstPath, async () => {
    events.push("first start");
    await new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    events.push("first end");
  });
  const second = withFileMutationQueue(secondPath, async () => {
    events.push("second start");
  });
  await until(() => events.length > 0);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(events, label).toEqual(["first start"]);
  releaseFirst();
  await Promise.all([first, second]);
  expect(events, label).toEqual(["first start", "first end", "second start"]);
}

describe("read tool", () => {
  it("returns a small text file as it is, without details", async () => {
    const tool = createReadTool(await makeRoot({ "a.txt": "hello\nworld\n" }));
    expect(tool.name).toBe("read");
    expect(await tool.execute("call", { path: "a.txt" })).toEqual({
      content: [{ type: "text", text: "hello\nworld\n" }],
      details: undefined,
    });
  });

  it("stops at 2000 lines and names the offset that continues", async () => {
    const result = await createReadTool(
      await makeRoot({ "long.txt": numberedLines(2500) }),
    ).execute("call", { path: "long.txt" });
    expect(result.details?.truncation).toMatchObject({
      truncated: true,
      truncatedBy: "lines",
      totalLines: 2500,
      outputLines: 2000,
    });
    expect(onlyText(result.content)).toMatch(/^line 1\nline 2\n/);
    expect(
      onlyText(result.content).endsWith(
        "line 2000\n\n[Showing lines 1-2000 of 2501. Use offset=2001 to continue.]",
      ),
    ).toBe(true);
  });

  it("stops at 50KB and names the offset that continues", async () => {
    const wide = Array.from(
      { length: 300 },
      (_, index) => `line ${index + 1}${"x".repeat(300)}\n`,
    ).join("");
    const result = await createReadTool(await makeRoot({ "wide.txt": wide })).execute("call", {
      path: "wide.txt",
    });
    expect(result.details?.truncation).toMatchObject({
      truncated: true,
      truncatedBy: "bytes",
      totalLines: 300,
      outputLines: 166,
      outputBytes: 51_185,
    });
    const text = onlyText(result.content);
    expect(
      text.endsWith("\n\n[Showing lines 1-166 of 301 (50.0KB limit). Use offset=167 to continue.]"),
    ).toBe(true);
  });

  it("points at a bash fallback when the first line alone exceeds 50KB", async () => {
    const result = await createReadTool(
      await makeRoot({ "huge.txt": `${"x".repeat(60_000)}\nsecond\n` }),
    ).execute("call", { path: "huge.txt" });
    expect(onlyText(result.content)).toBe(
      "[Line 1 is 58.6KB, exceeds 50.0KB limit. Use bash: sed -n '1p' huge.txt | head -c 51200]",
    );
    expect(result.details?.truncation).toMatchObject({
      truncated: true,
      truncatedBy: "bytes",
      firstLineExceedsLimit: true,
      outputLines: 0,
    });
  });

  it("reads a window and counts the lines a limit leaves unread", async () => {
    const tool = createReadTool(await makeRoot({ "a.txt": numberedLines(10) }));
    const window = onlyText(
      (await tool.execute("call", { path: "a.txt", offset: 8, limit: 2 })).content,
    );
    expect(window).toBe("line 8\nline 9\n\n[2 more lines in file. Use offset=10 to continue.]");
    const limited = onlyText((await tool.execute("call", { path: "a.txt", limit: 7 })).content);
    expect(limited).toBe(
      `${numberedLines(7).trimEnd()}\n\n[4 more lines in file. Use offset=8 to continue.]`,
    );
  });

  it("reads the empty tail of a file and rejects an offset past it", async () => {
    const tool = createReadTool(await makeRoot({ "a.txt": "a\nb\nc\n" }));
    expect(onlyText((await tool.execute("call", { path: "a.txt", offset: 4 })).content)).toBe("");
    await expect(tool.execute("call", { path: "a.txt", offset: 5 })).rejects.toThrow(
      "Offset 5 is beyond end of file (4 lines total)",
    );
  });

  it("returns a small image as an attachment", async () => {
    const result = await createReadTool(await makeRoot({ "dot.png": PNG_1X1 })).execute("call", {
      path: "dot.png",
    });
    expect(result).toEqual({
      content: [
        { type: "text", text: "Read image file [image/png]" },
        { type: "image", data: PNG_1X1.toString("base64"), mimeType: "image/png" },
      ],
      details: undefined,
    });
  });

  it("omits an image that cannot be resized below the size limit", async () => {
    const tool = createReadTool(await makeRoot({ "dot.png": PNG_1X1 }), {
      operations: {
        access: () => Promise.resolve(),
        readFile: () => Promise.resolve(PNG_1X1),
        detectImageMimeType: () => Promise.resolve("image/png"),
        resizeImage: () => Promise.resolve(null),
      },
    });
    expect(onlyText((await tool.execute("call", { path: "dot.png" })).content)).toBe(
      "Read image file [image/png]\n[Image omitted: could not be resized below the inline image size limit.]",
    );
  });

  it("gives injected operations the resolved absolute path", async () => {
    const root = await makeRoot({ "sub/a.txt": "x\n" });
    const seen: string[] = [];
    const tool = createReadTool(root, {
      operations: {
        access: async (absolutePath) => {
          seen.push(`access ${absolutePath}`);
        },
        readFile: async (absolutePath) => {
          seen.push(`readFile ${absolutePath}`);
          return Buffer.from("from the operations\n");
        },
      },
    });
    expect(onlyText((await tool.execute("call", { path: "sub/../sub/a.txt" })).content)).toBe(
      "from the operations\n",
    );
    expect(seen).toEqual([`access ${root}/sub/a.txt`, `readFile ${root}/sub/a.txt`]);
  });

  it("rejects with Operation aborted when the signal fires during a read", async () => {
    const controller = new AbortController();
    const tool = createReadTool(await makeRoot(), {
      operations: {
        access: () => Promise.resolve(),
        readFile: async () => {
          controller.abort();
          return Buffer.from("too late\n");
        },
      },
    });
    await expect(tool.execute("call", { path: "a.txt" }, controller.signal)).rejects.toThrow(
      "Operation aborted",
    );
  });
});

describe("write tool", () => {
  it("creates the parent directories and reports the size in characters", async () => {
    const root = await makeRoot();
    const result = await createWriteTool(root).execute("call", {
      path: "deep/er/file.txt",
      content: "你好\n",
    });
    expect(result).toEqual({
      content: [{ type: "text", text: "Successfully wrote 3 bytes to deep/er/file.txt" }],
      details: undefined,
    });
    expect(await readFile(path.join(root, "deep/er/file.txt"), "utf-8")).toBe("你好\n");
  });

  it("overwrites an existing file", async () => {
    const root = await makeRoot({ "a.txt": "old and longer\n" });
    await createWriteTool(root).execute("call", { path: "a.txt", content: "new\n" });
    expect(await readFile(path.join(root, "a.txt"), "utf-8")).toBe("new\n");
  });

  it("drops a leading @ and normalizes unicode spaces in the path", async () => {
    const root = await makeRoot();
    await createWriteTool(root).execute("call", { path: "@a\u00A0b.txt", content: "x" });
    expect(await readFile(path.join(root, "a b.txt"), "utf-8")).toBe("x");
  });

  it("gives injected operations the directory first and the file second", async () => {
    const root = await makeRoot();
    const calls: string[] = [];
    await createWriteTool(root, {
      operations: {
        mkdir: async (dir) => {
          calls.push(`mkdir ${dir}`);
        },
        writeFile: async (file, content) => {
          calls.push(`writeFile ${file} ${content}`);
        },
      },
    }).execute("call", { path: "a.txt", content: "x" });
    expect(calls).toEqual([`mkdir ${root}`, `writeFile ${root}/a.txt x`]);
  });

  it("rejects with Operation aborted and skips the write when the signal fires first", async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    const tool = createWriteTool(await makeRoot(), {
      operations: {
        mkdir: async () => {
          calls.push("mkdir");
          controller.abort();
        },
        writeFile: async () => {
          calls.push("writeFile");
        },
      },
    });
    await expect(
      tool.execute("call", { path: "a.txt", content: "x" }, controller.signal),
    ).rejects.toThrow("Operation aborted");
    expect(calls).toEqual(["mkdir"]);
  });
});

describe("edit tool", () => {
  const doc = "one\ntwo\nthree\n";

  it("replaces the block and reports a diff, a patch and the first changed line", async () => {
    const root = await makeRoot({ "doc.txt": doc });
    const tool = createEditTool(root);
    expect(tool.name).toBe("edit");
    expect(
      await tool.execute("call", { path: "doc.txt", edits: [{ oldText: "two", newText: "TWO" }] }),
    ).toEqual({
      content: [{ type: "text", text: "Successfully replaced 1 block(s) in doc.txt." }],
      details: {
        diff: " 1 one\n-2 two\n+2 TWO\n 3 three",
        patch: "--- doc.txt\n+++ doc.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n",
        firstChangedLine: 2,
      },
    });
    expect(await readFile(path.join(root, "doc.txt"), "utf-8")).toBe("one\nTWO\nthree\n");
  });

  it("keeps CRLF line endings and a leading BOM", async () => {
    const root = await makeRoot({ "crlf.txt": "a\r\nb\r\n", "bom.txt": "\uFEFFa\nb\n" });
    const tool = createEditTool(root);
    const edits = [{ oldText: "b", newText: "B" }];
    await tool.execute("call", { path: "crlf.txt", edits });
    await tool.execute("call", { path: "bom.txt", edits });
    expect(await readFile(path.join(root, "crlf.txt"), "utf-8")).toBe("a\r\nB\r\n");
    expect(await readFile(path.join(root, "bom.txt"), "utf-8")).toBe("\uFEFFa\nB\n");
  });

  it("normalizes the whole file when a match needs the fuzzy fallback", async () => {
    const root = await makeRoot({ "q.txt": "he said \u201Chello\u201D\n" });
    await createEditTool(root).execute("call", {
      path: "q.txt",
      edits: [{ oldText: 'he said "hello"', newText: 'he said "bye"' }],
    });
    expect(await readFile(path.join(root, "q.txt"), "utf-8")).toBe('he said "bye"\n');
  });

  it("rejects with pi's messages and leaves the file alone", async () => {
    const root = await makeRoot({ "doc.txt": doc, "dup.txt": "same\nmiddle\nsame\n" });
    const tool = createEditTool(root);
    const attempts: Array<
      [string, { path: string; edits: Array<{ oldText: string; newText: string }> }]
    > = [
      [
        "Edit tool input is invalid. edits must contain at least one replacement.",
        { path: "doc.txt", edits: [] },
      ],
      [
        "Could not find the exact text in doc.txt. The old text must match exactly including all whitespace and newlines.",
        { path: "doc.txt", edits: [{ oldText: "four", newText: "FOUR" }] },
      ],
      [
        "Found 2 occurrences of the text in dup.txt. The text must be unique. Please provide more context to make it unique.",
        { path: "dup.txt", edits: [{ oldText: "same", newText: "other" }] },
      ],
      [
        "oldText must not be empty in doc.txt.",
        { path: "doc.txt", edits: [{ oldText: "", newText: "x" }] },
      ],
      [
        "No changes made to doc.txt. The replacement produced identical content. This might indicate an issue with special characters or the text not existing as expected.",
        { path: "doc.txt", edits: [{ oldText: "two", newText: "two" }] },
      ],
      [
        "edits[0] and edits[1] overlap in doc.txt. Merge them into one edit or target disjoint regions.",
        {
          path: "doc.txt",
          edits: [
            { oldText: "one\ntwo", newText: "x" },
            { oldText: "two\nthree", newText: "y" },
          ],
        },
      ],
      [
        "Could not edit file: nope.txt. Error code: ENOENT.",
        { path: "nope.txt", edits: [{ oldText: "a", newText: "b" }] },
      ],
    ];
    for (const [message, args] of attempts) {
      await expect(tool.execute("call", args), message).rejects.toThrow(message);
    }
    expect(await readFile(path.join(root, "doc.txt"), "utf-8")).toBe(doc);
  });

  it("repairs arguments the model sent in an older shape", () => {
    const prepare = createEditTool(process.cwd()).prepareArguments;
    if (!prepare) {
      throw new Error("the edit tool has no prepareArguments");
    }
    const replacement = { oldText: "a", newText: "b" };
    expect(prepare({ path: "f.txt", edits: JSON.stringify([replacement]) })).toEqual({
      path: "f.txt",
      edits: [replacement],
    });
    expect(prepare({ path: "f.txt", oldText: "a", newText: "b" })).toEqual({
      path: "f.txt",
      edits: [replacement],
    });
    expect(prepare({ path: "f.txt", edits: [replacement], oldText: "c", newText: "d" })).toEqual({
      path: "f.txt",
      edits: [replacement, { oldText: "c", newText: "d" }],
    });
    // Not JSON: left for the validation below the schema
    expect(prepare({ path: "f.txt", edits: "[not json" })).toEqual({
      path: "f.txt",
      edits: "[not json",
    });
  });

  it("gives injected operations the resolved absolute path and the final content", async () => {
    const root = await makeRoot({ "doc.txt": doc });
    const calls: string[] = [];
    await createEditTool(root, {
      operations: {
        access: async (absolutePath) => {
          calls.push(`access ${absolutePath}`);
        },
        readFile: async (absolutePath) => {
          calls.push(`readFile ${absolutePath}`);
          return Buffer.from(doc);
        },
        writeFile: async (absolutePath, content) => {
          calls.push(`writeFile ${absolutePath} ${JSON.stringify(content)}`);
        },
      },
    }).execute("call", { path: "doc.txt", edits: [{ oldText: "two", newText: "TWO" }] });
    expect(calls).toEqual([
      `access ${root}/doc.txt`,
      `readFile ${root}/doc.txt`,
      `writeFile ${root}/doc.txt ${JSON.stringify("one\nTWO\nthree\n")}`,
    ]);
  });

  it("rejects with Operation aborted and skips the write when the signal fires during the read", async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    const tool = createEditTool(await makeRoot({ "doc.txt": doc }), {
      operations: {
        access: () => Promise.resolve(),
        readFile: async () => {
          controller.abort();
          return Buffer.from(doc);
        },
        writeFile: async () => {
          calls.push("writeFile");
        },
      },
    });
    await expect(
      tool.execute(
        "call",
        { path: "doc.txt", edits: [{ oldText: "two", newText: "TWO" }] },
        controller.signal,
      ),
    ).rejects.toThrow("Operation aborted");
    expect(calls).toEqual([]);
  });
});

describe("file mutation queue", () => {
  it("runs mutations of one file one after another", async () => {
    const file = path.join(await makeRoot(), "a.txt");
    await expectSerialized(file, file);
  });

  it("runs mutations of different files in parallel", async () => {
    const root = await makeRoot();
    const events: string[] = [];
    let releaseFirst: () => void = () => {};
    const first = withFileMutationQueue(path.join(root, "a.txt"), async () => {
      events.push("first start");
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
    });
    const second = withFileMutationQueue(path.join(root, "b.txt"), async () => {
      events.push("second start");
    });
    await until(() => events.length > 1);
    releaseFirst();
    await Promise.all([first, second]);
  });

  it("queues behind a symlink to the same file, and behind a file that does not exist yet", async () => {
    const root = await makeRoot({ "real.txt": "x" });
    await symlink(path.join(root, "real.txt"), path.join(root, "alias.txt"));
    await expectSerialized(path.join(root, "real.txt"), path.join(root, "alias.txt"));
    await expectSerialized(path.join(root, "new.txt"), path.join(root, "new.txt"));
  });

  it("lets the next mutation run when a mutation fails", async () => {
    const file = path.join(await makeRoot(), "a.txt");
    const failing = withFileMutationQueue(file, async () => {
      throw new Error("boom");
    });
    await expect(failing).rejects.toThrow("boom");
    expect(await withFileMutationQueue(file, async () => "next")).toBe("next");
  });
});

describe("path helpers of the file tools", () => {
  it("drop a leading @ and normalize unicode spaces", () => {
    expect(expandPath("@a\u00A0b.txt")).toBe("a b.txt");
    expect(expandPath("plain.txt")).toBe("plain.txt");
    expect(expandPath("~/x")).toBe(path.join(homedir(), "x"));
  });

  it("resolve relative paths against the working directory and keep absolute ones", () => {
    expect(resolveToCwd("a.txt", "/base")).toBe("/base/a.txt");
    expect(resolveToCwd("@sub/a.txt", "/base")).toBe("/base/sub/a.txt");
    expect(resolveToCwd("/abs/a.txt", "/base")).toBe("/abs/a.txt");
    expect(resolveToCwd("~/x", "/base")).toBe(path.join(homedir(), "x"));
  });

  it("find a file whose name differs in quote style, Unicode form or the space before AM/PM", async () => {
    const root = await makeRoot({
      "Capture d\u2019\u00E9cran.png": "right single quote",
      "\u0065\u0301.txt": "decomposed e",
      "French d\u2019e\u0301cran.png": "both",
      "Shot 3\u202FPM.png": "narrow no-break space",
    });
    const found: Array<[query: string, onDisk: string]> = [
      ["Capture d'\u00E9cran.png", "Capture d\u2019\u00E9cran.png"],
      ["\u00E9.txt", "\u0065\u0301.txt"],
      ["French d'\u00E9cran.png", "French d\u2019e\u0301cran.png"],
      ["Shot 3 PM.png", "Shot 3\u202FPM.png"],
    ];
    for (const [query, onDisk] of found) {
      const expected = path.join(root, onDisk);
      // On a filesystem that folds Unicode normalization (macOS APFS default)
      // the query's own spelling already addresses the file, so the resolver
      // returns it verbatim instead of the on-disk variant spelling. The
      // returned path must still address the existing file, and its NFC form
      // must name exactly the file on disk — on a normalization-sensitive
      // filesystem (Linux) those two assertions together imply the byte-exact
      // on-disk path.
      const sync = resolveReadPath(query, root);
      expect(sync.normalize("NFC"), `${query} sync`).toBe(expected.normalize("NFC"));
      expect(existsSync(sync), `${query} sync exists`).toBe(true);
      const asyncFound = await resolveReadPathAsync(query, root);
      expect(asyncFound.normalize("NFC"), `${query} async`).toBe(expected.normalize("NFC"));
      expect(await pathExists(asyncFound), `${query} async exists`).toBe(true);
    }
    const missing = path.join(root, "missing.txt");
    expect(resolveReadPath("missing.txt", root)).toBe(missing);
    expect(await resolveReadPathAsync("missing.txt", root)).toBe(missing);
  });
});
