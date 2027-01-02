import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_STORE_VERSION } from "./auth-profiles/constants.js";

vi.mock("../plugins/provider-runtime.js", () => ({
  resolveExternalAuthProfilesWithPlugins: () => [],
}));

let clearRuntimeAuthProfileStoreSnapshots: typeof import("./auth-profiles.js").clearRuntimeAuthProfileStoreSnapshots;
let ensureAuthProfileStore: typeof import("./auth-profiles.js").ensureAuthProfileStore;

async function loadFreshAuthProfilesModuleForTest() {
  vi.resetModules();
  ({ clearRuntimeAuthProfileStoreSnapshots, ensureAuthProfileStore } =
    await import("./auth-profiles.js"));
}

function withAgentDirEnv(prefix: string, run: (agentDir: string) => void | Promise<void>) {
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const previousAgentDir = process.env.KAIJIBOT_AGENT_DIR;
  const previousPiAgentDir = process.env.PI_CODING_AGENT_DIR;
  try {
    process.env.KAIJIBOT_AGENT_DIR = agentDir;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    return run(agentDir);
  } finally {
    if (previousAgentDir === undefined) {
      delete process.env.KAIJIBOT_AGENT_DIR;
    } else {
      process.env.KAIJIBOT_AGENT_DIR = previousAgentDir;
    }
    if (previousPiAgentDir === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousPiAgentDir;
    }
    fs.rmSync(agentDir, { recursive: true, force: true });
  }
}

function writeAuthStore(agentDir: string, key: string) {
  const authPath = path.join(agentDir, "auth-profiles.json");
  fs.writeFileSync(
    authPath,
    `${JSON.stringify(
      {
        version: AUTH_STORE_VERSION,
        profiles: {
          "openai:default": {
            type: "api_key",
            provider: "openai",
            key,
          },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  return authPath;
}

// The cache is keyed on the two auth files' mtimes alone: since 2027-01-02 nothing syncs from a
// vendor CLI's credential files, so there is no time-based re-read either.
describe("auth profile store cache", () => {
  beforeEach(async () => {
    await loadFreshAuthProfilesModuleForTest();
  });

  afterEach(() => {
    vi.useRealTimers();
    clearRuntimeAuthProfileStoreSnapshots();
    vi.clearAllMocks();
  });

  it("serves the cached store while auth-profiles.json's mtime is unchanged, and rereads when it moves", async () => {
    await withAgentDirEnv("kaijibot-auth-store-cache-", (agentDir) => {
      const authPath = writeAuthStore(agentDir, "sk-test-1");
      // A whole-second mtime: utimesSync writes Date values at millisecond precision, and the
      // cache compares what stat returns — an mtime left from the write would not come back
      // exactly and every call would reread.
      const settled = new Date(Math.floor((Date.now() - 5_000) / 1000) * 1000);
      fs.utimesSync(authPath, settled, settled);

      const first = ensureAuthProfileStore(agentDir);
      expect(first.profiles["openai:default"]).toMatchObject({ key: "sk-test-1" });

      // New bytes under the same mtime: the cache cannot know, and does not reread.
      writeAuthStore(agentDir, "sk-test-2");
      fs.utimesSync(authPath, settled, settled);
      const cached = ensureAuthProfileStore(agentDir);
      expect(cached.profiles["openai:default"]).toMatchObject({ key: "sk-test-1" });

      // A moved mtime rereads.
      const bumped = new Date(settled.getTime() + 2_000);
      fs.utimesSync(authPath, bumped, bumped);
      const reloaded = ensureAuthProfileStore(agentDir);
      expect(reloaded.profiles["openai:default"]).toMatchObject({ key: "sk-test-2" });
    });
  });

  it("keeps a store built without a file until a file appears", () => {
    withAgentDirEnv("kaijibot-auth-store-missing-", (agentDir) => {
      const none = ensureAuthProfileStore(agentDir);
      expect(none.profiles["openai:default"]).toBeUndefined();

      writeAuthStore(agentDir, "sk-created");
      const created = ensureAuthProfileStore(agentDir);
      expect(created.profiles["openai:default"]).toMatchObject({ key: "sk-created" });
    });
  });
});
