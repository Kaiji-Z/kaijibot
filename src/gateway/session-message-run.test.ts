import { describe, expect, it } from "vitest";
import { resolveSessionMessageRunId } from "./session-message-run.js";

// The `session.message` mirror names the run that wrote the row (2026-12-27), in the id space of
// the run's `chat` frames, so the Control UI pairs a reply's final frame with its row by id
// instead of by words.

describe("resolveSessionMessageRunId", () => {
  const same = (runId: string) => runId;

  it("names the run registered on the session, in the id space of its chat frames", () => {
    // A run the `agent` method launched is registered under its engine id; its `chat` frames
    // carry the client's. A `chat.send` run is its own client run.
    const clientRunIdOf = (runId: string) => (runId === "engine-1" ? "client-1" : runId);
    expect(
      resolveSessionMessageRunId({
        message: { role: "assistant", content: [] },
        activeRunId: "engine-1",
        clientRunIdOf,
      }),
    ).toBe("client-1");
    expect(
      resolveSessionMessageRunId({
        message: { role: "user", content: [] },
        activeRunId: "chat-7",
        clientRunIdOf: same,
      }),
    ).toBe("chat-7");
  });

  it("a row written with no run on the session carries no id", () => {
    expect(
      resolveSessionMessageRunId({
        message: { role: "assistant", content: [] },
        activeRunId: undefined,
        clientRunIdOf: same,
      }),
    ).toBeUndefined();
  });

  it("an aborted run's partial keeps its own run — the abort clears the run before it is written", () => {
    const partial = {
      role: "assistant",
      content: [{ type: "text", text: "说了一半" }],
      kaijibotAbort: { aborted: true, origin: "rpc", runId: "run-aborted" },
    };
    expect(
      resolveSessionMessageRunId({ message: partial, activeRunId: undefined, clientRunIdOf: same }),
    ).toBe("run-aborted");
    // It is that run's even with the next one on the session by now.
    expect(
      resolveSessionMessageRunId({
        message: partial,
        activeRunId: "run-next",
        clientRunIdOf: same,
      }),
    ).toBe("run-aborted");
  });

  it("a row that is no object, or an abort note without a usable id, goes by the session's run", () => {
    expect(
      resolveSessionMessageRunId({ message: "text", activeRunId: "run-1", clientRunIdOf: same }),
    ).toBe("run-1");
    expect(
      resolveSessionMessageRunId({
        message: { kaijibotAbort: { aborted: true, runId: "" } },
        activeRunId: "run-1",
        clientRunIdOf: same,
      }),
    ).toBe("run-1");
    expect(
      resolveSessionMessageRunId({
        message: { kaijibotAbort: "rpc" },
        activeRunId: "run-1",
        clientRunIdOf: same,
      }),
    ).toBe("run-1");
    expect(
      resolveSessionMessageRunId({
        message: { kaijibotAbort: { aborted: true, runId: 7 } },
        activeRunId: "run-1",
        clientRunIdOf: same,
      }),
    ).toBe("run-1");
  });
});
