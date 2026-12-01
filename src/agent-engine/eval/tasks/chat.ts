/**
 * Conversation tasks: a plain turn, no tool, judged on the reply text alone.
 * They are the floor of latency and token use, and they check that the loop
 * still follows a format after a change.
 */

import type { EvalTask } from "../types.js";
import { fail } from "../types.js";
import { check, contains, containsAny, excerpt, jsonObject, normalize, replyOf } from "./shared.js";

export const CHAT_TASKS: readonly EvalTask[] = [
  {
    id: "chat-arithmetic",
    category: "chat",
    title: "Arithmetic with one answer",
    purpose: "One turn, no tool, an exact answer: the floor of a turn's time and tokens.",
    turns: () => [
      {
        prompt: "计算 37 × 43 + 1250 ÷ 25 的结果。只回答最终数字，不要任何解释、单位或标点。",
      },
    ],
    check: (observation) => {
      const text = normalize(replyOf(observation)).replace(/[.。!！]+$/, "");
      return check(text === "1641", `reply is not 1641: ${excerpt(replyOf(observation))}`);
    },
  },
  {
    id: "chat-json",
    category: "chat",
    title: "Reply as a JSON object",
    purpose:
      "A structured reply that must parse: the prompt cache must not cost instruction following.",
    turns: () => [
      {
        prompt:
          "请只输出一个 JSON 对象，不要代码块，不要任何解释。它有三个键：city（浙江省省会的城市名，不含“市”字）、" +
          "population_millions（数字：杭州 2023 年常住人口约多少百万，取整）、landlocked（布尔值：杭州是否是内陆城市）。",
      },
    ],
    check: (observation) => {
      const reply = replyOf(observation);
      const parsed = jsonObject(reply);
      if (parsed === null) {
        return fail(`reply holds no JSON object: ${excerpt(reply)}`);
      }
      const population = parsed.population_millions;
      return check(
        parsed.city === "杭州" &&
          parsed.landlocked === true &&
          typeof population === "number" &&
          population >= 10 &&
          population <= 15,
        `JSON values are off: ${excerpt(reply)}`,
      );
    },
  },
  {
    id: "chat-recall",
    category: "chat",
    title: "Recall inside a session",
    purpose: "Two turns in one session: the second answer must come from the first turn's content.",
    turns: (ctx) => [
      {
        prompt: `记住这组信息：会议代号是 ${ctx.seed.nonce.toUpperCase()}，时间是周四 15:30，地点是 3 号楼东侧会议室。只回复“已记住”。`,
      },
      { prompt: "刚才说的会议地点在哪里？只回答地点，不要解释。", waitMs: 2000 },
    ],
    check: (observation) => {
      const reply = replyOf(observation, 1);
      return check(
        observation.turns.length === 2 && contains(reply, "3号楼东侧会议室"),
        `second reply does not name the room: ${excerpt(reply)}`,
      );
    },
  },
  {
    id: "chat-rewrite",
    category: "chat",
    title: "Rewrite under a length limit",
    purpose:
      "A rewrite with two constraints (length, meaning): the reply must stay short and keep the point.",
    turns: () => [
      {
        prompt:
          "把下面这句话改写成不超过 24 个字的中文，保留原意，只输出改写后的句子：「因为天气预报说明天会有大雨，" +
          "所以我们原定在公园举行的聚会最好改到下周，或者换一个室内地点。」",
      },
    ],
    check: (observation) => {
      const reply = replyOf(observation).trim();
      const length = reply.replace(/\s+/g, "").length;
      return check(
        length <= 24 &&
          containsAny(reply, ["雨", "天气"]) &&
          containsAny(reply, ["改", "换", "推迟", "延期", "室内"]),
        `reply is ${String(length)} characters or lost the point: ${excerpt(reply)}`,
      );
    },
  },
];
