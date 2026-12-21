import { readFile, writeFile } from "node:fs/promises";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { WebSocket } from "ws";
import { startGatewayServerHarness, type GatewayServerHarness } from "./server.e2e-ws-harness.js";
import { installGatewayTestHooks, rpcReq } from "./test-helpers.js";

// Spec §8.7, the ws rows for T4.1: coordination.get starts empty, rooms.create announces
// coordination.changed and creates one labeled session per member, rooms.send reaches both
// sessions, rooms.delete leaves the sessions in place.

installGatewayTestHooks({ scope: "suite" });

const TEST_TIMEOUT_MS = 30_000;
const EVENT_WAIT_MS = 10_000;

let harness: GatewayServerHarness;

type GatewayFrame = {
  type?: string;
  id?: string;
  ok?: boolean;
  event?: string;
  payload?: Record<string, unknown> | null;
  error?: { message?: string } | null;
};

type CoordinationChanged = {
  kind: string;
  coordination: { rooms: Array<{ id: string; name: string; sessionKeys: Record<string, string> }> };
};

beforeAll(async () => {
  harness = await startGatewayServerHarness();
});

afterAll(async () => {
  await harness.close();
});

/** The suite hooks reset the config root per test; loadConfig reads the file live, so the
 * rooms test seeds two agents into the current test config right before it needs them. */
async function seedTwoAgents(extraAgentIds: string[] = []): Promise<void> {
  const configPath = process.env.KAIJIBOT_CONFIG_PATH;
  if (!configPath) {
    throw new Error("expected KAIJIBOT_CONFIG_PATH from the gateway test hooks");
  }
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(await readFile(configPath, "utf-8")) as Record<string, unknown>;
  } catch {
    raw = {};
  }
  const agents = (raw.agents ?? {}) as Record<string, unknown>;
  raw.agents = {
    ...agents,
    defaults: agents.defaults ?? { model: { primary: "anthropic/claude-opus-4-6" } },
    list: [{ id: "main" }, { id: "writer" }, ...extraAgentIds.map((id) => ({ id }))],
  };
  await writeFile(configPath, JSON.stringify(raw, null, 2), "utf-8");
}

function collectFrames(ws: WebSocket): GatewayFrame[] {
  const frames: GatewayFrame[] = [];
  const onMessage = (raw: unknown) => {
    try {
      frames.push(JSON.parse(String(raw)) as GatewayFrame);
    } catch {
      /* non-JSON frames are not ours */
    }
  };
  ws.on("message", onMessage);
  return frames;
}

async function waitForEvent<T>(
  frames: GatewayFrame[],
  event: string,
  predicate: (payload: T) => boolean,
  timeoutMs = EVENT_WAIT_MS,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const frame of frames) {
      if (frame.type === "event" && frame.event === event) {
        const payload = frame.payload as T;
        if (predicate(payload)) {
          return payload;
        }
      }
    }
    if (Date.now() > deadline) {
      throw new Error(`timeout waiting for event ${event}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("gateway coordination over ws", () => {
  let openClients: Array<{ ws: WebSocket }> = [];

  afterEach(async () => {
    for (const client of openClients.splice(0)) {
      try {
        client.ws.close();
      } catch {
        /* already closed */
      }
    }
  });

  const openTrackedClient = async (opts?: Parameters<typeof harness.openClient>[0]) => {
    const client = await harness.openClient(opts);
    openClients.push(client);
    return client;
  };

  test(
    "coordination.get returns an empty snapshot and hello lists the methods",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const { hello } = await openTrackedClient({ scopes: ["operator.read"] });
      const features = (hello as { features?: { methods?: string[]; events?: string[] } }).features;
      expect(features?.methods).toContain("coordination.get");
      expect(features?.methods).toContain("coordination.setOrchestrator");
      expect(features?.methods).toContain("rooms.create");
      expect(features?.methods).toContain("rooms.patch");
      expect(features?.methods).toContain("rooms.delete");
      expect(features?.methods).toContain("rooms.send");
      expect(features?.events).toContain("coordination.changed");

      const reader = await openTrackedClient({
        scopes: ["operator.read", "operator.write", "operator.admin"],
      });
      const snapshot = await rpcReq<{ coordination?: { rooms?: unknown[] } }>(
        reader.ws,
        "coordination.get",
        {},
      );
      expect(snapshot.ok, JSON.stringify(snapshot.error ?? snapshot)).toBe(true);
      expect(snapshot.payload?.coordination?.rooms).toEqual([]);
    },
  );

  test(
    "rooms.create → coordination.changed → labeled sessions exist; rooms.send reaches them; delete keeps them",
    { timeout: 60_000 },
    async () => {
      const observer = await openTrackedClient({
        scopes: ["operator.read", "operator.write", "operator.admin"],
      });
      const frames = collectFrames(observer.ws);
      await seedTwoAgents();

      const create = await rpcReq<{
        room?: { id: string; name: string; sessionKeys: Record<string, string> };
      }>(observer.ws, "rooms.create", {
        name: "试用",
        memberAgentIds: ["main", "writer"],
      });
      expect(create.ok, JSON.stringify(create.error ?? create)).toBe(true);
      const room = create.payload?.room;
      expect(room?.name).toBe("试用");
      expect(Object.keys(room?.sessionKeys ?? {})).toEqual(["main", "writer"]);

      await waitForEvent<CoordinationChanged>(
        frames,
        "coordination.changed",
        (payload) => payload.kind === "rooms",
      );

      // The member sessions exist with the room label.
      const listed = await rpcReq<{
        sessions?: Array<{ key?: string; label?: string }>;
      }>(observer.ws, "sessions.list", { agentId: "writer", limit: 50 });
      expect(listed.ok, JSON.stringify(listed.error ?? listed)).toBe(true);
      const roomSession = (listed.payload?.sessions ?? []).find(
        (entry) => entry.key === room?.sessionKeys.writer,
      );
      expect(roomSession).toBeDefined();
      // A fresh run gets the plain label; a retried run (leftover session from the first
      // attempt) gets the uniqueness suffix. Both carry the room name.
      expect(roomSession?.label?.startsWith("房间：试用")).toBe(true);

      // rooms.send reaches the requested members through their room sessions.
      const send = await rpcReq<{
        results?: Array<{ agentId: string; sessionKey: string; status: string }>;
      }>(observer.ws, "rooms.send", {
        roomId: room?.id ?? "",
        message: "都在吗",
        toAgentIds: ["main", "writer"],
      });
      expect(send.ok, JSON.stringify(send.error ?? send)).toBe(true);
      expect((send.payload?.results ?? []).map((entry) => entry.agentId)).toEqual([
        "main",
        "writer",
      ]);
      for (const entry of send.payload?.results ?? []) {
        expect(entry.sessionKey).toBe(room?.sessionKeys[entry.agentId]);
        expect(entry.status).toBe("started");
      }

      // Invalid input refuses without writing: one member is a schema-level parameter error.
      const solo = await rpcReq(observer.ws, "rooms.create", {
        name: "solo",
        memberAgentIds: ["main"],
      });
      expect(solo.ok).toBe(false);
      expect(JSON.stringify(solo.error)).toContain("invalid rooms.create params");

      // 解散 without deleteSessions leaves the sessions in place.
      const removed = await rpcReq(observer.ws, "rooms.delete", { roomId: room?.id ?? "" });
      expect(removed.ok, JSON.stringify(removed.error ?? removed)).toBe(true);
      const afterDelete = await rpcReq<{ coordination?: { rooms?: unknown[] } }>(
        observer.ws,
        "coordination.get",
        {},
      );
      expect(afterDelete.payload?.coordination?.rooms).toEqual([]);
      const stillThere = await rpcReq<{ sessions?: Array<{ key?: string }> }>(
        observer.ws,
        "sessions.list",
        { agentId: "writer", limit: 50 },
      );
      expect(
        (stillThere.payload?.sessions ?? []).some(
          (entry) => entry.key === room?.sessionKeys.writer,
        ),
      ).toBe(true);
    },
  );

  test(
    "bots.handoff → running record → origin note in A's history → handoff.done after the run",
    { timeout: 60_000 },
    async () => {
      const observer = await openTrackedClient({
        scopes: ["operator.read", "operator.write", "operator.admin"],
      });
      const frames = collectFrames(observer.ws);

      // A handing to itself is refused.
      const self = await rpcReq(observer.ws, "bots.handoff", {
        fromAgentId: "main",
        toAgentId: "main",
        message: "x",
      });
      expect(self.ok).toBe(false);

      // The bots' main sessions must exist: sessions.send refuses unknown sessions and the
      // origin note appends to A's transcript (both are real sessions in production).
      for (const agentId of ["main", "writer"]) {
        const ensured = await rpcReq(observer.ws, "sessions.create", {
          agentId,
          key: "main",
        });
        expect(ensured.ok, JSON.stringify(ensured.error ?? ensured)).toBe(true);
      }

      const handoff = await rpcReq<{ handoff?: { id: string; status: string; runId?: string } }>(
        observer.ws,
        "bots.handoff",
        {
          fromAgentId: "main",
          toAgentId: "writer",
          message: "只回复：收到",
        },
      );
      expect(handoff.ok, JSON.stringify(handoff.error ?? handoff)).toBe(true);
      const record = handoff.payload?.handoff;
      // The harness chat.send acks with a runId even without a model key → running.
      expect(record?.status).toBe("running");
      expect(record?.runId).toBeTypeOf("string");

      // coordination.changed (kind handoff) reaches subscribers.
      await waitForEvent<CoordinationChanged>(
        frames,
        "coordination.changed",
        (payload) => payload.kind === "handoff",
      );

      // A (idle in the harness) gets the origin note in its own transcript. The label is
      // rendered into the stored text ("[handoff]\n\n已转交给「writer」：…") rather than
      // exposed as a row field.
      const history = await rpcReq<{
        messages?: Array<{ role?: string; content?: Array<{ text?: string }>; label?: string }>;
      }>(observer.ws, "chat.history", { sessionKey: "agent:main:main", limit: 30 });
      expect(history.ok, JSON.stringify(history.error ?? history)).toBe(true);
      const rows = history.payload?.messages ?? [];
      const note = rows.find((entry) =>
        (entry.content ?? []).some((block) =>
          String(block.text ?? "").includes("已转交给「writer」"),
        ),
      );
      expect(note, JSON.stringify(rows.slice(0, 3)).slice(0, 200)).toBeDefined();

      // The run settles quickly in the no-key harness (injected failure → failed run) and
      // the registry surfaces handoff.done with the matching outcome.
      await waitForEvent<{
        item: { kind: string; detail: { outcome?: string; handoffId?: string } };
      }>(frames, "attention.changed", (payload) => payload.item.kind === "handoff.done");
    },
  );

  test(
    "a handoff the sessions path refused is recorded failed and leaves no origin note",
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      // A third configured bot whose main session was never created: sessions.send refuses it.
      await seedTwoAgents(["third"]);
      const observer = await openTrackedClient({
        scopes: ["operator.read", "operator.write", "operator.admin"],
      });
      // The source bot's session exists (a note would land there); the target's does not.
      const ensured = await rpcReq(observer.ws, "sessions.create", {
        agentId: "main",
        key: "main",
      });
      expect(ensured.ok, JSON.stringify(ensured.error ?? ensured)).toBe(true);

      const handoff = await rpcReq<{ handoff?: { id: string; status: string; runId?: string } }>(
        observer.ws,
        "bots.handoff",
        { fromAgentId: "main", toAgentId: "third", message: "到不了" },
      );
      expect(handoff.ok, JSON.stringify(handoff.error ?? handoff)).toBe(true);
      // Not "queued": nothing was delivered, so no later run may settle this record.
      expect(handoff.payload?.handoff?.status).toBe("failed");
      expect(handoff.payload?.handoff?.runId).toBeUndefined();

      // A's transcript carries no "[handoff] 已转交给「third」" line for a transfer that never
      // happened (earlier tests' notes for other targets stay in this history).
      const history = await rpcReq<{
        messages?: Array<{ role?: string; content?: Array<{ text?: string }> }>;
      }>(observer.ws, "chat.history", { sessionKey: "agent:main:main", limit: 30 });
      expect(history.ok, JSON.stringify(history.error ?? history)).toBe(true);
      const rows = history.payload?.messages ?? [];
      const noted = rows.some((entry) =>
        (entry.content ?? []).some((block) =>
          String(block.text ?? "").includes("已转交给「third」"),
        ),
      );
      expect(noted, JSON.stringify(rows.slice(0, 3)).slice(0, 300)).toBe(false);
    },
  );
});
