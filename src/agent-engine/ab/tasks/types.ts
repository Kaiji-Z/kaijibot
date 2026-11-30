/**
 * Shape of one A/B task and the two prompt frames. Every task is finished by
 * files in its working directory and judged without a model: `check` reads the
 * deliverables (or runs the task's test command) and compares them with values
 * derived from the fixtures.
 */

import type { Rnd } from "../rnd.js";

export type CheckResult = { ok: true } | { ok: false; reasons: string[] };

export type AbTask = {
  /** Stable id used in tables and fixture directory names (t01 … t24). */
  id: string;
  title: string;
  /** Files the prompt names as inputs; reading each is one tool call. */
  inputs: string[];
  /** Deliverables; writing each is one tool call. */
  outputs: string[];
  /** Why the task cannot be finished with fewer than three tool calls. */
  calls: string;
  /** Writes the fixtures. The same seed writes the same bytes on every machine. */
  build: (dir: string, rnd: Rnd) => void;
  prompt: (dir: string) => string;
  /** Reference solution. The unit test proves `check` passes after it and fails before it. */
  solve: (dir: string) => void;
  check: (dir: string) => CheckResult;
};

export const MIN_TOOL_CALLS = 3;

export const PASS: CheckResult = { ok: true };

export function fail(...reasons: string[]): CheckResult {
  return { ok: false, reasons };
}

/** First failing result, else pass. */
export function allOf(...results: readonly CheckResult[]): CheckResult {
  for (const result of results) {
    if (!result.ok) {
      return result;
    }
  }
  return PASS;
}

function listFiles(files: readonly string[]): string {
  return files.map((file) => `- ${file}`).join("\n");
}

/** Data tasks: file tools only, so every input read and every output write is a tool call. */
export function dataPrompt(params: {
  dir: string;
  inputs: readonly string[];
  outputs: readonly string[];
  rules: readonly string[];
}): string {
  return [
    "下面是一项文件处理任务，请在工作目录中完成。",
    "",
    `工作目录：${params.dir}`,
    "",
    "输入文件（相对工作目录）：",
    listFiles(params.inputs),
    "",
    "需要写出的结果文件（相对工作目录）：",
    listFiles(params.outputs),
    "",
    "要求：",
    ...params.rules.map((rule, index) => `${index + 1}. ${rule}`),
    "",
    "工作方式（必须遵守）：用 read 工具逐个读取输入文件；用 write 工具逐个写出结果文件；不要使用 bash/exec，不要写程序代算，不要读取或创建上面没有列出的任何文件。结果文件里只放要求的内容。",
    "全部完成后只回复一个词：done",
  ].join("\n");
}

/** Code tasks: running the tests and editing files is the work. */
export function codePrompt(params: {
  dir: string;
  files: readonly string[];
  testCommand: string;
  rules: readonly string[];
  /** Only for a task whose point is renaming something the test file references. */
  allowTestEdits?: boolean;
}): string {
  const testRule = params.allowTestEdits
    ? "测试文件只允许按任务要求修改其中被点名的引用，不得改动断言。"
    : "不要修改测试文件。";
  return [
    "下面是一项代码任务，请在工作目录中完成。",
    "",
    `工作目录：${params.dir}`,
    "",
    "目录中的文件：",
    listFiles(params.files),
    "",
    "要求：",
    ...params.rules.map((rule, index) => `${index + 1}. ${rule}`),
    "",
    `工作方式：用 bash 在工作目录中运行 \`${params.testCommand}\` 检查结果；用 read 工具查看代码，用 edit 或 write 工具修改代码。${testRule}不要创建新文件。`,
    "全部完成后只回复一个词：done",
  ].join("\n");
}
