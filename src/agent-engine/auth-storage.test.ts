/**
 * The engine's auth storage on its own: the answers both engines share are
 * pinned against pi in `auth-storage-reference.test.ts`, which retires with the
 * loop-layer packages. This file stays.
 */

import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthStorage,
  type AuthCredential,
  type AuthStorageBackend,
  type AuthStorageData,
  FileAuthStorageBackend,
} from "./auth-storage.js";
import { clearConfigValueCache } from "./resolve-config-value.js";

const SET_VAR = "KAIJIBOT_AUTH_STORAGE_UNIT_SET";
const UNSET_VAR = "KAIJIBOT_AUTH_STORAGE_UNIT_UNSET";
/** A provider pi-ai reads `GROQ_API_KEY` for. */
const ENV_PROVIDER = "groq";
const ENV_PROVIDER_KEY_VAR = "GROQ_API_KEY";

const roots: string[] = [];
const savedEnv: Array<[string, string | undefined]> = [];

function setEnv(name: string, value: string | undefined): void {
  savedEnv.push([name, process.env[name]]);
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

beforeEach(() => {
  setEnv(SET_VAR, "resolved");
  setEnv(UNSET_VAR, undefined);
  setEnv(ENV_PROVIDER_KEY_VAR, "env-groq-key");
});

afterEach(async () => {
  vi.useRealTimers();
  // Newest save first, so a variable saved twice ends at its original value.
  for (const [name, value] of savedEnv.splice(0).toReversed()) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  clearConfigValueCache();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeAuthPath(name = "auth.json"): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "kaijibot-auth-storage-unit-"));
  roots.push(root);
  return path.join(root, name);
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
}

describe("AuthStorage.inMemory", () => {
  it("holds credentials per provider", () => {
    const storage = AuthStorage.inMemory({ openai: { type: "api_key", key: "k" } });

    expect(storage.list()).toEqual(["openai"]);
    expect(storage.has("openai")).toBe(true);
    expect(storage.hasAuth("openai")).toBe(true);
    expect(storage.get("openai")).toEqual({ type: "api_key", key: "k" });
    expect(storage.get("nope")).toBeUndefined();

    const credential: AuthCredential = { type: "api_key", key: "k2" };
    storage.set("nope", credential);
    expect(storage.list().toSorted()).toEqual(["nope", "openai"]);
    storage.remove("nope");
    expect(storage.list()).toEqual(["openai"]);
    // The copy `getAll` returns is not the storage
    const all: AuthStorageData = storage.getAll();
    delete all.openai;
    expect(storage.list()).toEqual(["openai"]);
    expect(storage.drainErrors()).toEqual([]);
  });

  it("resolves a key through the sources in order", async () => {
    const storage = AuthStorage.inMemory({
      openai: { type: "api_key", key: "stored" },
      templated: { type: "api_key", key: `$${SET_VAR}` },
      missing: { type: "api_key", key: `$${UNSET_VAR}` },
      command: { type: "api_key", key: "!echo command-key" },
      anthropic: {
        type: "oauth",
        access: "oauth-access",
        refresh: "oauth-refresh",
        expires: Date.now() + 3_600_000,
      },
    });

    expect([
      await storage.getApiKey("openai"),
      await storage.getApiKey("templated"),
      await storage.getApiKey("missing"),
      await storage.getApiKey("command"),
      await storage.getApiKey("anthropic"),
      await storage.getApiKey(ENV_PROVIDER),
      await storage.getApiKey("nothing"),
    ]).toEqual([
      "stored",
      "resolved",
      undefined,
      "command-key",
      "oauth-access",
      "env-groq-key",
      undefined,
    ]);

    // A runtime key outranks the stored one
    storage.setRuntimeApiKey("openai", "runtime");
    expect(await storage.getApiKey("openai")).toBe("runtime");
    expect(storage.hasAuth("openai")).toBe(true);
    storage.removeRuntimeApiKey("openai");
    expect(await storage.getApiKey("openai")).toBe("stored");

    // The fallback resolver is last, and only when asked for
    storage.setFallbackResolver((provider) => (provider === "custom" ? "fallback" : undefined));
    expect(await storage.getApiKey("custom")).toBe("fallback");
    expect(await storage.getApiKey("custom", { includeFallback: false })).toBeUndefined();
    expect(storage.hasAuth("custom")).toBe(true);
    expect(await storage.getApiKey(ENV_PROVIDER, { includeFallback: false })).toBe("env-groq-key");
  });

  it("names the source that would answer a provider", () => {
    const storage = AuthStorage.inMemory({ openai: { type: "api_key", key: "stored" } });
    storage.setRuntimeApiKey("anthropic", "runtime");

    expect(storage.getAuthStatus("openai")).toEqual({ configured: true, source: "stored" });
    expect(storage.getAuthStatus("anthropic")).toEqual({
      configured: false,
      source: "runtime",
      label: "--api-key",
    });
    expect(storage.getAuthStatus(ENV_PROVIDER)).toEqual({
      configured: false,
      source: "environment",
      label: ENV_PROVIDER_KEY_VAR,
    });
    storage.setFallbackResolver((provider) => (provider === "custom" ? "fallback" : undefined));
    expect(storage.getAuthStatus("custom")).toEqual({
      configured: false,
      source: "fallback",
      label: "custom provider config",
    });
    expect(storage.getAuthStatus("nothing")).toEqual({ configured: false });
  });

  it("logs a provider out by dropping its credential", () => {
    const storage = AuthStorage.inMemory({ anthropic: { type: "api_key", key: "k" } });

    storage.logout("anthropic");

    expect(storage.list()).toEqual([]);
  });

  it("reads and writes through a backend it is given", () => {
    let text: string | undefined;
    const backend: AuthStorageBackend = {
      withLock: (fn) => {
        const { result, next } = fn(text);
        if (next !== undefined) {
          text = next;
        }
        return result;
      },
      withLockAsync: async (fn) => {
        const { result, next } = await fn(text);
        if (next !== undefined) {
          text = next;
        }
        return result;
      },
    };
    const storage = AuthStorage.fromStorage(backend);
    storage.set("openai", { type: "api_key", key: "k" });

    expect(text).toBe('{\n  "openai": {\n    "type": "api_key",\n    "key": "k"\n  }\n}');
    expect(AuthStorage.fromStorage(backend).list()).toEqual(["openai"]);
  });
});

describe("AuthStorage.create", () => {
  it("creates the file and its directory, private, and persists changes", async () => {
    const authPath = await makeAuthPath("nested/dir/auth.json");
    const storage = AuthStorage.create(authPath);

    expect(await readFile(authPath, "utf-8")).toBe("{}");
    expect((await stat(authPath)).mode & 0o777).toBe(0o600);

    storage.set("openai", { type: "api_key", key: "stored" });
    expect(await readFile(authPath, "utf-8")).toBe(
      '{\n  "openai": {\n    "type": "api_key",\n    "key": "stored"\n  }\n}',
    );
    expect(await readdir(path.dirname(authPath))).toEqual(["auth.json"]);

    const other = AuthStorage.create(authPath);
    expect(await other.getApiKey("openai")).toBe("stored");
    other.remove("openai");
    expect(await readFile(authPath, "utf-8")).toBe("{}");
    storage.reload();
    expect(storage.list()).toEqual([]);
  });

  it("keeps a file it cannot parse and holds changes in memory only", async () => {
    const authPath = await makeAuthPath();
    await writeFile(authPath, "{not json");
    const storage = AuthStorage.create(authPath);

    const errors = storage.drainErrors();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(SyntaxError);
    expect(storage.drainErrors()).toEqual([]);

    storage.set("openai", { type: "api_key", key: "k" });
    expect(storage.list()).toEqual(["openai"]);
    expect(await storage.getApiKey("openai")).toBe("k");
    expect(await readFile(authPath, "utf-8")).toBe("{not json");
  });

  it("records a held lock instead of throwing, and leaves the file alone", async () => {
    const authPath = await makeAuthPath();
    const storage = AuthStorage.create(authPath);
    await mkdir(`${authPath}.lock`);

    storage.set("openai", { type: "api_key", key: "k" });

    const errors = storage.drainErrors();
    expect(errors.map((error) => [errorCode(error), error.message])).toEqual([
      ["ELOCKED", "Lock file is already being held"],
    ]);
    expect(storage.list()).toEqual(["openai"]);
    expect(await readFile(authPath, "utf-8")).toBe("{}");
    expect(existsSync(`${authPath}.lock`)).toBe(true);
  });

  it("takes over an abandoned lock", async () => {
    const authPath = await makeAuthPath();
    const storage = AuthStorage.create(authPath);
    const lockDir = `${authPath}.lock`;
    await mkdir(lockDir);
    const abandoned = new Date(Date.now() - 120_000);
    await utimes(lockDir, abandoned, abandoned);

    storage.set("openai", { type: "api_key", key: "k" });

    expect(storage.drainErrors()).toEqual([]);
    expect(existsSync(lockDir)).toBe(false);
    expect(await readFile(authPath, "utf-8")).toBe(
      '{\n  "openai": {\n    "type": "api_key",\n    "key": "k"\n  }\n}',
    );
  });
});

describe("FileAuthStorageBackend", () => {
  it("reads and writes under a lock it releases", async () => {
    const authPath = await makeAuthPath();
    const backend = new FileAuthStorageBackend(authPath);

    const seen = backend.withLock((current) => {
      expect(current).toBe("{}");
      return { result: current?.length, next: '{"a":1}' };
    });

    expect(seen).toBe(2);
    expect(await readFile(authPath, "utf-8")).toBe('{"a":1}');
    expect(await readdir(path.dirname(authPath))).toEqual(["auth.json"]);
    expect((await stat(authPath)).mode & 0o777).toBe(0o600);
  });

  it("writes a file back at 0600 whatever mode it had", async () => {
    const authPath = await makeAuthPath();
    await writeFile(authPath, "{}");
    await chmod(authPath, 0o644);

    new FileAuthStorageBackend(authPath).withLock(() => ({ result: undefined, next: '{"a":1}' }));

    expect((await stat(authPath)).mode & 0o777).toBe(0o600);
  });

  it("waits for a held lock, then runs under it", async () => {
    const authPath = await makeAuthPath();
    const backend = new FileAuthStorageBackend(authPath);
    const lockDir = `${authPath}.lock`;
    await mkdir(path.dirname(authPath), { recursive: true });
    await mkdir(lockDir);
    setTimeout(() => void rm(lockDir, { recursive: true }), 250);

    const length = await backend.withLockAsync(async (current) => ({
      result: current?.length ?? 0,
      next: '{"a":1}',
    }));

    expect(length).toBe(2);
    expect(await readFile(authPath, "utf-8")).toBe('{"a":1}');
    expect(existsSync(lockDir)).toBe(false);
  });

  it("tells its holder when the lock was lost while it ran", async () => {
    vi.useFakeTimers();
    const authPath = await makeAuthPath();
    const backend = new FileAuthStorageBackend(authPath);
    await mkdir(path.dirname(authPath), { recursive: true });

    const held = backend.withLockAsync(async () => {
      // Another process removes the lock directory while the holder works; the
      // holder notices at its next refresh, half the stale window later
      await rm(`${authPath}.lock`, { recursive: true, force: true });
      await vi.advanceTimersByTimeAsync(15_100);
      // Real timers again, and a real tick, for the refresh's stat to return
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { result: "ran", next: '{"a":1}' };
    });

    await expect(held).rejects.toThrow(/ENOENT|compromised/u);
    expect(await readFile(authPath, "utf-8")).toBe("{}");
  });
});
