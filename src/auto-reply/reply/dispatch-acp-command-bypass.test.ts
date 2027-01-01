import { describe, expect, it, vi } from "vitest";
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
  describe("in the conversation of a bot configured to run on a vendor's agent", () => {
    const acpBot = {
      acp: { enabled: true },
      agents: {
        list: [{ id: "main", runtime: { type: "acp", acp: { backend: "antigravity" } } }],
      },
    } as KaijiBotConfig;

    function ownConversationCtx(body: string, overrides: Record<string, unknown> = {}) {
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

    it("returns true for ACP slash commands: they are KaijiBot's own commands and go to its command layer", () => {
      const ctx = ownConversationCtx("/acp model");
      expect(
        shouldBypassAcpDispatchForCommand(ctx, acpBot, { sessionKey: "agent:main:main" }),
      ).toBe(true);
    });

    it("returns false for ACP slash commands when text commands are disabled", () => {
      vi.mocked(shouldHandleTextCommands).mockReturnValueOnce(false);
      const ctx = ownConversationCtx("/acp model", { CommandSource: "text" });
      const cfg = { ...acpBot, commands: { text: false } } as KaijiBotConfig;
      expect(shouldBypassAcpDispatchForCommand(ctx, cfg, { sessionKey: "agent:main:main" })).toBe(
        false,
      );
    });

    it("leaves ACP slash commands of a group alone — the dispatch never claims a group, the command layer gets them as any message", () => {
      const ctx = ownConversationCtx("/acp model", { SessionKey: "agent:main:discord:group:dev" });
      expect(
        shouldBypassAcpDispatchForCommand(ctx, acpBot, {
          sessionKey: "agent:main:discord:group:dev",
        }),
      ).toBe(false);
    });

    it("returns false for a reset: the dispatch answers it there, with a new session on the vendor's agent too", () => {
      for (const body of ["/new", "/reset", "/new continue with deployment"]) {
        const ctx = ownConversationCtx(body);
        expect(
          shouldBypassAcpDispatchForCommand(ctx, acpBot, { sessionKey: "agent:main:main" }),
          body,
        ).toBe(false);
      }
    });

    it("goes by the conversation the dispatch will run, not by the context's own key", () => {
      // A native command arrives on the transport's slash session and names its target; what
      // matters is the conversation the dispatch hands the turn to.
      const ctx = ownConversationCtx("/acp model", { SessionKey: "discord:slash:123" });
      expect(
        shouldBypassAcpDispatchForCommand(ctx, acpBot, { sessionKey: "agent:main:main" }),
      ).toBe(true);
      expect(
        shouldBypassAcpDispatchForCommand(ctx, acpBot, { sessionKey: "agent:other:main" }),
      ).toBe(false);
    });
  });
});
