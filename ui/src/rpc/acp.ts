export type GatewayRequest = <T = unknown>(method: string, params?: unknown) => Promise<T>;

// A conversation that runs on a vendor's own agent (C2, `.goal/SPEC-antigravity-quota.md`):
// what its model picker asks the gateway. `acp.session.models` says whether the conversation
// comes to the vendor — switched to it, or its bot configured for it — and lists the account's
// models as the session's agent states them; `acp.session.model` switches the live session to
// one of them, what `/acp model` does.

export type AcpSessionModel = { id: string; name?: string };

/** A conversation that comes to a vendor's own agent: switched to it, or its bot configured for it. */
export type AcpSessionVendor = {
  conversation: "switched" | "configured";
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
  if (!res || (res.conversation !== "switched" && res.conversation !== "configured")) {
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
