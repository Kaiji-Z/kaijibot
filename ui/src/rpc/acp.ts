export type GatewayRequest = <T = unknown>(method: string, params?: unknown) => Promise<T>;

// A conversation that runs on a vendor's own agent (C2, `.goal/SPEC-antigravity-quota.md`):
// what its model picker asks the gateway. `acp.session.models` says whether the conversation
// comes to the vendor — switched to it, never by its bot's configuration since 2027-01-02 — and
// lists the account's models as the session's agent states them; `acp.session.model` switches the live session to
// one of them, what `/acp model` does.

export type AcpSessionModel = { id: string; name?: string };

/** A conversation that comes to a vendor's own agent: it was switched to it. */
export type AcpSessionVendor = {
  conversation: "switched";
  backend: string;
  /** The model the live session runs, as its agent states it; null before there is a session. */
  current: string | null;
  models: AcpSessionModel[];
  /** Why none are listed when the list is empty: no session yet, or one that cannot be read. */
  reason?: string;
};

/** What the gateway answers: the vendor, or that the conversation is not on one. */
export type AcpSessionModels = AcpSessionVendor | { conversation: null };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * What the vendor's group holds for this conversation; null when the gateway has nothing to
 * show — the conversation is not on a vendor's agent, or the call failed (a gateway without
 * the method, a refused scope): the picker goes on with KaijiBot's own providers.
 */
export async function fetchAcpSessionModels(
  request: GatewayRequest,
  sessionKey: string,
): Promise<AcpSessionVendor | null> {
  let raw: unknown;
  try {
    raw = await request("acp.session.models", { sessionKey });
  } catch {
    return null;
  }
  const res = asRecord(raw);
  // `configured` (a bot's own conversation, by its configuration) was answered by the gateways
  // of v2027.1.2 alone, for the one day it existed; a conversation that is not switched is not on
  // a vendor's agent.
  if (!res || res.conversation !== "switched") {
    return null;
  }
  const backend = asString(res.backend);
  if (!backend) {
    return null;
  }
  return {
    conversation: res.conversation,
    backend,
    current: asString(res.current),
    models: Array.isArray(res.models)
      ? res.models.flatMap((entry) => {
          const model = asRecord(entry);
          const id = asString(model?.id);
          return id
            ? [{ id, ...(asString(model?.name) ? { name: asString(model?.name)! } : {}) }]
            : [];
        })
      : [],
    ...(asString(res.reason) ? { reason: asString(res.reason)! } : {}),
  };
}

/**
 * Switches the conversation's live session on the vendor to one of the account's models.
 * Throws the gateway's refusal (a model the account does not offer, an agent that could not
 * switch) — the caller says it inline.
 */
export async function setAcpSessionModel(
  request: GatewayRequest,
  sessionKey: string,
  model: string,
): Promise<void> {
  await request("acp.session.model", { sessionKey, model });
}

// The picker's agent row (.goal/SPEC-model-picker-vendor.md): one agent per registered vendor
// backend, and 「先读后搬」 — a backend's models for a conversation that does not run on it yet,
// read without moving it (a probe session lists them and is closed again).

export type AcpBackendInfo = { id: string; healthy: boolean };

/** What the vendor says of itself when its session could not start: a sign-in, an install. */
export type AcpBackendDoctor = {
  ok: boolean;
  code?: string;
  message: string;
  installCommand?: string;
};

export type AcpBackendModels =
  | {
      ok: true;
      backend: string;
      /** The model the conversation's own session runs on the vendor; null when it runs on none. */
      current: string | null;
      models: AcpSessionModel[];
      source: "session" | "cache" | "probe";
    }
  | {
      ok: false;
      backend: string;
      reason: string;
      message: string;
      doctor?: AcpBackendDoctor;
    };

/**
 * The registered backends; null when the gateway will not say (a gateway without the method,
 * a refused scope) — the picker goes on with KaijiBot's own providers.
 */
export async function fetchAcpBackends(request: GatewayRequest): Promise<AcpBackendInfo[] | null> {
  let raw: unknown;
  try {
    raw = await request("acp.backends", {});
  } catch {
    return null;
  }
  const res = asRecord(raw);
  if (!res || !Array.isArray(res.backends)) {
    return null;
  }
  return res.backends.flatMap((entry) => {
    const backend = asRecord(entry);
    const id = asString(backend?.id);
    return id ? [{ id, healthy: backend?.healthy === true }] : [];
  });
}

/**
 * A vendor's models for this conversation, read without moving it. A refusal from the gateway
 * (`ok: false`, with the reason and the vendor's diagnosis) is an answer, not a throw; a failed
 * request throws and the caller says it.
 */
export async function fetchAcpBackendModels(
  request: GatewayRequest,
  sessionKey: string,
  backend: string,
): Promise<AcpBackendModels> {
  const raw = asRecord(await request("acp.backend.models", { sessionKey, backend }));
  if (!raw) {
    throw new Error("the gateway answered nothing");
  }
  if (raw.ok !== true) {
    return {
      ok: false,
      backend: asString(raw.backend) ?? backend,
      reason: asString(raw.reason) ?? "UNKNOWN",
      message: asString(raw.message) ?? "",
      ...(asRecord(raw.doctor) ? { doctor: readDoctor(asRecord(raw.doctor)!) } : {}),
    };
  }
  return {
    ok: true,
    backend: asString(raw.backend) ?? backend,
    current: asString(raw.current),
    models: Array.isArray(raw.models)
      ? raw.models.flatMap((entry) => {
          const model = asRecord(entry);
          const id = asString(model?.id);
          return id
            ? [{ id, ...(asString(model?.name) ? { name: asString(model?.name)! } : {}) }]
            : [];
        })
      : [],
    source: raw.source === "session" || raw.source === "cache" ? raw.source : "probe",
  };
}

function readDoctor(raw: Record<string, unknown>): AcpBackendDoctor {
  return {
    ok: raw.ok === true,
    ...(asString(raw.code) ? { code: asString(raw.code)! } : {}),
    message: asString(raw.message) ?? "",
    ...(asString(raw.installCommand) ? { installCommand: asString(raw.installCommand)! } : {}),
  };
}
