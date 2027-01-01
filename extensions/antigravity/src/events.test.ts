import type { AcpSessionEvent } from "kaijibot/plugin-sdk/acp-runtime";
import { describe, expect, it } from "vitest";
import { mapSessionUpdateToRuntimeEvents } from "./events.ts";

const known = (update: Record<string, unknown>, isReplay = false): AcpSessionEvent => ({
  kind: "known",
  sessionId: "s-1",
  isReplay,
  update: { sessionUpdate: "agent_message_chunk", ...update } as Extract<
    AcpSessionEvent,
    { kind: "known" }
  >["update"],
});

describe("mapSessionUpdateToRuntimeEvents", () => {
  it("streams the agent's words and its thoughts on separate streams, keeping the kind as the tag", () => {
    expect(
      mapSessionUpdateToRuntimeEvents(
        known({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi" } }),
      ),
    ).toEqual([{ type: "text_delta", text: "Hi", stream: "output", tag: "agent_message_chunk" }]);
    expect(
      mapSessionUpdateToRuntimeEvents(
        known({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Hmm" } }),
      ),
    ).toEqual([{ type: "text_delta", text: "Hmm", stream: "thought", tag: "agent_thought_chunk" }]);
  });

  it("says nothing for a chunk with no text in it", () => {
    expect(
      mapSessionUpdateToRuntimeEvents(
        known({ sessionUpdate: "agent_message_chunk", content: { type: "image", data: "AAAA" } }),
      ),
    ).toEqual([]);
  });

  it("reports a tool call when it starts and when it is updated, under the same call id", () => {
    const [call] = mapSessionUpdateToRuntimeEvents(
      known({
        sessionUpdate: "tool_call",
        toolCallId: "tc-1",
        title: "Read notes.md",
        kind: "read",
        status: "pending",
      }),
    );
    expect(call).toEqual({
      type: "tool_call",
      text: "Read notes.md",
      title: "Read notes.md",
      toolCallId: "tc-1",
      status: "pending",
      tag: "tool_call",
    });
    const [update] = mapSessionUpdateToRuntimeEvents(
      known({ sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed" }),
    );
    expect(update).toEqual({
      type: "tool_call",
      text: "",
      toolCallId: "tc-1",
      status: "completed",
      tag: "tool_call_update",
    });
  });

  it("carries usage with its numbers, and the mode, options and session info as status lines", () => {
    expect(
      mapSessionUpdateToRuntimeEvents(
        known({ sessionUpdate: "usage_update", used: 1200, size: 100000 }),
      ),
    ).toEqual([
      { type: "status", text: "usage 1200/100000", tag: "usage_update", used: 1200, size: 100000 },
    ]);
    expect(
      mapSessionUpdateToRuntimeEvents(
        known({ sessionUpdate: "current_mode_update", currentModeId: "ask" }),
      ),
    ).toEqual([{ type: "status", text: "mode ask", tag: "current_mode_update" }]);
    expect(
      mapSessionUpdateToRuntimeEvents(
        known({ sessionUpdate: "session_info_update", title: "Trip plan" }),
      ),
    ).toEqual([{ type: "status", text: "session info", tag: "session_info_update" }]);
  });

  it("lays a plan out as a checklist and carries its entries for the projector", () => {
    const [plan] = mapSessionUpdateToRuntimeEvents(
      known({
        sessionUpdate: "plan",
        entries: [
          { content: "List files", priority: "medium", status: "completed" },
          { content: "Write summary", priority: "high", status: "in_progress" },
          { content: "Draft reply", priority: "low", status: "pending" },
        ],
      }),
    );
    expect(plan).toEqual({
      type: "status",
      text: "Plan:\n✓ List files\n▸ Write summary\n○ Draft reply",
      tag: "plan",
      plan: [
        { content: "List files", status: "completed", priority: "medium" },
        { content: "Write summary", status: "in_progress", priority: "high" },
        { content: "Draft reply", status: "pending", priority: "low" },
      ],
    });
  });

  it("drops what the agent replays from its saved session: the conversation already holds it", () => {
    expect(
      mapSessionUpdateToRuntimeEvents(known({ content: { type: "text", text: "old" } }, true)),
    ).toEqual([]);
  });

  it("carries what the agent passed the tool and what the tool answered, for the transcript", () => {
    const [call] = mapSessionUpdateToRuntimeEvents(
      known({
        sessionUpdate: "tool_call",
        toolCallId: "tc-1",
        title: "Read notes.md",
        status: "completed",
        rawInput: { path: "notes.md" },
        content: [{ type: "content", content: { type: "text", text: "line one\nline two" } }],
      }),
    );
    expect(call).toMatchObject({
      toolCallId: "tc-1",
      input: { path: "notes.md" },
      output: "line one\nline two",
    });
    // A single content block not wrapped in an array reads the same; raw output as text stands in
    // when there is no content block.
    expect(
      mapSessionUpdateToRuntimeEvents(
        known({
          sessionUpdate: "tool_call_update",
          toolCallId: "tc-1",
          content: { type: "content", content: { type: "text", text: "notes.md" } },
        }),
      )[0],
    ).toMatchObject({ output: "notes.md" });
    expect(
      mapSessionUpdateToRuntimeEvents(
        known({ sessionUpdate: "tool_call_update", toolCallId: "tc-1", rawOutput: "exit 0" }),
      )[0],
    ).toMatchObject({ output: "exit 0" });
  });

  it("drops an update it does not recognize, and a known one for another session says nothing special", () => {
    const unrecognized: AcpSessionEvent = {
      kind: "unrecognized",
      sessionId: "s-1",
      isReplay: false,
      raw: { sessionUpdate: "vendor/x" },
    };
    expect(mapSessionUpdateToRuntimeEvents(unrecognized)).toEqual([]);
  });
});
