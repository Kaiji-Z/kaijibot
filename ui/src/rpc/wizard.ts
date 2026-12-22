import type { GatewayRequest } from "./agents.ts";

// T5.8 setup wizard (spec §5.4 first-run card + the 系统 › 向导 section): the gateway runs
// the onboard setup flow (src/wizard/setup.ts) behind four RPCs. Shapes follow
// src/gateway/protocol/schema/wizard.ts. Two contract points the UI relies on:
//  - EVERY step must be answered through wizard.next {answer:{stepId, value}} — including
//    note steps (the server ignores their value) — or wizard.next returns the same step.
//  - wizard.next WITHOUT an answer returns the current step, which is how a resumed client
//    (or a replay after 后退) picks up where the runner is parked.
// wizard.status reports only {status, error}; the session is purged server-side once it is
// no longer running, and only one wizard may run at a time (wizard.start → UNAVAILABLE).

export type WizardStepType =
  | "note"
  | "select"
  | "text"
  | "confirm"
  | "multiselect"
  | "progress"
  | "action";

export type WizardStepOption = { value: unknown; label: string; hint?: string };

export type WizardStep = {
  id: string;
  type: WizardStepType;
  title?: string;
  message?: string;
  options?: WizardStepOption[];
  initialValue?: unknown;
  placeholder?: string;
  sensitive?: boolean;
  executor?: "gateway" | "client";
};

export type WizardRunStatus = "running" | "done" | "cancelled" | "error";

export type WizardNextResult = {
  done: boolean;
  step?: WizardStep;
  status?: WizardRunStatus;
  error?: string;
};

export type WizardStartResult = WizardNextResult & { sessionId: string };

export type WizardStatusResult = { status: WizardRunStatus; error?: string };

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readStatus(value: unknown): WizardRunStatus | undefined {
  return value === "running" || value === "done" || value === "cancelled" || value === "error"
    ? value
    : undefined;
}

function readStep(value: unknown): WizardStep | undefined {
  const raw = asRecord(value);
  if (typeof raw.id !== "string" || !raw.id) {
    return undefined;
  }
  return raw as unknown as WizardStep;
}

export async function wizardStart(
  request: GatewayRequest,
  params: { mode?: "local" | "remote"; workspace?: string } = {},
): Promise<WizardStartResult> {
  const payload = asRecord(await request("wizard.start", params));
  return {
    sessionId: typeof payload.sessionId === "string" ? payload.sessionId : "",
    done: payload.done === true,
    step: readStep(payload.step),
    status: readStatus(payload.status),
    error: typeof payload.error === "string" ? payload.error : undefined,
  };
}

export async function wizardNext(
  request: GatewayRequest,
  params: { sessionId: string; answer?: { stepId: string; value?: unknown } },
): Promise<WizardNextResult> {
  const payload = asRecord(await request("wizard.next", params));
  return {
    done: payload.done === true,
    step: readStep(payload.step),
    status: readStatus(payload.status),
    error: typeof payload.error === "string" ? payload.error : undefined,
  };
}

export async function wizardStatus(
  request: GatewayRequest,
  params: { sessionId: string },
): Promise<WizardStatusResult> {
  const payload = asRecord(await request("wizard.status", params));
  return {
    status: readStatus(payload.status) ?? "error",
    error: typeof payload.error === "string" ? payload.error : undefined,
  };
}

export async function wizardCancel(
  request: GatewayRequest,
  params: { sessionId: string },
): Promise<WizardStatusResult> {
  const payload = asRecord(await request("wizard.cancel", params));
  return {
    status: readStatus(payload.status) ?? "cancelled",
    error: typeof payload.error === "string" ? payload.error : undefined,
  };
}
