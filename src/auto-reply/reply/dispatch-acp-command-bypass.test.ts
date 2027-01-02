import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerAcpRuntimeBackend,
  unregisterAcpRuntimeBackend,
} from "../../acp/runtime/registry.js";
import type { AcpRuntime } from "../../acp/runtime/types.js";
import type { KaijiBotConfig } from "../../config/config.js";
import { shouldHandleTextCommands } from "../commands-registry.js";
import { shouldBypassAcpDispatchForCommand } from "./dispatch-acp-command-bypass.js";
import { buildTestCtx } from "./test-ctx.js";

// The gate on text commands, as a spy: no channel plugin is registered here, so a surface that
// answers "no text commands" cannot be had from the config alone.
vi.mock("../commands-registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../commands-registry.js")>();
  return {
    ...actual,
    shouldHandleTextCommands: vi.fn(actual.shouldHandleTextCommands),
  };
});

// What the session store keeps for a conversation — what it was switched to; here a spy that
// knows of no switch unless a test says so.
const sessionMetaMocks = vi.hoisted(() => ({
  readAcpSessionEntry: vi.fn((_params: unknown): unknown => null),
}));
vi.mock("../../acp/runtime/session-meta.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../acp/runtime/session-meta.js")>();
  return {
    ...actual,
    readAcpSessionEntry: (params: unknown) => sessionMetaMocks.readAcpSessionEntry(params),
  };
});

// A vendor's agent the conversation can move to.
registerAcpRuntimeBackend({ id: "antigravity", runtime: {} as AcpRuntime });
afterAll(() => {
  unregisterAcpRuntimeBackend("antigravity");
});

describe("shouldBypassAcpDispatchForCommand", () => {
  it("returns false for plain-text ACP turns", () => {
    const ctx = buildTestCtx({
      Provider: "discord",
      Surface: "discord",
      BodyForCommands: "write a test",
      BodyForAgent: "write a test",
    });

    expect(shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig)).toBe(false);
  });

  it("returns false for ACP slash commands", () => {
    const ctx = buildTestCtx({
      Provider: "discord",
      Surface: "discord",
      CommandBody: "/acp cancel",
      BodyForCommands: "/acp cancel",
      BodyForAgent: "/acp cancel",
    });

    expect(shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig)).toBe(false);
  });

  it("returns true for ACP reset-tail slash commands", () => {
    const ctx = buildTestCtx({
      Provider: "discord",
      Surface: "discord",
      CommandSource: "native",
      CommandBody: "/new continue with deployment",
      BodyForCommands: "/new continue with deployment",
      BodyForAgent: "/new continue with deployment",
    });

    expect(shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig)).toBe(true);
  });

  it("returns true for bare ACP reset slash commands", () => {
    const ctx = buildTestCtx({
      Provider: "discord",
      Surface: "discord",
      CommandBody: "/reset",
      BodyForCommands: "/reset",
      BodyForAgent: "/reset",
    });

    expect(shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig)).toBe(true);
  });

  it("returns false for slash commands when text commands are disabled", () => {
    const ctx = buildTestCtx({
      Provider: "discord",
      Surface: "discord",
      CommandBody: "/acp cancel",
      BodyForCommands: "/acp cancel",
      BodyForAgent: "/acp cancel",
      CommandSource: "text",
    });
    const cfg = {
      commands: {
        text: false,
      },
    } as KaijiBotConfig;

    expect(shouldBypassAcpDispatchForCommand(ctx, cfg)).toBe(false);
  });

  it("returns false for unauthorized bang-prefixed commands", () => {
    const ctx = buildTestCtx({
      Provider: "discord",
      Surface: "discord",
      CommandBody: "!poll",
      BodyForCommands: "!poll",
      BodyForAgent: "!poll",
      CommandAuthorized: false,
    });

    expect(shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig)).toBe(false);
  });

  it("returns false for bang-prefixed commands when text commands are disabled", () => {
    const ctx = buildTestCtx({
      Provider: "discord",
      Surface: "discord",
      CommandBody: "!poll",
      BodyForCommands: "!poll",
      BodyForAgent: "!poll",
      CommandAuthorized: true,
      CommandSource: "text",
    });
    const cfg = {
      commands: {
        text: false,
      },
    } as KaijiBotConfig;

    expect(shouldBypassAcpDispatchForCommand(ctx, cfg)).toBe(false);
  });

  it("returns true for authorized bang-prefixed commands when text commands are enabled", () => {
    const ctx = buildTestCtx({
      Provider: "discord",
      Surface: "discord",
      CommandBody: "!poll",
      BodyForCommands: "!poll",
      BodyForAgent: "!poll",
      CommandAuthorized: true,
      CommandSource: "text",
    });
    const cfg = {
      commands: {
        bash: true,
      },
    } as KaijiBotConfig;

    expect(shouldBypassAcpDispatchForCommand(ctx, cfg)).toBe(true);
  });
  describe("in a conversation switched to a vendor's agent", () => {
    function switchedConversationCtx(body: string, overrides: Record<string, unknown> = {}) {
      return buildTestCtx({
        Provider: "discord",
        Surface: "discord",
        SessionKey: "agent:main:main",
        CommandBody: body,
        BodyForCommands: body,
        BodyForAgent: body,
        ...overrides,
      });
    }

    beforeEach(() => {
      // The store's answer for this conversation alone, as the store would: another bot's
      // conversation is switched nowhere.
      sessionMetaMocks.readAcpSessionEntry.mockImplementation((params: unknown) =>
        (params as { sessionKey?: string }).sessionKey === "agent:main:main"
          ? { entry: { providerOverride: "antigravity", modelOverride: "gemini-4-carbon-low" } }
          : null,
      );
    });

    it("returns true for ACP slash commands: they are KaijiBot's own commands and go to its command layer", () => {
      const ctx = switchedConversationCtx("/acp model");
      expect(
        shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig, {
          sessionKey: "agent:main:main",
        }),
      ).toBe(true);
    });

    it("returns false for ACP slash commands when text commands are disabled", () => {
      vi.mocked(shouldHandleTextCommands).mockReturnValueOnce(false);
      const ctx = switchedConversationCtx("/acp model", { CommandSource: "text" });
      const cfg = { commands: { text: false } } as KaijiBotConfig;
      expect(shouldBypassAcpDispatchForCommand(ctx, cfg, { sessionKey: "agent:main:main" })).toBe(
        false,
      );
    });

    it("leaves ACP slash commands of a group alone — the dispatch never claims a group, the command layer gets them as any message", () => {
      const ctx = switchedConversationCtx("/acp model", {
        SessionKey: "agent:main:discord:group:dev",
      });
      expect(
        shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig, {
          sessionKey: "agent:main:discord:group:dev",
        }),
      ).toBe(false);
    });

    it("goes by the conversation the dispatch will run, not by the context's own key", () => {
      // A native command arrives on the transport's slash session and names its target; what
      // matters is the conversation the dispatch hands the turn to.
      const ctx = switchedConversationCtx("/acp model", { SessionKey: "discord:slash:123" });
      expect(
        shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig, {
          sessionKey: "agent:main:main",
        }),
      ).toBe(true);
      expect(
        shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig, {
          sessionKey: "agent:other:main",
        }),
      ).toBe(false);
    });
  });
});

describe("a conversation that moves to a vendor's agent, and one that moves back", () => {
  const mainKey = "agent:main:main";

  function conversationCtx(body: string) {
    return buildTestCtx({
      Provider: "discord",
      Surface: "discord",
      SessionKey: mainKey,
      CommandBody: body,
      BodyForCommands: body,
      BodyForAgent: body,
    });
  }

  /** The conversation was switched: the store says to what. */
  function switchedTo(provider: string, model: string) {
    sessionMetaMocks.readAcpSessionEntry.mockReturnValue({
      entry: { providerOverride: provider, modelOverride: model, modelOverrideSource: "user" },
    });
  }

  it("returns false for /model <vendor>/<model> in any conversation: the dispatch moves the conversation there itself", () => {
    for (const sessionKey of [mainKey, "agent:main:discord:group:dev", undefined]) {
      const ctx = conversationCtx("/model antigravity/gemini-4-carbon-low");
      expect(
        shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig, { sessionKey }),
        String(sessionKey),
      ).toBe(false);
    }
  });

  it("returns false for /model <provider>/<model> of a model of KaijiBot's own in a conversation on a vendor's agent: the dispatch lets the conversation go first, the embedded path keeps the choice", () => {
    switchedTo("antigravity", "gemini-4-carbon-low");
    const ctx = conversationCtx("/model zai/glm-5.4");
    expect(
      shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig, { sessionKey: mainKey }),
    ).toBe(false);
  });

  it("returns true for /model default in a switched conversation: no keyword the embedded path knows, it answers that itself", () => {
    switchedTo("antigravity", "gemini-4-carbon-low");
    const ctx = conversationCtx("/model default");
    expect(
      shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig, { sessionKey: mainKey }),
    ).toBe(true);
  });

  it("a bot whose config names an ACP runtime reads like any bot of the embedded loop here", () => {
    // Until 2027-01-02 `agents.list[].runtime.type = "acp"` put the bot's own conversations on
    // the vendor's agent, and its commands were sorted here; since the operator's decision of
    // that day the setting is not read for a conversation — each command answers as it does for
    // a bot without the key.
    const legacyAcpBot = {
      acp: { enabled: true },
      agents: {
        list: [{ id: "main", runtime: { type: "acp", acp: { backend: "antigravity" } } }],
      },
    } as KaijiBotConfig;
    const embeddedBot = {
      acp: { enabled: true },
      agents: { list: [{ id: "main" }] },
    } as KaijiBotConfig;
    sessionMetaMocks.readAcpSessionEntry.mockReturnValue(null);
    for (const body of [
      "/acp model",
      "/new",
      "/model zai/glm-5.4",
      "/model default",
      "/model antigravity/x",
    ]) {
      const ctx = conversationCtx(body);
      expect(
        shouldBypassAcpDispatchForCommand(ctx, legacyAcpBot, { sessionKey: mainKey }),
        body,
      ).toBe(shouldBypassAcpDispatchForCommand(ctx, embeddedBot, { sessionKey: mainKey }));
    }
    // And the embedded readings themselves: a reset is the command layer's, the rest is not.
    expect(
      shouldBypassAcpDispatchForCommand(conversationCtx("/new"), legacyAcpBot, {
        sessionKey: mainKey,
      }),
    ).toBe(true);
    expect(
      shouldBypassAcpDispatchForCommand(conversationCtx("/acp model"), legacyAcpBot, {
        sessionKey: mainKey,
      }),
    ).toBe(false);
  });

  it("returns false for a model named by an alias in a conversation on a vendor's agent: the dispatch lets the conversation go first", () => {
    switchedTo("antigravity", "gemini-4-carbon-low");
    const ctx = conversationCtx("/model gpt");
    expect(
      shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig, { sessionKey: mainKey }),
    ).toBe(false);
  });

  it("returns false for /model <provider>/<model> of a model of KaijiBot's own in the conversation of a bot configured for the vendor: the dispatch lets the conversation go first", () => {
    const acpBot = {
      acp: { enabled: true },
      agents: {
        list: [{ id: "main", runtime: { type: "acp", acp: { backend: "antigravity" } } }],
      },
    } as KaijiBotConfig;
    sessionMetaMocks.readAcpSessionEntry.mockReturnValue(null);
    const ctx = conversationCtx("/model zai/glm-5.4");
    expect(shouldBypassAcpDispatchForCommand(ctx, acpBot, { sessionKey: mainKey })).toBe(false);
  });

  it("returns true for /model alone and /model status in a conversation on a vendor's agent: the embedded path answers them", () => {
    switchedTo("antigravity", "gemini-4-carbon-low");
    for (const body of ["/model", "/model status", "/model list"]) {
      const ctx = conversationCtx(body);
      expect(
        shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig, { sessionKey: mainKey }),
        body,
      ).toBe(true);
    }
  });

  it("returns false for a reset in a switched conversation: the dispatch answers it there, with a new session on the vendor's agent too", () => {
    switchedTo("antigravity", "gemini-4-carbon-low");
    const ctx = conversationCtx("/new");
    expect(
      shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig, { sessionKey: mainKey }),
    ).toBe(false);
  });

  it("reads no switch where the store keeps none", () => {
    sessionMetaMocks.readAcpSessionEntry.mockReturnValue(null);
    const ctx = conversationCtx("/new");
    expect(
      shouldBypassAcpDispatchForCommand(ctx, {} as KaijiBotConfig, { sessionKey: mainKey }),
    ).toBe(true);
  });
});
