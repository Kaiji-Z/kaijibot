import type { KaijiBotConfig } from "kaijibot/plugin-sdk/core";
import { describe, expect, it } from "vitest";
import { weixinPlugin } from "./channel.js";
import {
  formatWechatTargetDisplay,
  inferWechatTargetChatType,
  looksLikeWechatTarget,
  normalizeWechatTarget,
  parseExplicitWechatTarget,
} from "./targets.js";

describe("wechat targets", () => {
  it("recognizes @im.wechat ids across provider prefixes and casing", () => {
    expect(looksLikeWechatTarget("wxid_abc@im.wechat")).toBe(true);
    expect(looksLikeWechatTarget("wechat:wxid_abc@im.wechat")).toBe(true);
    expect(looksLikeWechatTarget("wxid_abc@IM.WECHAT")).toBe(true);
    expect(looksLikeWechatTarget("wxid_abc")).toBe(false);
    expect(looksLikeWechatTarget("")).toBe(false);
  });

  it("normalizes by trimming and stripping the provider prefix only", () => {
    expect(normalizeWechatTarget("  wxid_abc@im.wechat  ")).toBe("wxid_abc@im.wechat");
    expect(normalizeWechatTarget("wechat:wxid_abc@im.wechat")).toBe("wxid_abc@im.wechat");
    expect(normalizeWechatTarget("WxID_MixedCase@im.wechat")).toBe("WxID_MixedCase@im.wechat");
    expect(normalizeWechatTarget("   ")).toBeNull();
  });

  it("parses explicit @im.wechat targets as direct chats and rejects the rest", () => {
    expect(parseExplicitWechatTarget("wxid_abc@im.wechat")).toEqual({
      to: "wxid_abc@im.wechat",
      chatType: "direct",
    });
    expect(parseExplicitWechatTarget("plain-id")).toBeNull();
    expect(parseExplicitWechatTarget("  ")).toBeNull();
  });

  it("infers direct chat type only for wechat ids", () => {
    expect(inferWechatTargetChatType("wxid_abc@im.wechat")).toBe("direct");
    expect(inferWechatTargetChatType("someone-else")).toBeUndefined();
  });

  it("prefers the directory display name for target rendering", () => {
    expect(formatWechatTargetDisplay("wxid_abc@im.wechat", "  张三  ")).toBe("张三");
    expect(formatWechatTargetDisplay("wxid_abc@im.wechat", "   ")).toBe("wxid_abc@im.wechat");
    expect(formatWechatTargetDisplay("wxid_abc@im.wechat")).toBe("wxid_abc@im.wechat");
  });
});

describe("wechat messaging surface contract", () => {
  const messaging = weixinPlugin.messaging;

  it("exposes the messaging helpers core routes through", () => {
    expect(typeof messaging?.normalizeTarget).toBe("function");
    expect(typeof messaging?.parseExplicitTarget).toBe("function");
    expect(typeof messaging?.inferTargetChatType).toBe("function");
    expect(typeof messaging?.enableInteractiveReplies).toBe("function");
    expect(typeof messaging?.formatTargetDisplay).toBe("function");
    expect(typeof messaging?.resolveOutboundSessionRoute).toBe("function");
    expect(typeof messaging?.targetResolver?.looksLikeId).toBe("function");
    expect(messaging?.targetResolver?.hint).toBe("<userId@im.wechat>");
  });

  it("gates interactive replies on the replyProgressMessages config", () => {
    const enabled = { channels: { wechat: { replyProgressMessages: true } } } as KaijiBotConfig;
    const disabled = { channels: { wechat: { replyProgressMessages: false } } } as KaijiBotConfig;
    const unset = { channels: { wechat: {} } } as KaijiBotConfig;

    expect(messaging?.enableInteractiveReplies?.({ cfg: enabled })).toBe(true);
    expect(messaging?.enableInteractiveReplies?.({ cfg: disabled })).toBe(false);
    expect(messaging?.enableInteractiveReplies?.({ cfg: unset })).toBe(true);
  });

  it("keeps wechat outbound session routing with core", () => {
    expect(messaging?.resolveOutboundSessionRoute?.({} as never)).toBeNull();
  });
});
