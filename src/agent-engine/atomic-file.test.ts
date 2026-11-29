/**
 * `replaceFileContentSync` on its own: the readers of the settings files and
 * `auth.json` see either the old text or the new one, never half of it.
 */

import { existsSync } from "node:fs";
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { replaceFileContentSync } from "./atomic-file.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "kaijibot-atomic-file-"));
  roots.push(root);
  return root;
}

describe("replaceFileContentSync", () => {
  it("replaces the content and leaves no temporary file beside it", async () => {
    const root = await makeRoot();
    const file = path.join(root, "state.json");
    await writeFile(file, "old text");

    replaceFileContentSync(file, "new text");

    expect(await readFile(file, "utf-8")).toBe("new text");
    expect(await readdir(root)).toEqual(["state.json"]);
  });

  it("creates a file that does not exist yet", async () => {
    const root = await makeRoot();
    const file = path.join(root, "created.json");

    replaceFileContentSync(file, "{}");

    expect(await readFile(file, "utf-8")).toBe("{}");
    expect(await readdir(root)).toEqual(["created.json"]);
  });

  it("keeps the mode of a file that already exists", async () => {
    const root = await makeRoot();
    const file = path.join(root, "auth.json");
    await writeFile(file, "{}");
    await chmod(file, 0o600);

    replaceFileContentSync(file, '{"a":1}');

    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(existsSync(`${file}.tmp`)).toBe(false);
    expect(await readdir(root)).toEqual(["auth.json"]);
  });
});
