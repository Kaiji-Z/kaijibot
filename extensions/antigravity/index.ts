import {
  registerAcpRuntimeBackend,
  tryDispatchAcpReplyHook,
  unregisterAcpRuntimeBackend,
} from "kaijibot/plugin-sdk/acp-runtime";
import { definePluginEntry } from "kaijibot/plugin-sdk/plugin-entry";
import type { KaijiBotPluginApi } from "kaijibot/plugin-sdk/plugin-entry";
import { resolveAntigravityPluginConfig } from "./src/config.ts";
import { ANTIGRAVITY_BACKEND_ID, createAntigravityRuntime } from "./src/runtime.ts";
import type { AntigravityRuntime } from "./src/runtime.ts";

export default definePluginEntry({
  id: "antigravity",
  name: "Antigravity",
  description:
    "Run a bot on your Google Antigravity subscription through Antigravity's own agent (agy).",
  register(api: KaijiBotPluginApi) {
    if (api.registrationMode !== "full") {
      return;
    }
    const pluginConfig = resolveAntigravityPluginConfig(api.pluginConfig);
    const runtime: AntigravityRuntime = createAntigravityRuntime({
      command: pluginConfig.command,
      fullAccess: pluginConfig.fullAccess,
      diagnose: (message) => api.logger.info?.(`antigravity: ${message}`),
    });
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
        unregisterAcpRuntimeBackend(ANTIGRAVITY_BACKEND_ID);
      },
    });
  },
});
