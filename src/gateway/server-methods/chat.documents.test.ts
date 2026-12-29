/**
 * The gateway chat entry with a document attached (D3–D4 of .goal/SPEC-docs-attachments.md):
 * `chat.send` reads an item marked `type: "document"`, and what reaches the model is the user's
 * words followed by the document's text in an untrusted file block — never its base64 — on a
 * model with vision and on a text-only one alike. A refused document answers INVALID_REQUEST
 * with the file's name and dispatches nothing; a replay of the same `idempotencyKey` dispatches
 * nothing more; with `gateway.attachments.documents` off, the document is dropped as it always
 * was.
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
  sessionId: "sess-doc",
  documentsEnabled: true,
  /** False: the config does not mention the switch at all. */
  switchInConfig: true,
  dispatches: [] as Array<{ body: string; images: Array<{ mimeType: string; data: string }> }>,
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
        gateway: mockState.switchInConfig
          ? { attachments: { documents: mockState.documentsEnabled } }
          : {},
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
      replyOptions?: { images?: Array<{ mimeType: string; data: string }> };
    }) => {
      mockState.dispatches.push({
        body: params.ctx.Body ?? "",
        images: params.replyOptions?.images ?? [],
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

const NOTES = "周三：给花浇水\nThursday: call the dentist\n";
const NOTES_B64 = Buffer.from(NOTES, "utf8").toString("base64");
const VISION_CATALOG: ModelCatalogEntry[] = [
  { provider: "zai", id: "glm-5.3-flash", name: "GLM-5.3 Flash", input: ["text", "image"] },
];
const TEXT_ONLY_CATALOG: ModelCatalogEntry[] = [
  { provider: "zai", id: "glm-5.3", name: "GLM-5.3", input: ["text"] },
];

async function waitForAssertion(assertion: () => void, timeoutMs = 1000, stepMs = 2) {
  vi.useFakeTimers();
  try {
    let lastError: unknown;
    for (let elapsed = 0; elapsed <= timeoutMs; elapsed += stepMs) {
      try {
        assertion();
        return;
      } catch (error) {
        lastError = error;
      }
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(stepMs);
    }
    throw lastError ?? new Error("assertion did not pass in time");
  } finally {
    vi.useRealTimers();
  }
}

function createTranscriptFixture(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-chat-documents-"));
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

function createContext(
  catalog: ModelCatalogEntry[],
): Pick<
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
    loadGatewayModelCatalog: async () => catalog,
    registerToolEventRecipient: vi.fn(),
    logGateway: { warn: vi.fn(), debug: vi.fn() } as unknown as GatewayRequestContext["logGateway"],
  };
}

/**
 * Sends one message and waits for the run to answer. A refused attachment is answered on the
 * request itself and never reaches a run, so nothing is broadcast for it.
 */
async function send(params: {
  context: ReturnType<typeof createContext>;
  idempotencyKey: string;
  attachments: unknown[];
  /** Default true; false for a message that is expected to be refused. */
  waitForBroadcast?: boolean;
}) {
  const respond = vi.fn();
  await chatHandlers["chat.send"]({
    params: {
      sessionKey: "main",
      message: "帮我看看这份",
      idempotencyKey: params.idempotencyKey,
      attachments: params.attachments,
    },
    respond: respond as unknown as Parameters<(typeof chatHandlers)["chat.send"]>[0]["respond"],
    req: {} as never,
    client: null as never,
    isWebchatConnect: () => false,
    context: params.context as GatewayRequestContext,
  });
  if (params.waitForBroadcast !== false) {
    await waitForAssertion(() => {
      expect(
        (params.context.broadcast as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
      ).toBeGreaterThan(0);
    });
  }
  return respond;
}

const notes = () => ({
  type: "document",
  mimeType: "text/plain",
  fileName: "notes.txt",
  content: NOTES_B64,
});

describe("gateway chat entry: a document attachment", () => {
  afterEach(() => {
    mockState.documentsEnabled = true;
    mockState.switchInConfig = true;
    mockState.dispatches = [];
    if (mockState.transcriptDir) {
      fs.rmSync(mockState.transcriptDir, { recursive: true, force: true });
      mockState.transcriptDir = "";
    }
  });

  it("reaches a model with vision as the words, then an untrusted file block — no base64", async () => {
    createTranscriptFixture();
    const context = createContext(VISION_CATALOG);
    const respond = await send({
      context,
      idempotencyKey: "doc-vision",
      attachments: [notes()],
    });
    expect(respond.mock.calls[0]?.[0]).toBe(true);
    expect(mockState.dispatches).toHaveLength(1);
    const { body, images } = mockState.dispatches[0]!;
    expect(images).toEqual([]);
    expect(body.startsWith("帮我看看这份")).toBe(true);
    expect(body).toContain(
      '\n[document attached: notes.txt]\n<file name="notes.txt" mime="text/plain">',
    );
    expect(body).toContain(NOTES.trim());
    expect(body).toMatch(/<<<EXTERNAL_UNTRUSTED_CONTENT id="[0-9a-f]{16}">>>/);
    expect(body).not.toContain(NOTES_B64);
  });

  it("reaches a text-only model the same way", async () => {
    createTranscriptFixture();
    const context = createContext(TEXT_ONLY_CATALOG);
    await send({ context, idempotencyKey: "doc-text-only", attachments: [notes()] });
    const body = mockState.dispatches[0]?.body ?? "";
    expect(body).toContain('<file name="notes.txt" mime="text/plain">');
    expect(body).not.toContain("[image attached:");
  });

  it("a refused document answers INVALID_REQUEST with the file's name, and dispatches nothing", async () => {
    createTranscriptFixture();
    const context = createContext(VISION_CATALOG);
    const respond = await send({
      context,
      idempotencyKey: "doc-refused",
      waitForBroadcast: false,
      attachments: [
        {
          type: "document",
          mimeType: "application/zip",
          fileName: "表格.xlsx",
          content: "UEsDBA==",
        },
      ],
    });
    expect(respond.mock.calls[0]?.[0]).toBe(false);
    const error = respond.mock.calls[0]?.[2] as { code?: string; message?: string };
    expect(error.code).toBe("INVALID_REQUEST");
    expect(error.message).toContain("表格.xlsx");
    expect(mockState.dispatches).toEqual([]);
  });

  it("the same idempotencyKey sent again dispatches nothing more", async () => {
    createTranscriptFixture();
    const context = createContext(VISION_CATALOG);
    await send({ context, idempotencyKey: "doc-replay", attachments: [notes()] });
    const again = vi.fn();
    await chatHandlers["chat.send"]({
      params: {
        sessionKey: "main",
        message: "帮我看看这份",
        idempotencyKey: "doc-replay",
        attachments: [notes()],
      },
      respond: again as unknown as Parameters<(typeof chatHandlers)["chat.send"]>[0]["respond"],
      req: {} as never,
      client: null as never,
      isWebchatConnect: () => false,
      context: context as GatewayRequestContext,
    });
    expect(mockState.dispatches).toHaveLength(1);
    expect(again.mock.calls[0]?.[3]).toMatchObject({ cached: true });
  });

  it("is on when the config does not mention the switch", async () => {
    createTranscriptFixture();
    mockState.switchInConfig = false;
    const context = createContext(VISION_CATALOG);
    const respond = await send({ context, idempotencyKey: "doc-default", attachments: [notes()] });
    expect(respond.mock.calls[0]?.[0]).toBe(true);
    expect(mockState.dispatches[0]?.body).toContain(
      '[document attached: notes.txt]\n<file name="notes.txt"',
    );
  });

  it("with gateway.attachments.documents off, the words go alone", async () => {
    createTranscriptFixture();
    mockState.documentsEnabled = false;
    const context = createContext(VISION_CATALOG);
    const respond = await send({ context, idempotencyKey: "doc-off", attachments: [notes()] });
    expect(respond.mock.calls[0]?.[0]).toBe(true);
    expect(mockState.dispatches[0]?.body).toBe("帮我看看这份");
  });
});
