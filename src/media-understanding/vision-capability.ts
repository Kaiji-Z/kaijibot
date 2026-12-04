import { readFileSync } from "node:fs";
import path from "node:path";
import type { KaijiBotConfig } from "../config/config.js";
import { resolveStateDir } from "../config/paths.js";
import { writeJsonAtomic } from "../infra/json-files.js";

export type VisionCapabilityRecord = {
  supportsImage: boolean;
  updatedAt: number;
  reason: string;
};

type VisionCapabilityCacheFile = {
  version: 1;
  entries: Record<string, VisionCapabilityRecord>;
};

const CACHE_FILENAME = "vision-capabilities.json";
// A verdict learned from a real request outlives any bundled declaration for a
// while; a rejection is re-tested sooner, because providers add image support.
const TTL_SUPPORTED_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const TTL_UNSUPPORTED_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
// An unchanged verdict refreshes its TTL at most this often.
const REWRITE_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Messages in which a provider states that the model does not take the image
 * content it was sent.
 *
 * Each pattern needs the rejection to name the non-text content itself, so a
 * rate limit, an auth failure, a timeout, a 5xx or an unrelated 400 does not
 * read as "this model cannot see images". A rejection that is conditional (one
 * mode, one request shape) is learned as a rejection too: the turn then takes
 * the described-image route, and the model is asked again once the verdict
 * expires.
 */
const IMAGE_UNSUPPORTED_PATTERNS: readonly RegExp[] = [
  // Z.AI text-only models, checked against the real glm-5.3 endpoint on
  // 2026-12-04: `messages.content.type is invalid, allowed values: ['text']`.
  // The list must close right after "text": `['text', 'image_url']` means the
  // model does take images and the request sent a content type it did not know.
  /allowed (?:values|content types?|types)\s*[:=]\s*\[\s*['"]text['"]\s*\]/i,
  // Anticipated wordings of other providers; none of these was seen live yet.
  /image_url['"`]?\s+(?:is\s+)?not supported/i,
  /(?:does not|doesn't|do not) support (?:image|images|vision|multimodal|image_url)/i,
  /(?:image|images) (?:input )?(?:is |are )?not supported/i,
  /unsupported (?:content |part )?type\s*[:=]?\s*['"`]?image/i,
  /unknown variant [`'"]?image_url/i,
];

let cachePathOverride: string | null = null;
const memoryCache = new Map<string, VisionCapabilityRecord>();
/** The cache file already merged into memoryCache for the current path. */
let loadedPath: string | null = null;
/** Pending cache writes; see persist(). */
let writeQueue: Promise<void> = Promise.resolve();

export function buildVisionCapabilityKey(provider: string, modelId: string): string {
  return `${provider.trim().toLowerCase()}::${modelId.trim().toLowerCase()}`;
}

function isTestEnvironment(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.VITEST) || env.NODE_ENV === "test";
}

/**
 * Where the cache lives, or null when this process must not touch one: tests
 * without an explicit path never read or write a real state dir.
 */
function resolveCachePath(env: NodeJS.ProcessEnv): string | null {
  if (cachePathOverride !== null) {
    return cachePathOverride;
  }
  if (isTestEnvironment(env)) {
    return null;
  }
  return path.join(resolveStateDir(env), CACHE_FILENAME);
}

function readDiskEntries(filePath: string): Map<string, VisionCapabilityRecord> {
  const entries = new Map<string, VisionCapabilityRecord>();
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<VisionCapabilityCacheFile>;
    for (const [key, entry] of Object.entries(parsed?.entries ?? {})) {
      if (
        entry &&
        typeof entry.supportsImage === "boolean" &&
        typeof entry.updatedAt === "number" &&
        typeof entry.reason === "string"
      ) {
        entries.set(key, entry);
      }
    }
  } catch {
    // A missing or unreadable cache file is an empty cache.
  }
  return entries;
}

function isExpired(entry: VisionCapabilityRecord, now: number): boolean {
  const ttl = entry.supportsImage ? TTL_SUPPORTED_MS : TTL_UNSUPPORTED_MS;
  return now - entry.updatedAt > ttl;
}

/** Newest verdict per model wins when the file and memory disagree. */
function mergeDiskEntries(filePath: string): void {
  for (const [key, entry] of readDiskEntries(filePath)) {
    const known = memoryCache.get(key);
    if (!known || known.updatedAt < entry.updatedAt) {
      memoryCache.set(key, entry);
    }
  }
}

function ensureCacheLoaded(env: NodeJS.ProcessEnv): void {
  const filePath = resolveCachePath(env);
  if (!filePath || loadedPath === filePath) {
    return;
  }
  mergeDiskEntries(filePath);
  loadedPath = filePath;
}

function persist(filePath: string, now: number): void {
  // The gateway and a CLI run may both record; merge before writing so one
  // never drops what the other learned in between.
  mergeDiskEntries(filePath);
  for (const [key, entry] of memoryCache) {
    if (isExpired(entry, now)) {
      memoryCache.delete(key);
    }
  }
  const entries = Object.fromEntries(memoryCache);
  // One write at a time. A later snapshot holds everything an earlier one did,
  // so letting the writes land in turn is all the ordering this needs.
  writeQueue = writeQueue.then(async () => {
    try {
      await writeJsonAtomic(filePath, { version: 1, entries });
    } catch {
      // Best-effort persistence: the in-memory verdict still governs this process.
    }
  });
}

/**
 * The vision capability learned from real requests for (provider, modelId), or
 * undefined when nothing was learned or the verdict expired.
 */
export function getCachedVisionCapability(
  provider: string | undefined,
  modelId: string | undefined,
  now = Date.now(),
): boolean | undefined {
  if (!provider?.trim() || !modelId?.trim()) {
    return undefined;
  }
  ensureCacheLoaded(process.env);
  const entry = memoryCache.get(buildVisionCapabilityKey(provider, modelId));
  if (!entry || isExpired(entry, now)) {
    return undefined;
  }
  return entry.supportsImage;
}

/**
 * Whether image support may be decided from more than the declared `input`.
 * `agents.defaults.visionDiscovery: false` is the rollback switch for everything
 * in this module: no verdict is learned or consulted, and no models.dev hint.
 */
export function resolveVisionDiscoveryEnabled(cfg: KaijiBotConfig | undefined): boolean {
  return cfg?.agents?.defaults?.visionDiscovery !== false;
}

/**
 * Records what a real request showed about a model's image input. Never
 * throws, does nothing with discovery switched off, and nothing in a test that
 * set no cache path.
 */
export function recordVisionCapability(params: {
  provider: string | undefined;
  modelId: string | undefined;
  supportsImage: boolean;
  reason: string;
  cfg?: KaijiBotConfig;
  now?: number;
}): void {
  if (!params.provider?.trim() || !params.modelId?.trim()) {
    return;
  }
  if (!resolveVisionDiscoveryEnabled(params.cfg)) {
    return;
  }
  const filePath = resolveCachePath(process.env);
  if (!filePath) {
    return;
  }
  ensureCacheLoaded(process.env);
  const now = params.now ?? Date.now();
  const key = buildVisionCapabilityKey(params.provider, params.modelId);
  const existing = memoryCache.get(key);
  if (
    existing &&
    existing.supportsImage === params.supportsImage &&
    now - existing.updatedAt < REWRITE_INTERVAL_MS
  ) {
    return;
  }
  memoryCache.set(key, {
    supportsImage: params.supportsImage,
    updatedAt: now,
    reason: params.reason,
  });
  persist(filePath, now);
}

/**
 * True only when the error message states that the model takes text content
 * only. Callers must also know the failed request carried image blocks.
 */
export function isImageInputUnsupportedError(errorMessage: string | undefined): boolean {
  if (!errorMessage?.trim()) {
    return false;
  }
  return IMAGE_UNSUPPORTED_PATTERNS.some((pattern) => pattern.test(errorMessage));
}

/**
 * Whether a model should be sent native image blocks, by precedence:
 * 1. `agents.defaults.nativeVision: false` — never (keeps every model on the
 *    described-image route).
 * 2. `agents.defaults.visionDiscovery: false` — the declared `input` alone.
 * 3. A verdict learned from real requests for this model, while unexpired.
 * 4. The model's declared `input`.
 * 5. The input modalities models.dev records for the provider's own model —
 *    only upgrades a text-only declaration, never withdraws a declared one.
 */
export function resolveEffectiveVisionCapability(params: {
  provider?: string;
  modelId?: string;
  declaredInput?: readonly string[];
  modelsDevInput?: readonly string[];
  cfg?: KaijiBotConfig;
  now?: number;
}): boolean {
  if (params.cfg?.agents?.defaults?.nativeVision === false) {
    return false;
  }
  if (!resolveVisionDiscoveryEnabled(params.cfg)) {
    return params.declaredInput?.includes("image") ?? false;
  }
  const learned = getCachedVisionCapability(params.provider, params.modelId, params.now);
  if (learned !== undefined) {
    return learned;
  }
  if (params.declaredInput?.includes("image")) {
    return true;
  }
  return params.modelsDevInput?.includes("image") ?? false;
}

/** Test-only: empties the cache and points it at `overridePath` (null = none). */
export function resetVisionCapabilityCacheForTest(overridePath?: string | null): void {
  memoryCache.clear();
  loadedPath = null;
  cachePathOverride = overridePath ?? null;
}
