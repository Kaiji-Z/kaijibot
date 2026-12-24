import { describe, expect, it, vi } from "vitest";
import {
  buildOutboundDeliveryJson,
  formatGatewaySummary,
  formatOutboundDeliverySummary,
} from "./format.js";

const getChannelPluginMock = vi.hoisted(() => vi.fn((_channel: unknown) => undefined));

vi.mock("../../channels/plugins/index.js", () => ({
  getChannelPlugin: getChannelPluginMock,
}));
describe("formatOutboundDeliverySummary", () => {
  it.each([
    {
      channel: "feishu" as const,
      result: undefined,
      expected: "✅ Sent via Feishu. Message ID: unknown",
    },
    {
      channel: "wechat" as const,
      result: undefined,
      expected: "✅ Sent via WeChat. Message ID: unknown",
    },
    {
      channel: "removed-channel" as const,
      result: undefined,
      expected: "✅ Sent via removed-channel. Message ID: unknown",
    },
    {
      channel: "feishu" as const,
      result: {
        channel: "feishu" as const,
        messageId: "m1",
        chatId: "c1",
      },
      expected: "✅ Sent via Feishu. Message ID: m1 (chat c1)",
    },
    {
      channel: "wechat" as const,
      result: {
        channel: "wechat" as const,
        messageId: "d1",
        channelId: "chan",
      },
      expected: "✅ Sent via WeChat. Message ID: d1 (channel chan)",
    },
    {
      channel: "feishu" as const,
      result: {
        channel: "feishu" as const,
        messageId: "s1",
        roomId: "room-1",
      },
      expected: "✅ Sent via Feishu. Message ID: s1 (room room-1)",
    },
    {
      channel: "wechat" as const,
      result: {
        channel: "wechat" as const,
        messageId: "t1",
        conversationId: "conv-1",
      },
      expected: "✅ Sent via WeChat. Message ID: t1 (conversation conv-1)",
    },
  ])("formats delivery summary for %j", ({ channel, result, expected }) => {
    expect(formatOutboundDeliverySummary(channel, result)).toBe(expected);
  });
});

describe("buildOutboundDeliveryJson", () => {
  it.each([
    {
      input: {
        channel: "telegram" as const,
        to: "123",
        result: { channel: "telegram" as const, messageId: "m1", chatId: "c1" },
        mediaUrl: "https://example.com/a.png",
      },
      expected: {
        channel: "telegram",
        via: "direct",
        to: "123",
        messageId: "m1",
        mediaUrl: "https://example.com/a.png",
        chatId: "c1",
      },
    },
    {
      input: {
        channel: "whatsapp" as const,
        to: "+1",
        result: { channel: "whatsapp" as const, messageId: "w1", toJid: "jid" },
      },
      expected: {
        channel: "whatsapp",
        via: "direct",
        to: "+1",
        messageId: "w1",
        mediaUrl: null,
        toJid: "jid",
      },
    },
    {
      input: {
        channel: "signal" as const,
        to: "+1",
        result: { channel: "signal" as const, messageId: "s1", timestamp: 123 },
      },
      expected: {
        channel: "signal",
        via: "direct",
        to: "+1",
        messageId: "s1",
        mediaUrl: null,
        timestamp: 123,
      },
    },
    {
      input: {
        channel: "discord" as const,
        to: "channel:1",
        via: "gateway" as const,
        result: {
          messageId: "g1",
          channelId: "1",
          meta: { thread: "2" },
        },
      },
      expected: {
        channel: "discord",
        via: "gateway",
        to: "channel:1",
        messageId: "g1",
        mediaUrl: null,
        channelId: "1",
        meta: { thread: "2" },
      },
    },
  ])("builds delivery JSON for %j", ({ input, expected }) => {
    expect(buildOutboundDeliveryJson(input)).toEqual(expected);
  });
});

describe("formatGatewaySummary", () => {
  it.each([
    {
      input: { channel: "whatsapp", messageId: "m1" },
      expected: "✅ Sent via gateway (whatsapp). Message ID: m1",
    },
    {
      input: { action: "Poll sent", channel: "discord", messageId: "p1" },
      expected: "✅ Poll sent via gateway (discord). Message ID: p1",
    },
    {
      input: {},
      expected: "✅ Sent via gateway. Message ID: unknown",
    },
  ])("formats gateway summary for %j", ({ input, expected }) => {
    expect(formatGatewaySummary(input)).toBe(expected);
  });
});
