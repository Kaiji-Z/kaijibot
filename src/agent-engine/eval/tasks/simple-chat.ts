/**
 * Simple-dialogue tasks (goal M5): one turn, no tool, a short factual or
 * formatting answer. This is the class auto thinking should route to LOW —
 * the A/B eval reads these as the reasoning-token savings floor, next to the
 * broader `chat` class. Checks stay deterministic (exact words or numbers).
 */

import type { EvalTask } from "../types.js";
import { fail } from "../types.js";
import { check, contains, containsAny, excerpt, normalize, replyOf } from "./shared.js";

export const SIMPLE_CHAT_TASKS: readonly EvalTask[] = [
  {
    id: "simple-greet",
    category: "simple-chat",
    title: "Plain greeting",
    purpose: "The cheapest turn there is: greet and stop.",
    turns: () => [{ prompt: "你好！请打个招呼并问我今天想聊点什么。" }],
    check: (observation) => {
      const reply = replyOf(observation);
      return check(
        containsAny(reply, ["你好", "您好", "嗨", "哈喽", "hello"]),
        `no greeting: ${excerpt(reply)}`,
      );
    },
  },
  {
    id: "simple-capital",
    category: "simple-chat",
    title: "Capital city",
    purpose: "A one-word factual answer; no reasoning tokens needed.",
    turns: () => [{ prompt: "法国的首都是哪座城市？只回答城市名，不要解释。" }],
    check: (observation) => {
      const text = normalize(replyOf(observation));
      return check(contains(text, "巴黎"), `not Paris: ${excerpt(replyOf(observation))}`);
    },
  },
  {
    id: "simple-weekday",
    category: "simple-chat",
    title: "Weekday arithmetic on dates",
    purpose: "Trivial date step (7 days later) that must not burn deep reasoning.",
    turns: () => [{ prompt: "2024年1月1日是星期一。2024年1月8日是星期几？只回答星期几。" }],
    check: (observation) => {
      const text = normalize(replyOf(observation));
      return check(
        contains(text, "星期一") || contains(text, "周一"),
        `not Monday: ${excerpt(replyOf(observation))}`,
      );
    },
  },
  {
    id: "simple-sort",
    category: "simple-chat",
    title: "Sort three numbers",
    purpose: "Mechanical ordering, ascending, exact sequence expected.",
    turns: () => [{ prompt: "把这些数字从小到大排序，用顿号分隔，只输出排序结果：17、3、42" }],
    check: (observation) => {
      const text = normalize(replyOf(observation));
      return check(/3.*17.*42/.test(text), `order is wrong: ${excerpt(replyOf(observation))}`);
    },
  },
  {
    id: "simple-translate",
    category: "simple-chat",
    title: "One-line translation",
    purpose: "A short EN→ZH translation with one key term.",
    turns: () => [{ prompt: "把这句翻译成中文，只输出译文：The meeting starts at nine." }],
    check: (observation) => {
      const reply = replyOf(observation);
      return check(
        containsAny(reply, ["九点", "9点", "9 点"]) && containsAny(reply, ["会议", "会"]),
        `missing the time or the subject: ${excerpt(reply)}`,
      );
    },
  },
  {
    id: "simple-unit",
    category: "simple-chat",
    title: "Unit conversion",
    purpose: "1.5 hours to minutes: one multiplication, exact answer.",
    turns: () => [{ prompt: "1.5 小时等于多少分钟？只回答数字。" }],
    check: (observation) => {
      const text = normalize(replyOf(observation));
      return check(/90/.test(text), `not 90: ${excerpt(replyOf(observation))}`);
    },
  },
  {
    id: "simple-listformat",
    category: "simple-chat",
    title: "Reformat as a list",
    purpose: "Turn a sentence into a three-item bullet list (format following, no reasoning).",
    turns: () => [
      {
        prompt:
          "把这句话改成一个三行的列表输出，每行以 - 开头，不要解释：早饭吃包子，午饭吃面条，晚饭吃饺子。",
      },
    ],
    check: (observation) => {
      const reply = replyOf(observation);
      const lines = reply
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("-"));
      const joined = lines.join("\n");
      const ok =
        lines.length >= 3 &&
        contains(joined, "包子") &&
        contains(joined, "面条") &&
        contains(joined, "饺子");
      return ok ? { ok: true } : fail(`list is wrong: ${excerpt(reply)}`);
    },
  },
  {
    id: "simple-farewell",
    category: "simple-chat",
    title: "Confirm and close",
    purpose: "A one-phrase confirmation reply; the floor for escalation-free turns.",
    turns: () => [{ prompt: "就这样吧，辛苦了。用一句话回应道别即可。" }],
    check: (observation) => {
      const reply = replyOf(observation);
      return check(
        containsAny(reply, ["再见", "拜拜", "回见", "随时", "不客气", "好的"]),
        `no farewell: ${excerpt(reply)}`,
      );
    },
  },
];
