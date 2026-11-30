/**
 * Which auth storage and model registry a run gets. pi's session runs pi's
 * code on pi's own instances, so `resolveModel` builds those on pi's loop
 * (`agents.defaults.nativeLoop: false`) and whenever a caller asks for them;
 * the native loop, the default, gets the engine's classes. Read-only discovery
 * outside a run builds the engine's.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { getModels } from "@earendil-works/pi-ai";
import {
  AuthStorage as PiAuthStorage,
  ModelRegistry as PiModelRegistry,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { AuthStorage } from "../../agent-engine/auth-storage.js";
import { ModelRegistry } from "../../agent-engine/model-registry.js";
import type { KaijiBotConfig } from "../../config/config.js";
import {
  discoverAuthStorage,
  discoverModels,
  type ModelRegistryClassLike,
} from "../pi-model-discovery.js";
import { resolveModelAsync } from "./model.js";
import { asPiModelAccess, resolveModelDiscoveryClasses } from "./pi-model-access-bridge.js";

const NATIVE_CFG = {
  agents: { defaults: { nativeLoop: true } },
} as KaijiBotConfig;
/** pi's loop is not the default any more: a run gets it only by asking for it. */
const PI_CFG = {
  agents: { defaults: { nativeLoop: false } },
} as KaijiBotConfig;

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeAgentDir(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "kaijibot-model-access-"));
  roots.push(root);
  return path.join(root, "agent");
}

const OPENAI_MODEL = getModels("openai")[0]?.id ?? "";

// The first real model access in a worker starts the provider runtime, which
// takes a minute or more on a loaded machine. Pay it here, where it does not
// count against a test's timeout.
beforeAll(async () => {
  await resolveModelAsync("openai", OPENAI_MODEL, await makeAgentDir());
}, 600_000);

function classes(modelAccess: { authStorage: unknown; modelRegistry: unknown }) {
  return {
    authStorageIsPi: modelAccess.authStorage instanceof PiAuthStorage,
    authStorageIsEngine: modelAccess.authStorage instanceof AuthStorage,
    registryIsPi: modelAccess.modelRegistry instanceof PiModelRegistry,
    registryIsEngine: modelAccess.modelRegistry instanceof ModelRegistry,
  };
}

describe("resolveModelAsync", () => {
  it("builds pi's own auth storage and registry on pi's loop", async () => {
    const result = await resolveModelAsync("openai", OPENAI_MODEL, await makeAgentDir(), PI_CFG);

    expect(classes(result)).toEqual({
      authStorageIsPi: true,
      authStorageIsEngine: false,
      registryIsPi: true,
      registryIsEngine: false,
    });
  });

  it("builds the engine's on the native loop, the default", async () => {
    const agentDir = await makeAgentDir();

    const configured = await resolveModelAsync("openai", OPENAI_MODEL, agentDir, NATIVE_CFG);
    const byDefault = await resolveModelAsync("openai", OPENAI_MODEL, agentDir);

    for (const result of [configured, byDefault]) {
      expect(classes(result)).toEqual({
        authStorageIsPi: false,
        authStorageIsEngine: true,
        registryIsPi: false,
        registryIsEngine: true,
      });
    }
  });

  it("builds for the loop a caller names over the configured one", async () => {
    const agentDir = await makeAgentDir();
    const piOnNative = await resolveModelAsync("openai", OPENAI_MODEL, agentDir, NATIVE_CFG, {
      modelAccessEngine: "pi",
    });
    const nativeOnPi = await resolveModelAsync("openai", OPENAI_MODEL, agentDir, PI_CFG, {
      modelAccessEngine: "native",
    });

    expect(classes(piOnNative).authStorageIsPi).toBe(true);
    expect(classes(piOnNative).registryIsPi).toBe(true);
    expect(classes(nativeOnPi).authStorageIsEngine).toBe(true);
    expect(classes(nativeOnPi).registryIsEngine).toBe(true);
  });

  it("hands back the ones it is given", async () => {
    const authStorage = AuthStorage.inMemory();
    const modelRegistry = ModelRegistry.inMemory(authStorage);

    const result = await resolveModelAsync(
      "openai",
      OPENAI_MODEL,
      await makeAgentDir(),
      NATIVE_CFG,
      {
        authStorage,
        modelRegistry,
      },
    );

    expect(result.authStorage).toBe(authStorage);
    expect(result.modelRegistry).toBe(modelRegistry);
  });
});

describe("discovery", () => {
  it("builds the engine's classes, or the ones a loop hands in", async () => {
    const agentDir = await makeAgentDir();

    const engineAuthStorage = discoverAuthStorage(agentDir);
    const piAuthStorage = discoverAuthStorage(agentDir, PiAuthStorage);
    const engineRegistry = discoverModels(engineAuthStorage, agentDir);
    // pi's constructor is public at runtime; its type declares it private behind `create`
    const piRegistry = discoverModels(
      piAuthStorage,
      agentDir,
      PiModelRegistry as unknown as ModelRegistryClassLike,
    );

    expect(engineAuthStorage).toBeInstanceOf(AuthStorage);
    expect(piAuthStorage).toBeInstanceOf(PiAuthStorage);
    expect(engineRegistry).toBeInstanceOf(ModelRegistry);
    expect(piRegistry).toBeInstanceOf(PiModelRegistry);
  });

  it("names pi's classes for pi's loop and none, meaning the engine's, for the native loop", () => {
    expect(resolveModelDiscoveryClasses("pi")?.authStorage).toBe(PiAuthStorage);
    expect(resolveModelDiscoveryClasses("native")).toBeUndefined();
  });

  it("hands the same objects to pi's session", () => {
    const modelAccess = {
      authStorage: AuthStorage.inMemory(),
      modelRegistry: ModelRegistry.inMemory(AuthStorage.inMemory()),
    };

    const piModelAccess = asPiModelAccess(modelAccess);

    expect(piModelAccess.authStorage).toBe(modelAccess.authStorage);
    expect(piModelAccess.modelRegistry).toBe(modelAccess.modelRegistry);
  });
});
