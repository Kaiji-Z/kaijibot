/**
 * The gateway chat entry's sender (U2, .goal/SPEC-needs-you-activity.md §3): a connection that
 * the handshake resolved to a Control UI user (U2: `client.user`) speaks as that user —
 * `SenderId` is the user's id (`operator` for the legacy identity, the slug for a named one),
 * `SenderName` the name the user chose. A connection without one (the multi-user switch off, or
 * any other client) keeps the mapping of before: a local operator client is `operator` under
 * its client display name; anything else is its own id.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CURRENT_SESSION_VERSION } from "../../agent-engine/session-store.js";
import type { ModelCatalogEntry } from "../../agents/model-catalog.js";
import type { MsgContext } from "../../auto-reply/templating.js";
import type { GatewayRequestContext } from "./types.js";

const mockState = vi.hoisted(() => ({
  transcriptDir: "",
  transcriptPath: "",
  sessionId: "sess-sender",
  dispatches: [] as Array<{
    sessionKey?: string;
    senderId?: string;
    senderName?: string;
    senderUsername?: string;
  }>,
}));

vi.mock("../session-utils.js", async () => {
  const original =
    await vi.importActual<typeof import("../session-utils.js")>("../session-utils.js");
  return {
    ...original,
    loadSessionEntry: (rawKey: string) => ({
      cfg: {
        session: { mainKey: "main" },
        agents: { defaults: { model: { primary: "zai/glm-5.3-flash" } } },
        gateway: {},
      },
      storePath: path.join(path.dirname(mockState.transcriptPath), "sessions.json"),
      entry: { sessionId: mockState.sessionId, sessionFile: mockState.transcriptPath },
      canonicalKey: rawKey || "main",
    }),
  };
});

vi.mock("../../auto-reply/dispatch.js", () => ({
  dispatchInboundMessage: vi.fn(
    async (params: {
      ctx: MsgContext;
      dispatcher: {
        sendFinalReply: (payload: { text: string }) => boolean;
        markComplete: () => void;
        waitForIdle: () => Promise<void>;
      };
    }) => {
      mockState.dispatches.push({
        sessionKey: params.ctx.SessionKey,
        senderId: params.ctx.SenderId,
        senderName: params.ctx.SenderName,
        senderUsername: params.ctx.SenderUsername,
      });
      params.dispatcher.sendFinalReply({ text: "ok" });
      params.dispatcher.markComplete();
      await params.dispatcher.waitForIdle();
      return { ok: true };
    },
  ),
}));

vi.mock("../../sessions/transcript-events.js", () => ({
  emitSessionTranscriptUpdate: vi.fn(),
}));

const { chatHandlers } = await import("./chat.js");

const CATALOG: ModelCatalogEntry[] = [
  { provider: "zai", id: "glm-5.3-flash", name: "GLM-5.3 Flash", input: ["text"] },
];

function createTranscriptFixture(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-chat-sender-"));
  mockState.transcriptDir = dir;
  mockState.transcriptPath = path.join(dir, "sess.jsonl");
  fs.writeFileSync(
    mockState.transcriptPath,
    `${JSON.stringify({
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: mockState.sessionId,
      timestamp: new Date(0).toISOString(),
      cwd: "/tmp",
    })}\n`,
    "utf-8",
  );
}

function createContext(): Pick<
  GatewayRequestContext,
  | "broadcast"
  | "nodeSendToSession"
  | "agentRunSeq"
  | "chatAbortControllers"
  | "chatRunBuffers"
  | "chatDeltaSentAt"
  | "chatAbortedRuns"
  | "removeChatRun"
  | "dedupe"
  | "loadGatewayModelCatalog"
  | "registerToolEventRecipient"
  | "logGateway"
> {
  return {
    broadcast: vi.fn() as unknown as GatewayRequestContext["broadcast"],
    nodeSendToSession: vi.fn() as unknown as GatewayRequestContext["nodeSendToSession"],
    agentRunSeq: new Map<string, number>(),
    chatAbortControllers: new Map(),
    chatRunBuffers: new Map(),
    chatDeltaSentAt: new Map(),
    chatAbortedRuns: new Map(),
    removeChatRun: vi.fn(),
    dedupe: new Map(),
    loadGatewayModelCatalog: async () => CATALOG,
    registerToolEventRecipient: vi.fn(),
    logGateway: { warn: vi.fn(), debug: vi.fn() } as unknown as GatewayRequestContext["logGateway"],
  };
}

/** A connection the handshake resolved to a Control UI user (U2): `user` rides on the client. */
function controlUiClient(user?: { id: string; name: string; legacy?: boolean }) {
  return {
    connId: "conn-sender",
    connect: {
      client: {
        id: "kaijibot-control-ui",
        displayName: "KaijiBot Control UI",
        version: "1.0.0",
        platform: "test",
        mode: "webchat",
      },
      scopes: ["operator.admin"],
      caps: [],
    },
    ...(user ? { user } : {}),
  };
}

let idempotency = 0;

async function send(client: unknown, sessionKey = "agent:main:ui:kaiji"): Promise<void> {
  idempotency += 1;
  await chatHandlers["chat.send"]!({
    params: {
      sessionKey,
      message: "在吗",
      idempotencyKey: `sender-${idempotency}`,
    },
    respond: vi.fn() as never,
    req: {} as never,
    client: client as never,
    isWebchatConnect: () => false,
    context: createContext() as GatewayRequestContext,
  });
}

describe("chat.send sender under multi-user", () => {
  afterEach(() => {
    mockState.dispatches = [];
    if (mockState.transcriptDir) {
      fs.rmSync(mockState.transcriptDir, { recursive: true, force: true });
      mockState.transcriptDir = "";
    }
  });

  it("a named user speaks as that user, in the user's main conversation key", async () => {
    createTranscriptFixture();
    await send(controlUiClient({ id: "kaiji", name: "Kaiji" }));
    expect(mockState.dispatches).toEqual([
      {
        sessionKey: "agent:main:ui:kaiji",
        senderId: "kaiji",
        senderName: "Kaiji",
        senderUsername: "Kaiji",
      },
    ]);
  });

  it("the legacy operator speaks as operator under the name the registry holds", async () => {
    createTranscriptFixture();
    await send(
      controlUiClient({ id: "operator", name: "Operator", legacy: true }),
      "agent:main:main",
    );
    expect(mockState.dispatches).toEqual([
      {
        sessionKey: "agent:main:main",
        senderId: "operator",
        senderName: "Operator",
        senderUsername: "Operator",
      },
    ]);
  });

  it("without a user (the switch off) a Control UI connection is the operator as before", async () => {
    createTranscriptFixture();
    await send(controlUiClient(), "agent:main:main");
    expect(mockState.dispatches).toEqual([
      {
        sessionKey: "agent:main:main",
        senderId: "operator",
        senderName: "KaijiBot Control UI",
        senderUsername: "KaijiBot Control UI",
      },
    ]);
  });

  it("without a user any other client is its own id, as before", async () => {
    createTranscriptFixture();
    await send(
      {
        connId: "conn-other",
        connect: {
          client: {
            id: "webchat",
            displayName: "WebChat",
            version: "1.0.0",
            platform: "test",
            mode: "webchat",
          },
          scopes: ["operator.admin"],
          caps: [],
        },
      },
      "agent:main:main",
    );
    expect(mockState.dispatches).toEqual([
      {
        sessionKey: "agent:main:main",
        senderId: "webchat",
        senderName: "WebChat",
        senderUsername: "WebChat",
      },
    ]);
  });
});
