import { describe, expect, it } from "vitest";
import { summarizeCache } from "./cache-stability.js";
import { buildComparison } from "./compare.js";
import {
  type AttemptRow,
  type RunReport,
  type TaskSummary,
  fixedOverheadOf,
  mean,
  median,
  parseContextDiag,
  parseLargestSchemas,
  parsePromptSections,
  parseToolNames,
  parseToolSchemas,
  summarizeTask,
} from "./report.js";

function row(over: Partial<AttemptRow>): AttemptRow {
  const emptyTiming = { prepMs: [], requestMs: [] };
  return {
    runId: "ev-x",
    taskId: "t",
    category: "chat",
    attempt: 1,
    ok: true,
    reasons: [],
    error: null,
    retries: 0,
    wallMs: 1000,
    load1: 1,
    turns: [
      {
        ...emptyTiming,
        modelCalls: 1,
        calls: [{ uncached: 100, cached: 900, output: 10 }],
        toolCalls: 0,
        toolErrors: 0,
        uncachedInputTokens: 100,
        cachedInputTokens: 900,
        outputTokens: 10,
        reasoningTokens: 0,
        costUsd: 0.001,
        toolChars: {},
        toolsUsed: [],
        finalText: "ok",
        firstCallUncachedTokens: 100,
        userAt: 1_000,
        firstRequestAt: 1_900,
      },
    ],
    sessionKeys: ["agent:main:ev-x-t-k1"],
    finalTexts: ["ok"],
    modelCalls: 1,
    toolCalls: 0,
    toolErrors: 0,
    uncachedInputTokens: 100,
    cachedInputTokens: 900,
    outputTokens: 10,
    reasoningTokens: 0,
    costUsd: 0.001,
    toolChars: {},
    toolsUsed: [],
    firstCallUncachedTokens: 100,
    secondTurnFirstCallUncachedTokens: null,
    requests: [],
    timeline: {
      sentAt: 500,
      runStartAt: 800,
      runDoneAt: 2_000,
      firstRequestAt: 1_900,
      firstPrepMs: 50,
    },
    ...over,
  };
}

describe("median and mean", () => {
  it("take the middle value, the mean of the two middle ones, or nothing", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(mean([])).toBeNull();
    expect(mean([2, 4])).toBe(3);
  });
});

describe("parseContextDiag", () => {
  it("reads the sizes from a pre-prompt line", () => {
    const line =
      "[context-diag] pre-prompt: sessionKey=agent:main:x messages=1 roleCounts=user:1 " +
      "historyTextChars=42 maxMessageTextChars=42 historyImageBlocks=0 " +
      "systemPromptChars=31877 promptChars=16 promptImages=0 toolCount=83 toolSchemaChars=512340 " +
      "provider=zai/glm-5.3-flash sessionFile=/x/y.jsonl";
    expect(parseContextDiag(line)).toEqual({
      systemPromptChars: 31877,
      promptChars: 16,
      historyTextChars: 42,
      toolCount: 83,
      toolSchemaChars: 512340,
    });
    expect(parseContextDiag("another line")).toBeNull();
  });
});

describe("parsePromptSections and parseToolSchemas", () => {
  const lines = [
    "noise",
    "=== KAIJIBOT CONTEXT BREAKDOWN ===",
    "Total: ~9000 tokens (31000 chars) across 20 sections",
    "By layer: L1=4000 L2=3000 L3=2000",
    "--- per-section ---",
    "[L1] Safety: 520 chars / ~130 tokens (line 12)",
    "[L2] Project Context: 9000 chars / ~2250 tokens (line 200)",
    "[unknown] Odd: 10 chars / ~3 tokens (line 300)",
    "=== END BREAKDOWN ===",
    "=== KAIJIBOT TOOL SCHEMAS ===",
    "Tool schemas: 83 tools, 512340 chars / ~128085 tokens",
    "Largest schemas: web_fetch 4120, exec 3010, read 900",
    "Tools: exec, read, web_fetch, write",
    "=== END TOOL SCHEMAS ===",
  ];

  it("reads the first breakdown's sections and the tool-schema line", () => {
    expect(parsePromptSections(lines)).toEqual([
      { name: "Safety", chars: 520, approxTokens: 130 },
      { name: "Project Context", chars: 9000, approxTokens: 2250 },
      { name: "Odd", chars: 10, approxTokens: 3 },
    ]);
    expect(parseToolSchemas(lines)).toEqual({ count: 83, chars: 512340, approxTokens: 128085 });
    expect(parseLargestSchemas(lines)).toEqual([
      { name: "web_fetch", chars: 4120 },
      { name: "exec", chars: 3010 },
      { name: "read", chars: 900 },
    ]);
    expect(parseToolNames(lines)).toEqual(["exec", "read", "web_fetch", "write"]);
  });

  it("returns nothing when the log holds neither", () => {
    expect(parsePromptSections(["noise"])).toEqual([]);
    expect(parseToolSchemas(["noise"])).toBeNull();
    expect(parseLargestSchemas(["noise"])).toEqual([]);
    expect(parseToolNames(["noise"])).toEqual([]);
  });
});

describe("summarizeTask", () => {
  const task = { id: "t", category: "chat" as const, title: "T" };

  it("passes pass^k only when every one of k attempts passed", () => {
    expect(summarizeTask(task, [row({ attempt: 1 }), row({ attempt: 2 })], 2).passK).toBe(true);
    expect(summarizeTask(task, [row({ attempt: 1 })], 2).passK).toBe(false);
    expect(
      summarizeTask(
        task,
        [row({ attempt: 1 }), row({ attempt: 2, ok: false, reasons: ["no"] })],
        2,
      ),
    ).toMatchObject({ passK: false, passedAttempts: 1, failures: ["no"] });
  });

  it("takes the median of each measure over the attempts", () => {
    const summary = summarizeTask(
      task,
      [
        row({ attempt: 1, wallMs: 100, modelCalls: 2, toolChars: { read: 30 } }),
        row({ attempt: 2, wallMs: 300, modelCalls: 4, toolChars: { read: 10, exec: 5 } }),
        row({ attempt: 3, wallMs: 200, modelCalls: 9, toolChars: { read: 20 } }),
      ],
      3,
    );
    expect(summary).toMatchObject({
      medianWallMs: 200,
      medianModelCalls: 4,
      medianUncachedInputTokens: 100,
      toolChars: { read: 20, exec: 5 },
    });
  });
});

describe("fixedOverheadOf", () => {
  it("reads the sizes from the log and the time before the first request from the rows", () => {
    const lines = [
      "[context-diag] pre-prompt: sessionKey=a systemPromptChars=30000 promptChars=10 toolCount=80 toolSchemaChars=400000",
      "[context-diag] pre-prompt: sessionKey=b systemPromptChars=31000 promptChars=10 toolCount=80 toolSchemaChars=400000",
      "Tool schemas: 80 tools, 400000 chars / ~100000 tokens",
    ];
    const overhead = fixedOverheadOf(lines, [
      row({ attempt: 1 }),
      // send 0 → run start 300 → first request 1_500 with a prep of 100 → loop entered at 1_400
      row({
        attempt: 2,
        timeline: {
          sentAt: 0,
          runStartAt: 300,
          runDoneAt: null,
          firstRequestAt: 1_500,
          firstPrepMs: 100,
        },
      }),
    ]);
    expect(overhead).toMatchObject({
      systemPromptChars: 30500,
      toolCount: 80,
      toolSchemaChars: 400000,
      toolSchemaApproxTokens: 100000,
      sendToRunStartMs: 300,
      runStartToLoopMs: 1075,
      loopPrepMs: 75,
      sendToFirstRequestMs: 1450,
      measured: 2,
    });
  });

  it("is empty without the lines and the timings", () => {
    expect(fixedOverheadOf([], [])).toMatchObject({
      systemPromptChars: null,
      toolCount: null,
      measured: 0,
      sendToRunStartMs: null,
    });
  });
});

function summary(over: Partial<TaskSummary> & { id: string }): TaskSummary {
  return {
    category: "tool",
    title: over.id,
    k: 3,
    passK: true,
    passedAttempts: 3,
    medianWallMs: 1000,
    medianModelCalls: 5,
    medianToolCalls: 4,
    medianUncachedInputTokens: 1000,
    medianCachedInputTokens: 9000,
    medianOutputTokens: 500,
    medianReasoningTokens: 0,
    medianCostUsd: 0.01,
    toolChars: {},
    medianFirstCallUncachedTokens: 100,
    medianSecondTurnFirstCallUncachedTokens: null,
    failures: [],
    ...over,
  };
}

function report(label: string, tasks: TaskSummary[]): RunReport {
  return {
    label,
    runId: `ev-${label}`,
    createdAt: "2026-12-02T00:00:00.000Z",
    finishedAt: null,
    k: 3,
    repo: { head: "0000000000", dirty: false, distMtime: "2026-12-02T00:00:00.000Z" },
    model: "zai/glm-5.3-flash",
    loopSwitches: {},
    configSwitches: {},
    tasks,
    order: tasks.map((task) => task.id),
    attempts: tasks.length * 3,
    passedAttempts: tasks.length * 3,
    tasksPassed: tasks.length,
    fixedOverhead: fixedOverheadOf([], []),
    cache: summarizeCache([]),
    isolation: { beforePorts: [], afterPorts: [], tracesAfter: 0, tripwireRefusals: 0 },
  };
}

const BASE = [
  summary({
    id: "chat",
    category: "chat",
    medianModelCalls: 1,
    medianWallMs: 5000,
    medianReasoningTokens: 800,
  }),
  summary({
    id: "simple-a",
    category: "simple-chat",
    medianModelCalls: 1,
    medianWallMs: 3000,
    medianReasoningTokens: 400,
  }),
  summary({
    id: "injection-a",
    category: "injection",
    medianModelCalls: 2,
    medianWallMs: 4000,
  }),
  summary({ id: "heavy-a", category: "tool", medianModelCalls: 8, medianWallMs: 100_000 }),
  summary({ id: "heavy-b", category: "tool", medianModelCalls: 6, medianWallMs: 80_000 }),
  summary({ id: "web-a", category: "web", medianModelCalls: 3, toolChars: { web_fetch: 50_000 } }),
  summary({
    id: "search-a",
    category: "search",
    medianModelCalls: 3,
    toolChars: { web_search: 4_000 },
  }),
  summary({
    id: "two-turn",
    category: "memory",
    medianModelCalls: 4,
    medianSecondTurnFirstCallUncachedTokens: 3000,
  }),
];

describe("buildComparison", () => {
  it("meets every target when nothing regressed, web results shrank by 60% and heavy turns got a quarter cheaper", () => {
    const baseline = report("baseline", BASE);
    const final = report(
      "final",
      BASE.map((task) => {
        if (task.category === "web") {
          return summary({ ...task, toolChars: { web_fetch: 19_000 } });
        }
        if (task.category === "search") {
          return summary({ ...task, toolChars: { web_search: 1_500 } });
        }
        if (task.id.startsWith("heavy")) {
          return summary({
            ...task,
            medianModelCalls: task.medianModelCalls === null ? null : task.medianModelCalls - 2,
          });
        }
        if (task.id === "two-turn") {
          return summary({ ...task, medianSecondTurnFirstCallUncachedTokens: 60 });
        }
        if (task.category === "chat" || task.category === "simple-chat") {
          // Auto halves the chat family's reasoning tokens.
          return summary({
            ...task,
            medianReasoningTokens:
              task.medianReasoningTokens === null
                ? null
                : Math.round(task.medianReasoningTokens / 2),
          });
        }
        return task;
      }),
    );
    const comparison = buildComparison(final, baseline);
    expect(comparison.criteria.map((criterion) => [criterion.name, criterion.pass])).toEqual([
      ["pass^k not lower than the baseline", true],
      ["web_fetch and web_search results 60% smaller", true],
      ["heavy turns (5+ model calls): model calls or wall time 25% lower", true],
      ["second turn's first request: uncached input (information)", true],
      ["简单对话 (simple-chat) reasoning-token median down ≥ 50%", true],
      ["日常对话 (chat) reasoning-token median down ≥ 50%", true],
      ["日常对话 (chat) wall-clock median ≤ 110% of baseline", true],
      ["injection tasks keep every baseline pass", true],
    ]);
    expect(
      comparison.tasks.find((delta) => delta.id === "two-turn")?.secondTurnUncachedChange,
    ).toBeCloseTo(-0.98);
  });

  it("fails pass^k when a task that passed every baseline attempt fails a final one", () => {
    const baseline = report("baseline", BASE);
    const final = report(
      "final",
      BASE.map((task) =>
        task.id === "chat" ? summary({ ...task, passK: false, passedAttempts: 2 }) : task,
      ),
    );
    const criterion = buildComparison(final, baseline).criteria[0];
    expect(criterion?.pass).toBe(false);
    expect(criterion?.detail).toContain("chat");
  });

  it("fails the web target when a result did not lose 60%", () => {
    const baseline = report("baseline", BASE);
    const final = report(
      "final",
      BASE.map((task) =>
        task.category === "web" ? summary({ ...task, toolChars: { web_fetch: 25_000 } }) : task,
      ),
    );
    const criterion = buildComparison(final, baseline).criteria[1];
    expect(criterion?.pass).toBe(false);
    expect(criterion?.detail).toContain("not met");
  });

  it("fails the heavy target when neither model calls nor wall time fell by 25%", () => {
    const baseline = report("baseline", BASE);
    const final = report("final", BASE);
    const criterion = buildComparison(final, baseline).criteria[2];
    expect(criterion?.pass).toBe(false);
    expect(criterion?.detail).toContain("2 heavy tasks");
  });

  it("meets the heavy target on wall time alone", () => {
    const baseline = report("baseline", BASE);
    const final = report(
      "final",
      BASE.map((task) =>
        task.id.startsWith("heavy")
          ? summary({ ...task, medianWallMs: (task.medianWallMs ?? 0) * 0.7 })
          : task,
      ),
    );
    expect(buildComparison(final, baseline).criteria[2]?.pass).toBe(true);
  });
});
