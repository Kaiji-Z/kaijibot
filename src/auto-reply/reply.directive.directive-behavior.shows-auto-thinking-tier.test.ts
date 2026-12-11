import "./reply.directive.directive-behavior.e2e-mocks.js";
import { beforeAll, describe, expect, it } from "vitest";
import { updateSessionStore } from "../config/sessions.js";
import {
  installDirectiveBehaviorE2EHooks,
  makeWhatsAppDirectiveConfig,
  replyText,
  sessionStorePath,
  withTempHome,
} from "./reply.directive.directive-behavior.e2e-harness.js";
import { runEmbeddedPiAgentMock } from "./reply.directive.directive-behavior.e2e-mocks.js";
import { withFullRuntimeReplyConfig } from "./reply/get-reply-fast-path.js";

let getReplyFromConfig: typeof import("./reply.js").getReplyFromConfig;

function makeCommandMessage(body: string, from = "+1222") {
  return {
    Body: body,
    From: from,
    To: from,
    Provider: "whatsapp",
    SenderE164: from,
    CommandAuthorized: true,
  } as const;
}

async function runCommand(home: string, body: string) {
  const res = await getReplyFromConfig(
    makeCommandMessage(body),
    {},
    withFullRuntimeReplyConfig(
      makeWhatsAppDirectiveConfig(home, { model: "anthropic/claude-opus-4-6" }),
    ),
  );
  return replyText(res);
}

describe("directive behavior: /think auto display", () => {
  installDirectiveBehaviorE2EHooks();

  beforeAll(async () => {
    ({ getReplyFromConfig } = await import("./reply.js"));
  });

  it("shows the routed tier after a session recorded one (auto → tier)", async () => {
    await withTempHome(async (home) => {
      await runCommand(home, "/think auto");
      const storePath = sessionStorePath(home);
      await updateSessionStore(storePath, (store) => {
        const entry = Object.values(store)[0];
        if (entry) {
          entry.autoRouteTier = "high";
        }
      });

      const text = await runCommand(home, "/think");
      expect(text).toContain("Current thinking level: auto → high.");
      expect(runEmbeddedPiAgentMock).not.toHaveBeenCalled();
    });
  });

  it("shows plain auto before any turn has been routed", async () => {
    await withTempHome(async (home) => {
      await runCommand(home, "/think auto");
      const text = await runCommand(home, "/think");
      expect(text).toContain("Current thinking level: auto.");
      expect(text).not.toContain("auto →");
      expect(runEmbeddedPiAgentMock).not.toHaveBeenCalled();
    });
  });
});
