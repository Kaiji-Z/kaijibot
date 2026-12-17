import { describe, expect, it } from "vitest";
import { resolveLastChannelRaw, resolveLastToRaw } from "./session-delivery.js";

// An external route counts as established only for a channel this build can deliver
// to, so these cases use the bundled feishu and wechat channels.

describe("inter-session lastRoute preservation (fixes #54441)", () => {
  it("inter-session message does NOT overwrite established Feishu lastChannel", () => {
    expect(
      resolveLastChannelRaw({
        originatingChannelRaw: "webchat",
        persistedLastChannel: "feishu",
        sessionKey: "agent:samantha:main",
        isInterSession: true,
      }),
    ).toBe("feishu");
  });

  it("inter-session message does NOT overwrite established WeChat lastChannel", () => {
    expect(
      resolveLastChannelRaw({
        originatingChannelRaw: "webchat",
        persistedLastChannel: "wechat",
        sessionKey: "agent:main:wechat:direct:wx_123456",
        isInterSession: true,
      }),
    ).toBe("wechat");
  });

  it("inter-session message does NOT overwrite established external lastTo", () => {
    expect(
      resolveLastToRaw({
        originatingChannelRaw: "webchat",
        originatingToRaw: "session:somekey",
        toRaw: "session:somekey",
        persistedLastTo: "oc_chat1234567890",
        persistedLastChannel: "feishu",
        sessionKey: "agent:samantha:main",
        isInterSession: true,
      }),
    ).toBe("oc_chat1234567890");
  });

  it("regular Discord user message DOES update lastChannel normally", () => {
    expect(
      resolveLastChannelRaw({
        originatingChannelRaw: "discord",
        persistedLastChannel: "discord",
        sessionKey: "agent:main:discord:channel:123",
        isInterSession: false,
      }),
    ).toBe("discord");
  });

  it("inter-session on a NEW session (no persisted external route) may set webchat", () => {
    // When there is no established external route, inter-session should not
    // forcefully block the update — the session has no external route to protect.
    const result = resolveLastChannelRaw({
      originatingChannelRaw: "webchat",
      persistedLastChannel: undefined,
      sessionKey: "agent:samantha:main",
      isInterSession: true,
    });
    // No external route existed — falls through to normal resolution (webchat or undefined)
    // The important thing is it does NOT throw and returns a defined or undefined value.
    expect(result === "webchat" || result === undefined).toBe(true);
  });

  it("inter-session on session with no persisted lastTo does not crash", () => {
    const result = resolveLastToRaw({
      originatingChannelRaw: "webchat",
      originatingToRaw: "session:somekey",
      toRaw: "session:somekey",
      persistedLastTo: undefined,
      persistedLastChannel: undefined,
      sessionKey: "agent:samantha:main",
      isInterSession: true,
    });
    // No external route — falls through to normal resolution
    expect(result === "session:somekey" || result === undefined).toBe(true);
  });
});

describe("session delivery direct-session routing overrides", () => {
  it.each([
    "agent:main:direct:user-1",
    "agent:main:feishu:direct:ou_123456",
    "agent:main:feishu:account-a:direct:ou_123456",
    // feishu does not produce `dm` keys; it stays to cover the generic dm marker.
    "agent:main:feishu:dm:ou_123456",
    "agent:main:feishu:direct:ou_123456:topic:om_root99",
    "agent:main:feishu:account-a:direct:ou_123456:topic:om_ops",
  ])(
    "preserves persisted external route when webchat accesses channel-peer session %s (fixes #47745)",
    (sessionKey) => {
      // Webchat/dashboard viewing an external-channel session must not overwrite
      // the delivery route — subagents must still deliver to the original channel.
      expect(
        resolveLastChannelRaw({
          originatingChannelRaw: "webchat",
          persistedLastChannel: "feishu",
          sessionKey,
        }),
      ).toBe("feishu");
      expect(
        resolveLastToRaw({
          originatingChannelRaw: "webchat",
          originatingToRaw: "session:dashboard",
          persistedLastChannel: "feishu",
          persistedLastTo: "ou_123456",
          sessionKey,
        }),
      ).toBe("ou_123456");
    },
  );

  it.each([
    "agent:main:main:direct",
    "agent:main:cron:job-1:dm",
    "agent:main:subagent:worker:direct:user-1",
    "agent:main:feishu:channel:direct",
    "agent:main:feishu:account-a:direct",
    "agent:main:feishu:direct:ou_123456:cron:job-1",
  ])("keeps persisted external routes for malformed direct-like key %s", (sessionKey) => {
    expect(
      resolveLastChannelRaw({
        originatingChannelRaw: "webchat",
        persistedLastChannel: "feishu",
        sessionKey,
      }),
    ).toBe("feishu");
    expect(
      resolveLastToRaw({
        originatingChannelRaw: "webchat",
        originatingToRaw: "session:dashboard",
        persistedLastChannel: "feishu",
        persistedLastTo: "oc_chat12345",
        sessionKey,
      }),
    ).toBe("oc_chat12345");
  });
});
