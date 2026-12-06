import { describe, expect, test } from "vitest";
import { testState } from "../gateway/test-helpers.runtime-state.js";
import {
  getFreePort,
  installGatewayTestHooks,
  startGatewayServer,
} from "../gateway/test-helpers.server.js";
import { captureEnv } from "../test-utils/env.js";
import { stopGatewayGracefully } from "./gateway-graceful-stop-client.js";
import { registerGatewayGracefulStopHandler } from "./gateway-graceful-stop.js";

installGatewayTestHooks({ scope: "test" });

// The real request, made by the real client to the real gateway. What the client throws for a
// refused handshake is spelled out nowhere, and a guess at it was wrong once: on the machine
// that mattered the gateway was ready to stop by itself and was hard-killed instead.
describe("the stop request against a real gateway", () => {
  // The gateway started by the hooks takes the token in its config. There is no run loop
  // here, so what the run loop would do on a stop is just recorded.
  async function withGateway(
    run: (params: { port: number; serverToken: string; stops: string[] }) => Promise<void>,
  ): Promise<void> {
    const env = captureEnv(["KAIJIBOT_GATEWAY_TOKEN"]);
    const serverToken = (testState.gatewayAuth as { token?: string } | undefined)?.token;
    if (!serverToken) {
      throw new Error("the test gateway has no token in its config");
    }
    const stops: string[] = [];
    registerGatewayGracefulStopHandler((reason) => stops.push(reason));
    const port = await getFreePort();
    const server = await startGatewayServer(port);
    try {
      await run({ port, serverToken, stops });
    } finally {
      registerGatewayGracefulStopHandler(null);
      await server.close();
      env.restore();
    }
  }

  // The run loop is asked on the next tick, after the answer is on the wire.
  const settleStops = async () => new Promise((resolve) => setTimeout(resolve, 50));

  test("takes the config's token at once when the environment holds another one", async () => {
    await withGateway(async ({ port, serverToken, stops }) => {
      process.env.KAIJIBOT_GATEWAY_TOKEN = "token-from-the-environment";

      const outcome = await stopGatewayGracefully({
        port,
        reason: "gateway stop",
        waitForPortFree: async () => true,
      });
      await settleStops();

      expect(outcome).toEqual({ kind: "stopped" });
      expect(serverToken).not.toBe("token-from-the-environment");
      expect(stops).toEqual(["gateway stop"]);
    });
  });

  test("takes the config's token after refusing the credentials the caller brought", async () => {
    await withGateway(async ({ port, serverToken, stops }) => {
      // Stale ones, such as a task script written before the gateway was given another token.
      const outcome = await stopGatewayGracefully({
        port,
        reason: "gateway stop",
        auth: { token: "token-the-gateway-no-longer-knows" },
        waitForPortFree: async () => true,
      });
      await settleStops();

      expect(outcome).toEqual({ kind: "stopped" });
      expect(serverToken).not.toBe("token-the-gateway-no-longer-knows");
      expect(stops).toEqual(["gateway stop"]);
    });
  });

  test("returns at once when the gateway answers that it cannot stop itself", async () => {
    await withGateway(async ({ port }) => {
      registerGatewayGracefulStopHandler(null);

      const outcome = await stopGatewayGracefully({
        port,
        reason: "gateway stop",
        waitForPortFree: async () => true,
      });

      expect(outcome).toEqual({ kind: "unreachable" });
    });
  });
});
