import { beforeEach, describe, expect, it, vi } from "vitest";

// C2 (.goal/SPEC-antigravity-quota.md §3): the Control UI's model picker on a conversation that
// runs on a vendor's agent. `acp.session.models` names the vendor and lists the account's models
// as the session's agent states them; `acp.session.model` switches the live session to one of
// them — what `/acp model` does, over the gateway — and keeps the choice with the conversation.

const mocks = vi.hoisted(() => ({
  resolveAcpConversation: vi.fn(),
  resolveSession: vi.fn(),
  listSessionModels: vi.fn(),
  setSessionConfigOption: vi.fn(),
  updateSessionStore: vi.fn(),
  emitSessionsChanged: vi.fn(),
  listAcpRuntimeBackends: vi.fn(),
  resolveAcpBackendModels: vi.fn(),
}));

vi.mock("../../acp/runtime/registry.js", () => ({
  listAcpRuntimeBackends: mocks.listAcpRuntimeBackends,
}));

vi.mock("../../acp/control-plane/backend-models.js", () => ({
  resolveAcpBackendModels: mocks.resolveAcpBackendModels,
}));

vi.mock("../../acp/control-plane/agent-default.js", () => ({
  resolveAcpConversation: mocks.resolveAcpConversation,
}));

vi.mock("../../acp/control-plane/manager.js", () => ({
  getAcpSessionManager: () => ({
    resolveSession: mocks.resolveSession,
    listSessionModels: mocks.listSessionModels,
    setSessionConfigOption: mocks.setSessionConfigOption,
  }),
}));

vi.mock("../../config/sessions/store.js", () => ({
  updateSessionStore: mocks.updateSessionStore,
}));

vi.mock("../session-utils.js", () => ({
  resolveGatewaySessionStoreTarget: () => ({ storePath: "/tmp/sessions.json" }),
  loadGatewaySessionRow: () => null,
}));

vi.mock("./sessions.js", () => ({
  emitSessionsChanged: mocks.emitSessionsChanged,
}));

vi.mock("../../config/config.js", () => ({
  loadConfig: () => ({ acp: { enabled: true } }),
}));

import { AcpRuntimeError } from "../../acp/runtime/errors.js";
import { ErrorCodes } from "../protocol/index.js";
import { acpSessionHandlers } from "./acp.js";

type RespondCall = [boolean, unknown?, { code: string; message: string; details?: unknown }?];

const key = "agent:main:ui:operator";
const MODELS = [
  { id: "gemini-4-carbon-low", name: "Gemini Carbon (Low)" },
  { id: "gemini-4-neon-high", name: "Gemini Neon (High)" },
];

/** The store the switch writes into: the conversation's entry is there, on another model. */
const STORE = {
  [key]: { sessionId: "s-1", model: "gemini-4-carbon-low", updatedAt: 10 },
};

type AcpMethod = "acp.session.models" | "acp.session.model" | "acp.backends" | "acp.backend.models";

async function call(method: AcpMethod, params: unknown) {
  // A holder, not a `let`: the respond callback's assignment is invisible to control flow.
  const held: { value: RespondCall | null } = { value: null };
  await acpSessionHandlers[method]({
    req: { type: "req", id: "req-1", method },
    params: (params ?? {}) as Record<string, unknown>,
    client: null,
    isWebchatConnect: () => false,
    respond: (...args: RespondCall) => {
      held.value = args;
    },
    context: {
      getSessionEventSubscriberConnIds: () => new Set(["conn-1"]),
    } as never,
  });
  if (!held.value) {
    throw new Error(`${method} did not respond`);
  }
  return held.value;
}

beforeEach(() => {
  mocks.resolveAcpConversation.mockReset();
  mocks.resolveSession.mockReset();
  mocks.resolveSession.mockReturnValue({ kind: "ready", sessionKey: key, meta: {} });
  mocks.listSessionModels.mockReset();
  mocks.setSessionConfigOption.mockReset();
  mocks.updateSessionStore.mockReset();
  mocks.emitSessionsChanged.mockReset();
  mocks.updateSessionStore.mockImplementation(async (_path, mutator) =>
    mutator(structuredClone(STORE)),
  );
  mocks.listAcpRuntimeBackends.mockReset();
  mocks.resolveAcpBackendModels.mockReset();
});

describe("acp.session.models", () => {
  it("names the vendor and lists the account's models for a conversation switched to it, with the one it runs", async () => {
    mocks.resolveAcpConversation.mockReturnValue({ kind: "switched", backend: "antigravity" });
    mocks.listSessionModels.mockResolvedValue({ current: "gemini-4-carbon-low", models: MODELS });

    const [ok, payload] = await call("acp.session.models", { sessionKey: key });

    expect(ok).toBe(true);
    expect(payload).toEqual({
      conversation: "switched",
      backend: "antigravity",
      current: "gemini-4-carbon-low",
      models: MODELS,
    });
    expect(mocks.listSessionModels).toHaveBeenCalledWith({
      sessionKey: key,
      cfg: expect.anything(),
    });
  });

  it("answers nothing to pick for a conversation that does not run on a vendor's agent", async () => {
    mocks.resolveAcpConversation.mockReturnValue(null);

    const [ok, payload] = await call("acp.session.models", { sessionKey: key });

    expect(ok).toBe(true);
    expect(payload).toEqual({ conversation: null });
    expect(mocks.listSessionModels).not.toHaveBeenCalled();
  });

  it("names the vendor with no models when its session is not there yet — a switched conversation before its first message", async () => {
    mocks.resolveAcpConversation.mockReturnValue({ kind: "switched", backend: "antigravity" });
    mocks.resolveSession.mockReturnValue({ kind: "none", sessionKey: key });

    const [ok, payload] = await call("acp.session.models", { sessionKey: key });

    expect(ok).toBe(true);
    expect(payload).toEqual({
      conversation: "switched",
      backend: "antigravity",
      current: null,
      models: [],
      reason: "ACP_SESSION_NOT_FOUND",
    });
    // Nothing is asked of the vendor: there is no session to ask.
    expect(mocks.listSessionModels).not.toHaveBeenCalled();
  });

  it("refuses params it cannot read", async () => {
    const [ok, , error] = await call("acp.session.models", {});
    expect(ok).toBe(false);
    expect(error?.code).toBe(ErrorCodes.INVALID_REQUEST);
  });
});

describe("acp.session.model", () => {
  it("switches the live session to a model the account offers and keeps the choice with the conversation", async () => {
    mocks.resolveAcpConversation.mockReturnValue({ kind: "switched", backend: "antigravity" });
    mocks.listSessionModels.mockResolvedValue({ current: "gemini-4-carbon-low", models: MODELS });
    mocks.setSessionConfigOption.mockResolvedValue({ model: "gemini-4-neon-high" });

    const [ok, payload] = await call("acp.session.model", {
      sessionKey: key,
      model: "gemini-4-neon-high",
    });

    expect(ok).toBe(true);
    expect(payload).toEqual({ ok: true, backend: "antigravity", model: "gemini-4-neon-high" });
    expect(mocks.setSessionConfigOption).toHaveBeenCalledWith({
      cfg: expect.anything(),
      sessionKey: key,
      key: "model",
      value: "gemini-4-neon-high",
    });
    // The conversation's entry names the model it was switched to, as `/model <vendor>/<model>`
    // leaves it: a session that has to start again starts on it.
    expect(mocks.updateSessionStore).toHaveBeenCalledTimes(1);
    expect(mocks.updateSessionStore.mock.calls[0]?.[1]).toBeTypeOf("function");
    const store = structuredClone(STORE);
    await mocks.updateSessionStore.mock.calls[0]?.[1](store);
    expect(store[key]).toMatchObject({
      providerOverride: "antigravity",
      modelOverride: "gemini-4-neon-high",
    });
    // The page's model chip follows the row: the same event a pick on KaijiBot's own side sends.
    expect(mocks.emitSessionsChanged).toHaveBeenCalledWith(expect.anything(), {
      sessionKey: key,
      reason: "patch",
    });
  });

  it("refuses a model the account does not offer and names the ones it does; nothing is written", async () => {
    mocks.resolveAcpConversation.mockReturnValue({ kind: "switched", backend: "antigravity" });
    mocks.listSessionModels.mockResolvedValue({ current: "gemini-4-carbon-low", models: MODELS });

    const [ok, , error] = await call("acp.session.model", {
      sessionKey: key,
      model: "gemini-9-turbo",
    });

    expect(ok).toBe(false);
    expect(error?.code).toBe(ErrorCodes.INVALID_REQUEST);
    expect(error?.message).toContain("gemini-4-carbon-low");
    expect(mocks.setSessionConfigOption).not.toHaveBeenCalled();
    expect(mocks.updateSessionStore).not.toHaveBeenCalled();
  });

  it("takes the id as given from an agent that lists no models", async () => {
    mocks.resolveAcpConversation.mockReturnValue({ kind: "switched", backend: "antigravity" });
    mocks.listSessionModels.mockRejectedValue(
      new AcpRuntimeError("ACP_BACKEND_UNSUPPORTED_CONTROL", "lists none"),
    );
    mocks.setSessionConfigOption.mockResolvedValue({ model: "some-model" });

    const [ok, payload] = await call("acp.session.model", { sessionKey: key, model: "some-model" });

    expect(ok).toBe(true);
    expect(payload).toMatchObject({ ok: true, model: "some-model" });
    expect(mocks.setSessionConfigOption).toHaveBeenCalledTimes(1);
  });

  it("refuses a conversation that does not run on a vendor's agent", async () => {
    mocks.resolveAcpConversation.mockReturnValue(null);

    const [ok, , error] = await call("acp.session.model", { sessionKey: key, model: "x" });

    expect(ok).toBe(false);
    expect(error?.code).toBe(ErrorCodes.INVALID_REQUEST);
    expect(mocks.setSessionConfigOption).not.toHaveBeenCalled();
  });

  it("says why when the switch fails", async () => {
    mocks.resolveAcpConversation.mockReturnValue({ kind: "switched", backend: "antigravity" });
    mocks.listSessionModels.mockResolvedValue({ current: "gemini-4-carbon-low", models: MODELS });
    mocks.setSessionConfigOption.mockRejectedValue(
      new AcpRuntimeError("ACP_BACKEND_UNSUPPORTED_CONTROL", "no set_config_option"),
    );

    const [ok, , error] = await call("acp.session.model", {
      sessionKey: key,
      model: "gemini-4-neon-high",
    });

    expect(ok).toBe(false);
    expect(error?.code).toBe(ErrorCodes.INVALID_REQUEST);
    expect(error?.details).toEqual({ reason: "ACP_BACKEND_UNSUPPORTED_CONTROL" });
  });
});

// 「先读后搬」(.goal/SPEC-model-picker-vendor.md §3.2): the picker's agent row, and a vendor's
// models for a conversation that does not run on it yet — read, never moved.
describe("acp.backends", () => {
  it("names the registered backends, each with whether it is healthy", async () => {
    mocks.listAcpRuntimeBackends.mockReturnValue([
      { id: "antigravity", healthy: true },
      { id: "acpx", healthy: false },
    ]);

    const [ok, payload] = await call("acp.backends", {});

    expect(ok).toBe(true);
    expect(payload).toEqual({
      backends: [
        { id: "antigravity", healthy: true },
        { id: "acpx", healthy: false },
      ],
    });
  });
});

describe("acp.backend.models", () => {
  it("reads a vendor's models for a conversation that does not run on it, and moves nothing", async () => {
    mocks.resolveAcpConversation.mockReturnValue(null);
    mocks.resolveAcpBackendModels.mockResolvedValue({
      ok: true,
      backend: "antigravity",
      current: null,
      models: MODELS,
      source: "probe",
    });

    const [ok, payload] = await call("acp.backend.models", {
      sessionKey: key,
      backend: "antigravity",
    });

    expect(ok).toBe(true);
    expect(payload).toEqual({
      ok: true,
      backend: "antigravity",
      current: null,
      models: MODELS,
      source: "probe",
    });
    expect(mocks.resolveAcpBackendModels).toHaveBeenCalledWith({
      cfg: expect.anything(),
      sessionKey: key,
      backend: "antigravity",
      manager: expect.anything(),
    });
    // A reading is not a change: nothing is switched, no event is sent.
    expect(mocks.setSessionConfigOption).not.toHaveBeenCalled();
    expect(mocks.updateSessionStore).not.toHaveBeenCalled();
    expect(mocks.emitSessionsChanged).not.toHaveBeenCalled();
  });

  it("answers the reason and the vendor's own diagnosis when the models could not be read", async () => {
    mocks.resolveAcpConversation.mockReturnValue(null);
    mocks.resolveAcpBackendModels.mockResolvedValue({
      ok: false,
      backend: "antigravity",
      models: [],
      reason: "ACP_SESSION_INIT_FAILED",
      message: "This conversation has no running Antigravity session.",
      doctor: {
        ok: false,
        code: "AGY_SIGN_IN_REQUIRED",
        message: "Antigravity is not signed in on this machine.",
      },
    });

    const [ok, payload] = await call("acp.backend.models", {
      sessionKey: key,
      backend: "antigravity",
    });

    // A success frame: the picker shows the reason and the way on, not a failed request.
    expect(ok).toBe(true);
    expect(payload).toMatchObject({
      ok: false,
      backend: "antigravity",
      reason: "ACP_SESSION_INIT_FAILED",
      doctor: { code: "AGY_SIGN_IN_REQUIRED" },
    });
  });

  it("refuses params it cannot read", async () => {
    const [ok, , error] = await call("acp.backend.models", { sessionKey: key });
    expect(ok).toBe(false);
    expect(error?.code).toBe(ErrorCodes.INVALID_REQUEST);
    expect(mocks.resolveAcpBackendModels).not.toHaveBeenCalled();
  });

  it("refuses params it cannot read", async () => {
    const [ok, , error] = await call("acp.backends", { sessionKey: key });
    expect(ok).toBe(false);
    expect(error?.code).toBe(ErrorCodes.INVALID_REQUEST);
    expect(mocks.listAcpRuntimeBackends).not.toHaveBeenCalled();
  });
});
