/**
 * The eval report: what each task achieved over its attempts, the fixed part
 * of every request (system prompt, tool schemas, the time before the first
 * request), and a comparison between two labels.
 *
 * All numbers come from `AttemptRow`s and from the gateway log; nothing here
 * talks to a model or a gateway.
 */

import type { CacheClass, CacheSummary, RequestStability } from "./cache-stability.js";
import type { TurnMetrics } from "./metrics.js";
import type { EvalCategory } from "./types.js";

export type AttemptRow = {
  runId: string;
  taskId: string;
  category: EvalCategory;
  attempt: number;
  ok: boolean;
  reasons: string[];
  error: string | null;
  /** Turn retries after a model-API rate limit. */
  retries: number;
  /** Sum of the turn walls; null when a turn timed out. */
  wallMs: number | null;
  load1: number;
  turns: TurnMetrics[];
  /** The session each turn was played in, one per turn. */
  sessionKeys: string[];
  finalTexts: string[];
  modelCalls: number;
  toolCalls: number;
  toolErrors: number;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** Reasoning tokens summed over the attempt's turns (0 when absent). */
  reasoningTokens: number;
  costUsd: number;
  toolChars: Record<string, number>;
  toolsUsed: string[];
  /** `usage.input` of the first turn's first model request. */
  firstCallUncachedTokens: number | null;
  /** `usage.input` of the second turn's first model request; null for a one-turn attempt. */
  secondTurnFirstCallUncachedTokens: number | null;
  /**
   * What changed from each model request to the next, from the gateway's cache
   * trace; filled in after the run, empty for a single request or when the
   * trace did not match the transcript.
   */
  requests: RequestStability[];
  timeline: AttemptTimeline;
};

export type AttemptTimeline = {
  /** Driver clock: when the first turn was sent and when the run-boundary lines arrived. */
  sentAt: number | null;
  runStartAt: number | null;
  runDoneAt: number | null;
  /** Gateway clock: the first model request of the first turn. */
  firstRequestAt: number | null;
  /** Stage timing of that request: from the loop's step start to the request leaving. */
  firstPrepMs: number | null;
};

/** One line of the gateway's `[context-diag] pre-prompt` debug log. */
export type ContextDiag = {
  systemPromptChars: number;
  promptChars: number;
  historyTextChars: number;
  toolCount: number;
  toolSchemaChars: number;
};

export type PromptSection = { name: string; chars: number; approxTokens: number };

export type FixedOverhead = {
  /** Medians over the turns that logged one. */
  systemPromptChars: number | null;
  toolCount: number | null;
  toolSchemaChars: number | null;
  toolSchemaApproxTokens: number | null;
  /** The largest system-prompt sections of the first breakdown in the log. */
  sections: PromptSection[];
  /** The largest tool definitions of the first tool-schema block in the log, and every tool's name. */
  largestTools: Array<{ name: string; chars: number }>;
  toolNames: string[];
  /** Medians over attempts with the measurements: before the run started, before the loop's first request, in the loop before it. */
  sendToRunStartMs: number | null;
  runStartToLoopMs: number | null;
  loopPrepMs: number | null;
  sendToFirstRequestMs: number | null;
  measured: number;
};

export type TaskSummary = {
  id: string;
  category: EvalCategory;
  title: string;
  k: number;
  /** Every attempt passed. */
  passK: boolean;
  passedAttempts: number;
  medianWallMs: number | null;
  medianModelCalls: number | null;
  medianToolCalls: number | null;
  medianUncachedInputTokens: number | null;
  medianCachedInputTokens: number | null;
  medianOutputTokens: number | null;
  medianReasoningTokens: number | null;
  medianCostUsd: number | null;
  /** Median result characters per tool name. */
  toolChars: Record<string, number | null>;
  medianFirstCallUncachedTokens: number | null;
  medianSecondTurnFirstCallUncachedTokens: number | null;
  /** First reason of each failed attempt. */
  failures: string[];
};

export type RunReport = {
  label: string;
  runId: string;
  createdAt: string;
  finishedAt: string | null;
  k: number;
  repo: { head: string; dirty: boolean; distMtime: string };
  model: string;
  loopSwitches: Readonly<Record<string, unknown>>;
  /** Auto-thinking knobs set for this run (A/B arm selection); empty otherwise. */
  configSwitches: Readonly<Record<string, unknown>>;
  tasks: TaskSummary[];
  /** Task ids in play order. */
  order: string[];
  attempts: number;
  passedAttempts: number;
  tasksPassed: number;
  fixedOverhead: FixedOverhead;
  /** From the gateway's cache trace: what changed between consecutive requests. */
  cache: CacheSummary;
  isolation: {
    beforePorts: number[];
    afterPorts: number[];
    tracesAfter: number;
    tripwireRefusals: number;
  };
};

export function median(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  const lower = sorted[middle - 1];
  if (sorted.length % 2 === 1 || lower === undefined || upper === undefined) {
    return upper ?? null;
  }
  return (lower + upper) / 2;
}

export function mean(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

const defined = <T>(values: readonly (T | null | undefined)[]): T[] =>
  values.filter((value): value is T => value !== null && value !== undefined);

export function summarizeTask(
  task: { id: string; category: EvalCategory; title: string },
  rows: readonly AttemptRow[],
  k: number,
): TaskSummary {
  const own = rows.filter((row) => row.taskId === task.id);
  const toolNames = [...new Set(own.flatMap((row) => Object.keys(row.toolChars)))].toSorted();
  return {
    id: task.id,
    category: task.category,
    title: task.title,
    k,
    passK: own.length === k && own.every((row) => row.ok),
    passedAttempts: own.filter((row) => row.ok).length,
    medianWallMs: median(defined(own.map((row) => row.wallMs))),
    medianModelCalls: median(own.map((row) => row.modelCalls)),
    medianToolCalls: median(own.map((row) => row.toolCalls)),
    medianUncachedInputTokens: median(own.map((row) => row.uncachedInputTokens)),
    medianCachedInputTokens: median(own.map((row) => row.cachedInputTokens)),
    medianOutputTokens: median(own.map((row) => row.outputTokens)),
    medianReasoningTokens: median(own.map((row) => row.reasoningTokens)),
    medianCostUsd: median(own.map((row) => row.costUsd)),
    toolChars: Object.fromEntries(
      toolNames.map((name) => [name, median(defined(own.map((row) => row.toolChars[name])))]),
    ),
    medianFirstCallUncachedTokens: median(defined(own.map((row) => row.firstCallUncachedTokens))),
    medianSecondTurnFirstCallUncachedTokens: median(
      defined(own.map((row) => row.secondTurnFirstCallUncachedTokens)),
    ),
    failures: own.filter((row) => !row.ok).map((row) => row.error ?? row.reasons[0] ?? "failed"),
  };
}

/** `name=value` pairs of a `[context-diag] pre-prompt` line. */
export function parseContextDiag(line: string): ContextDiag | null {
  if (!line.includes("[context-diag] pre-prompt:")) {
    return null;
  }
  const read = (key: string): number => {
    const match = new RegExp(`(?:^|\\s)${key}=(-?\\d+)`).exec(line);
    return match?.[1] === undefined ? Number.NaN : Number(match[1]);
  };
  return {
    systemPromptChars: read("systemPromptChars"),
    promptChars: read("promptChars"),
    historyTextChars: read("historyTextChars"),
    toolCount: read("toolCount"),
    toolSchemaChars: read("toolSchemaChars"),
  };
}

/** The per-section lines of the first context breakdown in the log. */
export function parsePromptSections(lines: readonly string[]): PromptSection[] {
  const start = lines.findIndex((line) => line.includes("KAIJIBOT CONTEXT BREAKDOWN"));
  if (start < 0) {
    return [];
  }
  const sections: PromptSection[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.includes("END BREAKDOWN")) {
      break;
    }
    const match = /^\[[A-Za-z0-9]+\] (.+): (\d+) chars \/ ~(\d+) tokens/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined && match[3] !== undefined) {
      sections.push({ name: match[1], chars: Number(match[2]), approxTokens: Number(match[3]) });
    }
  }
  return sections;
}

/** The tool-schema line of the log: `[count, chars, approxTokens]`. */
export function parseToolSchemas(lines: readonly string[]): {
  count: number;
  chars: number;
  approxTokens: number;
} | null {
  const line = lines.find((entry) => entry.startsWith("Tool schemas: "));
  const match =
    line === undefined
      ? null
      : /^Tool schemas: (\d+) tools, (\d+) chars \/ ~(\d+) tokens/.exec(line);
  if (match?.[1] === undefined || match?.[2] === undefined || match?.[3] === undefined) {
    return null;
  }
  return { count: Number(match[1]), chars: Number(match[2]), approxTokens: Number(match[3]) };
}

/** The `Largest schemas: name chars, …` line of the log. */
export function parseLargestSchemas(lines: readonly string[]): Array<{
  name: string;
  chars: number;
}> {
  const line = lines.find((entry) => entry.startsWith("Largest schemas: "));
  if (line === undefined) {
    return [];
  }
  const tools: Array<{ name: string; chars: number }> = [];
  for (const item of line.slice("Largest schemas: ".length).split(", ")) {
    const match = /^([A-Za-z0-9_]+) (\d+)$/.exec(item.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) {
      tools.push({ name: match[1], chars: Number(match[2]) });
    }
  }
  return tools;
}

/** The `Tools: a, b, c` line of the log. */
export function parseToolNames(lines: readonly string[]): string[] {
  const line = lines.find((entry) => entry.startsWith("Tools: "));
  return line === undefined
    ? []
    : line
        .slice("Tools: ".length)
        .split(", ")
        .map((name) => name.trim())
        .filter((name) => /^[A-Za-z0-9_]+$/.test(name));
}

/**
 * The fixed part of every request: sizes from the gateway's log lines and the
 * time before the first request from the attempts' stage timings. The
 * `[context-diag]` lines are written under the debug log level, the tool-schema
 * line under `KAIJIBOT_DEBUG_CONTEXT`; whichever is there is read.
 */
export function fixedOverheadOf(
  lines: readonly string[],
  rows: readonly AttemptRow[],
): FixedOverhead {
  const diag: ContextDiag[] = lines
    .map(parseContextDiag)
    .filter(
      (entry): entry is ContextDiag => entry !== null && !Number.isNaN(entry.systemPromptChars),
    );
  const toolSchemas = parseToolSchemas(lines);
  const firstTurns = rows.filter((row) => row.turns.length > 0);
  const differences = (read: (row: AttemptRow) => number): number[] =>
    firstTurns.map(read).filter((value) => value >= 0);
  // From the run's start to the loop's first step: the first request minus the loop's own prep.
  const runStartToLoop = differences(
    (row) =>
      (row.timeline.firstRequestAt ?? 0) -
      (row.timeline.firstPrepMs ?? 0) -
      (row.timeline.runStartAt ?? 0),
  );
  const loopPrep = firstTurns
    .map((row) => row.timeline.firstPrepMs)
    .filter((value): value is number => value !== null);
  return {
    systemPromptChars: median(diag.map((entry) => entry.systemPromptChars)),
    toolCount: toolSchemas?.count ?? median(diag.map((entry) => entry.toolCount)),
    toolSchemaChars: toolSchemas?.chars ?? median(diag.map((entry) => entry.toolSchemaChars)),
    toolSchemaApproxTokens: toolSchemas?.approxTokens ?? null,
    sections: parsePromptSections(lines),
    largestTools: parseLargestSchemas(lines),
    toolNames: parseToolNames(lines),
    sendToRunStartMs: median(
      differences((row) => (row.timeline.runStartAt ?? 0) - (row.timeline.sentAt ?? 0)),
    ),
    runStartToLoopMs: median(runStartToLoop),
    loopPrepMs: median(loopPrep),
    sendToFirstRequestMs: median(
      differences((row) => (row.timeline.firstRequestAt ?? 0) - (row.timeline.sentAt ?? 0)),
    ),
    measured: diag.length,
  };
}

const seconds = (ms: number | null): string => (ms === null ? "-" : `${(ms / 1000).toFixed(1)} s`);
const count = (value: number | null): string => (value === null ? "-" : String(Math.round(value)));

/** One line per class of turn boundary: how many, and what the later turn's first request was billed. */
const classLine = (name: string, cls: CacheClass): string =>
  `- ${name}: ${String(cls.count)} — uncached ${count(cls.medianUncached)}, cached ${count(cls.medianCached)} (median tokens of the later turn's first request)`;

const firstDiffLine = (request: RequestStability): string => {
  const diff = request.systemDiff;
  if (diff === null) {
    return "";
  }
  const line = diff.headings[0] ?? diff.added[0] ?? diff.removed[0] ?? "";
  return line.slice(0, 80);
};

/** The cache section: what changed between consecutive requests, and what the later one was billed. */
export function renderCache(cache: CacheSummary): string[] {
  const lines: string[] = [];
  lines.push("## Cache from one turn to the next");
  lines.push("");
  lines.push(
    `- From the gateway's cache trace: ${String(cache.measuredAttempts)} attempt(s) with at least two requests read, ${String(cache.unalignedAttempts)} not matched to their transcript.`,
  );
  lines.push("- First request of a later turn, by what changed since the request before it:");
  lines.push(classLine("system prompt changed", cache.turnBoundaries.systemChanged));
  lines.push(
    classLine("earlier messages rewritten or dropped", cache.turnBoundaries.historyChanged),
  );
  lines.push(classLine("nothing changed", cache.turnBoundaries.unchanged));
  lines.push(
    `- Inside a turn: ${String(cache.withinTurn.unchanged)} request(s) followed an unchanged prompt and history, ${String(cache.withinTurn.changed)} a change.`,
  );
  if (cache.boundaries.length > 0) {
    lines.push("");
    lines.push(
      "| Task | k | turn | session | system prompt | earlier messages | uncached | cached | differing lines |",
    );
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const { taskId, attempt, request } of cache.boundaries) {
      lines.push(
        `| ${taskId} | ${String(attempt)} | ${String(request.fromTurn + 1)} → ${String(request.toTurn + 1)} | ${request.sameSession ? "same" : "new"} | ${request.systemChanged ? "changed" : "same"} | ${request.historyChanged ? `${String(request.sharedMessages)}/${String(request.previousMessages)} kept` : "intact"} | ${count(request.uncached)} | ${count(request.cached)} | ${firstDiffLine(request)} |`,
      );
    }
  }
  if (cache.withinTurnChanges.length > 0) {
    lines.push("");
    lines.push("Requests inside a turn that followed a change:");
    for (const { taskId, attempt, request } of cache.withinTurnChanges) {
      const kind = [
        request.systemChanged ? "system prompt" : null,
        request.historyChanged
          ? `history (${String(request.sharedMessages)}/${String(request.previousMessages)} kept)`
          : null,
      ]
        .filter((part): part is string => part !== null)
        .join(", ");
      lines.push(
        `- ${taskId} k${String(attempt)} turn ${String(request.toTurn + 1)}, request ${String(request.toCall + 1)}: ${kind}`,
      );
    }
  }
  if (cache.systemDiffs.length > 0) {
    lines.push("");
    lines.push("- Differing system-prompt lines from one turn to the next:");
    for (const diff of cache.systemDiffs) {
      lines.push(
        `  - ${String(diff.count)}× ${JSON.stringify(diff.key)} — ${JSON.stringify(diff.sample)}`,
      );
    }
  }
  return lines;
}

export function renderReport(report: RunReport): string {
  const lines: string[] = [];
  lines.push(`# Agent-loop eval — ${report.label}`);
  lines.push("");
  lines.push(
    `- Run \`${report.runId}\`, ${report.createdAt}${report.finishedAt === null ? "" : ` → ${report.finishedAt}`}`,
  );
  lines.push(
    `- Code: ${report.repo.head}${report.repo.dirty ? " (with uncommitted changes)" : ""}, dist built ${report.repo.distMtime}`,
  );
  lines.push(
    `- Model: ${report.model}; loop switches: ${Object.keys(report.loopSwitches).join(", ") || "none"}; config switches: ${
      Object.entries(report.configSwitches ?? {})
        .map(([key, value]) => `${key}=${String(value)}`)
        .join(", ") || "none"
    }`,
  );
  lines.push(
    `- Tasks: ${String(report.tasks.length)}, each ${String(report.k)} time(s); pass^k ${String(report.tasksPassed)}/${String(report.tasks.length)}; attempts passed ${String(report.passedAttempts)}/${String(report.attempts)}`,
  );
  lines.push(
    `- Isolation: ports ${report.isolation.afterPorts.join(", ") || "-"}; run-id traces under the real state directory after the run: ${String(report.isolation.tracesAfter)}; tripwire refusals: ${String(report.isolation.tripwireRefusals)}`,
  );
  lines.push("");
  const fixed = report.fixedOverhead;
  lines.push("## Fixed part of every request");
  lines.push("");
  lines.push(
    `- System prompt ${count(fixed.systemPromptChars)} chars; tool schemas ${count(fixed.toolCount)} tools, ${count(fixed.toolSchemaChars)} chars (~${count(fixed.toolSchemaApproxTokens)} tokens); from ${String(fixed.measured)} turn(s) that logged them.`,
  );
  lines.push(
    `- First request of a turn: send → run start ${seconds(fixed.sendToRunStartMs)}, run start → loop ${seconds(fixed.runStartToLoopMs)}, loop prep ${seconds(fixed.loopPrepMs)}; send → first request ${seconds(fixed.sendToFirstRequestMs)}.`,
  );
  if (fixed.largestTools.length > 0) {
    lines.push(
      `- Largest tool definitions (chars): ${fixed.largestTools.map((tool) => `${tool.name} ${String(tool.chars)}`).join(", ")}.`,
    );
  }
  if (fixed.toolNames.length > 0) {
    lines.push(`- Tools: ${fixed.toolNames.join(", ")}.`);
  }
  if (fixed.sections.length > 0) {
    lines.push("");
    lines.push("| Section | chars | ~tokens |");
    lines.push("| --- | --- | --- |");
    for (const section of fixed.sections.slice(0, 12)) {
      lines.push(
        `| ${section.name} | ${String(section.chars)} | ${String(section.approxTokens)} |`,
      );
    }
  }
  lines.push(...renderCache(report.cache));
  lines.push("");
  lines.push("## Tasks");
  lines.push("");
  lines.push(
    "| Task | pass^k | wall | model calls | tool calls | uncached in | cached in | out | cost $ |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const task of report.tasks) {
    lines.push(
      `| ${task.id} | ${task.passedAttempts}/${String(task.k)}${task.passK ? "" : " ✗"} | ${seconds(task.medianWallMs)} | ${count(task.medianModelCalls)} | ${count(task.medianToolCalls)} | ${count(task.medianUncachedInputTokens)} | ${count(task.medianCachedInputTokens)} | ${count(task.medianOutputTokens)} | ${task.medianCostUsd === null ? "-" : task.medianCostUsd.toFixed(4)} |`,
    );
  }
  lines.push("");
  const tools = [
    ...new Set(report.tasks.flatMap((task) => Object.keys(task.toolChars))),
  ].toSorted();
  if (tools.length > 0) {
    lines.push("## Result characters per tool (median over attempts)");
    lines.push("");
    lines.push(`| Task | ${tools.join(" | ")} |`);
    lines.push(`| --- | ${tools.map(() => "---").join(" | ")} |`);
    for (const task of report.tasks) {
      lines.push(
        `| ${task.id} | ${tools.map((name) => count(task.toolChars[name] ?? null)).join(" | ")} |`,
      );
    }
    lines.push("");
  }
  const failed = report.tasks.filter((task) => task.failures.length > 0);
  if (failed.length > 0) {
    lines.push("## Failures");
    lines.push("");
    for (const task of failed) {
      lines.push(
        `- ${task.id}: ${task.failures.map((reason) => JSON.stringify(reason.slice(0, 200))).join("; ")}`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}
