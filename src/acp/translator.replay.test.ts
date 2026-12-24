import type { LoadSessionRequest } from "@agentclientprotocol/sdk";
import { describe, expect, it, vi } from "vitest";
import { buildModePromptSection } from "../cognitive/mode-router.js";
import type { GatewayClient } from "../gateway/client.js";
import { createInMemorySessionStore } from "./session.js";
import { AcpGatewayAgent } from "./translator.js";
import { createAcpConnection, createAcpGateway } from "./translator.test-helpers.js";

// A user turn as the session file keeps it, in the shape `withContextPrefix` stores it: the
// gateway's sender block, the per-turn cognitive context (the real mode section — a phone
// shows its heading with the spacing of rendered markdown, which is not what is stored), then
// the stamp in front of what the user typed.
const STORED_TURN = [
  "Sender (untrusted metadata):",
  "```json",
  '{"label":"operator","id":"operator"}',
  "```",
  "",
  buildModePromptSection("hybrid"),
  "",
  "[Thu 2026-12-24 20:22 GMT+8] 你的系统环境适合你工作吗",
].join("\n");
const USER_WORDS = "你的系统环境适合你工作吗";
// A reply may legitimately open with the mode heading: it is the agent's own text.
const REPLY_QUOTING_CONTEXT = "## Current Mode: Hybrid\n\n这是我回复的第一段。\n\n第二段。";

type SessionUpdateCall = {
  update?: { sessionUpdate?: string; content?: { text?: string } };
};

function replayedTexts(
  sessionUpdate: ReturnType<typeof vi.fn>,
  kind: "user_message_chunk" | "agent_message_chunk",
): string[] {
  return sessionUpdate.mock.calls
    .map((call) => call[0] as SessionUpdateCall)
    .filter((call) => call.update?.sessionUpdate === kind)
    .map((call) => call.update?.content?.text ?? "");
}

async function replayOf(messages: unknown[]): Promise<ReturnType<typeof vi.fn>> {
  const connection = createAcpConnection();
  const request = vi.fn(async (method: string) => {
    if (method === "sessions.list") {
      return {
        ts: Date.now(),
        path: "/tmp/sessions.json",
        count: 1,
        defaults: { modelProvider: null, model: null, contextTokens: null },
        sessions: [
          {
            key: "agent:main:work",
            label: "main-work",
            displayName: "Main work",
            kind: "direct",
            updatedAt: 1_710_000_000_000,
          },
        ],
      };
    }
    if (method === "sessions.get") {
      return { messages };
    }
    return { ok: true };
  }) as GatewayClient["request"];
  const sessionStore = createInMemorySessionStore();
  const agent = new AcpGatewayAgent(connection, createAcpGateway(request), { sessionStore });

  await agent.loadSession({
    sessionId: "agent:main:work",
    cwd: "/tmp",
    mcpServers: [],
    _meta: {},
  } as unknown as LoadSessionRequest);

  sessionStore.clearAllSessionsForTest();
  return connection.__sessionUpdateMock;
}

describe("what loadSession replays of a stored turn", () => {
  it("replays a user turn as the words the user typed", async () => {
    const sessionUpdate = await replayOf([{ role: "user", content: STORED_TURN }]);

    expect(replayedTexts(sessionUpdate, "user_message_chunk")).toEqual([USER_WORDS]);
  });

  it("reads the words out of a block-shaped user turn the same way", async () => {
    const sessionUpdate = await replayOf([
      { role: "user", content: [{ type: "text", text: STORED_TURN }] },
    ]);

    expect(replayedTexts(sessionUpdate, "user_message_chunk")).toEqual([USER_WORDS]);
  });

  it("keeps a reply that opens with the mode heading", async () => {
    const sessionUpdate = await replayOf([
      { role: "user", content: STORED_TURN },
      { role: "assistant", content: [{ type: "text", text: REPLY_QUOTING_CONTEXT }] },
    ]);

    expect(replayedTexts(sessionUpdate, "agent_message_chunk")).toEqual([REPLY_QUOTING_CONTEXT]);
  });
});
