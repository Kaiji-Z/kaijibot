import { describe, expect, it } from "vitest";
import {
  createActiveRun,
  createChatAbortContext,
  invokeChatAbortHandler,
} from "./chat.abort.test-helpers.js";

// `chat.snapshot` (2026-12-27): the words a session's running reply has shown so far — what the
// `chat` delta stream of a client that declared `chat-deltas` adds to. A client asks for them
// when a delta's offset is ahead of what it shows: a frame was dropped (slow socket), or the
// connection came back mid-reply. It answers with no run when the session has none running, so
// a client that asked too late waits for the final as before.

const { chatHandlers } = await import("./chat.js");

type SnapshotResult = { ok: boolean; payload: unknown };

function contextWith(
  params: {
    running?: Array<[runId: string, sessionKey: string]>;
    shown?: Array<[runId: string, text: string]>;
  } = {},
) {
  return createChatAbortContext({
    chatAbortControllers: new Map(
      (params.running ?? []).map(([runId, sessionKey]) => [runId, createActiveRun(sessionKey)]),
    ),
    chatDeltaSentText: new Map(params.shown ?? []),
  });
}

async function snapshot(
  request: { sessionKey: string; runId?: string },
  context: ReturnType<typeof contextWith>,
): Promise<SnapshotResult> {
  const respond = await invokeChatAbortHandler({
    handler: chatHandlers["chat.snapshot"],
    context,
    request,
  });
  const [ok, payload] = respond.mock.calls.at(-1) ?? [];
  return { ok: Boolean(ok), payload };
}

describe("chat.snapshot", () => {
  it("answers with the words the session's running reply has shown so far", async () => {
    const result = await snapshot(
      { sessionKey: "main" },
      contextWith({ running: [["run-1", "main"]], shown: [["run-1", "今天天气"]] }),
    );
    expect(result).toEqual({ ok: true, payload: { runId: "run-1", text: "今天天气" } });
  });

  it("a run that has words in hand but has shown none yet is named, with none", async () => {
    // Inside the delta throttle: the buffer holds the reply's first words, no frame went out.
    const result = await snapshot(
      { sessionKey: "main" },
      createChatAbortContext({
        chatAbortControllers: new Map([["run-1", createActiveRun("main")]]),
        chatRunBuffers: new Map([["run-1", "还没发出去的话"]]),
        chatDeltaSentText: new Map(),
      }),
    );
    expect(result).toEqual({ ok: true, payload: { runId: "run-1", text: "" } });
  });

  it("a run that has nothing in hand — it ended, or has not written yet — answers with no run", async () => {
    // The seconds after a reply's final: its words are gone, its controller is still registered
    // until the run's cleanup. A client that asked too late waits for the final as before.
    const result = await snapshot(
      { sessionKey: "main" },
      contextWith({ running: [["run-1", "main"]] }),
    );
    expect(result).toEqual({ ok: true, payload: { runId: null, text: "" } });
  });

  it("names the run asked for when it belongs to the session", async () => {
    const result = await snapshot(
      { sessionKey: "main", runId: "run-2" },
      contextWith({
        running: [
          ["run-1", "main"],
          ["run-2", "main"],
        ],
        shown: [
          ["run-1", "旧的"],
          ["run-2", "新的"],
        ],
      }),
    );
    expect(result).toEqual({ ok: true, payload: { runId: "run-2", text: "新的" } });
  });

  it("with several runs on the session and none named, the one that started last answers", async () => {
    const context = contextWith({
      running: [
        ["run-1", "main"],
        ["run-2", "main"],
      ],
      shown: [
        ["run-1", "先说的"],
        ["run-2", "后说的"],
      ],
    });
    const first = (context.chatAbortControllers as Map<string, { startedAtMs: number }>).get(
      "run-1",
    );
    const second = (context.chatAbortControllers as Map<string, { startedAtMs: number }>).get(
      "run-2",
    );
    if (first && second) {
      second.startedAtMs = first.startedAtMs + 1_000;
    }
    const result = await snapshot({ sessionKey: "main" }, context);
    expect(result).toEqual({ ok: true, payload: { runId: "run-2", text: "后说的" } });
  });

  it("answers with no run when the session has none running", async () => {
    const result = await snapshot(
      { sessionKey: "main" },
      contextWith({ running: [["run-1", "other"]], shown: [["run-1", "别的会话"]] }),
    );
    expect(result).toEqual({ ok: true, payload: { runId: null, text: "" } });
  });

  it("answers with no run for a run of another session, whatever it asks", async () => {
    const result = await snapshot(
      { sessionKey: "main", runId: "run-1" },
      contextWith({ running: [["run-1", "other"]], shown: [["run-1", "别的会话"]] }),
    );
    expect(result).toEqual({ ok: true, payload: { runId: null, text: "" } });
  });

  it("rejects params that are not a session key", async () => {
    const respond = await invokeChatAbortHandler({
      handler: chatHandlers["chat.snapshot"],
      context: contextWith(),
      request: {} as never,
    });
    const [ok, , error] = respond.mock.calls.at(-1) ?? [];
    expect(ok).toBe(false);
    expect(error).toMatchObject({ code: "INVALID_REQUEST" });
  });
});
