import { afterEach, describe, expect, it } from "vitest";
import { createEmptyPluginRegistry } from "../plugins/registry-empty.js";
import {
  pinActivePluginChannelRegistry,
  resetPluginRuntimeStateForTest,
  setActivePluginRegistry,
} from "../plugins/runtime.js";
import {
  formatChannelSelectionLine,
  listChatChannels,
  listRegisteredChannelPluginIds,
  normalizeAnyChannelId,
} from "./registry.js";

describe("channel registry helpers", () => {
  afterEach(() => {
    resetPluginRuntimeStateForTest();
  });

  it("keeps Feishu first in the current default order", () => {
    const channels = listChatChannels();
    expect(channels[0]?.id).toBe("feishu");
  });

  it("includes WeChat in the bundled channel list", () => {
    const channels = listChatChannels();
    expect(channels.some((channel) => channel.id === "wechat")).toBe(true);
  });

  // Telegram ships only with upstream KaijiBot forks — skip while its channel
  // metadata (selectionDocsPrefix/selectionExtras styling) is not bundled.
  it.skipIf(!listChatChannels().some((channel) => channel.id === "telegram"))(
    "formats Telegram selection lines without a docs prefix and with website extras",
    () => {
      const telegram = listChatChannels().find((channel) => channel.id === "telegram");
      if (!telegram) {
        throw new Error("Missing Telegram channel metadata.");
      }
      const line = formatChannelSelectionLine(telegram, (path, label) =>
        [label, path].filter(Boolean).join(":"),
      );
      expect(line).not.toContain("Docs:");
      expect(line).toContain("/channels/telegram");
      expect(line).toContain("https://example.com");
    },
  );

  it("prefers the pinned channel registry when resolving registered plugin channels", () => {
    const startupRegistry = createEmptyPluginRegistry();
    startupRegistry.channels = [
      {
        pluginId: "kaijibot-weixin",
        plugin: { id: "kaijibot-weixin", meta: { aliases: ["weixin"] } },
        source: "test",
      },
    ] as never;
    setActivePluginRegistry(startupRegistry);
    pinActivePluginChannelRegistry(startupRegistry);

    const replacementRegistry = createEmptyPluginRegistry();
    replacementRegistry.channels = [
      {
        pluginId: "qqbot",
        plugin: { id: "qqbot", meta: { aliases: ["qq"] } },
        source: "test",
      },
    ] as never;
    setActivePluginRegistry(replacementRegistry);

    expect(listRegisteredChannelPluginIds()).toEqual(["kaijibot-weixin"]);
    expect(normalizeAnyChannelId("weixin")).toBe("kaijibot-weixin");
  });

  it("falls back to the active registry when the pinned channel registry has no channels", () => {
    const startupRegistry = createEmptyPluginRegistry();
    setActivePluginRegistry(startupRegistry);
    pinActivePluginChannelRegistry(startupRegistry);

    const replacementRegistry = createEmptyPluginRegistry();
    replacementRegistry.channels = [
      {
        pluginId: "qqbot",
        plugin: { id: "qqbot", meta: { aliases: ["qq"] } },
        source: "test",
      },
    ] as never;
    setActivePluginRegistry(replacementRegistry);

    expect(listRegisteredChannelPluginIds()).toEqual(["qqbot"]);
    expect(normalizeAnyChannelId("qq")).toBe("qqbot");
  });
});
