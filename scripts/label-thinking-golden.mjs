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
 *        [--merge] [--relabel low|medium|high[,…]]
 * The key is read (never written) from ~/.kaijibot/agents/main/agent/auth-profiles.json
 * or ZAI_API_KEY.
 *
 * --merge keeps every existing label and judges only the missing ids.
 * --relabel <tiers> (implies --merge) judges the items whose current label is
 * one of those tiers again and keeps every other label. It is the only way a
 * definitions revision may change the golden set: the definitions are edited
 * in docs/auto-thinking-levels.md first, copied here, and the affected items
 * are re-judged by the isolated judge — never by hand, never by the router.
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
// --relabel <tiers>: re-judge the items that currently carry one of these labels.
const RELABEL = new Set(
  flag("--relabel", "")
    .split(",")
    .map((tier) => tier.trim())
    .filter((tier) => tier === "low" || tier === "medium" || tier === "high"),
);

// Frozen definitions — copied verbatim from docs/auto-thinking-levels.md §3.6
// (revision 2, 2026-12-12: the tool/external-content floor). Do not edit here
// without updating the doc; the doc is the source of truth.
const DEFINITIONS = `你是一个任务难度分级评审。请把下面的用户消息按「低 / 中 / 高」三档分级。判定单位是一个用户回合。默认档是低（宁可少想），唯一的例外是保底规则。

【保底规则（先于三档判定）】
- 回答只要需要调用工具或读取消息之外的内容，起步档就不低于中：联网查资料、搜索、抓网页；读文件、日志、配置、目录；查记忆或历史记录；运行命令、跑测试；发消息/邮件、创建或修改文件、提交部署等有外部动作的请求。
- 只有不依赖工具与外部信息的回合才可能是低。回答所需的日期等系统信息已经在上下文里的，不算外部内容。

【低】纯对话，模型自身知识与消息里已给出的内容就够
- 事实问答 / 单点问答（"X 是什么"、单位换算、拼写、口算）
- 闲聊、问候、致谢、情绪回应、出主意
- 明确的文字处理：翻译、改写措辞、格式转换、摘要一小段文字、检查语法
- 纯确认类追问：「继续」「好的」「再来一次」「对」——但如果提供了上一回合上下文，追问继承上一回合的档位
- 带长日志/长文本粘贴在消息里、问题本身是定位/解释型的（"这个报错是什么意思"）——难度看问题不看来料体量

【中】
- 需要工具或外部内容的简单请求（保底规则的落点：查天气、查最新版本、看今天的日志、列目录、查上次的订单号、读配置、发一条消息）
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

  // --merge keeps existing labels and judges only the missing ids; --relabel
  // additionally re-judges the items that carry one of the given labels.
  let existing = new Map();
  let previousGolden;
  if (args.includes("--merge") || RELABEL.size > 0) {
    try {
      previousGolden = JSON.parse(readFileSync(OUT, "utf8"));
      for (const entry of previousGolden.items ?? []) {
        if (entry.label && entry.label !== "unlabeled" && !RELABEL.has(entry.label)) {
          existing.set(entry.id, entry);
        }
      }
      const relabelNote =
        RELABEL.size > 0 ? ` (re-judging items labeled: ${[...RELABEL].join(", ")})` : "";
      console.log(`Merge mode: ${existing.size} existing labels kept${relabelNote}`);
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

  const today = new Date().toISOString().slice(0, 10);
  const relabeling = RELABEL.size > 0;
  // A plain --merge run that fills gaps after a revision keeps the revision
  // on record, so the header always says which labels the revision produced.
  const previousRelabel = previousGolden?.judge?.relabeled;
  const revisionNote =
    relabeling || previousRelabel
      ? {
          definitions:
            "docs/auto-thinking-levels.md §3.6 revision 2 (tool/external-content floor, revised 2026-12-12 CST): items labeled low were re-judged under the revision; medium/high labels are kept from the original run. Dates in this file are UTC calendar days",
          relabeled: relabeling
            ? { at: today, tiers: [...RELABEL], reason: "definitions revision 2" }
            : previousRelabel,
        }
      : {
          definitions: "docs/auto-thinking-levels.md §3.6 (frozen 2026-12-11)",
        };
  const golden = {
    $comment:
      "Thinking-level golden set. Labels produced by an isolated-context judge (glm-5.3-flash, one single-turn call per item, definitions-only prompt per docs/auto-thinking-levels.md §3.6). The judge never saw the router. adversarial:true marks items designed to defeat surface-pattern routing (category in adversarialCategory). Do not edit labels to make the router pass — the golden set is frozen. The only way a definitions revision changes it is this script's --relabel, which re-judges the affected tiers and is reported per the goal's stop conditions.",
    definitions: revisionNote.definitions,
    judge: {
      model: `zai/${JUDGE_MODEL}`,
      protocol: "isolated single-turn, definitions-only prompt, thinking=enabled effort=low",
      labeledAt: previousGolden?.judge?.labeledAt ?? today,
      ...("relabeled" in revisionNote ? { relabeled: revisionNote.relabeled } : {}),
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
