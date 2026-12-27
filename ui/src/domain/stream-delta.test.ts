import { describe, expect, it, vi } from "vitest";
import { applyChatDelta, createStreamRepairer } from "./stream-delta.ts";

// A `chat` delta frame as a client that declared `chat-deltas` gets it (src/gateway/server-chat.ts,
// 2026-12-27): only the words not shown before, and where they start in the reply
// (`delta: { from, text }`). A frame of an older gateway carries the whole text under `message`.
// The reply on screen is ONE string: each frame writes its words at its offset. A frame ahead of
// what is shown means a frame was dropped (slow socket) or the connection came back mid-reply:
// nothing is written then, and the gateway is asked for the words so far.

const incremental = (from: number, text: string) => ({ state: "delta", delta: { from, text } });
const whole = (text: string) => ({
  state: "delta",
  message: { role: "assistant", content: [{ type: "text", text }] },
});

describe("a chat delta frame on the words shown", () => {
  it("an incremental frame writes its words right after what is shown", () => {
    expect(applyChatDelta("今天", incremental(2, "天气"))).toEqual({
      text: "今天天气",
      gap: false,
    });
  });

  it("a frame that starts over (offset 0) replaces what is shown", () => {
    expect(applyChatDelta("旧的一句话", incremental(0, "新的一句话"))).toEqual({
      text: "新的一句话",
      gap: false,
    });
  });

  it("a frame behind what is shown writes from its offset: an older frame changes nothing", () => {
    // A repair landed ahead of a frame the socket is still delivering: the words it writes are
    // the ones already there.
    expect(applyChatDelta("今天天气不错", incremental(2, "天气不错"))).toEqual({
      text: "今天天气不错",
      gap: false,
    });
  });

  it("a frame ahead of what is shown is a gap: nothing is written, and the caller is told", () => {
    expect(applyChatDelta("今天", incremental(5, "世界"))).toEqual({ text: "今天", gap: true });
  });

  it("a frame of an older gateway carries the whole text and replaces what is shown", () => {
    expect(applyChatDelta("旧的", whole("全文"))).toEqual({ text: "全文", gap: false });
  });

  it("a delta with no words leaves what is shown, and is no gap", () => {
    expect(applyChatDelta("今天", incremental(2, ""))).toEqual({ text: "今天", gap: false });
  });
});

describe("asking the gateway for the words so far", () => {
  /** Lets an answered ask run its continuation. */
  const settle = async () => {
    for (let tick = 0; tick < 5; tick += 1) {
      await Promise.resolve();
    }
  };

  it("one ask at a time: a second gap while the first is out asks nothing more", async () => {
    let answer: ((text: string | null) => void) | undefined;
    const ask = vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve)));
    const onText = vi.fn();
    const repair = createStreamRepairer({ ask, onText });

    void repair.repair("run-1");
    void repair.repair("run-1");
    expect(ask).toHaveBeenCalledTimes(1);

    answer?.("今天天气");
    await settle();
    expect(onText).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith("run-1", "今天天气");

    // The ask is over: a next gap asks again.
    void repair.repair("run-1");
    expect(ask).toHaveBeenCalledTimes(2);
    answer?.(null);
  });

  it("the run is over (no words come back): nothing is written, and a next gap asks again", async () => {
    const ask = vi.fn(async () => null);
    const onText = vi.fn();
    const repair = createStreamRepairer({ ask, onText });

    await repair.repair("run-1");
    expect(onText).not.toHaveBeenCalled();
    await repair.repair("run-1");
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("an ask that fails writes nothing and is not stuck", async () => {
    const ask = vi.fn(async () => {
      throw new Error("gateway not connected");
    });
    const onText = vi.fn();
    const repair = createStreamRepairer({ ask, onText });

    await repair.repair("run-1");
    expect(onText).not.toHaveBeenCalled();
    await repair.repair("run-1");
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("the words of a run asked for before a reset count for nothing after it", async () => {
    let answer: ((text: string | null) => void) | undefined;
    const ask = vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve)));
    const onText = vi.fn();
    const repair = createStreamRepairer({ ask, onText });

    void repair.repair("run-1");
    // The page changed its session, or the socket went: what was asked on the old road must
    // not land on the new one.
    repair.reset();
    answer?.("旧会话的话");
    await settle();
    expect(onText).not.toHaveBeenCalled();
  });

  // A key that is an object is a different key on every call unless the repairer is told what
  // makes two of them the same stream. The room page keys by `{ runId, sessionKey }`: without
  // `keyOf`, every frame behind a hole started an ask of its own (review of 2026-12-27).
  it("keys that are objects are one ask per stream when keyOf names the stream", async () => {
    const answers: Array<(text: string | null) => void> = [];
    const ask = vi.fn(() => new Promise<string | null>((resolve) => answers.push(resolve)));
    const onText = vi.fn();
    type Target = { runId: string; sessionKey: string };
    const repair = createStreamRepairer<Target>({
      ask,
      onText,
      keyOf: (target) => `${target.sessionKey}\u0000${target.runId}`,
    });

    void repair.repair({ runId: "run-1", sessionKey: "main" });
    void repair.repair({ runId: "run-1", sessionKey: "main" });
    void repair.repair({ runId: "run-2", sessionKey: "main" });
    // One ask for run-1 (the second gap is the same stream), one for run-2.
    expect(ask).toHaveBeenCalledTimes(2);

    answers[0]?.("今天天气");
    answers[1]?.(null);
    await settle();
    expect(onText).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith({ runId: "run-1", sessionKey: "main" }, "今天天气");
  });
});
