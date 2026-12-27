import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { removeTempDir, testOnlyResolveAuthTokenForSignature } from "./test-helpers.server.js";

describe("removeTempDir", () => {
  it("waits for a writer that is still creating files in the directory", async () => {
    // A run the test has just aborted goes on writing its transcript into its directory: the
    // removal lists the directory, the writer creates a file, and rmdir reports ENOTEMPTY.
    // Enough files keep one removal attempt busy after it has listed the directory, which is
    // where a late file lands.
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-remove-temp-dir-"));
    await Promise.all(
      Array.from({ length: 500 }, (_, i) => fs.writeFile(path.join(dir, `f${i}`), "x")),
    );
    let written = 0;
    const writer = setInterval(() => {
      void fs.writeFile(path.join(dir, `late-${written++}`), "x").catch(() => {});
    }, 1);
    const stopper = setTimeout(() => clearInterval(writer), 300);

    try {
      await removeTempDir(dir);
      await expect(fs.stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      clearInterval(writer);
      clearTimeout(stopper);
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 20 });
    }
  });

  it("tolerates a directory that is already gone", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-remove-temp-dir-"));
    await fs.rmdir(dir);

    await expect(removeTempDir(dir)).resolves.toBeUndefined();
  });
});

describe("testOnlyResolveAuthTokenForSignature", () => {
  it("matches connect auth precedence for bootstrap tokens", () => {
    expect(
      testOnlyResolveAuthTokenForSignature({
        token: undefined,
        bootstrapToken: "bootstrap-token",
        deviceToken: "device-token",
      }),
    ).toBe("bootstrap-token");
  });

  it("still prefers the shared token when present", () => {
    expect(
      testOnlyResolveAuthTokenForSignature({
        token: "shared-token",
        bootstrapToken: "bootstrap-token",
        deviceToken: "device-token",
      }),
    ).toBe("shared-token");
  });
});
