import { describe, expect, it } from "vitest";
import { comparableArtifacts, groupParallelCompletions } from "./cross-engine.js";
import type { RecordedAgentEvent, ScenarioArtifacts } from "./run-scenario.js";

type EventData = {
  itemId?: string;
  kind?: string;
  phase?: string;
  toolCallId?: string;
  name?: string;
};

function item(id: string, phase: "start" | "end"): RecordedAgentEvent {
  return {
    stream: "item",
    data: { itemId: `tool:${id}`, kind: "tool", phase, toolCallId: id, name: "read" },
  };
}

function tool(id: string, phase: "start" | "result"): RecordedAgentEvent {
  return { stream: "tool", data: { name: "read", phase, toolCallId: id } };
}

function dataOf(event: RecordedAgentEvent): EventData {
  return event.data as EventData;
}

const assistant: RecordedAgentEvent = { stream: "assistant", data: { text: "done" } };

/** Tool events that start in `startOrder` and finish in `finishOrder`, then a reply. */
function eventsWith(
  startOrder: readonly string[],
  finishOrder: readonly string[],
): RecordedAgentEvent[] {
  const starts = startOrder.flatMap((id) => [item(id, "start"), tool(id, "start")]);
  const completions = finishOrder.flatMap((id) => [item(id, "end"), tool(id, "result")]);
  return [...starts, ...completions, assistant];
}

function toolCallIds(events: readonly RecordedAgentEvent[]): string[] {
  return groupParallelCompletions([...events])
    .map((event) => dataOf(event).toolCallId)
    .filter((id): id is string => id !== undefined);
}

function withoutEvent(
  events: readonly RecordedAgentEvent[],
  stream: string,
  phase: string,
  id: string,
): RecordedAgentEvent[] {
  return events.filter(
    (event) =>
      !(
        event.stream === stream &&
        dataOf(event).phase === phase &&
        dataOf(event).toolCallId === id
      ),
  );
}

function artifactsOf(events: readonly RecordedAgentEvent[]): ScenarioArtifacts {
  return {
    engine: "pi",
    paths: {
      home: "/tmp/parity-home",
      agentDir: "/tmp/parity-home/agent",
      workspaceDir: "/tmp/parity-home/workspace",
      sessionsDir: "/tmp/parity-home/sessions",
      sessionFile: "/tmp/parity-home/sessions/session.jsonl",
    },
    config: {},
    requests: [],
    sessionFileExists: true,
    sessionJsonl: "",
    sessionEntries: [],
    turns: [
      {
        requests: [],
        events: [...events],
        blockReplies: [],
        partialReplyTexts: [],
        toolResults: [],
        result: undefined,
        error: null,
        durationMs: 1,
        timeToFirstRequestMs: 1,
        skippedActions: [],
        logs: [],
      },
    ],
    logs: [],
  };
}

describe("groupParallelCompletions", () => {
  it("puts the completion events of parallel tool calls in start order", () => {
    const alphaFirst = eventsWith(["alpha", "beta"], ["alpha", "beta"]);
    const betaFirst = eventsWith(["alpha", "beta"], ["beta", "alpha"]);

    expect(toolCallIds(betaFirst)).toEqual(toolCallIds(alphaFirst));
    expect(toolCallIds(betaFirst)).toEqual([
      "alpha",
      "alpha",
      "beta",
      "beta",
      "alpha",
      "alpha",
      "beta",
      "beta",
    ]);
  });

  it("keeps a single tool call's events and unrelated events where they are", () => {
    const events = [
      item("alpha", "start"),
      tool("alpha", "start"),
      item("alpha", "end"),
      assistant,
      tool("alpha", "result"),
    ];

    expect(groupParallelCompletions(events)).toEqual(events);
    expect(groupParallelCompletions([])).toEqual([]);
  });

  it("does not group completions that another event separates", () => {
    const events = [
      item("alpha", "start"),
      item("beta", "start"),
      item("beta", "end"),
      assistant,
      item("alpha", "end"),
    ];

    expect(groupParallelCompletions(events)).toEqual(events);
  });
});

describe("comparableArtifacts", () => {
  const options = { allowedToolNames: ["read"] };

  it("compares parallel tool calls per call, whatever order they finish in", () => {
    const alphaFirst = comparableArtifacts(
      artifactsOf(eventsWith(["alpha", "beta"], ["alpha", "beta"])),
      options,
    );
    const betaFirst = comparableArtifacts(
      artifactsOf(eventsWith(["alpha", "beta"], ["beta", "alpha"])),
      options,
    );

    expect(betaFirst.turns).toEqual(alphaFirst.turns);
  });

  it("still tells a different start order and a missing completion apart", () => {
    const alphaFirst = comparableArtifacts(
      artifactsOf(eventsWith(["alpha", "beta"], ["alpha", "beta"])),
      options,
    );
    const betaStartedFirst = comparableArtifacts(
      artifactsOf(eventsWith(["beta", "alpha"], ["alpha", "beta"])),
      options,
    );
    const betaNeverFinished = comparableArtifacts(
      artifactsOf(
        withoutEvent(eventsWith(["alpha", "beta"], ["alpha", "beta"]), "tool", "result", "beta"),
      ),
      options,
    );

    expect(betaStartedFirst.turns).not.toEqual(alphaFirst.turns);
    expect(betaNeverFinished.turns).not.toEqual(alphaFirst.turns);
  });

  it("compares the entry a compaction keeps by its position, not by its generated id", () => {
    // A session header, two entries and a compaction that keeps `keptId`.
    const withCompaction = (keptId: string, ids: readonly string[]): ScenarioArtifacts => {
      const artifacts = artifactsOf([]);
      artifacts.sessionEntries = [
        { type: "session", id: "session-1" },
        { type: "model_change", id: ids[0], parentId: null },
        { type: "message", id: ids[1], parentId: ids[0] },
        { type: "compaction", id: "compaction-1", parentId: ids[1], firstKeptEntryId: keptId },
      ];
      return artifacts;
    };
    const first = comparableArtifacts(withCompaction("aaa1", ["aaa1", "aaa2"]), options);
    const samePosition = comparableArtifacts(withCompaction("bbb1", ["bbb1", "bbb2"]), options);
    const otherEntry = comparableArtifacts(withCompaction("bbb2", ["bbb1", "bbb2"]), options);
    const unresolved = comparableArtifacts(withCompaction("zzz9", ["ccc1", "ccc2"]), options);

    expect(first.session.entries.at(-1)).toMatchObject({ kind: "compaction", firstKeptEntry: 1 });
    expect(samePosition.session).toEqual(first.session);
    expect(otherEntry.session).not.toEqual(first.session);
    expect(unresolved.session).not.toEqual(first.session);
  });
});
