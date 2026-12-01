/**
 * Cache probe against the real model API. Live and local only: it calls the
 * provider with the operator's key and is excluded from every normal run
 * (`*.live.test.ts`), like the other live suites.
 *
 *   KAIJIBOT_LIVE_TEST=1 pnpm test src/agent-engine/cache-probe.live.test.ts
 *
 * It measures how the provider's prompt cache treats the requests KaijiBot's
 * loop sends, on a synthetic request shaped like a real turn (a system prompt
 * of about 9k tokens in two blocks, six tool schemas, two short turns):
 *
 * - curve: the same request re-sent after each gap (10 s, 60 s and 5 min by
 *   default) — how long a prefix stays cached.
 * - layout: the first request of a second turn under three arrangements, each
 *   first primed by a first turn:
 *     identical — nothing changed between the turns (the floor);
 *     old — a line that changes every turn sits inside the system prompt,
 *       before a stable tail block, as the runtime line does today;
 *     new — the system prompt is byte-identical between the turns and the
 *       same line is carried in the second turn's user message.
 *   The number that matters is the second turn's uncached prompt tokens. The
 *   first run (2026-12-02) settled what `new` has to be: one changed line
 *   anywhere in the system prompt cost the whole prompt (0% cached, whether
 *   the line sat before or after the tail block), where an unchanged system
 *   prompt kept 99.7%.
 *
 * Environment:
 *   ZAI_API_KEY (or Z_AI_API_KEY)   required; never printed
 *   KAIJIBOT_CACHE_PROBE_BASE_URL   default: the Coding Plan endpoint
 *   KAIJIBOT_CACHE_PROBE_MODEL      default: glm-5.3-flash
 *   KAIJIBOT_CACHE_PROBE_GAPS_MS    default: 10000,60000,300000
 *   KAIJIBOT_CACHE_PROBE_OUT_DIR    default: test/eval/results (not committed)
 *
 * Results go to `<out dir>/cache-probe-<timestamp>.json` and `.md`. The test
 * fails, with a message for the operator, in two cases:
 *
 * - a re-send within 60 seconds shows no cache at all: a stop condition of the
 *   loop-optimization goal, because the gain expected from a stable system
 *   prompt rests on it;
 * - at a gap of 60 seconds or less, the new arrangement's second turn does not
 *   get its uncached prompt tokens below 30% of the old arrangement's: the
 *   acceptance target of that work.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const CODING_PLAN_BASE_URL = "https://api.z.ai/api/coding/paas/v4";
const DEFAULT_MODEL = "glm-5.3-flash";
const DEFAULT_GAPS_MS = [10_000, 60_000, 300_000];
/** The re-sends that must show a cache for the probe to pass. */
const MUST_CACHE_WITHIN_MS = 60_000;
/** Gaps at which the layout comparison runs: the range the target is stated for. */
const LAYOUT_WITHIN_MS = 60_000;
/** Uncached prompt tokens of the new arrangement, as a share of the old one's. */
const LAYOUT_TARGET_RATIO = 0.3;
/** Enough output to answer "OK" on a model that thinks before it answers. */
const MAX_TOKENS = 256;
/** The stable part of the system prompt, in characters. */
const CORE_TARGET_CHARS = 28_000;
/** The stable block that follows the per-turn line today: the cognitive section. */
const TAIL_TARGET_CHARS = 8_000;
const TEST_TIMEOUT_MS = 20 * 60_000;

type Layout = "identical" | "old" | "new";
const LAYOUTS: readonly Layout[] = ["identical", "old", "new"];

type ChatMessage = { role: "user" | "assistant"; content: string };

type ProbeCall = {
  status: number;
  promptTokens: number;
  cachedTokens: number;
  /** Prompt tokens the provider billed at full price. */
  uncachedTokens: number;
  hitRatio: number;
  durationMs: number;
};

type AskInput = { system: string; messages: ChatMessage[] };

type CurvePoint = { gapMs: number; first: ProbeCall; resent: ProbeCall | null };

/** First and second turn of one arrangement at one gap. */
type LayoutArm = { turn1: ProbeCall; turn2: ProbeCall | null };

type LayoutPoint = { gapMs: number; arms: Record<Layout, LayoutArm> };

type Report = {
  createdAt: string;
  endpointHost: string;
  endpointPath: string;
  model: string;
  coreChars: number;
  tailChars: number;
  toolsCount: number;
  curve: Array<{ gapMs: number; first: ProbeCall; resent: ProbeCall }>;
  layout: Array<{ gapMs: number; arms: Record<Layout, ProbeCall> }>;
};

function readGapsMs(raw: string | undefined): number[] {
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_GAPS_MS;
  }
  const values = raw.split(",").map((part) => Number(part.trim()));
  const invalid = values.find((value) => !Number.isInteger(value) || value < 0);
  if (invalid !== undefined) {
    throw new Error(`KAIJIBOT_CACHE_PROBE_GAPS_MS takes non-negative integers; got "${raw}"`);
  }
  return values.toSorted((a, b) => a - b);
}

function resolveApiKey(): string {
  const key = process.env.ZAI_API_KEY ?? process.env.Z_AI_API_KEY;
  if (key === undefined || key.trim() === "") {
    throw new Error("ZAI_API_KEY (or Z_AI_API_KEY) is required for the cache probe");
  }
  return key.trim();
}

/**
 * Deterministic filler with a nonce on top: unique per block, shared by the
 * requests of one case.
 */
function syntheticBlock(seed: number, targetChars: number): string {
  const nonce = randomUUID();
  const vocabulary = (
    "session context window tool result summary memory persona insight scheduler heartbeat " +
    "会话 上下文 窗口 工具 结果 摘要 记忆 人设 洞察 调度 心跳 纠错 技能 进化 飞书 文档 搜索 "
  ).split(" ");
  let state = seed >>> 0 || 1;
  const next = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const lines: string[] = [`Reference id: ${nonce}`];
  let chars = lines[0]?.length ?? 0;
  let index = 0;
  while (chars < targetChars) {
    const length = 8 + Math.floor(next() * 14);
    const picked: string[] = [];
    for (let i = 0; i < length; i += 1) {
      picked.push(vocabulary[Math.floor(next() * vocabulary.length)] ?? "item");
    }
    const line = `${index + 1}. ${picked.join(" ")}.`;
    lines.push(line);
    chars += line.length + 1;
    index += 1;
  }
  return lines.join("\n");
}

/** The line that differs from one turn to the next; `turn` is 1 or 2. */
function perTurnLine(turn: number): string {
  return `\n\n## Current Date & Time\nMinutes since the conversation started: ${String(6 + turn)}`;
}

/** The system prompt of `turn` under `layout`; only `old` lets it change between turns. */
function systemPromptFor(layout: Layout, core: string, tail: string, turn: number): string {
  switch (layout) {
    case "identical":
    case "new":
      return `${core}\n\n${tail}`;
    case "old":
      return `${core}${perTurnLine(turn)}\n\n${tail}`;
    default:
      throw new Error(`unknown layout ${layout}`);
  }
}

/** The second turn's messages: under `new` the per-turn line rides in the user message. */
function secondTurnMessages(layout: Layout, firstTurn: ChatMessage[]): ChatMessage[] {
  const question = "Second question. Reply with exactly: OK";
  return [
    ...firstTurn,
    { role: "assistant", content: "OK" },
    {
      role: "user",
      content: layout === "new" ? `${question}\n\n${perTurnLine(2).trim()}` : question,
    },
  ];
}

function toolSchemas(): Array<Record<string, unknown>> {
  const specs = [
    ["read_file", "path", "Read a file from the workspace and return its text."],
    ["list_directory", "path", "List the entries of a directory in the workspace."],
    ["search_memory", "query", "Search the memory store for notes matching a query."],
    ["fetch_document", "doc_id", "Fetch a Feishu document by its identifier."],
    ["run_command", "command", "Run a shell command in the workspace and return its output."],
    ["send_message", "text", "Send a text message to the current conversation."],
  ] as const;
  return specs.map(([name, argument, description]) => ({
    type: "function",
    function: {
      name,
      description: `${description} ${description}`,
      parameters: {
        type: "object",
        properties: {
          [argument]: {
            type: "string",
            description: `The ${argument.replaceAll("_", " ")} to use.`,
          },
        },
        required: [argument],
      },
    },
  }));
}

async function postChat(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  tools: Array<Record<string, unknown>>;
  input: AskInput;
}): Promise<ProbeCall> {
  const startedAt = Date.now();
  const response = await fetch(`${params.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${params.apiKey}` },
    body: JSON.stringify({
      model: params.model,
      messages: [{ role: "system", content: params.input.system }, ...params.input.messages],
      tools: params.tools,
      max_tokens: MAX_TOKENS,
      stream: false,
    }),
  });
  const durationMs = Date.now() - startedAt;
  const text = await response.text();
  if (response.status !== 200) {
    throw new Error(`HTTP ${String(response.status)} from the model API: ${text.slice(0, 200)}`);
  }
  const body = JSON.parse(text) as {
    usage?: {
      prompt_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number };
      prompt_cache_hit_tokens?: number;
    };
  };
  const promptTokens = body.usage?.prompt_tokens ?? 0;
  const cachedTokens =
    body.usage?.prompt_tokens_details?.cached_tokens ?? body.usage?.prompt_cache_hit_tokens ?? 0;
  return {
    status: response.status,
    promptTokens,
    cachedTokens,
    uncachedTokens: promptTokens - cachedTokens,
    hitRatio: promptTokens === 0 ? 0 : cachedTokens / promptTokens,
    durationMs,
  };
}

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

const callCell = (call: ProbeCall): string =>
  `${String(call.promptTokens)} / ${String(call.uncachedTokens)} / ${percent(call.hitRatio)}`;

function ratioText(numerator: number, denominator: number): string {
  if (denominator === 0) {
    return "n/a";
  }
  return (numerator / denominator).toFixed(2);
}

function renderMarkdown(report: Report): string {
  const lines: string[] = [];
  lines.push(`# Cache probe — ${report.createdAt}`);
  lines.push("");
  lines.push(
    `Endpoint \`${report.endpointHost}${report.endpointPath}\`, model \`${report.model}\`, ` +
      `system prompt ${String(report.coreChars + report.tailChars)} chars ` +
      `(${String(report.coreChars)} core + ${String(report.tailChars)} tail), ` +
      `${String(report.toolsCount)} tool schemas. Live run, local only. ` +
      `"Uncached" is what the provider billed at full price; a cell reads ` +
      `prompt / uncached / hit ratio.`,
  );
  lines.push("");
  lines.push("## Same request re-sent after a gap");
  lines.push("");
  lines.push("| Gap | First request | Re-sent |");
  lines.push("| --- | --- | --- |");
  for (const point of report.curve) {
    lines.push(
      `| ${String(point.gapMs / 1000)} s | ${callCell(point.first)} | ${callCell(point.resent)} |`,
    );
  }
  lines.push("");
  lines.push("## Second turn's first request by arrangement");
  lines.push("");
  lines.push(
    "`identical`: nothing changed between the turns. `old`: the per-turn line sits inside " +
      "the system prompt. `new`: the system prompt is byte-identical and the line rides in " +
      "the second user message. `new / old` is the ratio of uncached prompt tokens; the " +
      "target is at or below 0.30.",
  );
  lines.push("");
  lines.push("| Gap | identical | old | new | new / old |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const point of report.layout) {
    const old = point.arms.old;
    const fresh = point.arms.new;
    if (old === undefined || fresh === undefined) {
      continue;
    }
    lines.push(
      `| ${String(point.gapMs / 1000)} s | ${callCell(point.arms.identical ?? old)} | ` +
        `${callCell(old)} | ${callCell(fresh)} | ${ratioText(fresh.uncachedTokens, old.uncachedTokens)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

function sleepUntil(target: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, target - Date.now()));
  });
}

const liveEnabled = /^(1|true)$/i.test(process.env.KAIJIBOT_LIVE_TEST ?? process.env.LIVE ?? "");

describe.skipIf(!liveEnabled)("cache probe (live)", () => {
  // Read here, not in the test: the gaps decide how long the test may take.
  const gapsMs = readGapsMs(process.env.KAIJIBOT_CACHE_PROBE_GAPS_MS);
  const timeoutMs = Math.max(TEST_TIMEOUT_MS, (gapsMs.at(-1) ?? 0) + 600_000);

  it("measures the provider's prompt cache", { timeout: timeoutMs }, async () => {
    const baseUrl = (process.env.KAIJIBOT_CACHE_PROBE_BASE_URL ?? CODING_PLAN_BASE_URL).replace(
      /\/+$/,
      "",
    );
    const endpoint = new URL(baseUrl);
    const model = process.env.KAIJIBOT_CACHE_PROBE_MODEL ?? DEFAULT_MODEL;
    const apiKey = resolveApiKey();
    const tools = toolSchemas();
    const ask = (input: AskInput): Promise<ProbeCall> =>
      postChat({ baseUrl, apiKey, model, tools, input });
    const question: ChatMessage = { role: "user", content: "Reply with exactly: OK" };
    const firstTurn: ChatMessage[] = [
      { role: "user", content: "First question. Reply with exactly: OK" },
    ];
    const secondTurnFor = (layout: Layout): ChatMessage[] => secondTurnMessages(layout, firstTurn);

    // Every case starts at t0 with its own nonce: no two cases share a cached
    // prefix, and a re-send at one gap cannot refresh another case's entry.
    const startedAt = Date.now();
    const curveBases = new Map<number, AskInput>();
    const curve: CurvePoint[] = [];
    for (const [index, gapMs] of gapsMs.entries()) {
      const input: AskInput = {
        system: syntheticBlock(1000 + index, CORE_TARGET_CHARS + TAIL_TARGET_CHARS),
        messages: [question],
      };
      curveBases.set(gapMs, input);
      curve.push({ gapMs, first: await ask(input), resent: null });
    }

    const layoutGaps = gapsMs.filter((gapMs) => gapMs <= LAYOUT_WITHIN_MS).slice(0, 2);
    const layoutInputs = new Map<number, Map<Layout, AskInput>>();
    const layout: LayoutPoint[] = [];
    let coreChars = 0;
    let tailChars = 0;
    for (const [index, gapMs] of layoutGaps.entries()) {
      const inputs = new Map<Layout, AskInput>();
      const arms = {} as Record<Layout, LayoutArm>;
      for (const layoutName of LAYOUTS) {
        const core = syntheticBlock(5000 + index * 10, CORE_TARGET_CHARS);
        const tail = syntheticBlock(6000 + index * 10, TAIL_TARGET_CHARS);
        coreChars = core.length;
        tailChars = tail.length;
        const turn1: AskInput = {
          system: systemPromptFor(layoutName, core, tail, 1),
          messages: firstTurn,
        };
        inputs.set(layoutName, {
          system: systemPromptFor(layoutName, core, tail, 2),
          messages: secondTurnFor(layoutName),
        });
        arms[layoutName] = { turn1: await ask(turn1), turn2: null };
      }
      layoutInputs.set(gapMs, inputs);
      layout.push({ gapMs, arms });
    }

    for (const gapMs of gapsMs) {
      await sleepUntil(startedAt + gapMs);
      const base = curveBases.get(gapMs);
      const point = curve.find((entry) => entry.gapMs === gapMs);
      if (base && point) {
        point.resent = await ask(base);
      }
      const inputs = layoutInputs.get(gapMs);
      const target = layout.find((entry) => entry.gapMs === gapMs);
      if (!inputs || !target) {
        continue;
      }
      for (const layoutName of LAYOUTS) {
        const input = inputs.get(layoutName);
        const arm = target.arms[layoutName];
        if (input && arm) {
          arm.turn2 = await ask(input);
        }
      }
    }

    // The timeline covered every case.
    for (const point of curve) {
      expect(point.resent, `re-send after ${String(point.gapMs)} ms did not run`).not.toBeNull();
    }
    for (const point of layout) {
      for (const layoutName of LAYOUTS) {
        expect(
          point.arms[layoutName]?.turn2,
          `${layoutName} second turn at ${String(point.gapMs)} ms did not run`,
        ).not.toBeNull();
      }
    }

    const armsOf = (point: LayoutPoint): Record<Layout, ProbeCall> => {
      const out = {} as Record<Layout, ProbeCall>;
      for (const layoutName of LAYOUTS) {
        const arm = point.arms[layoutName];
        if (!arm) {
          throw new Error(`arm ${layoutName} missing at ${String(point.gapMs)} ms`);
        }
        out[layoutName] = arm.turn2 ?? arm.turn1;
      }
      return out;
    };
    const report: Report = {
      createdAt: new Date().toISOString(),
      endpointHost: endpoint.host,
      endpointPath: endpoint.pathname,
      model,
      coreChars,
      tailChars,
      toolsCount: tools.length,
      curve: curve.map((point) => ({ ...point, resent: point.resent ?? point.first })),
      layout: layout.map((point) => ({ gapMs: point.gapMs, arms: armsOf(point) })),
    };
    const stamp = report.createdAt.replace(/[:.]/g, "-");
    const outDir = process.env.KAIJIBOT_CACHE_PROBE_OUT_DIR ?? path.resolve("test/eval/results");
    await fs.mkdir(outDir, { recursive: true });
    const jsonPath = path.join(outDir, `cache-probe-${stamp}.json`);
    const mdPath = path.join(outDir, `cache-probe-${stamp}.md`);
    await fs.writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
    await fs.writeFile(mdPath, renderMarkdown(report));

    // The stop condition: within a minute even an identical re-send must be
    // served partly from the cache, or the provider's cache cannot carry the
    // gain a stable system prompt is meant to bring.
    const withinMinute = report.curve.filter((point) => point.gapMs <= MUST_CACHE_WITHIN_MS);
    expect(withinMinute.length).toBeGreaterThan(0);
    for (const point of withinMinute) {
      expect(
        point.resent.cachedTokens,
        `identical request re-sent after ${String(point.gapMs / 1000)} s: prompt ` +
          `${String(point.resent.promptTokens)}, cached ${String(point.resent.cachedTokens)}`,
      ).toBeGreaterThan(0);
    }

    // The acceptance target: the second turn's first request misses at most
    // 30% of what it misses with the per-turn line ahead of the tail block.
    expect(report.layout.length).toBeGreaterThan(0);
    for (const point of report.layout) {
      const old = point.arms.old;
      const fresh = point.arms.new;
      if (old === undefined || fresh === undefined) {
        continue;
      }
      expect(
        fresh.uncachedTokens,
        `second turn at ${String(point.gapMs / 1000)} s: uncached prompt tokens new ` +
          `${String(fresh.uncachedTokens)} (of ${String(fresh.promptTokens)}) vs old ` +
          `${String(old.uncachedTokens)} (of ${String(old.promptTokens)})`,
      ).toBeLessThanOrEqual(old.uncachedTokens * LAYOUT_TARGET_RATIO);
    }
  });
});
