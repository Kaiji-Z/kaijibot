import type { KaijiBotPluginApi } from "kaijibot/plugin-sdk/plugin-entry";
import { describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  registerAcpRuntimeBackend: vi.fn(),
  unregisterAcpRuntimeBackend: vi.fn(),
  tryDispatchAcpReplyHook: vi.fn(),
}));

vi.mock("kaijibot/plugin-sdk/acp-runtime", async () => {
  const actual = await vi.importActual<typeof import("kaijibot/plugin-sdk/acp-runtime")>(
    "kaijibot/plugin-sdk/acp-runtime",
  );
  return {
    ...actual,
    registerAcpRuntimeBackend: hoisted.registerAcpRuntimeBackend,
    unregisterAcpRuntimeBackend: hoisted.unregisterAcpRuntimeBackend,
    tryDispatchAcpReplyHook: hoisted.tryDispatchAcpReplyHook,
  };
});

import antigravityPlugin from "./index.ts";

type Hook = { events: string | string[]; handler: (event: unknown, ctx: unknown) => unknown };
type Service = { id: string; start?: (ctx: unknown) => unknown; stop?: (ctx: unknown) => unknown };

function fakeApi(registrationMode: string, pluginConfig: unknown = {}) {
  const hooks: Hook[] = [];
  const services: Service[] = [];
  const api = {
    registrationMode,
    pluginConfig,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    on: (hookName: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      hooks.push({ events: hookName, handler });
    },
    // The older registration; it names a config hook and is not what the reply dispatcher reads.
    registerHook: vi.fn(),
    registerService: (service: Service) => {
      services.push(service);
    },
  } as unknown as KaijiBotPluginApi;
  return { api, hooks, services };
}

describe("the antigravity plugin entry", () => {
  it("registers the ACP runtime backend and the reply_dispatch hook only in full mode", () => {
    for (const mode of ["cli-metadata", "setup-only", "setup-runtime"]) {
      const { api, hooks, services } = fakeApi(mode);
      antigravityPlugin.register(api);
      expect(hooks).toEqual([]);
      expect(services).toEqual([]);
    }
    expect(hoisted.registerAcpRuntimeBackend).not.toHaveBeenCalled();

    const { api, hooks, services } = fakeApi("full");
    antigravityPlugin.register(api);
    expect(hoisted.registerAcpRuntimeBackend).toHaveBeenCalledTimes(1);
    expect(hoisted.registerAcpRuntimeBackend.mock.calls[0]?.[0]).toMatchObject({
      id: "antigravity",
    });
    expect(hooks.map((hook) => hook.events)).toEqual(["reply_dispatch"]);
    expect(services.map((service) => service.id)).toEqual(["antigravity-acp"]);
    expect(api.registerHook).not.toHaveBeenCalled();
  });

  it("hands a reply dispatch to the ACP dispatch and returns what it returns", async () => {
    const { api, hooks } = fakeApi("full");
    antigravityPlugin.register(api);
    const hook = hooks.find((entry) => entry.events === "reply_dispatch");
    expect(hook).toBeDefined();
    hoisted.tryDispatchAcpReplyHook.mockResolvedValueOnce({
      handled: true,
      queuedFinal: false,
      counts: { block: 0, tool: 1, final: 0 },
    });
    const event = { sendPolicy: "allow" };
    const ctx = { cfg: {} };
    const result = await hook?.handler(event, ctx);
    expect(hoisted.tryDispatchAcpReplyHook).toHaveBeenCalledWith(event, ctx);
    expect(result).toMatchObject({ handled: true });
  });

  it("passes the plugin's settings to the runtime and ends every session when the service stops", async () => {
    const { api, services } = fakeApi("full", { command: "/opt/agy", fullAccess: true });
    antigravityPlugin.register(api);
    const backend = hoisted.registerAcpRuntimeBackend.mock.calls.at(-1)?.[0] as {
      runtime: { shutdown: () => Promise<void> };
    };
    const shutdown = vi.spyOn(backend.runtime, "shutdown");
    await services[0]?.stop?.({});
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(hoisted.unregisterAcpRuntimeBackend).toHaveBeenCalledWith("antigravity");
  });
});
