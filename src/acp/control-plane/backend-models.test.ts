import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KaijiBotConfig } from "../../config/config.js";
import { saveSessionStore } from "../../config/sessions/store.js";
import type { SessionEntry } from "../../config/sessions/types.js";
import { AcpRuntimeError } from "../runtime/errors.js";
import { __testing as registryTesting, registerAcpRuntimeBackend } from "../runtime/registry.js";
import { readAcpSessionEntry, resolveSessionStorePathForAcp } from "../runtime/session-meta.js";
import type { AcpRuntime, AcpRuntimeDoctorReport } from "../runtime/types.js";
import { ACP_BACKEND_MODELS_TTL_MS, __testing, resolveAcpBackendModels } from "./backend-models.js";
import type { AcpSessionResolution } from "./manager.js";

// 「先读后搬」(.goal/SPEC-model-picker-vendor.md §3.2): the account's models are read for a
// conversation that does not run on the vendor yet, without moving it there. A live session is
// read; a fresh list is answered from the cache; otherwise a probe session starts, lists, and is
// closed with its state discarded — unless the conversation moved onto the vendor meanwhile.

const key = "agent:main:main";
const MODELS = [
  { id: "gemini-4-carbon-low", name: "Gemini Carbon (Low)" },
  { id: "gemini-4-neon-high", name: "Gemini Neon (High)" },
];
const meta = {
  backend: "antigravity",
  agent: "main",
  runtimeSessionName: "antigravity:s1",
  mode: "persistent" as const,
  state: "idle" as const,
  lastActivityAt: 1,
};

/** A bot with a model of its own: its conversation runs the embedded loop until a switch. */
const modelBot = {
  acp: { enabled: true, dispatch: { enabled: true } },
  agents: { list: [{ id: "main" }] },
} as unknown as KaijiBotConfig;

const switchedEntry = (backend = "antigravity"): SessionEntry => ({
  sessionId: "s-1",
  // Recent: the store's maintenance prunes an old entry on save.
  updatedAt: Date.now(),
  providerOverride: backend,
  modelOverride: "gemini-4-carbon-low",
});

async function seedEntry(entry: SessionEntry | undefined): Promise<void> {
  const { storePath } = resolveSessionStorePathForAcp({ sessionKey: key, cfg: modelBot });
  await saveSessionStore(storePath, entry ? { [key]: entry } : {});
}

/**
 * As the real manager reads: nothing until a session is initialized, ready from then on, and
 * nothing again once it is closed. `options.started` is a conversation that has its session
 * already — on `options.backend`.
 */
function fakeManager(options: { started?: boolean; backend?: string } = {}, sessionKey = key) {
  let started = options.started === true;
  let backend = options.backend ?? "antigravity";
  const manager = {
    initializeSession: vi.fn(async (input: { backendId?: string }) => {
      started = true;
      backend = input.backendId ?? backend;
      return {
        runtime: {},
        handle: { sessionKey, backend, runtimeSessionName: `${backend}:s1` },
        meta: { ...meta, backend },
      };
    }),
    resolveSession: vi.fn(
      (): AcpSessionResolution =>
        started
          ? { kind: "ready", sessionKey, meta: { ...meta, backend } }
          : { kind: "none", sessionKey },
    ),
    listSessionModels: vi.fn(async () => ({ current: "gemini-4-carbon-low", models: MODELS })),
    closeSession: vi.fn(async (input: { clearMeta?: boolean }) => {
      started = false;
      return { runtimeClosed: true, metaCleared: input.clearMeta === true };
    }),
  };
  return manager;
}

function backendWith(runtime: Partial<AcpRuntime>): AcpRuntime {
  return { ...({} as AcpRuntime), ...runtime };
}

describe("resolveAcpBackendModels", () => {
  let clock: number;
  const now = () => clock;

  beforeEach(async () => {
    clock = 1_000_000;
    __testing.resetAcpBackendModelsCacheForTests();
    registryTesting.resetAcpRuntimeBackendsForTests();
    await seedEntry(undefined);
  });

  afterEach(() => {
    registryTesting.resetAcpRuntimeBackendsForTests();
  });

  it("names a backend that is not registered, and asks nothing of the manager", async () => {
    const manager = fakeManager();

    const answer = await resolveAcpBackendModels({
      cfg: modelBot,
      sessionKey: key,
      backend: "antigravity",
      manager: manager as never,
      now,
    });

    expect(answer).toMatchObject({ ok: false, backend: "antigravity", models: [] });
    expect(answer).toMatchObject({ reason: "ACP_BACKEND_MISSING" });
    expect(answer).not.toHaveProperty("doctor");
    expect(manager.initializeSession).not.toHaveBeenCalled();
    expect(manager.listSessionModels).not.toHaveBeenCalled();
  });

  it("reads a live session's models for a conversation on that backend — nothing is started or closed", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: backendWith({}) });
    await seedEntry(switchedEntry());
    const manager = fakeManager({ started: true });

    const answer = await resolveAcpBackendModels({
      cfg: modelBot,
      sessionKey: key,
      backend: "Antigravity",
      manager: manager as never,
      now,
    });

    expect(answer).toEqual({
      ok: true,
      backend: "antigravity",
      current: "gemini-4-carbon-low",
      models: MODELS,
      source: "session",
    });
    expect(manager.initializeSession).not.toHaveBeenCalled();
    expect(manager.closeSession).not.toHaveBeenCalled();
  });

  it("probes a conversation of the embedded loop: starts on the named backend, lists, and closes with the probe's state discarded", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: backendWith({}) });
    const manager = fakeManager();

    const answer = await resolveAcpBackendModels({
      cfg: modelBot,
      sessionKey: key,
      backend: "antigravity",
      manager: manager as never,
      now,
    });

    expect(answer).toEqual({
      ok: true,
      backend: "antigravity",
      current: null,
      models: MODELS,
      source: "probe",
    });
    expect(manager.initializeSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionKey: key, agent: "main", backendId: "antigravity" }),
    );
    // As a release closes it (dispatch-acp-switch.ts): the vendor forgets the probe's session.
    expect(manager.closeSession).toHaveBeenCalledWith({
      cfg: modelBot,
      sessionKey: key,
      reason: "model-probe",
      discardPersistentState: true,
      clearMeta: true,
      requireAcpSession: false,
      allowBackendUnavailable: true,
    });
    // The conversation did not move: its entry still names no vendor.
    const after = readAcpSessionEntry({ sessionKey: key, cfg: modelBot });
    expect(after?.entry?.providerOverride).toBeUndefined();
  });

  it("revives a switched conversation that lost its session on the model it was switched to, and keeps that session", async () => {
    // After a gateway restart a switched conversation keeps its entry — the vendor and the model
    // it was switched to — and has no live session. The picker's reading (the vendor's cell, asked
    // for) starts the conversation's own session again: on that model, not on the vendor's
    // default, and it stays — the next message runs on it.
    registerAcpRuntimeBackend({ id: "antigravity", runtime: backendWith({}) });
    await seedEntry(switchedEntry());
    const manager = fakeManager();

    await resolveAcpBackendModels({
      cfg: modelBot,
      sessionKey: key,
      backend: "antigravity",
      manager: manager as never,
      now,
    });

    expect(manager.initializeSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionKey: key,
        agent: "main",
        backendId: "antigravity",
        runtimeOptions: { model: "gemini-4-carbon-low" },
      }),
    );
    expect(manager.closeSession).not.toHaveBeenCalled();
  });

  it("does not carry a switched conversation's model to a session started on another backend", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: backendWith({}) });
    registerAcpRuntimeBackend({ id: "other-vendor", runtime: backendWith({}) });
    await seedEntry(switchedEntry());
    const manager = fakeManager();

    await resolveAcpBackendModels({
      cfg: modelBot,
      sessionKey: key,
      backend: "other-vendor",
      manager: manager as never,
      now,
    });

    const started = manager.initializeSession.mock.calls[0]?.[0] as {
      backendId?: string;
      runtimeOptions?: { model?: string };
    };
    expect(started?.backendId).toBe("other-vendor");
    expect(started?.runtimeOptions?.model).toBeUndefined();
  });

  it("answers from the cache while the list is fresh, and probes again once it is not", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: backendWith({}) });
    const manager = fakeManager();
    const ask = () =>
      resolveAcpBackendModels({
        cfg: modelBot,
        sessionKey: key,
        backend: "antigravity",
        manager: manager as never,
        now,
      });

    expect(await ask()).toMatchObject({ ok: true, source: "probe" });
    clock += ACP_BACKEND_MODELS_TTL_MS - 1;
    expect(await ask()).toEqual({
      ok: true,
      backend: "antigravity",
      current: null,
      models: MODELS,
      source: "cache",
    });
    // One probe, one list: the cached answers asked nothing of the vendor.
    expect(manager.initializeSession).toHaveBeenCalledTimes(1);
    expect(manager.listSessionModels).toHaveBeenCalledTimes(1);

    clock += 2;
    expect(await ask()).toMatchObject({ ok: true, source: "probe" });
    expect(manager.initializeSession).toHaveBeenCalledTimes(2);
  });

  it("keeps the session the conversation moved onto while the probe ran", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: backendWith({}) });
    const manager = fakeManager();
    // A `/model antigravity/<id>` picked while the probe was listing: the switch reuses the
    // probe's session and writes the conversation's choice.
    manager.listSessionModels.mockImplementation(async () => {
      await seedEntry(switchedEntry());
      return { current: "gemini-4-carbon-low", models: MODELS };
    });

    const answer = await resolveAcpBackendModels({
      cfg: modelBot,
      sessionKey: key,
      backend: "antigravity",
      manager: manager as never,
      now,
    });

    expect(answer).toMatchObject({ ok: true, source: "probe" });
    expect(manager.closeSession).not.toHaveBeenCalled();
  });

  it("closes the probe when the list cannot be read, and says why with the vendor's own diagnosis", async () => {
    const doctor = vi.fn(
      async (): Promise<AcpRuntimeDoctorReport> => ({
        ok: false,
        code: "AGY_SIGN_IN_REQUIRED",
        message: "Antigravity is not signed in on this machine.",
      }),
    );
    registerAcpRuntimeBackend({ id: "antigravity", runtime: backendWith({ doctor }) });
    const manager = fakeManager();
    manager.listSessionModels.mockRejectedValue(
      new AcpRuntimeError("ACP_SESSION_INIT_FAILED", "This conversation has no running session."),
    );

    const answer = await resolveAcpBackendModels({
      cfg: modelBot,
      sessionKey: key,
      backend: "antigravity",
      manager: manager as never,
      now,
    });

    expect(answer).toEqual({
      ok: false,
      backend: "antigravity",
      models: [],
      reason: "ACP_SESSION_INIT_FAILED",
      message: "This conversation has no running session.",
      doctor: {
        ok: false,
        code: "AGY_SIGN_IN_REQUIRED",
        message: "Antigravity is not signed in on this machine.",
      },
    });
    expect(manager.closeSession).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "model-probe", clearMeta: true }),
    );
    // A failure is not cached: the next open asks again.
    await seedEntry(undefined);
    clock += 1;
    expect(
      await resolveAcpBackendModels({
        cfg: modelBot,
        sessionKey: key,
        backend: "antigravity",
        manager: manager as never,
        now,
      }),
    ).toMatchObject({ ok: false });
    expect(manager.initializeSession).toHaveBeenCalledTimes(2);
  });

  it("says why when the session cannot start at all, and closes nothing", async () => {
    const doctor = vi.fn(
      async (): Promise<AcpRuntimeDoctorReport> => ({
        ok: false,
        code: "AGY_SIGN_IN_REQUIRED",
        message: "Antigravity is not signed in on this machine.",
        installCommand: "/acp install",
      }),
    );
    registerAcpRuntimeBackend({ id: "antigravity", runtime: backendWith({ doctor }) });
    const manager = fakeManager();
    manager.initializeSession.mockRejectedValue(
      new AcpRuntimeError("ACP_BACKEND_UNAVAILABLE", "agy could not be started."),
    );

    const answer = await resolveAcpBackendModels({
      cfg: modelBot,
      sessionKey: key,
      backend: "antigravity",
      manager: manager as never,
      now,
    });

    expect(answer).toMatchObject({
      ok: false,
      reason: "ACP_BACKEND_UNAVAILABLE",
      message: "agy could not be started.",
    });
    expect(answer).toMatchObject({
      doctor: {
        ok: false,
        code: "AGY_SIGN_IN_REQUIRED",
        message: "Antigravity is not signed in on this machine.",
        installCommand: "/acp install",
      },
    });
    expect(manager.closeSession).not.toHaveBeenCalled();
  });

  it("does not probe while the conversation has its session on another backend", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: backendWith({}) });
    const manager = fakeManager({ started: true, backend: "other" });

    const answer = await resolveAcpBackendModels({
      cfg: modelBot,
      sessionKey: key,
      backend: "antigravity",
      manager: manager as never,
      now,
    });

    expect(answer).toMatchObject({ ok: false, reason: "ACP_SESSION_OTHER_BACKEND" });
    expect(manager.initializeSession).not.toHaveBeenCalled();
    expect(manager.listSessionModels).not.toHaveBeenCalled();
    expect(manager.closeSession).not.toHaveBeenCalled();
  });

  it("probes nothing for what is not a conversation with one interlocutor", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: backendWith({}) });
    const groupKey = "agent:main:group:room-1";
    const manager = fakeManager({}, groupKey);

    const answer = await resolveAcpBackendModels({
      cfg: modelBot,
      sessionKey: groupKey,
      backend: "antigravity",
      manager: manager as never,
      now,
    });

    expect(answer).toMatchObject({ ok: false, reason: "ACP_NOT_A_CONVERSATION" });
    expect(manager.initializeSession).not.toHaveBeenCalled();
  });

  it("answers a disabled dispatch with the error the switch would answer", async () => {
    registerAcpRuntimeBackend({ id: "antigravity", runtime: backendWith({}) });
    const manager = fakeManager();
    const cfg = {
      ...modelBot,
      acp: { enabled: true, dispatch: { enabled: false } },
    } as unknown as KaijiBotConfig;

    const answer = await resolveAcpBackendModels({
      cfg,
      sessionKey: key,
      backend: "antigravity",
      manager: manager as never,
      now,
    });

    expect(answer).toMatchObject({ ok: false, reason: "ACP_DISPATCH_DISABLED" });
    expect(manager.initializeSession).not.toHaveBeenCalled();
  });
});
