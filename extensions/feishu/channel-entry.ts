import { defineBundledChannelEntry } from "kaijibot/plugin-sdk/channel-entry-contract";

export default defineBundledChannelEntry({
  id: "feishu",
  name: "Feishu",
  description: "Feishu/Lark channel plugin",
  importMetaUrl: import.meta.url,
  plugin: {
    specifier: "./api.js",
    exportName: "feishuPlugin",
  },
  secrets: {
    specifier: "./secret-contract-api.js",
    exportName: "channelSecrets",
  },
  runtime: {
    specifier: "./runtime-api.js",
    exportName: "setFeishuRuntime",
  },
  // Stated here so that a config read settles the channel without loading the plugin. The plugin
  // has no doctor; the moment it gets one, this has to state its facts instead.
  doctor: null,
});
