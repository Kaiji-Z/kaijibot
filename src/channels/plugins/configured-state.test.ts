import { describe, expect, it } from "vitest";
import {
  hasBundledChannelConfiguredState,
  listBundledChannelIdsWithConfiguredState,
} from "./configured-state.js";

// The configuredState probes below cover the upstream-only channels that
// declare that metadata (discord/irc/slack/telegram) — none of them ship in
// KaijiBot, so the suite is skipped while that list is empty.
describe.skipIf(listBundledChannelIdsWithConfiguredState().length === 0)(
  "bundled channel configured-state metadata",
  () => {
    it("lists the shipped metadata-first configured-state channels", () => {
      expect(listBundledChannelIdsWithConfiguredState()).toEqual(
        expect.arrayContaining(["discord", "irc", "slack", "telegram"]),
      );
    });

    it("resolves Discord, Slack, Telegram, and IRC env probes without full plugin loads", () => {
      expect(
        hasBundledChannelConfiguredState({
          channelId: "discord",
          cfg: {},
          env: { DISCORD_BOT_TOKEN: "token" },
        }),
      ).toBe(true);
      expect(
        hasBundledChannelConfiguredState({
          channelId: "slack",
          cfg: {},
          env: { SLACK_BOT_TOKEN: "xoxb-test" },
        }),
      ).toBe(true);
      expect(
        hasBundledChannelConfiguredState({
          channelId: "telegram",
          cfg: {},
          env: { TELEGRAM_BOT_TOKEN: "token" },
        }),
      ).toBe(true);
      expect(
        hasBundledChannelConfiguredState({
          channelId: "irc",
          cfg: {},
          env: { IRC_HOST: "irc.example.com", IRC_NICK: "kaijibot" },
        }),
      ).toBe(true);
    });
  },
);
