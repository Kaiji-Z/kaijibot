import {
  createApprovalPermissionHandler,
  registerAcpRuntimeBackend,
  tryDispatchAcpReplyHook,
  unregisterAcpRuntimeBackend,
} from "kaijibot/plugin-sdk/acp-runtime";
import { definePluginEntry } from "kaijibot/plugin-sdk/plugin-entry";
import type { KaijiBotPluginApi } from "kaijibot/plugin-sdk/plugin-entry";
import { createGatewayPermissionAsker, loadGatewayCaller } from "./src/approval-asker.ts";
import { resolveAntigravityPluginConfig } from "./src/config.ts";
import { ANTIGRAVITY_BACKEND_ID, createAntigravityRuntime } from "./src/runtime.ts";
import type { AntigravityRuntime } from "./src/runtime.ts";

/**
 * The runtime the gateway's configuration registered. The plugin registry is loaded again
 * without a configuration when a provider is resolved for a model id
 * (`resolvePluginProviders` → `loadKaijiBotPlugins` with no config), and every plugin's
 * `register` runs in that load with nothing behind it: registering the backend from there
 * replaced the configured one — with a model provider configured, `/acp model` left a backend
 * that did not know where agy was (lab, 2027-01-02). A load that carries no configuration
 * keeps what the configuration registered; a load that carries it (the gateway's own, a
 * reload) registers, as it always did.
 */
let configuredRuntime: AntigravityRuntime | undefined;

function carriesConfiguration(api: KaijiBotPluginApi): boolean {
  return Object.keys(api.config ?? {}).length > 0;
}

export default definePluginEntry({
  id: "antigravity",
  name: "Antigravity",
  description:
    "Run a bot on your Google Antigravity subscription through Antigravity's own agent (agy).",
  register(api: KaijiBotPluginApi) {
    if (api.registrationMode !== "full") {
      return;
    }
    if (!carriesConfiguration(api) && configuredRuntime) {
      return;
    }
    const pluginConfig = resolveAntigravityPluginConfig(api.pluginConfig);
    const diagnose = (message: string) => api.logger.info?.(`antigravity: ${message}`);
    const runtime: AntigravityRuntime = createAntigravityRuntime({
      command: pluginConfig.command,
      geminiDir: pluginConfig.geminiDir,
      agyHome: pluginConfig.agyHome,
      fullAccess: pluginConfig.fullAccess,
      // A permission request goes to the operator through the gateway's approval chain; the
      // gateway caller is loaded when one is first asked, so starting up stays light.
      onPermission: createApprovalPermissionHandler({
        fullAccess: pluginConfig.fullAccess,
        ask: createGatewayPermissionAsker({
          call: (method, opts, params, extra) =>
            loadGatewayCaller().then((call) => call(method, opts, params, extra)),
        }),
        diagnose,
      }),
      diagnose,
    });
    if (carriesConfiguration(api)) {
      configuredRuntime = runtime;
    }
    registerAcpRuntimeBackend({
      id: ANTIGRAVITY_BACKEND_ID,
      runtime,
      healthy: () => true,
    });
    // With a backend in place, a reply for an ACP session is answered by it: the dispatcher asks
    // this hook before it runs its own agent loop, and a session that is not an ACP one falls
    // through. It is the typed hook the dispatcher reads (`api.on`, as feishu's hooks are
    // registered); `api.registerHook` names a config hook and is never asked.
    api.on("reply_dispatch", tryDispatchAcpReplyHook);
    api.registerService({
      id: "antigravity-acp",
      start: () => {
        api.logger.info?.("antigravity: ACP runtime backend registered");
      },
      stop: async () => {
        await runtime.shutdown();
        if (configuredRuntime === runtime) {
          configuredRuntime = undefined;
        }
        unregisterAcpRuntimeBackend(ANTIGRAVITY_BACKEND_ID);
      },
    });
  },
});
