import { readBestEffortConfig, type KaijiBotConfig } from "../config/config.js";
import { callGatewayCli, resolveGatewayCredentialsWithSecretInputs } from "../gateway/call.js";
import { normalizeOptionalString } from "../shared/string-coerce.js";
import { canBindLoopbackPort } from "./ports-probe.js";
import { loadGatewayTlsRuntime } from "./tls/gateway.js";

// After the request the gateway gives itself 15s to finish its running turns and 25s to shut
// down, then force-exits. It gets a little longer than that here; the budget is spent on its
// port first and whatever is left on its exit. Past it the caller falls back to a hard kill.
export const GATEWAY_GRACEFUL_STOP_TIMEOUT_MS = 45_000;
// Connecting and being answered is quick when the gateway is healthy; a hung one must not
// cost the caller the whole budget before the hard kill starts.
const GATEWAY_GRACEFUL_STOP_REQUEST_TIMEOUT_MS = 5_000;
// The port closes last: on Windows the processes were gone 0.1-0.6 s after it (measured). A
// gateway that is still unloading gets this long to leave instead of a kill.
const PROCESS_EXIT_SETTLE_MIN_MS = 5_000;
const PROCESS_EXIT_POLL_MS = 250;
const PORT_POLL_MS = 250;

export type GatewayGracefulStopOutcome =
  // The listener closed by itself and the process is gone (or its liveness is unknown).
  | { kind: "stopped" }
  // The gateway took the request but did not close and leave in time.
  | { kind: "timeout" }
  // Nothing answered: an older gateway, a hung process, a gateway that refused every
  // credential. Nothing to wait for.
  | { kind: "unreachable" };

type GatewayStopAuth = { token?: string; password?: string };

type GatewayStopCallOptions = {
  url: string;
  method: "gateway.stop";
  params: { note: string; delayMs: number };
  timeoutMs: number;
  token?: string;
  password?: string;
  tlsFingerprint?: string;
};

export type StopGatewayGracefullyParams = {
  port: number;
  reason: string;
  /** Defaults to loopback on the port, in the scheme the config says the gateway speaks. */
  url?: string;
  /**
   * Credentials of the gateway on that port, such as the ones in its task script. They are
   * offered first; the ones the CLI itself uses follow.
   */
  auth?: { token?: string; password?: string };
  timeoutMs?: number;
  /** Defaults to polling until every loopback address of the port can be bound again. */
  waitForPortFree?: (port: number, timeoutMs: number) => Promise<boolean>;
  /** When given, the outcome is "stopped" only once the process is gone too. */
  isProcessAlive?: () => boolean;
  callGateway?: (options: GatewayStopCallOptions) => Promise<unknown>;
};

async function loadConfigBestEffort(): Promise<KaijiBotConfig | undefined> {
  try {
    return await readBestEffortConfig();
  } catch {
    return undefined;
  }
}

function normalizeAuth(auth: GatewayStopAuth | undefined): GatewayStopAuth {
  const token = normalizeOptionalString(auth?.token);
  const password = normalizeOptionalString(auth?.password);
  return {
    ...(token ? { token } : {}),
    ...(password ? { password } : {}),
  };
}

function sameAuth(left: GatewayStopAuth, right: GatewayStopAuth): boolean {
  return left.token === right.token && left.password === right.password;
}

// The gateway prefers the credentials in its config; the CLI prefers the ones in its
// environment. Where both exist and differ, asking with the environment's is refused. So the
// request is offered with the caller's credentials, then with the CLI's: config first, the
// order the gateway itself resolves them in, the environment's after.
async function resolveStopAuthCandidates(
  params: StopGatewayGracefullyParams,
  cfg: KaijiBotConfig,
): Promise<GatewayStopAuth[]> {
  const resolve = async (precedence: "env-first" | "config-first"): Promise<GatewayStopAuth> => {
    try {
      return normalizeAuth(
        await resolveGatewayCredentialsWithSecretInputs({
          config: cfg,
          env: process.env,
          localTokenPrecedence: precedence,
          localPasswordPrecedence: precedence,
        }),
      );
    } catch {
      // A SecretRef that cannot be resolved here is simply not a credential on offer.
      return {};
    }
  };
  const [configFirst, envFirst] = await Promise.all([
    resolve("config-first"),
    resolve("env-first"),
  ]);
  const candidates: GatewayStopAuth[] = [];
  for (const candidate of [normalizeAuth(params.auth), configFirst, envFirst]) {
    if (!candidate || sameAuth(candidate, {})) {
      continue;
    }
    if (candidates.some((existing) => sameAuth(existing, candidate))) {
      continue;
    }
    candidates.push(candidate);
  }
  return candidates.length > 0 ? candidates : [{}];
}

// The URL is always explicit, so that the port is the caller's and not whatever the config
// says. That also means callGatewayCli reuses nothing implicitly: neither the CLI's
// credentials nor the TLS pinning of a config-served URL. Both are resolved here by hand.
async function resolveStopRequests(
  params: StopGatewayGracefullyParams,
): Promise<GatewayStopCallOptions[]> {
  const cfg = (await loadConfigBestEffort()) ?? ({} as KaijiBotConfig);
  const tlsConfig = cfg.gateway?.tls;
  let tlsFingerprint: string | undefined;
  if (params.url ? params.url.startsWith("wss://") : tlsConfig?.enabled === true) {
    // A stop request must not be what creates a certificate the gateway does not have.
    const tlsRuntime = await loadGatewayTlsRuntime({
      ...tlsConfig,
      enabled: true,
      autoGenerate: false,
    }).catch(() => undefined);
    tlsFingerprint = tlsRuntime?.enabled ? tlsRuntime.fingerprintSha256 : undefined;
  }
  const scheme = params.url ? "" : tlsConfig?.enabled === true ? "wss" : "ws";
  const url = params.url ?? `${scheme}://127.0.0.1:${params.port}`;
  return (await resolveStopAuthCandidates(params, cfg)).map((auth) => ({
    url,
    method: "gateway.stop",
    params: { note: params.reason, delayMs: 0 },
    timeoutMs: GATEWAY_GRACEFUL_STOP_REQUEST_TIMEOUT_MS,
    ...auth,
    ...(tlsFingerprint ? { tlsFingerprint } : {}),
  }));
}

// A refused handshake comes back as a 1008 close. The gateway answers the connect request
// with "unauthorized: ..." and then closes with 1008 and that text as the reason, and a close
// carries the code the gateway sent, never the one the client closed with. Other closes (1006
// when nothing is listening, 4001 when a connected gateway changed its auth) are not about the
// credentials offered here, so nothing is retried on them.
function isCredentialRefusal(error: unknown): boolean {
  return error instanceof Error && /^gateway closed \(1008[^)]*\)/.test(error.message);
}

function isStopAccepted(response: unknown): boolean {
  if (typeof response !== "object" || response === null) {
    return false;
  }
  return (response as { ok?: unknown }).ok === true;
}

// Binds each loopback address in turn; a wildcard bind passes on Windows while the gateway
// is still listening, so it cannot be what "the port is gone" means.
async function waitForPortToClose(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await canBindLoopbackPort(port)) {
      return true;
    }
    if (Date.now() >= deadline) {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, PORT_POLL_MS));
  }
}

/**
 * Ask the gateway to drain, close its listener and exit, then wait for the port to go away.
 * Never throws and never kills anything: every failure is an outcome the caller handles by
 * falling back to its normal stop. Load it lazily: it pulls in the gateway client.
 */
export async function stopGatewayGracefully(
  params: StopGatewayGracefullyParams,
): Promise<GatewayGracefulStopOutcome> {
  const timeoutMs = params.timeoutMs ?? GATEWAY_GRACEFUL_STOP_TIMEOUT_MS;
  let requests: GatewayStopCallOptions[];
  try {
    requests = await resolveStopRequests(params);
  } catch {
    return { kind: "unreachable" };
  }
  const callGateway = params.callGateway ?? callGatewayCli;
  let accepted = false;
  for (const request of requests) {
    let answered: unknown;
    try {
      answered = await callGateway(request);
    } catch (error) {
      if (isCredentialRefusal(error)) {
        continue;
      }
      return { kind: "unreachable" };
    }
    if (!isStopAccepted(answered)) {
      return { kind: "unreachable" };
    }
    accepted = true;
    break;
  }
  if (!accepted) {
    return { kind: "unreachable" };
  }
  const portDeadline = Date.now() + timeoutMs;
  const waitForPortFree = params.waitForPortFree ?? waitForPortToClose;
  if (!(await waitForPortFree(params.port, timeoutMs))) {
    return { kind: "timeout" };
  }
  // A restart must not race the exit. The port is given until portDeadline; the exit gets
  // whatever is left, and never less than a short settle window.
  if (params.isProcessAlive) {
    const exitDeadline = Math.max(
      portDeadline,
      Date.now() + Math.min(PROCESS_EXIT_SETTLE_MIN_MS, timeoutMs),
    );
    while (params.isProcessAlive()) {
      if (Date.now() >= exitDeadline) {
        return { kind: "timeout" };
      }
      await new Promise((resolve) => setTimeout(resolve, PROCESS_EXIT_POLL_MS));
    }
  }
  return { kind: "stopped" };
}
