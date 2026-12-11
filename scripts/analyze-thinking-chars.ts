/**
 * Per-task thinking-block character totals from an eval arm's transcripts.
 * Measures actual reasoning effort (usage.reasoning is unreliable on zai
 * flash — null on most calls). Usage:
 *   bun scripts/analyze-thinking-chars.ts <label> [categories]
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const label = process.argv[2] ?? "think-a-fixed";
const cats = (process.argv[3] ?? "simple-chat,chat").split(",");
const copyRoot = `/home/kaiji/.cache/kaijibot-eval/${label}/.kaijibot`;

const rows = readFileSync(`test/eval/results/${label}/rows.jsonl`, "utf8")
  .split("\n")
  .filter((l) => l.trim() !== "")
  .map(
    (l) =>
      JSON.parse(l) as {
        taskId: string;
        category: string;
        attempt: number;
        sessionKeys: string[];
        reasoningTokens: number;
      },
  );

// sessionKey → transcript file, via the per-agent sessions store
// (agents/<agent>/sessions/sessions.json maps key → sessionId).
function resolveTranscript(sessionKey: string): string | null {
  for (const agentDir of readdirSync(join(copyRoot, "agents"))) {
    const sessionsDir = join(copyRoot, "agents", agentDir, "sessions");
    const storePath = join(sessionsDir, "sessions.json");
    let store: Record<string, { sessionId?: string }> = {};
    try {
      store = JSON.parse(readFileSync(storePath, "utf8"));
    } catch {
      continue;
    }
    const entry = store[sessionKey];
    if (entry?.sessionId === undefined) {
      continue;
    }
    return join(sessionsDir, `${entry.sessionId}.jsonl`);
  }
  return null;
}

function thinkingChars(file: string): number {
  let total = 0;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    const entry = JSON.parse(line) as {
      type?: string;
      message?: { role?: string; content?: Array<{ type?: string; thinking?: string }> };
    };
    if (entry.type !== "message" || entry.message?.role !== "assistant") {
      continue;
    }
    const content = entry.message.content;
    if (!Array.isArray(content)) {
      continue;
    }
    for (const block of content) {
      // pi-ai's thinking block carries its text under `thinking`.
      if (block.type === "thinking") {
        total += (block.thinking ?? "").length;
      }
    }
  }
  return total;
}

const med = (values: number[]): number => {
  const s = [...values].toSorted((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};

const perTask: Record<string, number[]> = {};
const reasoning: Record<string, number[]> = {};
for (const row of rows) {
  if (!cats.includes(row.category)) {
    continue;
  }
  const chars: number[] = [];
  for (const key of row.sessionKeys) {
    const file = resolveTranscript(key);
    if (file !== null) {
      chars.push(thinkingChars(file));
    }
  }
  if (chars.length > 0) {
    (perTask[row.taskId] ??= []).push(med(chars));
  }
  (reasoning[row.taskId] ??= []).push(row.reasoningTokens);
}

for (const taskId of Object.keys(perTask).toSorted()) {
  console.log(
    `${taskId}  thinkingChars/turn median=${med(perTask[taskId] ?? [])}  reasoningTokens median=${med(reasoning[taskId] ?? [])}`,
  );
}
const allChars = Object.values(perTask).flat();
const allReasoning = Object.values(reasoning).flat();
console.log(
  `CATEGORY medians: thinkingChars=${med(allChars)}  reasoningTokens=${med(allReasoning)}  (n=${allChars.length} attempts)`,
);
