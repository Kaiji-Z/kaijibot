/**
 * KaijiBot WeChat (iLink Bot) channel plugin — entry point.
 *
 * Adapted from Tencent's `@tencent-weixin/openclaw-weixin` for the KaijiBot
 * plugin SDK. Uses `defineBundledChannelEntry` (same pattern as feishu's
 * `channel-entry.ts`) — no agent tools, no secrets contract, no runtime
 * injection beyond the channel plugin object itself.
 */
import { defineBundledChannelEntry } from "kaijibot/plugin-sdk/channel-entry-contract";

export default defineBundledChannelEntry({
  id: "wechat",
  name: "WeChat",
  description: "KaijiBot WeChat (iLink Bot) channel plugin",
  importMetaUrl: import.meta.url,
  plugin: {
    specifier: "./api.js",
    exportName: "wechatPlugin",
  },
  // Stated here so that a config read settles the channel without loading the plugin. The plugin
  // has no doctor; the moment it gets one, this has to state its facts instead.
  doctor: null,
});
