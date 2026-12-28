import { THINK_LEVELS, type ChatCommand } from "../../../domain/chat-commands.ts";
import type { I18n } from "../../../i18n/index.ts";
import type { GatewayRequest } from "../../../rpc/agents.ts";
import { abortChat } from "../../../rpc/chat.ts";
import { patchSession, resetSession } from "../../../rpc/sessions.ts";
import type { SendOutcome } from "./types.ts";

// The `/` commands the composer runs itself (spec §5.6) instead of sending the line to the
// gateway's executor. `/reset` only arms the confirm — clearing the context cannot be taken
// back — and the caller sends it on the second tap. Returns null for a pass-through command:
// that line goes out verbatim as chat text. Lifted out of Composer.tsx (2026-12-28).

export async function runLocalCommand(params: {
  command: ChatCommand;
  rest: string;
  request: GatewayRequest;
  sessionKey: string;
  t: I18n["t"];
  /** `/reset`: the inline confirm is showing now. */
  onArmReset: () => void;
}): Promise<SendOutcome | null> {
  const { command, rest, request, sessionKey, t, onArmReset } = params;
  if (command.name === "new") {
    await resetSession(request, { key: sessionKey, reason: "new" });
    return { kind: "new-topic" };
  }
  if (command.name === "reset") {
    onArmReset();
    return { kind: "held" };
  }
  if (command.name === "stop") {
    // /stop is the step bar's stop twin (§5.11): no runId → the gateway aborts every run
    // of the session (it used to fall through here and silently send nothing).
    await abortChat(request, { sessionKey });
    return { kind: "sent" };
  }
  if (command.name === "model") {
    const next = rest.trim();
    if (!next) {
      return { kind: "failed", error: t("composer.modelUsage") };
    }
    // The row follows through `sessions.changed`; the request names this conversation.
    await patchSession(request, { key: sessionKey, model: next });
    return { kind: "sent" };
  }
  if (command.name === "think") {
    const level = rest.trim().toLowerCase();
    if (!level || !THINK_LEVELS.includes(level as (typeof THINK_LEVELS)[number])) {
      return {
        kind: "failed",
        error: t("composer.thinkLevels", { levels: THINK_LEVELS.join("/") }),
      };
    }
    await patchSession(request, { key: sessionKey, thinkingLevel: level });
    return { kind: "sent" };
  }
  return null;
}
