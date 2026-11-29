/**
 * The engine's auth storage against the real one (pi-coding-agent 0.79.4).
 *
 * pi is the reference for as long as it is installed: both storages get the
 * same files and calls, and must answer the same way and leave the same files
 * behind. This file retires together with the loop-layer packages;
 * `auth-storage.test.ts` then keeps the engine's own behavior pinned.
 */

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
import { findEnvKeys } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import {
  AuthStorage as PiAuthStorage,
  FileAuthStorageBackend as PiFileAuthStorageBackend,
} from "../agents/pi-embedded-runner/pi-reference.test-support.js";
import {
  AuthStorage,
  type AuthCredential,
  type AuthStorageData,
  type AuthStorageLike,
  FileAuthStorageBackend,
} from "./auth-storage.js";
import { clearConfigValueCache } from "./resolve-config-value.js";

/** Either engine's storage or file backend, limited to what the comparison calls. */
type AnyAuthStorage = AuthStorageLike;
type AnyFileBackend = {
  withLock<T>(fn: (current: string | undefined) => { result: T; next?: string }): T;
  withLockAsync<T>(
    fn: (current: string | undefined) => Promise<{ result: T; next?: string }>,
  ): Promise<T>;
};

type Factories = {
  inMemory: (data?: AuthStorageData) => AnyAuthStorage;
  create: (authPath: string) => AnyAuthStorage;
  fileBackend: (authPath: string) => AnyFileBackend;
};

const factories: Record<"engine" | "pi", Factories> = {
  engine: {
    inMemory: (data) => AuthStorage.inMemory(data),
    create: (authPath) => AuthStorage.create(authPath),
    fileBackend: (authPath) => new FileAuthStorageBackend(authPath),
  },
  pi: {
    inMemory: (data) => PiAuthStorage.inMemory(data),
    create: (authPath) => PiAuthStorage.create(authPath),
    fileBackend: (authPath) => new PiFileAuthStorageBackend(authPath),
  },
};

const SET_VAR = "KAIJIBOT_AUTH_STORAGE_REFERENCE_SET";
const UNSET_VAR = "KAIJIBOT_AUTH_STORAGE_REFERENCE_UNSET";
/** A provider pi-ai reads an environment variable for; the variable is pi-ai's own table. */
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

afterEach(async () => {
  // Newest save first: a variable saved twice (set, then set again by the
  // test) must end at its value before the first save, not the one between.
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

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "kaijibot-auth-storage-reference-"));
  roots.push(root);
  return root;
}

/** pi-ai names the variables of a provider only once one is set. */
function envProviderKeyVar(): string {
  setEnv(ENV_PROVIDER_KEY_VAR, "env-groq-key");
  expect(findEnvKeys(ENV_PROVIDER)).toEqual([ENV_PROVIDER_KEY_VAR]);
  return ENV_PROVIDER_KEY_VAR;
}

/**
 * Runs a scenario on both storages and returns the engine's answer once it
 * matches pi's.
 */
async function expectSame(
  run: (storage: AnyAuthStorage) => unknown | Promise<unknown>,
  setup?: () => AuthStorageData,
): Promise<void> {
  const data = setup?.();
  const engine = await run(factories.engine.inMemory(data));
  const pi = await run(factories.pi.inMemory(data));
  expect(engine).toEqual(pi);
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
}

describe("in-memory credentials", () => {
  it("holds, lists and drops credentials the same way", async () => {
    const credential: AuthCredential = { type: "api_key", key: "stored-openai" };
    await expectSame(async (storage) => {
      const before = {
        list: storage.list(),
        has: storage.has("openai"),
        get: storage.get("openai"),
        all: storage.getAll(),
        auth: storage.hasAuth("openai"),
      };
      storage.set("openai", credential);
      const after = {
        list: storage.list(),
        has: storage.has("openai"),
        get: storage.get("openai"),
        all: storage.getAll(),
        auth: storage.hasAuth("openai"),
      };
      storage.remove("openai");
      const removed = {
        list: storage.list(),
        has: storage.has("openai"),
        get: storage.get("openai"),
        all: storage.getAll(),
        auth: storage.hasAuth("openai"),
      };
      storage.logout("openai");
      return { before, after, removed, logoutAgain: storage.list() };
    });
  });

  it("answers getApiKey through the same chain of sources", async () => {
    setEnv(SET_VAR, "resolved");
    setEnv(UNSET_VAR, undefined);
    const envKeyVar = envProviderKeyVar();
    setEnv(envKeyVar, "env-groq-key");
    await expectSame(
      async (storage) => {
        storage.setFallbackResolver((provider) =>
          provider === "custom" ? "fallback-key" : undefined,
        );
        const stored = await Promise.all(
          [
            "openai",
            "templated",
            "missing-template",
            "command",
            "anthropic",
            ENV_PROVIDER,
            "nothing",
            "custom",
          ].map(async (provider) => [provider, await storage.getApiKey(provider)] as const),
        );
        const withoutFallback = await storage.getApiKey("custom", { includeFallback: false });
        const envWithoutFallback = await storage.getApiKey(ENV_PROVIDER, {
          includeFallback: false,
        });

        storage.setRuntimeApiKey("openai", "runtime-openai");
        const overridden = await storage.getApiKey("openai");
        const overrideStatus = storage.getAuthStatus("openai");
        storage.removeRuntimeApiKey("openai");
        const restored = await storage.getApiKey("openai");
        return {
          stored,
          withoutFallback,
          envWithoutFallback,
          overridden,
          overrideStatus,
          restored,
        };
      },
      () => ({
        openai: { type: "api_key", key: "stored-openai" },
        templated: { type: "api_key", key: `$${SET_VAR}` },
        "missing-template": { type: "api_key", key: `$${UNSET_VAR}` },
        command: { type: "api_key", key: "!echo command-key" },
        anthropic: {
          type: "oauth",
          access: "oauth-access",
          refresh: "oauth-refresh",
          expires: Date.now() + 3_600_000,
        },
      }),
    );
    // The chain, spelled out, so the answer is not only "the same as pi"
    const engine = factories.engine.inMemory({ openai: { type: "api_key", key: "stored" } });
    engine.setFallbackResolver((provider) => (provider === "custom" ? "fallback-key" : undefined));
    expect([
      await engine.getApiKey("custom"),
      await engine.getApiKey("custom", { includeFallback: false }),
      await engine.getApiKey("openai"),
      await engine.getApiKey("anthropic"),
    ]).toEqual(["fallback-key", undefined, "stored", undefined]);
  });

  it("tells which source would answer a provider, without resolving it", async () => {
    const envKeyVar = envProviderKeyVar();
    await expectSame(
      (storage) => {
        const stored = storage.getAuthStatus("openai");
        storage.setRuntimeApiKey("anthropic", "runtime");
        const runtime = storage.getAuthStatus("anthropic");
        const env = storage.getAuthStatus(ENV_PROVIDER);
        storage.setFallbackResolver((provider) =>
          provider === "custom" ? "fallback-key" : undefined,
        );
        const fallback = storage.getAuthStatus("custom");
        return {
          stored,
          runtime,
          env,
          envLabelIsPis: env.label === envKeyVar,
          fallback,
          unknown: storage.getAuthStatus("nothing"),
        };
      },
      () => ({ openai: { type: "api_key", key: "stored-openai" } }),
    );
  });

  it("refuses a login to an unknown OAuth provider with the same message", async () => {
    await expectSame(async (storage) => {
      const callbacks = {
        onAuth: () => {},
        onDeviceCode: () => {},
        onPrompt: async () => "",
        onSelect: async () => undefined,
      };
      return await storage.login("no-such-provider", callbacks).then(
        () => "logged in",
        (error: Error) => error.message,
      );
    });
  });
});

describe("credentials in auth.json", () => {
  const credential: AuthCredential = { type: "api_key", key: "stored-openai" };

  it("creates the file and its directory with pi's modes", async () => {
    const root = await makeRoot();
    const answers: unknown[] = [];
    for (const name of ["engine", "pi"] as const) {
      const authPath = path.join(root, name, "nested", "auth.json");
      factories[name].create(authPath);
      answers.push({
        text: await readFile(authPath, "utf-8"),
        mode: (await stat(authPath)).mode & 0o777,
        dirMode: (await stat(path.dirname(authPath))).mode & 0o777,
        entries: await readdir(path.dirname(authPath)),
      });
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({ text: "{}", mode: 0o600 });
  });

  it("persists every change as pi writes it, and another instance reads it", async () => {
    const root = await makeRoot();
    const answers: unknown[] = [];
    for (const name of ["engine", "pi"] as const) {
      const authPath = path.join(root, name, "auth.json");
      const storage = factories[name].create(authPath);
      storage.set("openai", credential);
      const afterSet = await readFile(authPath, "utf-8");
      const mode = (await stat(authPath)).mode & 0o777;
      const other = factories[name].create(authPath);
      const seenByOther = await other.getApiKey("openai");
      other.remove("openai");
      const afterRemove = await readFile(authPath, "utf-8");
      storage.reload();
      answers.push({
        afterSet,
        mode,
        seenByOther,
        afterRemove,
        reloaded: storage.list(),
        lockLeft: (await readdir(path.dirname(authPath))).filter((entry) => entry.includes("lock")),
        errors: storage.drainErrors().map((error) => error.message),
      });
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({
      afterSet: '{\n  "openai": {\n    "type": "api_key",\n    "key": "stored-openai"\n  }\n}',
      mode: 0o600,
      seenByOther: "stored-openai",
      afterRemove: "{}",
      reloaded: [],
    });
  });

  it("keeps a file it cannot parse, reports it, and holds changes in memory only", async () => {
    const root = await makeRoot();
    const answers: unknown[] = [];
    for (const name of ["engine", "pi"] as const) {
      const authPath = path.join(root, name, "auth.json");
      await mkdir(path.dirname(authPath), { recursive: true });
      await writeFile(authPath, "{not json");
      const storage = factories[name].create(authPath);
      const errors = storage.drainErrors().map((error) => ({
        name: error.name,
        message: error.message,
        code: errorCode(error),
      }));
      const secondDrain = storage.drainErrors();
      storage.set("openai", credential);
      answers.push({
        errors,
        secondDrain,
        list: storage.list(),
        text: await readFile(authPath, "utf-8"),
        apiKey: await storage.getApiKey("openai"),
      });
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({
      secondDrain: [],
      list: ["openai"],
      text: "{not json",
      apiKey: "stored-openai",
    });
  });

  it("loads an empty file as no credentials", async () => {
    const root = await makeRoot();
    const answers: unknown[] = [];
    for (const name of ["engine", "pi"] as const) {
      const authPath = path.join(root, name, "auth.json");
      await mkdir(path.dirname(authPath), { recursive: true });
      await writeFile(authPath, "");
      const storage = factories[name].create(authPath);
      answers.push({
        list: storage.list(),
        errors: storage.drainErrors().map((error) => error.message),
        text: await readFile(authPath, "utf-8"),
      });
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({ list: [], errors: [] });
  });

  it("writes a file back at 0600 whatever mode it had", async () => {
    const root = await makeRoot();
    const answers: unknown[] = [];
    for (const name of ["engine", "pi"] as const) {
      const authPath = path.join(root, name, "auth.json");
      await mkdir(path.dirname(authPath), { recursive: true });
      await writeFile(authPath, "{}");
      await chmod(authPath, 0o640);
      const storage = factories[name].create(authPath);
      storage.set("openai", credential);
      answers.push((await stat(authPath)).mode & 0o777);
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toBe(0o600);
  });

  it("records a lock another holder has, and leaves the file alone", async () => {
    const root = await makeRoot();
    const answers: unknown[] = [];
    for (const name of ["engine", "pi"] as const) {
      const authPath = path.join(root, name, "auth.json");
      const storage = factories[name].create(authPath);
      await mkdir(`${authPath}.lock`);
      const started = Date.now();
      storage.set("openai", credential);
      answers.push({
        waitedMs: Date.now() - started >= 150,
        errors: storage.drainErrors().map((error) => ({
          code: errorCode(error),
          message: error.message,
        })),
        list: storage.list(),
        text: await readFile(authPath, "utf-8"),
        lockStillHeld: await stat(`${authPath}.lock`).then(
          () => true,
          () => false,
        ),
      });
      await rm(`${authPath}.lock`, { recursive: true });
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({
      waitedMs: true,
      errors: [{ code: "ELOCKED", message: "Lock file is already being held" }],
      list: ["openai"],
      text: "{}",
      lockStillHeld: true,
    });
  });

  it("takes over a lock whose holder is gone", async () => {
    const root = await makeRoot();
    const answers: unknown[] = [];
    for (const name of ["engine", "pi"] as const) {
      const authPath = path.join(root, name, "auth.json");
      const storage = factories[name].create(authPath);
      const lockDir = `${authPath}.lock`;
      await mkdir(lockDir);
      const abandoned = new Date(Date.now() - 120_000);
      await utimes(lockDir, abandoned, abandoned);
      storage.set("openai", credential);
      answers.push({
        errors: storage.drainErrors().map((error) => error.message),
        text: await readFile(authPath, "utf-8"),
      });
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({
      errors: [],
      text: '{\n  "openai": {\n    "type": "api_key",\n    "key": "stored-openai"\n  }\n}',
    });
  });

  it("waits asynchronously for a held lock, then reads and writes under it", async () => {
    const root = await makeRoot();
    const answers: unknown[] = [];
    for (const name of ["engine", "pi"] as const) {
      const authPath = path.join(root, name, "auth.json");
      const backend = factories[name].fileBackend(authPath);
      const lockDir = `${authPath}.lock`;
      await mkdir(path.dirname(authPath), { recursive: true });
      await mkdir(lockDir);
      setTimeout(() => void rm(lockDir, { recursive: true }), 300);
      const started = Date.now();
      const length = await backend.withLockAsync(async (current) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { result: current?.length ?? 0, next: '{"openai":{}}' };
      });
      answers.push({
        waitedMs: Date.now() - started >= 300,
        length,
        text: await readFile(authPath, "utf-8"),
        lockLeft: await stat(lockDir).then(
          () => true,
          () => false,
        ),
      });
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({
      waitedMs: true,
      length: 2,
      text: '{"openai":{}}',
      lockLeft: false,
    });
  });

  it("takes over asynchronously a lock whose holder is gone", async () => {
    const root = await makeRoot();
    const answers: unknown[] = [];
    for (const name of ["engine", "pi"] as const) {
      const authPath = path.join(root, name, "auth.json");
      const backend = factories[name].fileBackend(authPath);
      const lockDir = `${authPath}.lock`;
      await mkdir(path.dirname(authPath), { recursive: true });
      await mkdir(lockDir);
      const abandoned = new Date(Date.now() - 120_000);
      await utimes(lockDir, abandoned, abandoned);
      const current = await backend.withLockAsync(async (text) => ({ result: text }));
      answers.push({
        current,
        lockLeft: await stat(lockDir).then(
          () => true,
          () => false,
        ),
      });
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({ current: "{}", lockLeft: false });
  });
});
