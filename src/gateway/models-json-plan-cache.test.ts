import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModelsJsonReadyCacheForTest } from "../agents/models-config-state.js";
import { ensureKaijiBotModelsJson, type ModelsJsonReady } from "../agents/models-config.js";
import type { ModelsJsonPlan } from "../agents/models-config.plan.js";
import { resolveWithModelCatalog } from "../agents/models-config.resolve.js";
import { removeTempDir } from "./test-helpers.temp-dir.js";

// What a plan costs is provider discovery; the plan itself is a double here, so
// a test counts plans and decides how long one takes.
const plan = vi.hoisted(() =>
  vi.fn<(params: { existingRaw: string }) => Promise<ModelsJsonPlan>>(),
);
vi.mock("../agents/models-config.plan.js", () => ({
  planKaijiBotModelsJson: plan,
}));

// Lives in the gateway shard because `src/agents` tests are not part of the CI
// full suite (see `models-json-auth-usage.test.ts`). The first turn after a
// gateway restart waited for the plan a second time although the startup warmup
// had just run it: the plan's own write of models.json, and the models.dev
// refresh that follows a boot, moved mtimes the plan cache reads as "changed".

const CONTENTS = '{\n  "providers": {}\n}\n';
const BLOCKING_SWITCH = "KAIJIBOT_MODELS_PLAN_BLOCKING";

/** Behaves like the real plan as far as the cache can tell: writes when the file differs. */
const planLikeTheRealOne = async (params: { existingRaw: string }): Promise<ModelsJsonPlan> =>
  params.existingRaw === CONTENTS ? { action: "noop" } : { action: "write", contents: CONTENTS };

const TIMEOUT = Symbol("timeout");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** What `promise` settled to within `ms`, or `TIMEOUT` when it did not. */
async function settledWithin<T>(promise: Promise<T>, ms = 1500): Promise<T | typeof TIMEOUT> {
  return Promise.race([promise, sleep(ms).then((): typeof TIMEOUT => TIMEOUT)]);
}

function deferredPlan(): {
  promise: Promise<ModelsJsonPlan>;
  release: (value: ModelsJsonPlan) => void;
} {
  let release!: (value: ModelsJsonPlan) => void;
  const promise = new Promise<ModelsJsonPlan>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe("models.json plan cache", () => {
  let agentDir: string;
  let cacheDir: string;
  let targetPath: string;

  /** A discovery cache is rewritten: what the models.dev refresh does after a boot. */
  const writeCache = async (name: string): Promise<void> => {
    await fs.writeFile(path.join(cacheDir, name), "{}");
  };

  beforeEach(async () => {
    agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-models-json-plan-"));
    cacheDir = path.join(agentDir, "cache");
    targetPath = path.join(agentDir, "models.json");
    await fs.mkdir(cacheDir, { recursive: true });
    resetModelsJsonReadyCacheForTest();
    plan.mockReset();
    plan.mockImplementation(planLikeTheRealOne);
  });

  afterEach(async () => {
    resetModelsJsonReadyCacheForTest();
    delete process.env[BLOCKING_SWITCH];
    vi.useRealTimers();
    await removeTempDir(agentDir);
  });

  it("stays ready after the plan wrote models.json", async () => {
    const first = await ensureKaijiBotModelsJson({}, agentDir);
    expect(first).toEqual({ agentDir, wrote: true });
    expect(plan).toHaveBeenCalledTimes(1);

    // The plan's own write is not a change it has to plan for again
    const second = await ensureKaijiBotModelsJson({}, agentDir);
    expect(second).toBe(first);
    expect(plan).toHaveBeenCalledTimes(1);
  });

  it("serves the ready plan at once and plans again behind it when only a discovery cache moved", async () => {
    const first = await ensureKaijiBotModelsJson({}, agentDir);
    expect(first).toEqual({ agentDir, wrote: true });
    const gate = deferredPlan();
    // The replan takes as long as a real one
    plan.mockImplementationOnce(() => gate.promise);
    await writeCache("models-dev.json");

    const second = await settledWithin(ensureKaijiBotModelsJson({}, agentDir));
    expect(second).not.toBe(TIMEOUT);
    const served = second as ModelsJsonReady;
    expect(served).toMatchObject({ agentDir, wrote: true, stale: true });
    // The replan is under way (it reaches the plan a few file stats later); the gate holds it
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(2));

    gate.release({ action: "noop" });
    const refreshed = await served.refreshed;
    expect(refreshed).toEqual({ agentDir, wrote: false });

    // The replan is the cached plan now: a plain hit, nothing stale about it
    const third = await ensureKaijiBotModelsJson({}, agentDir);
    expect(third.stale).toBeUndefined();
    expect(third).toBe(refreshed);
    expect(plan).toHaveBeenCalledTimes(2);
  });

  it("counts a discovery cache that moved while the plan ran as moved", async () => {
    // The models.dev refresh lands while the startup plan is still running
    plan.mockImplementationOnce(async (params) => {
      await writeCache("models-dev.json");
      return planLikeTheRealOne(params);
    });
    const first = await ensureKaijiBotModelsJson({}, agentDir);
    expect(first.stale).toBeUndefined();

    // The plan may not have seen the new cache: it is asked for again, behind the turn
    const second = await ensureKaijiBotModelsJson({}, agentDir);
    expect(second).toMatchObject({ agentDir, stale: true });
    await second.refreshed;
    // One replan behind the turn, and then the plan is current
    expect(plan).toHaveBeenCalledTimes(2);

    const third = await ensureKaijiBotModelsJson({}, agentDir);
    expect(third.stale).toBeUndefined();
    expect(plan).toHaveBeenCalledTimes(2);
  });

  it("waits for the plan when the configuration changed", async () => {
    await ensureKaijiBotModelsJson({}, agentDir);
    const gate = deferredPlan();
    plan.mockImplementationOnce(() => gate.promise);

    const changed = ensureKaijiBotModelsJson({ models: { mode: "replace" } }, agentDir);
    // A turn waits: the plan on disk was not made from this configuration
    expect(await settledWithin(changed, 200)).toBe(TIMEOUT);

    gate.release({ action: "noop" });
    expect(await changed).toEqual({ agentDir, wrote: false });
    expect(plan).toHaveBeenCalledTimes(2);
  });

  it("waits for the plan when models.json was rewritten from outside", async () => {
    await ensureKaijiBotModelsJson({}, agentDir);
    await fs.writeFile(targetPath, '{\n  "providers": {},\n  "edited": "by hand"\n}\n');
    await fs.utimes(targetPath, new Date(), new Date(Date.now() + 60_000));
    const gate = deferredPlan();
    plan.mockImplementationOnce(() => gate.promise);

    const after = ensureKaijiBotModelsJson({}, agentDir);
    expect(await settledWithin(after, 200)).toBe(TIMEOUT);

    gate.release({ action: "write", contents: CONTENTS });
    expect(await after).toEqual({ agentDir, wrote: true });
  });

  it("keeps the plan on disk when the replan fails, and tries again later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = await ensureKaijiBotModelsJson({}, agentDir);
    await writeCache("provider-models.json");
    plan.mockImplementationOnce(async () => {
      throw new Error("discovery down");
    });

    const second = await ensureKaijiBotModelsJson({}, agentDir);
    expect(second).toMatchObject({ agentDir, wrote: true, stale: true });
    await expect(second.refreshed).rejects.toThrow("discovery down");

    // Not again at once: the plan on disk keeps serving
    const soon = await ensureKaijiBotModelsJson({}, agentDir);
    expect(soon).toMatchObject({ agentDir, stale: true });
    expect(soon.refreshed).toBeUndefined();
    expect(plan).toHaveBeenCalledTimes(2);

    // After a while it is
    vi.setSystemTime(Date.now() + 31_000);
    const later = await ensureKaijiBotModelsJson({}, agentDir);
    expect(later).toMatchObject({ agentDir, stale: true });
    await later.refreshed;
    expect(plan).toHaveBeenCalledTimes(3);
    expect(first.agentDir).toBe(agentDir);
  });

  it("serves a call that arrives while the replan is still running, without planning again", async () => {
    await ensureKaijiBotModelsJson({}, agentDir);
    const gate = deferredPlan();
    plan.mockImplementationOnce(() => gate.promise);
    await writeCache("models-dev.json");
    const second = await ensureKaijiBotModelsJson({}, agentDir);
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(2));

    // The replan is held by the gate: a turn now is served from the plan on disk, not made to wait
    const arrived = await settledWithin(ensureKaijiBotModelsJson({}, agentDir));
    expect(arrived).not.toBe(TIMEOUT);
    const served = arrived as ModelsJsonReady;
    expect(served).toMatchObject({ agentDir, wrote: true, stale: true });
    expect(plan).toHaveBeenCalledTimes(2);

    // Both calls are told by the one replan
    gate.release({ action: "noop" });
    const refreshed = await served.refreshed;
    expect(refreshed).toEqual({ agentDir, wrote: false });
    expect(await second.refreshed).toBe(refreshed);
  });

  it("does not leave a failed replan unhandled when no caller looks at it", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      await ensureKaijiBotModelsJson({}, agentDir);
      await writeCache("models-dev.json");
      plan.mockImplementationOnce(async () => {
        throw new Error("discovery down");
      });

      // A turn that resolves its model from the plan on disk never awaits `refreshed`
      await ensureKaijiBotModelsJson({}, agentDir);
      await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(2));
      await sleep(100);

      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("makes one plan for calls that need it at the same time", async () => {
    const gate = deferredPlan();
    plan.mockImplementationOnce(() => gate.promise);

    const firstCall = ensureKaijiBotModelsJson({}, agentDir);
    const secondCall = ensureKaijiBotModelsJson({}, agentDir);
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
    expect(await settledWithin(firstCall, 200)).toBe(TIMEOUT);
    expect(await settledWithin(secondCall, 200)).toBe(TIMEOUT);

    gate.release({ action: "write", contents: CONTENTS });
    const [first, second] = await Promise.all([firstCall, secondCall]);
    expect(first).toEqual({ agentDir, wrote: true });
    expect(second).toBe(first);
    expect(plan).toHaveBeenCalledTimes(1);
  });

  it("plans again for a call whose configuration differs from a plan already being made", async () => {
    const gate = deferredPlan();
    plan.mockImplementationOnce(() => gate.promise);

    const startup = ensureKaijiBotModelsJson({}, agentDir);
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
    const changed = ensureKaijiBotModelsJson({ models: { mode: "replace" } }, agentDir);
    // One plan at a time: the call waits for the one under way
    expect(await settledWithin(changed, 200)).toBe(TIMEOUT);

    // …and then has one made from its own configuration
    gate.release({ action: "write", contents: CONTENTS });
    await startup;
    expect(await changed).toEqual({ agentDir, wrote: false });
    expect(plan).toHaveBeenCalledTimes(2);
  });

  it("waits for the plan on a discovery cache change when blocking is asked for", async () => {
    process.env[BLOCKING_SWITCH] = "1";
    await ensureKaijiBotModelsJson({}, agentDir);
    await writeCache("models-dev.json");
    const gate = deferredPlan();
    plan.mockImplementationOnce(() => gate.promise);

    const second = ensureKaijiBotModelsJson({}, agentDir);
    expect(await settledWithin(second, 200)).toBe(TIMEOUT);

    gate.release({ action: "noop" });
    expect(await second).toEqual({ agentDir, wrote: false });
  });
});

describe("resolveWithModelCatalog", () => {
  const model = { id: "glm-new" };
  const hasModel = (resolved: { model?: { id: string } }): boolean => resolved.model !== undefined;

  it("resolves on the plan on disk, and once more when the refresh may have the model", async () => {
    let finishRefresh!: (ready: ModelsJsonReady) => void;
    const refreshed = new Promise<ModelsJsonReady>((resolve) => {
      finishRefresh = resolve;
    });
    const resolve = vi
      .fn()
      .mockResolvedValueOnce({ model: undefined, error: "Unknown model: zai/glm-new" })
      .mockResolvedValueOnce({ model });
    const settled = resolveWithModelCatalog({
      ready: { agentDir: "/agents/main", wrote: false, stale: true, refreshed },
      resolve,
      hasResult: hasModel,
    });
    expect(await settledWithin(settled, 200)).toBe(TIMEOUT);

    finishRefresh({ agentDir: "/agents/main", wrote: true });
    expect(await settled).toEqual({ model });
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it("does not wait when the plan on disk has the model", async () => {
    const resolve = vi.fn().mockResolvedValue({ model });
    const settled = await resolveWithModelCatalog({
      ready: {
        agentDir: "/agents/main",
        wrote: false,
        stale: true,
        refreshed: new Promise(() => {}),
      },
      resolve,
      hasResult: hasModel,
    });
    expect(settled).toEqual({ model });
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("keeps the first answer when nothing was stale", async () => {
    const resolve = vi.fn().mockResolvedValue({ error: "Unknown model: zai/glm-new" });
    const settled = await resolveWithModelCatalog({
      ready: { agentDir: "/agents/main", wrote: false },
      resolve,
      hasResult: hasModel,
    });
    expect(settled).toEqual({ error: "Unknown model: zai/glm-new" });
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("keeps the first answer when the refresh failed", async () => {
    const resolve = vi.fn().mockResolvedValue({ error: "Unknown model: zai/glm-new" });
    const settled = await resolveWithModelCatalog({
      ready: {
        agentDir: "/agents/main",
        wrote: false,
        stale: true,
        refreshed: Promise.reject(new Error("discovery down")),
      },
      resolve,
      hasResult: hasModel,
    });
    expect(await settled).toEqual({ error: "Unknown model: zai/glm-new" });
    expect(resolve).toHaveBeenCalledTimes(1);
  });
});
