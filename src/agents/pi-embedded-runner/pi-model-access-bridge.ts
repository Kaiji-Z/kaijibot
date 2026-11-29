/**
 * pi's own auth storage and model registry, for pi's loop.
 *
 * The engine's classes (`src/agent-engine/auth-storage.ts`,
 * `src/agent-engine/model-registry.ts`) serve the native loop and read-only
 * discovery. pi's `createAgentSession` takes pi's nominal classes and runs pi's
 * code on them, so where a pi session is built — the turn on pi's loop, and
 * the compaction session, which is pi's on both loops — `resolveModel` builds
 * pi's instances instead. The same instances serve everything around the
 * session too: the runtime auth controller sets keys on the auth storage the
 * session then reads. This file goes when the pi path does.
 */

import type {
  AuthStorage as PiAuthStorage,
  ModelRegistry as PiModelRegistry,
} from "@earendil-works/pi-coding-agent";
import { AuthStorage as PiAuthStorageClass } from "@earendil-works/pi-coding-agent";
import { ModelRegistry as PiModelRegistryClass } from "@earendil-works/pi-coding-agent";
import type { AuthStorageLike } from "../../agent-engine/auth-storage.js";
import type { LoopEngine } from "../../agent-engine/engine-selection.js";
import type { ModelRegistryLike } from "../../agent-engine/model-registry.js";
import type { AuthStorageClassLike, ModelRegistryClassLike } from "../pi-model-discovery.js";

/** An auth storage and a model registry, whichever loop built them. */
export type ModelAccess = {
  authStorage: AuthStorageLike;
  modelRegistry: ModelRegistryLike;
};

/** pi's instances, as pi's session constructor requires them. */
export type PiModelAccess = {
  authStorage: PiAuthStorage;
  modelRegistry: PiModelRegistry;
};

/** The classes `resolveModel` builds model access from. */
export type ModelDiscoveryClasses = {
  authStorage?: AuthStorageClassLike | (new (path: string) => AuthStorageLike);
  modelRegistry?: ModelRegistryClassLike;
};

// pi's constructor is public at runtime; its type declares it private behind `create`.
const piModelRegistryClass = PiModelRegistryClass as unknown as ModelRegistryClassLike;

const PI_DISCOVERY_CLASSES: ModelDiscoveryClasses = {
  authStorage: PiAuthStorageClass,
  modelRegistry: piModelRegistryClass,
};

/** Discovery classes for a loop: pi's own on pi's loop, the engine's otherwise. */
export function resolveModelDiscoveryClasses(
  engine: LoopEngine,
): ModelDiscoveryClasses | undefined {
  return engine === "pi" ? PI_DISCOVERY_CLASSES : undefined;
}

/**
 * The model access of a run as pi's session constructor takes it. On pi's loop
 * these are pi's own instances — `resolveModel` builds them from pi's classes
 * — and the engine's classes satisfy the same contracts without being pi's
 * nominal types, so the hand-off to pi's session goes through here.
 */
export function asPiModelAccess(modelAccess: ModelAccess): PiModelAccess {
  return modelAccess as unknown as PiModelAccess;
}
