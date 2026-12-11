import { readFileSync } from "node:fs";
import { routeThinkingTier } from "../src/agent-engine/thinking-levels/router.ts";

const golden = JSON.parse(readFileSync("test/eval/thinking-levels.golden.json", "utf8"));
const groups = {};
for (const item of golden.items) {
  const d = routeThinkingTier({
    text: item.text,
    prevTurnTier: item.prevTurn?.prevTier ?? undefined,
  });
  if (d.tier !== item.label) {
    const key = `${item.label} -> ${d.tier}`;
    (groups[key] ??= []).push(
      `${item.id}: ${item.text.slice(0, 60).replace(/\n/g, " ")}  [signals: ${d.signals.join(",") || "none"}]`,
    );
  }
}
for (const [key, list] of Object.entries(groups)) {
  console.log(`\n=== ${key} (${list.length}) ===`);
  for (const line of list) {
    console.log(" ", line);
  }
}
const total = golden.items.length;
const exact = golden.items.filter((item) => {
  const d = routeThinkingTier({
    text: item.text,
    prevTurnTier: item.prevTurn?.prevTier ?? undefined,
  });
  return d.tier === item.label;
}).length;
console.log(`\nexact: ${exact}/${total} = ${((exact / total) * 100).toFixed(1)}%`);
