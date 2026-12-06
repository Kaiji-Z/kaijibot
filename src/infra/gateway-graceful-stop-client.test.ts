import { createServer } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { truncateCloseReason } from "../gateway/server/close-reason.js";
import { formatGatewayAuthFailureMessage } from "../gateway/server/ws-connection/auth-messages.js";
import { captureEnv } from "../test-utils/env.js";
import { GATEWAY_CLIENT_MODES, GATEWAY_CLIENT_NAMES } from "../utils/message-channel.js";
import {
  GATEWAY_GRACEFUL_STOP_TIMEOUT_MS,
  stopGatewayGracefully,
} from "./gateway-graceful-stop-client.js";

// Windows can only stop a process from outside with a hard kill, which cuts off in-flight
// turns. Restart and stop first ask the gateway to drain and exit (gateway.stop); whatever
// goes wrong with that request must cost nothing, so the hard kill stays the fallback.

const readBestEffortConfig = vi.hoisted(() => vi.fn<() => Promise<Record<string, unknown>>>());
const loadGatewayTlsRuntime = vi.hoisted(() => vi.fn());

vi.mock("../config/config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../config/config.js")>()),
  readBestEffortConfig: () => readBestEffortConfig(),
}));
vi.mock("./tls/gateway.js", () => ({
  loadGatewayTlsRuntime: (...args: unknown[]) => loadGatewayTlsRuntime(...args),
}));

type CallOptions = {
  url: string;
  method: string;
  params: { note: string; delayMs: number };
  timeoutMs: number;
  token?: string;
  password?: string;
  tlsFingerprint?: string;
};

function makeCall() {
  const call = vi.fn<(options: CallOptions) => Promise<unknown>>(async () => ({
    ok: true,
    scheduled: { ok: true },
  }));
  return call;
}

// Stands in for the gateway's listener: whatever holds this port is "still running".
async function holdPort(): Promise<{ port: number; release: () => Promise<void> }> {
  const holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
  const address = holder.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    release: async () => {
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    },
  };
}

describe("stopGatewayGracefully", () => {
  let envSnapshot: ReturnType<typeof captureEnv>;

  beforeEach(() => {
    envSnapshot = captureEnv(["KAIJIBOT_GATEWAY_TOKEN", "KAIJIBOT_GATEWAY_PASSWORD"]);
    delete process.env.KAIJIBOT_GATEWAY_TOKEN;
    delete process.env.KAIJIBOT_GATEWAY_PASSWORD;
    readBestEffortConfig.mockReset();
    readBestEffortConfig.mockResolvedValue({});
    loadGatewayTlsRuntime.mockReset();
    loadGatewayTlsRuntime.mockResolvedValue({ enabled: false, required: false });
  });

  afterEach(() => {
    envSnapshot.restore();
  });

  it("asks the gateway to stop with the caller's reason, then waits for its port to close", async () => {
    const call = makeCall();
    const waitForPortFree = vi.fn(async () => true);

    const outcome = await stopGatewayGracefully({
      port: 18899,
      reason: "gateway restart",
      auth: { token: "secret-token" },
      waitForPortFree,
      callGateway: call,
    });

    expect(outcome).toEqual({ kind: "stopped" });
    expect(call).toHaveBeenCalledExactlyOnceWith({
      url: "ws://127.0.0.1:18899",
      method: "gateway.stop",
      params: { note: "gateway restart", delayMs: 0 },
      timeoutMs: 5_000,
      token: "secret-token",
      password: undefined,
    });
    expect(waitForPortFree).toHaveBeenCalledExactlyOnceWith(
      18899,
      GATEWAY_GRACEFUL_STOP_TIMEOUT_MS,
    );
  });

  // A request to an explicit URL never reuses the CLI's credentials implicitly, so they have
  // to be resolved here and sent along; without them a protected gateway just refuses.
  it.each([
    {
      source: "the config",
      config: { gateway: { auth: { token: "config-token" } } },
      env: {},
      expected: { token: "config-token" },
    },
    {
      source: "the environment",
      config: {},
      env: { KAIJIBOT_GATEWAY_PASSWORD: "env-password" },
      expected: { password: "env-password" },
    },
  ])("sends the credentials the CLI finds in $source", async ({ config, env, expected }) => {
    readBestEffortConfig.mockResolvedValue(config);
    for (const [key, value] of Object.entries(env)) {
      process.env[key] = value;
    }
    const call = makeCall();

    await stopGatewayGracefully({
      port: 18899,
      reason: "gateway stop",
      waitForPortFree: async () => true,
      callGateway: call,
    });

    expect(call.mock.calls[0]?.[0]).toMatchObject(expected);
  });

  it("still sends the request without credentials when none are configured", async () => {
    const call = makeCall();

    await stopGatewayGracefully({
      port: 18899,
      reason: "gateway stop",
      waitForPortFree: async () => true,
      callGateway: call,
    });

    expect(call).toHaveBeenCalledTimes(1);
    const request = call.mock.calls[0]?.[0];
    expect(request?.token).toBeUndefined();
    expect(request?.password).toBeUndefined();
  });

  it("talks TLS with the gateway's own certificate fingerprint when its config says so", async () => {
    readBestEffortConfig.mockResolvedValue({
      gateway: { tls: { enabled: true, autoGenerate: true } },
    });
    loadGatewayTlsRuntime.mockResolvedValue({
      enabled: true,
      required: true,
      fingerprintSha256: "ab12cd34",
    });
    const call = makeCall();

    await stopGatewayGracefully({
      port: 18899,
      reason: "gateway stop",
      waitForPortFree: async () => true,
      callGateway: call,
    });

    expect(call.mock.calls[0]?.[0]).toMatchObject({
      url: "wss://127.0.0.1:18899",
      tlsFingerprint: "ab12cd34",
    });
    // Stopping a gateway has no business creating certificates it does not have yet.
    expect(loadGatewayTlsRuntime).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ autoGenerate: false }),
    );
  });

  it("returns at once when nothing answers: an older gateway, a missing token, a hung process", async () => {
    const call = makeCall();
    call.mockRejectedValue(new Error("gateway closed (4001): unauthorized"));
    const waitForPortFree = vi.fn(async () => true);

    const outcome = await stopGatewayGracefully({
      port: 18899,
      reason: "update",
      waitForPortFree,
      callGateway: call,
    });

    expect(outcome).toEqual({ kind: "unreachable" });
    expect(waitForPortFree).not.toHaveBeenCalled();
  });

  // The gateway prefers the credentials in its config, the CLI the ones in its environment.
  // Where both exist and differ the request would be refused with one of them, so the config's
  // are offered first, in the order the gateway itself resolves them.
  const configWithToken = () => {
    readBestEffortConfig.mockResolvedValue({ gateway: { auth: { token: "config-token" } } });
  };
  const envWithToken = () => {
    process.env.KAIJIBOT_GATEWAY_TOKEN = "env-token";
  };
  const tokensTried = (call: ReturnType<typeof makeCall>) =>
    call.mock.calls.map(([request]) => request.token);

  // What callGatewayCli throws for a refused handshake: a 1008 close whose reason is the
  // gateway's own message. It is built with the gateway's functions, so it cannot drift from
  // the real thing. The whole path, client and gateway both real, is in
  // gateway-graceful-stop-client.refusal.test.ts.
  function refusalFromGateway(): Error {
    const message = formatGatewayAuthFailureMessage({
      authMode: "token",
      authProvided: "token",
      reason: "token_mismatch",
      client: { id: GATEWAY_CLIENT_NAMES.CLI, mode: GATEWAY_CLIENT_MODES.CLI },
    });
    return new Error(
      `gateway closed (1008): ${truncateCloseReason(message)}\nGateway target: ws://127.0.0.1:18899\nSource: local loopback`,
    );
  }

  it("offers the config's credentials first, which is the order the gateway resolves them in", async () => {
    configWithToken();
    envWithToken();
    const call = makeCall();

    const outcome = await stopGatewayGracefully({
      port: 18899,
      reason: "gateway stop",
      waitForPortFree: async () => true,
      callGateway: call,
    });

    expect(outcome).toEqual({ kind: "stopped" });
    expect(tokensTried(call)).toEqual(["config-token"]);
  });

  it("takes the environment's credentials after the gateway refused the config's", async () => {
    configWithToken();
    envWithToken();
    const call = makeCall();
    call.mockRejectedValueOnce(refusalFromGateway());

    const outcome = await stopGatewayGracefully({
      port: 18899,
      reason: "gateway stop",
      waitForPortFree: async () => true,
      callGateway: call,
    });

    expect(outcome).toEqual({ kind: "stopped" });
    expect(tokensTried(call)).toEqual(["config-token", "env-token"]);
  });

  it("tries the credentials the CLI can find when the gateway refuses the caller's", async () => {
    configWithToken();
    const call = makeCall();
    call.mockRejectedValueOnce(refusalFromGateway());

    const outcome = await stopGatewayGracefully({
      port: 18899,
      reason: "gateway stop",
      auth: { token: "task-script-token" },
      waitForPortFree: async () => true,
      callGateway: call,
    });

    expect(outcome).toEqual({ kind: "stopped" });
    expect(tokensTried(call)).toEqual(["task-script-token", "config-token"]);
  });

  it("asks once when the caller's credentials are the ones the CLI finds anyway", async () => {
    configWithToken();
    const call = makeCall();
    call.mockRejectedValueOnce(refusalFromGateway());

    const outcome = await stopGatewayGracefully({
      port: 18899,
      reason: "gateway stop",
      auth: { token: "config-token" },
      waitForPortFree: async () => true,
      callGateway: call,
    });

    expect(outcome).toEqual({ kind: "unreachable" });
    expect(tokensTried(call)).toEqual(["config-token"]);
  });

  it("gives up when the gateway has refused every credential it was offered", async () => {
    configWithToken();
    envWithToken();
    const call = makeCall();
    call.mockRejectedValue(refusalFromGateway());

    const outcome = await stopGatewayGracefully({
      port: 18899,
      reason: "gateway stop",
      waitForPortFree: async () => true,
      callGateway: call,
    });

    expect(outcome).toEqual({ kind: "unreachable" });
    expect(tokensTried(call)).toEqual(["config-token", "env-token"]);
  });

  // Nothing listening, a gateway that went away, an old gateway: no credential changes that.
  it.each([
    ["1006", "abnormal closure (no close frame)"],
    ["1000", "normal closure"],
    ["1001", "going away"],
    ["4001", "gateway auth changed"],
  ])("does not try another credential after a %s close", async (code, reason) => {
    configWithToken();
    envWithToken();
    const call = makeCall();
    call.mockRejectedValue(
      new Error(`gateway closed (${code}): ${reason}\nGateway target: ws://127.0.0.1:18899`),
    );

    const outcome = await stopGatewayGracefully({
      port: 18899,
      reason: "gateway stop",
      waitForPortFree: async () => true,
      callGateway: call,
    });

    expect(outcome).toEqual({ kind: "unreachable" });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("reports a timeout when the gateway took the request but kept its port", async () => {
    const call = makeCall();
    const waitForPortFree = vi.fn(async () => false);

    const outcome = await stopGatewayGracefully({
      port: 18899,
      reason: "update",
      timeoutMs: 1_000,
      waitForPortFree,
      callGateway: call,
    });

    expect(outcome).toEqual({ kind: "timeout" });
    expect(waitForPortFree).toHaveBeenCalledExactlyOnceWith(18899, 1_000);
  });

  it("does not wait when the gateway answers that it cannot stop itself", async () => {
    const call = makeCall();
    call.mockRejectedValue(
      new Error('active gateway does not support required method "gateway.stop"'),
    );
    const waitForPortFree = vi.fn(async () => true);

    const outcome = await stopGatewayGracefully({
      port: 18899,
      reason: "gateway stop",
      waitForPortFree,
      callGateway: call,
    });

    expect(outcome).toEqual({ kind: "unreachable" });
    expect(waitForPortFree).not.toHaveBeenCalled();
  });

  it("uses the caller's URL when the gateway is not on plain localhost WebSocket", async () => {
    const call = makeCall();

    await stopGatewayGracefully({
      port: 18899,
      url: "wss://127.0.0.1:18899",
      reason: "gateway stop",
      waitForPortFree: async () => true,
      callGateway: call,
    });

    expect(call.mock.calls[0]?.[0].url).toBe("wss://127.0.0.1:18899");
  });

  it("watches the port itself when the caller does not say how to wait for it", async () => {
    const held = await holdPort();
    const call = makeCall();
    call.mockImplementation(async () => {
      await held.release();
      return { ok: true, scheduled: { ok: true } };
    });

    try {
      const outcome = await stopGatewayGracefully({
        port: held.port,
        reason: "gateway stop",
        callGateway: call,
      });

      expect(outcome).toEqual({ kind: "stopped" });
    } finally {
      await held.release().catch(() => {});
    }
  });

  it("reports a timeout while the port stays taken", async () => {
    const held = await holdPort();

    try {
      const outcome = await stopGatewayGracefully({
        port: held.port,
        reason: "gateway stop",
        timeoutMs: 600,
        callGateway: makeCall(),
      });

      expect(outcome).toEqual({ kind: "timeout" });
    } finally {
      await held.release();
    }
  });

  // The port can close while the gateway is still unloading: it gets a short settle window
  // instead of a kill. The caller's liveness covers the whole process tree, launcher included.
  it("waits for the gateway process to leave after its port closed", async () => {
    let checksLeft = 2;
    const isProcessAlive = vi.fn(() => {
      checksLeft -= 1;
      return checksLeft >= 0;
    });

    const outcome = await stopGatewayGracefully({
      port: 18899,
      reason: "gateway stop",
      timeoutMs: 5_000,
      waitForPortFree: async () => true,
      isProcessAlive,
      callGateway: makeCall(),
    });

    expect(outcome).toEqual({ kind: "stopped" });
    expect(isProcessAlive).toHaveBeenCalledTimes(3);
  });

  it("reports a timeout when the port closed but the process outlives the budget", async () => {
    const outcome = await stopGatewayGracefully({
      port: 18899,
      reason: "gateway stop",
      timeoutMs: 300,
      waitForPortFree: async () => true,
      isProcessAlive: () => true,
      callGateway: makeCall(),
    });

    expect(outcome).toEqual({ kind: "timeout" });
  });
});
