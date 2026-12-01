import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TRIPWIRE_ERROR_NAME, TRIPWIRE_MARKER, installWriteTripwire, isUnder } from "./tripwire.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A scratch tree: `real` stands in for the real state directory, `other` for anywhere else. */
function scratch(): { root: string; real: string; other: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "eval-tripwire-"));
  dirs.push(root);
  const real = path.join(root, "real");
  const other = path.join(root, "other");
  fs.mkdirSync(real);
  fs.mkdirSync(other);
  return { root, real, other };
}

function refused(action: () => unknown): void {
  let caught: unknown;
  try {
    action();
  } catch (error) {
    caught = error;
  }
  expect(caught, "the write was not refused").toBeInstanceOf(Error);
  expect((caught as Error).name).toBe(TRIPWIRE_ERROR_NAME);
  expect((caught as Error).message).toContain(TRIPWIRE_MARKER);
}

describe("isUnder", () => {
  it("is true for the root itself and for paths below it only", () => {
    expect(isUnder("/home/u/.kaijibot", "/home/u/.kaijibot")).toBe(true);
    expect(isUnder("/home/u/.kaijibot/sessions/a.jsonl", "/home/u/.kaijibot")).toBe(true);
    expect(isUnder("/home/u/.kaijibot-other/a", "/home/u/.kaijibot")).toBe(false);
    expect(isUnder("/home/u", "/home/u/.kaijibot")).toBe(false);
  });

  it("resolves relative and dotted paths before comparing", () => {
    expect(isUnder("/home/u/.kaijibot/../.kaijibot/x", "/home/u/.kaijibot")).toBe(true);
  });
});

describe("installWriteTripwire", () => {
  it("refuses every kind of write under the protected directory and allows the rest", () => {
    const { root, real, other } = scratch();
    const refusals: string[] = [];
    const uninstall = installWriteTripwire(real, (target) => refusals.push(target));
    try {
      fs.writeFileSync(path.join(other, "note.txt"), "fine");
      fs.mkdirSync(path.join(other, "sub"));
      fs.mkdirSync(path.join(root, "real-2"));
      fs.writeFileSync(path.join(root, "real-2", "b.txt"), "fine"); // a sibling with the same prefix

      refused(() => fs.writeFileSync(path.join(real, "a.txt"), "x"));
      refused(() => fs.appendFileSync(path.join(real, "log"), "x"));
      refused(() => fs.mkdirSync(path.join(real, "sub")));
      refused(() => fs.renameSync(path.join(other, "note.txt"), path.join(real, "moved.txt")));
      refused(() => fs.copyFileSync(path.join(other, "note.txt"), path.join(real, "copy.txt")));
      refused(() => fs.rmSync(real, { recursive: true }));
      refused(() => fs.unlinkSync(real));
      refused(() => fs.truncateSync(real));
      refused(() => fs.chmodSync(real, 0o700));
      refused(() => fs.symlinkSync(other, path.join(real, "link")));
      refused(() => fs.openSync(path.join(real, "handle"), "w"));
      refused(() => fs.openSync(path.join(real, "handle"), "r+"));
      refused(() => fs.createWriteStream(path.join(real, "stream.txt")));
      refused(() => fs.mkdtempSync(path.join(real, "tmp-")));
      refused(() => fs.writeFileSync(real, "x"));
    } finally {
      uninstall();
    }
    expect(refusals).toHaveLength(15);
    expect(fs.existsSync(path.join(other, "note.txt"))).toBe(true);
    expect(fs.existsSync(path.join(root, "real-2", "b.txt"))).toBe(true);
    expect(fs.readdirSync(real)).toEqual([]);
  });

  it("covers the promise and callback spellings", async () => {
    const { real, other } = scratch();
    const uninstall = installWriteTripwire(real, () => {});
    try {
      await fs.promises.writeFile(path.join(other, "p.txt"), "fine");
      await expect(fs.promises.writeFile(path.join(real, "p.txt"), "x")).rejects.toThrow(
        TRIPWIRE_MARKER,
      );
      await expect(fs.promises.mkdir(path.join(real, "pd"))).rejects.toThrow(TRIPWIRE_MARKER);
      await expect(fs.promises.open(path.join(real, "ph"), "a")).rejects.toThrow(TRIPWIRE_MARKER);
      await expect(
        new Promise<void>((resolve, reject) => {
          fs.writeFile(path.join(real, "cb.txt"), "x", (error) =>
            error === null ? resolve() : reject(error),
          );
        }),
      ).rejects.toThrow(TRIPWIRE_MARKER);
      // Reading and read-only opens are not touched.
      fs.writeFileSync(path.join(other, "source.txt"), "read me");
      expect(fs.readFileSync(path.join(other, "source.txt"), "utf8")).toBe("read me");
      const handle = fs.openSync(other, "r");
      fs.closeSync(handle);
    } finally {
      uninstall();
    }
  });

  it("lets writes through again once uninstalled", () => {
    const { real } = scratch();
    const uninstall = installWriteTripwire(real, () => {});
    uninstall();
    fs.writeFileSync(path.join(real, "after.txt"), "fine");
    expect(fs.readFileSync(path.join(real, "after.txt"), "utf8")).toBe("fine");
  });

  it("announces each refused path", () => {
    const { real } = scratch();
    const seen: string[] = [];
    const uninstall = installWriteTripwire(real, (target) => seen.push(target));
    try {
      try {
        fs.writeFileSync(path.join(real, "x.txt"), "x");
      } catch {
        // The refusal is the point; the path is what this test reads.
      }
    } finally {
      uninstall();
    }
    expect(seen).toEqual([path.join(real, "x.txt")]);
  });
});
