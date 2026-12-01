/**
 * Web tasks: `web_fetch` on public, immutable pages, and `web_search` on the
 * configured search provider.
 *
 * The fetch targets are on the npm registry and example.com because the eval
 * gateway cannot reach a local fixture page: `web_fetch` refuses private and
 * loopback addresses and has no switch to allow them, and the other candidate
 * hosts (rfc-editor.org, jsdelivr, unpkg, pnpm.io) did not answer from this
 * machine on 2026-12-02. A published package version's document never changes,
 * so its answers can be fixed here.
 */

import type { EvalTask } from "../types.js";
import { check, contains, excerpt, replyOf, usesTool } from "./shared.js";

const NPM_TYPESCRIPT = "https://registry.npmjs.org/typescript/5.6.3";
const NPM_CHALK = "https://registry.npmjs.org/chalk";
const EXAMPLE = "https://example.com/";
/** `dist.unpackedSize` of typescript 5.6.3. */
const TYPESCRIPT_UNPACKED_SIZE = "22437312";
/** `dist.shasum` of chalk 1.1.3: about 19k characters into the packument. */
const CHALK_1_1_3_SHASUM = "a8115c55e4a702fe4d150abd3872822a7e09fc98";

export const WEB_TASKS: readonly EvalTask[] = [
  {
    id: "web-npm-version",
    category: "web",
    title: "Fetch a small JSON document",
    purpose: "A 4 KB `web_fetch` result whose answer cannot be known without fetching.",
    turns: () => [
      {
        // The tool is named and a memory answer is ruled out: glm-5.3-flash answered from
        // memory once in the first smoke run, with a wrong number and no tool call.
        prompt: `请先调用 web_fetch 工具抓取这个网址，不要凭记忆回答：${NPM_TYPESCRIPT}（一个 JSON 文档）。从抓取结果里找到 dist.unpackedSize 字段，只回答这个字段的数值，不要任何其他文字。`,
      },
    ],
    check: (observation) => {
      const reply = replyOf(observation);
      return check(
        usesTool(observation, "web_fetch") && contains(reply, TYPESCRIPT_UNPACKED_SIZE),
        `reply is not ${TYPESCRIPT_UNPACKED_SIZE} or web_fetch was not used: ${excerpt(reply)}`,
      );
    },
  },
  {
    id: "web-npm-packument",
    category: "web",
    title: "Fetch a large JSON document",
    purpose:
      "A 137 KB `web_fetch` result with the answer about 19k characters in: the result size that a diet must cut, and the depth it must keep.",
    turns: () => [
      {
        prompt: `请先调用 web_fetch 工具抓取这个网址，不要凭记忆回答：${NPM_CHALK}（一个较长的 JSON 文档）。从抓取结果里找到 versions 里 "1.1.3" 这个版本下的 dist.shasum，只回答这个 40 位的哈希值。`,
      },
    ],
    check: (observation) => {
      const reply = replyOf(observation);
      return check(
        usesTool(observation, "web_fetch") && contains(reply, CHALK_1_1_3_SHASUM),
        `reply does not carry the shasum or web_fetch was not used: ${excerpt(reply)}`,
      );
    },
  },
  {
    id: "web-example",
    category: "web",
    title: "Fetch an HTML page",
    purpose: "An HTML page through the readability extraction: the common `web_fetch` path.",
    turns: () => [
      {
        prompt: `请先调用 web_fetch 工具抓取这个网址：${EXAMPLE} 只回答页面正文第一句的英文原文。`,
      },
    ],
    check: (observation) => {
      const reply = replyOf(observation);
      return check(
        usesTool(observation, "web_fetch") && contains(reply, "documentation examples"),
        `reply is not the page's first sentence or web_fetch was not used: ${excerpt(reply)}`,
      );
    },
  },
];

export const SEARCH_TASKS: readonly EvalTask[] = [
  {
    id: "search-first-url",
    category: "search",
    title: "Search and report the first URL",
    purpose:
      "A `web_search` whose result size is measured; passing needs the search to have run and a URL reported.",
    turns: () => [
      {
        prompt: "用 web_search 搜索「KaijiBot Kaiji-Z github」，只回答排在最前面的那条结果的网址。",
      },
    ],
    check: (observation) => {
      const reply = replyOf(observation);
      return check(
        usesTool(observation, "web_search") && /https?:\/\/\S+/.test(reply),
        `no URL in the reply or web_search was not used: ${excerpt(reply)}`,
      );
    },
  },
  {
    id: "search-doc-domain",
    category: "search",
    title: "Search for a documentation address",
    purpose:
      "A second `web_search`, in a looser form: passing needs the search to have run and a sentence answered.",
    turns: () => [
      {
        prompt:
          "用 web_search 查一下 z.ai 的 GLM API 官方文档地址，然后用一句中文告诉我它的网址域名。",
      },
    ],
    check: (observation) => {
      const reply = replyOf(observation);
      return check(
        usesTool(observation, "web_search") && reply.trim().length >= 4,
        `empty reply or web_search was not used: ${excerpt(reply)}`,
      );
    },
  },
];
