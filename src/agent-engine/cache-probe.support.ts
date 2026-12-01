/**
 * Shared pieces of the live cache probes (`cache-probe.*.live.test.ts`): the
 * request to the model API, the synthetic prompt parts and the environment.
 * Not a test file; nothing here runs unless a probe imports it.
 */

import { randomUUID } from "node:crypto";

export const CODING_PLAN_BASE_URL = "https://api.z.ai/api/coding/paas/v4";
export const DEFAULT_MODEL = "glm-5.3-flash";
/** Enough output to answer "OK" on a model that thinks before it answers. */
export const MAX_TOKENS = 256;
/** The stable part of the system prompt, in characters. */
export const CORE_TARGET_CHARS = 28_000;
/** The stable block that follows the per-turn line today: the cognitive section. */
export const TAIL_TARGET_CHARS = 8_000;

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type ProbeCall = {
  status: number;
  promptTokens: number;
  cachedTokens: number;
  /** Prompt tokens the provider billed at full price. */
  uncachedTokens: number;
  hitRatio: number;
  durationMs: number;
};

export type AskInput = { system: string; messages: ChatMessage[] };

export function resolveApiKey(): string {
  const key = process.env.ZAI_API_KEY ?? process.env.Z_AI_API_KEY;
  if (key === undefined || key.trim() === "") {
    throw new Error("ZAI_API_KEY (or Z_AI_API_KEY) is required for the cache probe");
  }
  return key.trim();
}

export function probeBaseUrl(): string {
  return (process.env.KAIJIBOT_CACHE_PROBE_BASE_URL ?? "").trim() || CODING_PLAN_BASE_URL;
}

export function probeModel(): string {
  return (process.env.KAIJIBOT_CACHE_PROBE_MODEL ?? "").trim() || DEFAULT_MODEL;
}

export function probeOutDir(): string {
  return (process.env.KAIJIBOT_CACHE_PROBE_OUT_DIR ?? "").trim() || "test/eval/results";
}

/**
 * Deterministic filler with a nonce on top: unique per block, shared by the
 * requests of one case.
 */
export function syntheticBlock(seed: number, targetChars: number): string {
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

export function toolSchemas(): Array<Record<string, unknown>> {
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

/** One non-streaming chat completion; the key never leaves this process. */
export async function postChat(params: {
  apiKey: string;
  model: string;
  baseUrl: string;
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

export function sleepUntil(target: number): Promise<void> {
  const remaining = target - Date.now();
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, remaining));
  });
}
