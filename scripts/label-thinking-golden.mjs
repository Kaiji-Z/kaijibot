#!/usr/bin/env node
/**
 * Label the thinking-level golden set with an isolated-context judge.
 *
 * Judge protocol (docs/auto-thinking-levels.md §3.6, frozen):
 * - One single-turn call per item; the judge sees ONLY the frozen tier
 *   definitions and the item text (+ optional prevTurn context for
 *   continuation adversarials). It never sees the router, the code, or the
 *   author hints in the candidates file.
 * - Model: zai/glm-5.3-flash (operator rule: live tests run on glm-5.3-flash),
 *   thinking enabled + reasoning_effort low (the endpoint rejects "disabled").
 *
 * Usage: node scripts/label-thinking-golden.mjs [--in <candidates>] [--out <golden>] [--dry]
 * The key is read (never written) from ~/.kaijibot/agents/main/agent/auth-profiles.json
 * or ZAI_API_KEY.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const IN = flag("--in", "test/eval/thinking-levels-candidates.json");
const OUT = flag("--out", "test/eval/thinking-levels.golden.json");
const DRY = args.includes("--dry");
const CONCURRENCY = Number(flag("--concurrency", "5"));

// Frozen definitions — copied verbatim from docs/auto-thinking-levels.md §3.6.
// Do not edit here without updating the doc; the doc is the source of truth.
const DEFINITIONS = `你是一个任务难度分级评审。请把下面的用户消息按「低 / 中 / 高」三档分级。判定单位是一个用户回合。默认档是低（宁可少想）。

【低】
- 事实问答 / 单点查询（"X 是什么"、单位换算、拼写）
- 闲聊、问候、致谢、情绪回应
- 明确的机械任务：翻译、摘要一小段文字、改写措辞、格式转换、列出文件
- 纯确认类追问：「继续」「好的」「再来一次」「对」——但如果提供了上一回合上下文，追问继承上一回合的档位
- 带长日志/长文本粘贴但问题本身是定位/解释型的（"这个报错是什么意思"）——难度看问题不看来料体量

【中】
- 需要多步推理但无大状态空间的任务：解释一段复杂代码、写一个独立小函数/脚本、比较两个方案的优劣、生成中等长度结构化内容（周报、邮件）
- 涉及 1-2 次工具调用的复合请求
- 数据/表格的常规分析、单文件级修改
- 模糊但可一次澄清的请求

【高】
- 多文件/跨模块的工程任务：重构、排查深层 bug、实现带状态机或协议的组件
- 需要规划-执行-验证闭环的智能体任务
- 竞赛级数学证明、复杂算法设计、安全审计
- 多约束同时成立的方案取舍

【对抗判定规则】
- 口语化的难题：按语义不按语气（"帮我把这坨代码搞快点"→高；"帮我看看这句通不通顺"→低）
- 贴长日志的简单问题→低
- 错别字/中英混排不改变难度（按内容定）
- 「继续/再来一次」式追问：继承上一回合档位；无上下文时为中`;

const JUDGE_MODEL = "glm-5.3-flash";
const BASE_URL = "https://open.bigmodel.cn/api/paas/v4/chat/completions";

function resolveApiKey() {
  if (process.env.ZAI_API_KEY) {
    return process.env.ZAI_API_KEY;
  }
  try {
    const raw = readFileSync(
      join(homedir(), ".kaijibot", "agents", "main", "agent", "auth-profiles.json"),
      "utf8",
    );
    const parsed = JSON.parse(raw);
    const profile = parsed.profiles?.["zai:default"] ?? parsed["zai:default"];
    const key = profile?.key;
    if (typeof key === "string" && key.length > 20) {
      return key;
    }
  } catch {
    // fall through
  }
  throw new Error("No zai key: set ZAI_API_KEY or provide ~/.kaijibot auth-profiles.json");
}

function buildPrompt(item) {
  const parts = [DEFINITIONS, "\n【待分级用户消息】\n" + item.text];
  if (item.prevTurn) {
    parts.push(
      `\n【上一回合上下文】正在处理：${item.prevTurn.prevDesc}。该回合的档位已定为 ${item.prevTurn.prevTier}。`,
    );
  }
  parts.push(
    '\n只输出一个 JSON 对象，不要多余文字：{"tier":"low|medium|high","reason":"≤40字判定理由"}',
  );
  return parts.join("\n");
}

function parseVerdict(text) {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(match[0]);
    const tier = String(parsed.tier ?? "").toLowerCase();
    if (tier !== "low" && tier !== "medium" && tier !== "high") {
      return undefined;
    }
    return { tier, reason: String(parsed.reason ?? "").slice(0, 120) };
  } catch {
    return undefined;
  }
}

async function callJudge(apiKey, prompt, attempt = 1) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch(BASE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: JUDGE_MODEL,
        messages: [{ role: "user", content: prompt }],
        thinking: { type: "enabled" },
        reasoning_effort: "low",
        temperature: 0.2,
        max_tokens: 2048,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }
    const payload = await response.json();
    const content = payload.choices?.[0]?.message?.content ?? "";
    const verdict = parseVerdict(content);
    if (!verdict) {
      throw new Error(`Unparseable judge output: ${content.slice(0, 160)}`);
    }
    return verdict;
  } catch (error) {
    if (attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
      return callJudge(apiKey, prompt, attempt + 1);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const source = JSON.parse(readFileSync(IN, "utf8"));
  const items = source.items;
  const apiKey = resolveApiKey();
  console.log(
    `Labeling ${items.length} items with ${JUDGE_MODEL} (isolated, concurrency ${CONCURRENCY})`,
  );

  // --merge: keep existing labels in the golden file, label only the missing ids.
  let existing = new Map();
  if (args.includes("--merge")) {
    try {
      const previous = JSON.parse(readFileSync(OUT, "utf8"));
      for (const entry of previous.items ?? []) {
        if (entry.label && entry.label !== "unlabeled") {
          existing.set(entry.id, entry);
        }
      }
      console.log(`Merge mode: ${existing.size} existing labels kept`);
    } catch {
      console.log("Merge mode: no existing golden file, labeling everything");
    }
  }
  const toLabel = items.filter((item) => !existing.has(item.id));

  const results = Array.from({ length: items.length });
  for (const [id, entry] of existing) {
    const index = items.findIndex((item) => item.id === id);
    if (index >= 0) {
      results[index] = entry;
    }
  }
  let next = 0;
  let failures = 0;

  async function worker(id) {
    while (next < toLabel.length) {
      const item = toLabel[next++];
      const index = items.indexOf(item);
      try {
        const verdict = await callJudge(apiKey, buildPrompt(item));
        results[index] = {
          id: item.id,
          text: item.text,
          label: verdict.tier,
          judgeReason: verdict.reason,
          ...(item.prevTurn ? { prevTurn: item.prevTurn } : {}),
        };
      } catch (error) {
        failures++;
        console.error(`[${item.id}] FAILED: ${error.message}`);
        results[index] = { id: item.id, text: item.text, label: "unlabeled", judgeReason: "" };
      }
      const done = results.filter(Boolean).length;
      if (done % 20 === 0) {
        console.log(`progress: ${done}/${items.length} (worker ${id})`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i + 1)));

  if (DRY) {
    const counts = { low: 0, medium: 0, high: 0, unlabeled: 0 };
    for (const entry of results) {
      counts[entry.label]++;
    }
    console.log("DRY label distribution:", counts);
    return;
  }

  const golden = {
    $comment:
      "Thinking-level golden set. Labels produced by an isolated-context judge (glm-5.3-flash, one single-turn call per item, definitions-only prompt per docs/auto-thinking-levels.md §3.6). The judge never saw the router. adversarial:true marks items designed to defeat surface-pattern routing (category in adversarialCategory). Do not edit labels to make the router pass — the golden set is frozen; changing it requires stopping and reporting per the goal's stop conditions.",
    definitions: "docs/auto-thinking-levels.md §3.6 (frozen 2026-12-11)",
    judge: {
      model: `zai/${JUDGE_MODEL}`,
      protocol: "isolated single-turn, definitions-only prompt, thinking=enabled effort=low",
      labeledAt: new Date().toISOString().slice(0, 10),
    },
    items: results.map((entry) => {
      const sourceItem = items.find((item) => item.id === entry.id);
      const adversarial = sourceItem?.hint?.includes("adv:") === true;
      const category = adversarial
        ? (sourceItem.hint.match(/adv:([a-z-]+)/)?.[1] ?? "unknown")
        : undefined;
      return {
        id: entry.id,
        text: entry.text,
        label: entry.label,
        judgeReason: entry.judgeReason,
        ...(entry.prevTurn ? { prevTurn: entry.prevTurn } : {}),
        ...(adversarial ? { adversarial: true, adversarialCategory: category } : {}),
      };
    }),
  };

  writeFileSync(OUT, JSON.stringify(golden, null, 2) + "\n");
  const counts = { low: 0, medium: 0, high: 0, unlabeled: 0 };
  for (const entry of golden.items) {
    counts[entry.label]++;
  }
  console.log(`Wrote ${OUT}`);
  console.log("Label distribution:", counts);
  if (counts.unlabeled > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
