import "./reply.directive.directive-behavior.e2e-mocks.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_TEST_MODEL_CATALOG,
  installDirectiveBehaviorE2EHooks,
  installFreshDirectiveBehaviorReplyMocks,
  makeWhatsAppDirectiveConfig,
  mockEmbeddedTextResult,
  replyText,
  withTempHome,
} from "./reply.directive.directive-behavior.e2e-harness.js";
import {
  loadModelCatalogMock,
  runEmbeddedPiAgentMock,
} from "./reply.directive.directive-behavior.e2e-mocks.js";
import { withFullRuntimeReplyConfig } from "./reply/get-reply-fast-path.js";

/**
 * "auto" is what a user turn gets when nothing is configured
 * (docs/auto-thinking-levels.md §5): every user turn is routed, an explicit
 * /think level or a configured default wins, and non-user turns keep the
 * level they ran at before "auto" existed.
 */

let getReplyFromConfig: typeof import("./reply.js").getReplyFromConfig;

const TOOL_PROMPT = "帮我看看今天 gateway 的日志里有没有 5xx";
const CHAT_PROMPT = "你好，在吗";

function makeConfig(home: string, defaults: Record<string, unknown> = {}) {
  return withFullRuntimeReplyConfig(
    makeWhatsAppDirectiveConfig(home, { model: "zai/glm-5.3-flash", ...defaults }),
  );
}

async function send(
  home: string,
  body: string,
  params: { opts?: Record<string, unknown>; defaults?: Record<string, unknown> } = {},
) {
  runEmbeddedPiAgentMock.mockClear();
  mockEmbeddedTextResult("done");
  const res = await getReplyFromConfig(
    {
      Body: body,
      From: "+1222",
      To: "+1222",
      Provider: "whatsapp",
      SenderE164: "+1222",
      CommandAuthorized: true,
    },
    params.opts,
    makeConfig(home, params.defaults),
  );
  const call = runEmbeddedPiAgentMock.mock.calls[0]?.[0];
  return { text: replyText(res), call };
}

describe("directive behavior: auto is the default thinking level", () => {
  installDirectiveBehaviorE2EHooks();

  beforeEach(async () => {
    vi.resetModules();
    installFreshDirectiveBehaviorReplyMocks();
    loadModelCatalogMock.mockResolvedValue([
      ...DEFAULT_TEST_MODEL_CATALOG,
      { provider: "zai", id: "glm-5.3-flash", name: "GLM-5.3-Flash", reasoning: true },
    ]);
    ({ getReplyFromConfig } = await import("./reply.js"));
  });

  it("routes every user turn when nothing is configured", async () => {
    await withTempHome(async (home) => {
      const chat = await send(home, CHAT_PROMPT);
      expect(chat.call?.thinkLevel).toBe("low");
      expect(chat.call?.thinkingAutoRouted).toBe(true);

      // The tool / external-content floor (§3.6 revision 2): a turn that must
      // read a log file never starts on the low tier.
      const toolTurn = await send(home, TOOL_PROMPT);
      expect(["medium", "high"]).toContain(toolTurn.call?.thinkLevel);
      expect(toolTurn.call?.thinkingAutoRouted).toBe(true);
    });
  });

  it("an explicit /think level wins and is never routed", async () => {
    await withTempHome(async (home) => {
      const directive = await send(home, "/think:low");
      expect(directive.text).toContain("Thinking level set to low.");

      const toolTurn = await send(home, TOOL_PROMPT);
      expect(toolTurn.call?.thinkLevel).toBe("low");
      expect(toolTurn.call?.thinkingAutoRouted).toBeUndefined();
    });
  });

  it("a configured thinkingDefault wins over auto", async () => {
    await withTempHome(async (home) => {
      const { call } = await send(home, TOOL_PROMPT, { defaults: { thinkingDefault: "medium" } });
      expect(call?.thinkLevel).toBe("medium");
      expect(call?.thinkingAutoRouted).toBeUndefined();
    });
  });

  it("a heartbeat turn keeps the pre-auto level and is not routed", async () => {
    await withTempHome(async (home) => {
      const { call } = await send(home, "检查一下有没有待处理的事", {
        opts: { isHeartbeat: true },
      });
      // What the heartbeat ran at before "auto" existed: the model capability.
      expect(call?.thinkLevel).toBe("low");
      expect(call?.thinkingAutoRouted).toBeUndefined();
    });
  });

  it("switching the router off restores the model capability default", async () => {
    await withTempHome(async (home) => {
      const { call } = await send(home, TOOL_PROMPT, {
        defaults: { thinkingAuto: { enabled: false } },
      });
      expect(call?.thinkLevel).toBe("low");
      expect(call?.thinkingAutoRouted).toBeUndefined();
    });
  });
});
