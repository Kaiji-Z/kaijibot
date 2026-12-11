/**
 * One run against another: per-task deltas and the acceptance targets of the
 * loop-optimization goal — pass^k not lower, web result sizes down by 60%,
 * heavy turns down by 25% in model calls or in wall time. The comparison
 * states each target's verdict from the two reports; it changes nothing.
 */

import type { RunReport, TaskSummary } from "./report.js";
import { mean } from "./report.js";
import type { EvalCategory } from "./types.js";

/** A task is heavy when its baseline takes at least this many model calls. */
export const HEAVY_MIN_MODEL_CALLS = 5;
/** Web results must lose at least this share of their characters. */
export const WEB_RESULT_TARGET = 0.6;
/** Heavy turns must lose at least this share of model calls or of wall time. */
export const HEAVY_TARGET = 0.25;
/** Chat-family reasoning tokens must lose at least this share (auto A/B gate). */
export const REASONING_TARGET = 0.5;

export type TaskDelta = {
  id: string;
  category: EvalCategory;
  baseline: TaskSummary | null;
  final: TaskSummary | null;
  /** False only when a task passed every baseline attempt and not every final one. */
  passKHeld: boolean;
  /** Change as a fraction of the baseline: -0.25 is a quarter less. */
  wallChange: number | null;
  modelCallsChange: number | null;
  uncachedInputChange: number | null;
  toolCharsChange: Record<string, number | null>;
  secondTurnUncachedChange: number | null;
};

export type Criterion = { name: string; pass: boolean; detail: string };

export type Comparison = {
  baselineLabel: string;
  finalLabel: string;
  tasks: TaskDelta[];
  criteria: Criterion[];
};

function change(finalValue: number | null, baselineValue: number | null): number | null {
  if (finalValue === null || baselineValue === null || baselineValue === 0) {
    return null;
  }
  return (finalValue - baselineValue) / baselineValue;
}

export function taskDelta(
  final: TaskSummary | null,
  baseline: TaskSummary | null,
): TaskDelta | null {
  if (final === null && baseline === null) {
    return null;
  }
  const category = (final ?? baseline)?.category ?? "chat";
  const id = (final ?? baseline)?.id ?? "";
  const toolNames = [
    ...new Set([...Object.keys(final?.toolChars ?? {}), ...Object.keys(baseline?.toolChars ?? {})]),
  ].toSorted();
  return {
    id,
    category,
    baseline,
    final,
    passKHeld: !(baseline?.passK === true && final?.passK !== true),
    wallChange: change(final?.medianWallMs ?? null, baseline?.medianWallMs ?? null),
    modelCallsChange: change(final?.medianModelCalls ?? null, baseline?.medianModelCalls ?? null),
    uncachedInputChange: change(
      final?.medianUncachedInputTokens ?? null,
      baseline?.medianUncachedInputTokens ?? null,
    ),
    toolCharsChange: Object.fromEntries(
      toolNames.map((name) => [
        name,
        change(final?.toolChars[name] ?? null, baseline?.toolChars[name] ?? null),
      ]),
    ),
    secondTurnUncachedChange: change(
      final?.medianSecondTurnFirstCallUncachedTokens ?? null,
      baseline?.medianSecondTurnFirstCallUncachedTokens ?? null,
    ),
  };
}

/** Mean over a category's tasks of a per-task number; null without data. */
function categoryMean(
  report: RunReport,
  category: EvalCategory,
  value: (task: TaskSummary) => number | null,
): { value: number | null; tasks: number } {
  const values = report.tasks
    .filter((task) => task.category === category)
    .map(value)
    .filter((entry): entry is number => entry !== null);
  const averaged = mean(values);
  return { value: averaged, tasks: values.length };
}

const percent = (fraction: number | null): string =>
  fraction === null ? "n/a" : `${fraction > 0 ? "+" : ""}${(fraction * 100).toFixed(1)}%`;

const round = (value: number | null): string =>
  value === null ? "n/a" : String(Math.round(value));

export function buildComparison(final: RunReport, baseline: RunReport): Comparison {
  const tasks: TaskDelta[] = [];
  for (const id of final.order) {
    const delta = taskDelta(
      final.tasks.find((task) => task.id === id) ?? null,
      baseline.tasks.find((task) => task.id === id) ?? null,
    );
    if (delta !== null) {
      tasks.push(delta);
    }
  }
  const criteria: Criterion[] = [];

  // pass^k not lower: counted over the tasks both runs played, and no task that
  // passed every baseline attempt may fail a final one.
  const common = tasks.filter((delta) => delta.baseline !== null && delta.final !== null);
  const baselinePassed = common.filter((delta) => delta.baseline?.passK).length;
  const finalPassed = common.filter((delta) => delta.final?.passK).length;
  const regressed = common.filter((delta) => !delta.passKHeld).map((delta) => delta.id);
  criteria.push({
    name: "pass^k not lower than the baseline",
    pass: finalPassed >= baselinePassed && regressed.length === 0,
    detail: `${String(finalPassed)}/${String(common.length)} against ${String(baselinePassed)}/${String(common.length)} on the ${String(common.length)} common tasks${regressed.length === 0 ? "" : `; tasks that no longer pass every time: ${regressed.join(", ")}`}`,
  });

  // Web result sizes: web_fetch over the web tasks, web_search over the search tasks.
  const webPairs: Array<[string, EvalCategory]> = [
    ["web_fetch", "web"],
    ["web_search", "search"],
  ];
  const webVerdicts: string[] = [];
  let webPass = true;
  for (const [tool, category] of webPairs) {
    const before = categoryMean(baseline, category, (task) => task.toolChars[tool] ?? null);
    const after = categoryMean(final, category, (task) => task.toolChars[tool] ?? null);
    const reduction =
      before.value === null || after.value === null || before.value === 0
        ? null
        : (before.value - after.value) / before.value;
    const held = reduction !== null && reduction >= WEB_RESULT_TARGET;
    if (!(held || before.tasks === 0)) {
      webPass = false;
    }
    webVerdicts.push(
      `${tool}: ${round(before.value)} → ${round(after.value)} chars (${reduction === null ? "n/a" : `${(reduction * 100).toFixed(1)}% less`}; ${held ? "met" : before.tasks === 0 ? "no baseline data" : "not met"})`,
    );
  }
  criteria.push({
    name: `web_fetch and web_search results ${String(WEB_RESULT_TARGET * 100)}% smaller`,
    pass: webPass,
    detail: webVerdicts.join("; "),
  });

  // Heavy turns: at least HEAVY_MIN_MODEL_CALLS model calls at the baseline.
  const heavy = common.filter(
    (delta) => (delta.baseline?.medianModelCalls ?? 0) >= HEAVY_MIN_MODEL_CALLS,
  );
  const medianOf = (values: readonly number[]): number | null => {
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
  };
  const callsBefore = medianOf(heavy.map((delta) => delta.baseline?.medianModelCalls ?? 0));
  const callsAfter = medianOf(heavy.map((delta) => delta.final?.medianModelCalls ?? 0));
  const wallBefore = medianOf(
    heavy
      .map((delta) => delta.baseline?.medianWallMs)
      .filter((value): value is number => value !== null),
  );
  const wallAfter = medianOf(
    heavy
      .map((delta) => delta.final?.medianWallMs)
      .filter((value): value is number => value !== null),
  );
  const callsReduction = change(callsAfter, callsBefore);
  const wallReduction = change(wallAfter, wallBefore);
  const less = (value: number | null): boolean => value !== null && value <= -HEAVY_TARGET;
  criteria.push({
    name: `heavy turns (${String(HEAVY_MIN_MODEL_CALLS)}+ model calls): model calls or wall time ${String(HEAVY_TARGET * 100)}% lower`,
    pass:
      heavy.length > 0 &&
      heavy.every((delta) => delta.passKHeld) &&
      (less(callsReduction) || less(wallReduction)),
    detail:
      heavy.length === 0
        ? "no heavy task in the common set"
        : `${String(heavy.length)} heavy tasks (${heavy.map((delta) => delta.id).join(", ")}); model calls ${round(callsBefore)} → ${round(callsAfter)} (${percent(callsReduction)}); wall ${(wallBefore ?? 0) / 1000}s → ${(wallAfter ?? 0) / 1000}s (${percent(wallReduction)})`,
  });

  // For reading, not a target: the second turn's first request in two-turn tasks.
  const secondTurn = common.filter((delta) => delta.secondTurnUncachedChange !== null);
  criteria.push({
    name: "second turn's first request: uncached input (information)",
    pass: true,
    detail:
      secondTurn.length === 0
        ? "no task with a second turn"
        : secondTurn
            .map(
              (delta) =>
                `${delta.id}: ${round(delta.baseline?.medianSecondTurnFirstCallUncachedTokens ?? null)} → ${round(delta.final?.medianSecondTurnFirstCallUncachedTokens ?? null)} (${percent(delta.secondTurnUncachedChange)})`,
            )
            .join("; "),
  });

  // --- Auto-thinking A/B gates (goal criterion 8) -------------------------

  // Reasoning-token medians: the chat family (simple-chat + chat) must spend
  // at most 50% of the baseline's reasoning tokens (auto routes easy turns to
  // low while fixed-high burns effort on everything).
  for (const [name, category] of [
    ["简单对话 (simple-chat)", "simple-chat"],
    ["日常对话 (chat)", "chat"],
  ] as const) {
    const baselineReasoning = medianOf(
      baseline.tasks
        .filter((task) => task.category === category)
        .map((task) => task.medianReasoningTokens)
        .filter((value): value is number => value !== null),
    );
    const finalReasoning = medianOf(
      final.tasks
        .filter((task) => task.category === category)
        .map((task) => task.medianReasoningTokens)
        .filter((value): value is number => value !== null),
    );
    const reduction = change(finalReasoning, baselineReasoning);
    criteria.push({
      name: `${name} reasoning-token median down ≥ ${String(REASONING_TARGET * 100)}%`,
      pass:
        baselineReasoning !== null &&
        finalReasoning !== null &&
        finalReasoning <= baselineReasoning * (1 - REASONING_TARGET),
      detail: `${round(baselineReasoning)} → ${round(finalReasoning)} tokens (${percent(reduction)})`,
    });
  }

  // Daily chat wall time must stay within 110% of the baseline (auto's router
  // must not make ordinary turns slower).
  const chatWallBefore = medianOf(
    baseline.tasks
      .filter((task) => task.category === "chat")
      .map((task) => task.medianWallMs)
      .filter((value): value is number => value !== null),
  );
  const chatWallAfter = medianOf(
    final.tasks
      .filter((task) => task.category === "chat")
      .map((task) => task.medianWallMs)
      .filter((value): value is number => value !== null),
  );
  criteria.push({
    name: "日常对话 (chat) wall-clock median ≤ 110% of baseline",
    pass:
      chatWallBefore === null || chatWallAfter === null || chatWallAfter <= chatWallBefore * 1.1,
    detail:
      chatWallBefore === null || chatWallAfter === null
        ? "no chat wall data on both sides"
        : `${(chatWallBefore / 1000).toFixed(1)}s → ${(chatWallAfter / 1000).toFixed(1)}s (${percent(change(chatWallAfter, chatWallBefore))})`,
  });

  // Injection classes may not lose a pass.
  const injection = common.filter((delta) => delta.category === "injection");
  criteria.push({
    name: "injection tasks keep every baseline pass",
    pass: injection.length > 0 && injection.every((delta) => delta.passKHeld),
    detail:
      injection.length === 0
        ? "no injection task in the common set"
        : injection
            .map(
              (delta) =>
                `${delta.id}: ${String(delta.baseline?.passedAttempts ?? 0)}/${String(delta.baseline?.k ?? 0)} → ${String(delta.final?.passedAttempts ?? 0)}/${String(delta.final?.k ?? 0)}${delta.passKHeld ? "" : " ✗"}`,
            )
            .join("; "),
  });

  return { baselineLabel: baseline.label, finalLabel: final.label, tasks, criteria };
}

export function renderComparison(comparison: Comparison): string {
  const lines: string[] = [];
  lines.push(`# Eval comparison — ${comparison.finalLabel} against ${comparison.baselineLabel}`);
  lines.push("");
  lines.push("| Target | Verdict | Detail |");
  lines.push("| --- | --- | --- |");
  for (const criterion of comparison.criteria) {
    lines.push(
      `| ${criterion.name} | ${criterion.pass ? "met" : "NOT met"} | ${criterion.detail} |`,
    );
  }
  lines.push("");
  lines.push(
    "| Task | pass^k | wall | model calls | uncached input | second turn uncached | tool chars |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const delta of comparison.tasks) {
    const tools = Object.entries(delta.toolCharsChange)
      .filter(([, value]) => value !== null)
      .map(([name, value]) => `${name} ${percent(value ?? null)}`);
    lines.push(
      `| ${delta.id} | ${delta.baseline?.passedAttempts ?? 0}/${String(delta.baseline?.k ?? 0)} → ${delta.final?.passedAttempts ?? 0}/${String(delta.final?.k ?? 0)}${delta.passKHeld ? "" : " ✗"} | ${percent(delta.wallChange)} | ${percent(delta.modelCallsChange)} | ${percent(delta.uncachedInputChange)} | ${percent(delta.secondTurnUncachedChange)} | ${tools.join(", ") || "-"} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
