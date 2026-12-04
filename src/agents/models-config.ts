import fs from "node:fs/promises";
import path from "node:path";
import {
  getRuntimeConfigSourceSnapshot,
  projectConfigOntoRuntimeSourceSnapshot,
  type KaijiBotConfig,
  loadConfig,
} from "../config/config.js";
import { createConfigRuntimeEnv } from "../config/env-vars.js";
import { isTruthyEnvValue } from "../infra/env.js";
import { formatErrorMessage } from "../infra/errors.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { resolveKaijiBotAgentDir } from "./agent-paths.js";
import {
  MODELS_JSON_STATE,
  type ModelsJsonFingerprint,
  type ModelsJsonPlanEntry,
  type ModelsJsonReady,
} from "./models-config-state.js";
import { planKaijiBotModelsJson } from "./models-config.plan.js";

export { resetModelsJsonReadyCacheForTest } from "./models-config-state.js";
export type { ModelsJsonReady } from "./models-config-state.js";

const log = createSubsystemLogger("models-json");

/** How long a replan that failed waits before a call tries it again. */
export const MODELS_JSON_REPLAN_RETRY_MS = 30_000;

/**
 * `KAIJIBOT_MODELS_PLAN_BLOCKING=1`: a call waits for a new plan whenever a
 * discovery cache moved, as every call did before the plan on disk served
 * while the new one was made.
 */
function replanBlocks(): boolean {
  return isTruthyEnvValue(process.env.KAIJIBOT_MODELS_PLAN_BLOCKING);
}

async function readFileMtimeMs(pathname: string): Promise<number | null> {
  try {
    const stat = await fs.stat(pathname);
    return Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : null;
  } catch {
    return null;
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).toSorted(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
    .join(",")}}`;
}

async function buildModelsJsonFingerprint(params: {
  config: KaijiBotConfig;
  sourceConfigForSecrets: KaijiBotConfig;
  agentDir: string;
}): Promise<ModelsJsonFingerprint> {
  const [
    authProfilesMtimeMs,
    modelsFileMtimeMs,
    modelsDevCacheMtimeMs,
    providerModelsCacheMtimeMs,
  ] = await Promise.all([
    readFileMtimeMs(path.join(params.agentDir, "auth-profiles.json")),
    readFileMtimeMs(path.join(params.agentDir, "models.json")),
    readFileMtimeMs(path.join(params.agentDir, "cache", "models-dev.json")),
    readFileMtimeMs(path.join(params.agentDir, "cache", "provider-models.json")),
  ]);
  return {
    serving: {
      config: stableStringify({
        config: params.config,
        sourceConfigForSecrets: params.sourceConfigForSecrets,
      }),
      envShape: stableStringify(createConfigRuntimeEnv(params.config, {})),
      authProfilesMtimeMs,
      modelsFileMtimeMs,
    },
    discovery: { modelsDevCacheMtimeMs, providerModelsCacheMtimeMs },
  };
}

function sameServing(a: ModelsJsonFingerprint, b: ModelsJsonFingerprint): boolean {
  return (
    a.serving.config === b.serving.config &&
    a.serving.envShape === b.serving.envShape &&
    a.serving.authProfilesMtimeMs === b.serving.authProfilesMtimeMs &&
    a.serving.modelsFileMtimeMs === b.serving.modelsFileMtimeMs
  );
}

function sameDiscovery(a: ModelsJsonFingerprint, b: ModelsJsonFingerprint): boolean {
  return (
    a.discovery.modelsDevCacheMtimeMs === b.discovery.modelsDevCacheMtimeMs &&
    a.discovery.providerModelsCacheMtimeMs === b.discovery.providerModelsCacheMtimeMs
  );
}

/**
 * The state a finished plan was made from: its own output as it is now, and
 * everything else as it was when the plan began. A discovery cache that moved
 * meanwhile may not be in the plan, so it counts as moved.
 */
function fingerprintAfterPlan(
  before: ModelsJsonFingerprint,
  after: ModelsJsonFingerprint,
): ModelsJsonFingerprint {
  return {
    serving: { ...before.serving, modelsFileMtimeMs: after.serving.modelsFileMtimeMs },
    discovery: before.discovery,
  };
}

async function readExistingModelsFile(pathname: string): Promise<{
  raw: string;
  parsed: unknown;
}> {
  try {
    const raw = await fs.readFile(pathname, "utf8");
    return {
      raw,
      parsed: JSON.parse(raw) as unknown,
    };
  } catch {
    return {
      raw: "",
      parsed: null,
    };
  }
}

export async function ensureModelsFileModeForModelsJson(pathname: string): Promise<void> {
  await fs.chmod(pathname, 0o600).catch(() => {
    // best-effort
  });
}

export async function writeModelsFileAtomicForModelsJson(
  targetPath: string,
  contents: string,
): Promise<void> {
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempPath, contents, { mode: 0o600 });
  await fs.rename(tempPath, targetPath);
}

function resolveModelsConfigInput(config?: KaijiBotConfig): {
  config: KaijiBotConfig;
  sourceConfigForSecrets: KaijiBotConfig;
} {
  const runtimeSource = getRuntimeConfigSourceSnapshot();
  if (!config) {
    const loaded = loadConfig();
    return {
      config: runtimeSource ?? loaded,
      sourceConfigForSecrets: runtimeSource ?? loaded,
    };
  }
  if (!runtimeSource) {
    return {
      config,
      sourceConfigForSecrets: config,
    };
  }
  const projected = projectConfigOntoRuntimeSourceSnapshot(config);
  return {
    config: projected,
    // If projection is skipped (for example incompatible top-level shape),
    // keep managed secret persistence anchored to the active source snapshot.
    sourceConfigForSecrets: projected === config ? runtimeSource : projected,
  };
}

async function withModelsJsonWriteLock<T>(targetPath: string, run: () => Promise<T>): Promise<T> {
  const prior = MODELS_JSON_STATE.writeLocks.get(targetPath) ?? Promise.resolve();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = prior.then(() => gate);
  MODELS_JSON_STATE.writeLocks.set(targetPath, pending);
  try {
    await prior;
    return await run();
  } finally {
    release();
    if (MODELS_JSON_STATE.writeLocks.get(targetPath) === pending) {
      MODELS_JSON_STATE.writeLocks.delete(targetPath);
    }
  }
}

type PlanParams = {
  cfg: KaijiBotConfig;
  sourceConfigForSecrets: KaijiBotConfig;
  agentDir: string;
  targetPath: string;
};

/** Makes the plan and records the state it was made from; one plan at a time per target. */
async function planModelsJson(params: PlanParams): Promise<ModelsJsonPlanEntry> {
  const { cfg, sourceConfigForSecrets, agentDir, targetPath } = params;
  const fingerprintParams = {
    config: cfg,
    sourceConfigForSecrets,
    agentDir,
  };
  const before = await buildModelsJsonFingerprint(fingerprintParams);
  return withModelsJsonWriteLock(targetPath, async () => {
    // Ensure config env vars (e.g. AWS_PROFILE, AWS_ACCESS_KEY_ID) are
    // are available to provider discovery without mutating process.env.
    const env = createConfigRuntimeEnv(cfg);
    const existingModelsFile = await readExistingModelsFile(targetPath);
    const plan = await planKaijiBotModelsJson({
      cfg,
      sourceConfigForSecrets,
      agentDir,
      env,
      existingRaw: existingModelsFile.raw,
      existingParsed: existingModelsFile.parsed,
    });
    let result: ModelsJsonReady;
    if (plan.action === "skip") {
      result = { agentDir, wrote: false };
    } else if (plan.action === "noop") {
      await ensureModelsFileModeForModelsJson(targetPath);
      result = { agentDir, wrote: false };
    } else {
      await fs.mkdir(agentDir, { recursive: true, mode: 0o700 });
      await writeModelsFileAtomicForModelsJson(targetPath, plan.contents);
      await ensureModelsFileModeForModelsJson(targetPath);
      result = { agentDir, wrote: true };
    }
    const after = await buildModelsJsonFingerprint(fingerprintParams);
    return { fingerprint: fingerprintAfterPlan(before, after), result };
  });
}

async function settledEntry(
  pending: Promise<ModelsJsonPlanEntry>,
): Promise<ModelsJsonPlanEntry | undefined> {
  try {
    return await pending;
  } catch {
    // A plan that failed is made again by whoever needs it
    return undefined;
  }
}

function rememberSettledPlan(targetPath: string, entry: ModelsJsonPlanEntry): void {
  MODELS_JSON_STATE.settled.set(targetPath, entry);
}

function forgetPendingPlan(targetPath: string, pending: Promise<ModelsJsonPlanEntry>): void {
  if (MODELS_JSON_STATE.pendingPlans.get(targetPath) === pending) {
    MODELS_JSON_STATE.pendingPlans.delete(targetPath);
  }
}

/**
 * A plan asked for is remembered while it is made, so that calls arriving
 * meanwhile wait for it (when they need a plan) or join it (when they are
 * served the plan already on disk) instead of asking for another.
 */
function trackPendingPlan(targetPath: string, pending: Promise<ModelsJsonPlanEntry>): void {
  MODELS_JSON_STATE.readyCache.set(targetPath, pending);
  MODELS_JSON_STATE.pendingPlans.set(targetPath, pending);
}

/**
 * The plan on disk serves now; a new one is made behind it. A call that
 * arrives while that replan runs is served the same way and joins it. When the
 * replan fails, the plan that was ready stays ready and a later call tries again.
 */
function serveStaleAndReplan(params: {
  planParams: PlanParams;
  settled: ModelsJsonPlanEntry;
}): ModelsJsonReady {
  const { planParams, settled } = params;
  const { targetPath } = planParams;
  const failedAt = MODELS_JSON_STATE.replanFailedAt.get(targetPath);
  if (failedAt !== undefined && Date.now() - failedAt < MODELS_JSON_REPLAN_RETRY_MS) {
    return { ...settled.result, stale: true };
  }
  let replanned = MODELS_JSON_STATE.pendingPlans.get(targetPath);
  if (!replanned) {
    const previous = MODELS_JSON_STATE.readyCache.get(targetPath);
    const started = planModelsJson(planParams);
    replanned = started;
    trackPendingPlan(targetPath, started);
    // The failure is logged here and shown to a caller through `refreshed`; it is not left unhandled.
    void started.then(
      (entry) => {
        MODELS_JSON_STATE.replanFailedAt.delete(targetPath);
        forgetPendingPlan(targetPath, started);
        rememberSettledPlan(targetPath, entry);
      },
      (error: unknown) => {
        forgetPendingPlan(targetPath, started);
        MODELS_JSON_STATE.replanFailedAt.set(targetPath, Date.now());
        if (MODELS_JSON_STATE.readyCache.get(targetPath) === started) {
          if (previous) {
            MODELS_JSON_STATE.readyCache.set(targetPath, previous);
          } else {
            MODELS_JSON_STATE.readyCache.delete(targetPath);
          }
        }
        log.warn(
          `models.json was not replanned after a discovery cache moved; the plan on disk keeps serving: ${formatErrorMessage(error)}`,
        );
      },
    );
  }
  const refreshed = replanned.then((entry) => entry.result);
  // A caller that never looks at `refreshed` must not be taken down by its failure
  void refreshed.catch(() => {});
  return { ...settled.result, stale: true, refreshed };
}

/**
 * Make sure a plan is on disk for a run to resolve its model from.
 *
 * A call waits for a new plan when what a run is served by moved: the
 * configuration, the credentials, or `models.json` itself. When only a
 * discovery cache moved — the models.dev refresh that follows a boot, a
 * provider's model list — the plan on disk serves at once and the new one is
 * made behind it (`stale`, with `refreshed`); a call that arrives while that
 * replan runs is served the same way.
 *
 * One plan is made at a time. A call that needs a plan waits for one already
 * under way and then asks again, because that one may have been made from
 * another state, or be the plan that wrote the `models.json` this call found
 * missing. A plan is recorded as made from the state it left behind, so its
 * own write of `models.json` is not a change the next call has to plan for again.
 */
export async function ensureKaijiBotModelsJson(
  config?: KaijiBotConfig,
  agentDirOverride?: string,
): Promise<ModelsJsonReady> {
  const resolved = resolveModelsConfigInput(config);
  const agentDir = agentDirOverride?.trim() ? agentDirOverride.trim() : resolveKaijiBotAgentDir();
  const targetPath = path.join(agentDir, "models.json");
  const fingerprint = await buildModelsJsonFingerprint({
    config: resolved.config,
    sourceConfigForSecrets: resolved.sourceConfigForSecrets,
    agentDir,
  });
  const planParams: PlanParams = {
    cfg: resolved.config,
    sourceConfigForSecrets: resolved.sourceConfigForSecrets,
    agentDir,
    targetPath,
  };

  const settled = MODELS_JSON_STATE.settled.get(targetPath);
  if (settled && sameServing(settled.fingerprint, fingerprint)) {
    if (sameDiscovery(settled.fingerprint, fingerprint)) {
      await ensureModelsFileModeForModelsJson(targetPath);
      return settled.result;
    }
    if (!replanBlocks()) {
      return serveStaleAndReplan({ planParams, settled });
    }
    // Asked to block: a discovery cache moved, and the call waits for the plan as before
  }

  const inFlight = MODELS_JSON_STATE.pendingPlans.get(targetPath);
  if (inFlight) {
    await settledEntry(inFlight);
    return ensureKaijiBotModelsJson(config, agentDirOverride);
  }

  const pending = planModelsJson(planParams);
  trackPendingPlan(targetPath, pending);
  try {
    const entry = await pending;
    forgetPendingPlan(targetPath, pending);
    rememberSettledPlan(targetPath, entry);
    return entry.result;
  } catch (error) {
    forgetPendingPlan(targetPath, pending);
    if (MODELS_JSON_STATE.readyCache.get(targetPath) === pending) {
      MODELS_JSON_STATE.readyCache.delete(targetPath);
    }
    throw error;
  }
}
