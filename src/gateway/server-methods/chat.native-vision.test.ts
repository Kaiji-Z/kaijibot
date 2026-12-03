/**
 * The gateway chat entry's image decision. An image attachment goes to the
 * session model as an image block when that model declares image input and
 * native vision is on. A text-only model — or any model with
 * `agents.defaults.nativeVision: false` — keeps the described-image route: the
 * image is saved and referenced by path for the `image` tool.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CURRENT_SESSION_VERSION } from "../../agent-engine/session-store.js";
import type { ModelCatalogEntry } from "../../agents/model-catalog.js";
import type { MsgContext } from "../../auto-reply/templating.js";
import {
  describeImageWithModel,
  describeImagesWithModel,
} from "../../media-understanding/image.js";
import type { GatewayRequestContext } from "./types.js";

const mockState = vi.hoisted(() => ({
  transcriptDir: "",
  transcriptPath: "",
  sessionId: "sess-1",
  mainSessionKey: "main",
  agentsDefaults: {} as Record<string, unknown>,
  lastDispatchBody: undefined as string | undefined,
  lastDispatchImages: undefined as Array<{ mimeType: string; data: string }> | undefined,
  savedMediaCalls: [] as Array<{ contentType?: string; subdir?: string; size: number }>,
}));

vi.mock("../session-utils.js", async () => {
  const original =
    await vi.importActual<typeof import("../session-utils.js")>("../session-utils.js");
  return {
    ...original,
    loadSessionEntry: (rawKey: string) => ({
      cfg: {
        session: { mainKey: mockState.mainSessionKey },
        agents: { defaults: mockState.agentsDefaults },
      },
      storePath: path.join(path.dirname(mockState.transcriptPath), "sessions.json"),
      entry: {
        sessionId: mockState.sessionId,
        sessionFile: mockState.transcriptPath,
      },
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
      mockState.lastDispatchBody = params.ctx.Body;
      mockState.lastDispatchImages = params.replyOptions?.images;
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

// The text-only route saves images; the real store writes under the state
// directory, so it is replaced by a no-op that only reports a path.
vi.mock("../../media/store.js", async () => {
  const original =
    await vi.importActual<typeof import("../../media/store.js")>("../../media/store.js");
  return {
    ...original,
    saveMediaBuffer: vi.fn(async (buffer: Buffer, contentType?: string, subdir?: string) => {
      mockState.savedMediaCalls.push({ contentType, subdir, size: buffer.byteLength });
      return {
        id: `saved-media-${String(mockState.savedMediaCalls.length)}`,
        path: `/tmp/native-vision-${String(mockState.savedMediaCalls.length)}.png`,
        size: buffer.byteLength,
        contentType: contentType ?? "image/png",
      };
    }),
  };
});

vi.mock("../../media-understanding/image.js", async () => {
  const actual = await vi.importActual<typeof import("../../media-understanding/image.js")>(
    "../../media-understanding/image.js",
  );
  return {
    ...actual,
    describeImageWithModel: vi.fn(actual.describeImageWithModel),
    describeImagesWithModel: vi.fn(actual.describeImagesWithModel),
  };
});

const describeImageMock = vi.mocked(describeImageWithModel);
const describeImagesMock = vi.mocked(describeImagesWithModel);

const { chatHandlers } = await import("./chat.js");

const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGP8/woAAu4B6ypuDzEAAAAASUVORK5CYII=";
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-chat-native-vision-"));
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

function createChatContext(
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
    logGateway: {
      warn: vi.fn(),
      debug: vi.fn(),
    } as unknown as GatewayRequestContext["logGateway"],
  };
}

async function sendImage(params: {
  context: ReturnType<typeof createChatContext>;
  idempotencyKey: string;
}) {
  const respond = vi.fn();
  await chatHandlers["chat.send"]({
    params: {
      sessionKey: "main",
      message: "see image",
      idempotencyKey: params.idempotencyKey,
      attachments: [
        {
          type: "image",
          mimeType: "image/png",
          fileName: "dot.png",
          content: `data:image/png;base64,${PNG_B64}`,
        },
      ],
    },
    respond: respond as unknown as Parameters<(typeof chatHandlers)["chat.send"]>[0]["respond"],
    req: {} as never,
    client: null as never,
    isWebchatConnect: () => false,
    context: params.context as GatewayRequestContext,
  });
  await waitForAssertion(() => {
    expect(
      (params.context.broadcast as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBe(1);
  });
}

describe("gateway chat entry: image attachments", () => {
  afterEach(() => {
    mockState.agentsDefaults = {};
    mockState.lastDispatchBody = undefined;
    mockState.lastDispatchImages = undefined;
    mockState.savedMediaCalls = [];
    describeImageMock.mockClear();
    describeImagesMock.mockClear();
    if (mockState.transcriptDir) {
      fs.rmSync(mockState.transcriptDir, { recursive: true, force: true });
      mockState.transcriptDir = "";
    }
  });

  it("passes an attachment to a vision-capable session model as an image block", async () => {
    createTranscriptFixture();
    mockState.agentsDefaults = { model: { primary: "zai/glm-5.3-flash" } };
    const context = createChatContext(VISION_CATALOG);

    await sendImage({ context, idempotencyKey: "native-vision-on" });

    expect(mockState.lastDispatchImages?.length).toBe(1);
    expect(mockState.lastDispatchImages?.[0]?.mimeType).toBe("image/png");
    expect(mockState.lastDispatchImages?.[0]?.data).toBe(PNG_B64);
    expect(mockState.lastDispatchBody).not.toContain("[image attached:");
    // The gateway never describes the image itself: the model sees it directly.
    expect(describeImageMock).not.toHaveBeenCalled();
    expect(describeImagesMock).not.toHaveBeenCalled();
  });

  it("keeps a text-only session model on the described-image route", async () => {
    createTranscriptFixture();
    mockState.agentsDefaults = { model: { primary: "zai/glm-5.3" } };
    const context = createChatContext(TEXT_ONLY_CATALOG);

    await sendImage({ context, idempotencyKey: "text-only" });

    expect(mockState.lastDispatchImages ?? []).toHaveLength(0);
    expect(mockState.lastDispatchBody).toContain("see image");
    expect(mockState.lastDispatchBody?.match(/\[image attached:/g)?.length).toBe(1);
    expect(mockState.lastDispatchBody).toContain("[image attached: /tmp/native-vision-1.png");
    expect(describeImageMock).not.toHaveBeenCalled();
  });

  it("sends a vision-capable model down the described-image route when nativeVision is false", async () => {
    createTranscriptFixture();
    mockState.agentsDefaults = { model: { primary: "zai/glm-5.3-flash" }, nativeVision: false };
    const context = createChatContext(VISION_CATALOG);

    await sendImage({ context, idempotencyKey: "native-vision-off" });

    expect(mockState.lastDispatchImages ?? []).toHaveLength(0);
    expect(mockState.lastDispatchBody).toContain("[image attached: /tmp/native-vision-1.png");
  });

  it("treats an explicit nativeVision: true as the default", async () => {
    createTranscriptFixture();
    mockState.agentsDefaults = { model: { primary: "zai/glm-5.3-flash" }, nativeVision: true };
    const context = createChatContext(VISION_CATALOG);

    await sendImage({ context, idempotencyKey: "native-vision-explicit" });

    expect(mockState.lastDispatchImages?.length).toBe(1);
    expect(mockState.lastDispatchBody).not.toContain("[image attached:");
  });
});
