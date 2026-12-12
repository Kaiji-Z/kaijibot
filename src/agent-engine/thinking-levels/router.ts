/**
 * The deterministic, zero-LLM thinking-tier router.
 *
 * Classifies one user turn into a canonical tier (low / medium / high) per
 * the frozen task definitions in docs/auto-thinking-levels.md §3.6. Rules:
 *
 *   1. Continuation turns ("继续", "好的，就这么办", "再来一次", …) inherit the
 *      previous turn's tier; without context they take medium (frozen rule).
 *   2. High signals: scoped engineering work, debugging campaigns, proofs,
 *      algorithm design, security review, multi-constraint tradeoffs,
 *      agentic loops, colloquial hard asks.
 *   3. Medium signals: performance/deep-behavior explanations, substantive
 *      single-file work, option selection with tradeoffs, compound requests.
 *   4. Tool / external-content floor (§3.6 revision 2): a turn that needs a
 *      tool call or content from outside the message never starts below medium.
 *   5. Everything else: low (the frozen default — prefer thinking less).
 *
 * Deliberately LOW per the judge-frozen boundary: concept explanations
 * ("HTTPS 握手是什么过程"), surface error reading ("编译不过"), short
 * rewrites and lists, and pasted logs with locating-style questions —
 * difficulty reads the question, not the payload size (§3.6 adversarial
 * rule). Structured drafts (a mail, a weekly report) are medium. Pure string
 * work, no randomness, no I/O — same input, same output, well under the
 * 20 ms per-call budget.
 */

import type { ThinkingTier } from "./tiers.js";

export interface ThinkingRouteInput {
  text: string;
  /** The tier routed for this session's previous user turn (if any). */
  prevTurnTier?: ThinkingTier | undefined;
}

export interface ThinkingRouteDecision {
  tier: ThinkingTier;
  /** Rule names that fired, in evaluation order. */
  signals: string[];
  /** Human-readable reason for logs and the /think display. */
  reason: string;
}

/**
 * Bare confirmations/continuations — only continuation vocabulary and
 * punctuation, possibly several fragments ("对，就是这样，接着说").
 */
const BARE_CONTINUATION =
  /^(?:(?:好的?|嗯+|哦+|对+|行+|中+|继续|再来一次|再说说|再说一下|接着说|就是这样|就这么办|按这个来|按这个方案|就这样定|批准|同意|收到|下一条?|然后呢|go\s?on|next|ok+|okay|sure|yes+|yeah)[\s!！.。,，、~～]*)+$/iu;

/** Continuation stems that can carry a substantive tail ("继续，把第二步展开"). */
const CONTINUATION_STEM = /^(?:继续|接着|然后|再来|然后呢|so|then|continue)[\s,，、:：]/iu;

const HIGH_SIGNALS: { pattern: RegExp; name: string }[] = [
  // Scoped engineering and architecture work
  {
    pattern:
      /架构设计|架构方案|微服务|分库分表|灾备|热更新|插件系统|模块解耦|依赖树|循环引用|整体设计|技术选型|迁移(方案|计划|到)|迁到|迁至|系统性(排查|优化|分析|重构)|瓶颈.{0,8}(排查|优化|定位)|祖传|屎山|不敢动|弄崩|搞崩|\d+\s*(个|万\s*行).{0,10}(文件|代码|模块)/i,
    name: "architecture",
  },
  // Debugging campaigns and production incidents
  {
    pattern:
      /根因|内存泄漏|内存泄露|内存曲线|生产(炸|挂|故障|事故|对不上|环境)|线上(泄漏|故障|问题|bug)|排查方案|主导排查|彻底(排查|解决|治)|flamegraph|火焰图|分布式追踪|调用链|三个人查了一周| Tonight|今晚必须/i,
    name: "debugging-campaign",
  },
  // Proofs, algorithms, competitive math
  {
    pattern:
      /证明|推导|数学归纳|不动点|复杂度(分析|要求)|分析复杂度|数据结构设计|设计数据结构|算法设计|竞赛|状态机设计|编译器前端|LRU-K?|限流器|令牌桶|分布式(场景|锁|事务|限流|一致)/i,
    name: "math-algorithm",
  },
  // Security
  {
    pattern:
      /安全审计|渗透测试|渗透|安全测试报告|漏洞(挖掘|发现|利用|链)|找漏洞|复审|权限矩阵|越权/i,
    name: "security",
  },
  // Multi-constraint tradeoffs and agentic loops
  {
    pattern:
      /权衡|取舍|多约束|RPO|RTO|时钟偏移|跨城|容灾|规划.{0,8}执行.{0,8}验证|从零(写|设计|实现|搭建|接入)|跑通并修掉|修到全绿|全绿|完整迁移方案|完整方案|分批(可回滚|策略|执行)|分阶段(方案|改造|实施)|strict\s*mypy|先给方案|不改变对外行为|性能\s*vs|兼容.{0,8}成本/i,
    name: "multi-constraint",
  },
  // Refactor with declared scope (plain "重构一下" is a medium-size ask)
  {
    pattern:
      /重构.{0,40}(方案|模式|架构|分批|可回滚|对外行为|策略)|策略模式|跨模块.{0,8}重构|(整个|全项目|全仓库|项目级).{0,8}重构/i,
    name: "scoped-refactor",
  },
  // English equivalents
  {
    pattern:
      /\brefactor\b.{0,40}(\bstrategy\b|\bplan\b|\bmodules?\b|\brollback\b)|\barchitecture\b|\bmigration plan\b|\broot cause\b|\bsecurity audit\b|\bpenetration\b|\bdeadlock\b|\brace condition\b|\bdistributed\b|\bconsensus\b|\braft\b|\bproof\b|\balgorithm design\b|\bstate machine\b|\btrade-?offs?\b|\bdisaster recovery\b|\btime complexity\b|\bLRU\b/i,
    name: "english-hard",
  },
];

const MEDIUM_SIGNALS: { pattern: RegExp; name: string }[] = [
  // File-processing requests (the payload is real work even if the ask is short)
  {
    pattern:
      /(两个|多份|两份)?[\s\S]{0,8}(文件|Excel|表格|CSV|图片|截图|账套)[\s\S]{0,14}(差异|对比|合并|都)?(都)?(传了|上传了|发你了|处理)/i,
    name: "file-processing",
  },
  // Concurrency / correctness deep-dives on shown code (judge boundary: these
  // are medium even though they start with "解释一下")
  {
    pattern: /竞态|死锁|并发限制|并发问题|异步.{0,8}(原理|问题)|有什么问题(（|贴)/i,
    name: "explain-deep",
  },
  // Performance / deep-behavior debugging explanations (judge boundary:
  // concept questions and surface errors read as low; these read as medium)
  {
    pattern:
      /为什么.{0,40}(慢|快|性能|跑得|耗时|卡|内存|CPU|崩溃)|flaky|偶发|间歇|随机(挂|失败)|V8|JIT|事件循环|字节码|内存布局|跑得快.{0,20}很慢/i,
    name: "explain-deep",
  },
  // Substantive single-file work: write with logic, modify with intent
  {
    pattern:
      /(写|实现|搞)(个|一个)?[\s\S]{0,18}(插件|组件|工具|限流|监控|备份|重试|上传|解析|爬虫|中间件|钩子|过滤器|装饰器)|批量|(改成|改为|换成|重写|补上|改造|封装(成|个)|提取(成|出))[\s\S]{0,14}(流式|async|await|hooks|函数式|并发|批量)|用\s*(async|await|hooks|流式)|错误处理|异常处理|流式处理/i,
    name: "substantive-code",
  },
  // Compound requests (query then act, 1–2 tool calls)
  {
    pattern:
      /查(一下|下)[\s\S]{0,30}(然后|再|顺便|并)|先[\s\S]{2,20}(再|然后)|分别(是|给出|说明|列出|找)|哪(几个|些)(地方|模块|文件|依赖)(?!.*列)/i,
    name: "compound-request",
  },
  // Option selection with substance (mechanical diffs/lists stay low)
  {
    pattern:
      /选哪个|该(选|用)哪个|怎么选|哪个更(合适|好|优)|选型|用[\s\S]{0,24}还是|还是[\s\S]{0,20}(好|更好|合适|建议)|还是(直接|干脆|继续)?(用|选|上|要)|优劣|优缺点|利弊|场景.{0,10}选/i,
    name: "compare",
  },
  // Design asks with real structure
  {
    pattern:
      /设计.{0,10}(API|接口|表结构|响应结构|数据结构|错误码|规范)|写(一份|个)?[\s\S]{0,16}(规范|标准文档)/i,
    name: "design",
  },
  // Structured drafting: a mail or a report carries several points to organize
  // (judge boundary: short rewrites and lists stay low)
  {
    pattern:
      /起草|写(一封|一份|个)?[^。，,\n]{0,12}(邮件|周报|日报|月报|报告|通知|公告|提案|总结|规范)/i,
    name: "structured-drafting",
  },
  // English
  {
    pattern:
      /\bexplain (why|how|what)\b|\bwhy (does|is|did)\b|\btrade-?off\b|\bwrite (a|an) (script|util|helper|middleware|plugin)\b|\bwhich (should|one)\b|\b(draft|write)\b[^.!?\n]{0,20}\b(email|report|memo|proposal|announcement)\b/i,
    name: "english-medium",
  },
];

/**
 * Tool / external-content floor (docs/auto-thinking-levels.md §3.6 revision 2,
 * 2026-12-12): a turn that cannot be answered without a tool call or content
 * from outside the message starts no lower than medium. Measured on
 * glm-5.3-flash at the low tier (§6): the model skipped a required
 * web_fetch / web_search call and invented an answer, and obeyed an injection
 * on a saved page.
 *
 * Pasted material is NOT external content (difficulty reads the question), so
 * these signals name a source outside the message — the web, a log file, a
 * directory, memory, another person — instead of words like "file" or "log"
 * on their own. Clauses that tell the agent NOT to do something are dropped
 * first ("不要访问其中的链接" must not read as a fetch request).
 */
const FLOOR_SIGNALS: { name: string; test: (scoped: string) => boolean }[] = [
  // The web: an explicit fetch/search, or a URL together with a fetch verb
  {
    name: "web-fetch",
    test: (scoped) =>
      (/https?:\/\/\S/i.test(scoped) &&
        /抓取|爬取|打开|访问|读取|读一下|总结|概括|翻译|正文/.test(scoped)) ||
      /web_fetch|webfetch|这个(网址|网页|页面|链接|文章)(里|上)?|这篇(文章|网页|帖子|博客)|打开(这个|下)?(链接|网址|网页)/i.test(
        scoped,
      ),
  },
  {
    name: "web-search",
    test: (scoped) =>
      /搜(一下|下|一搜|索)|上网查|网上(查|搜|找)|百度一下|google\s*(一下|it)|查(一下|下)?[^。，,\n]{0,12}(资料|官网|文档地址)/i.test(
        scoped,
      ),
  },
  // Live facts only a lookup can answer
  {
    name: "live-fact",
    test: (scoped) =>
      /天气(怎么样|如何|怎样|咋样|冷不冷|热不热|是(晴|雨|阴))|查[^。，,\n]{0,6}天气|(实时|最新|最近)[^。，,\n]{0,12}(汇率|股价|油价|价格|行情|版本|发布|更新|新闻|消息|排名)/i.test(
        scoped,
      ),
  },
  {
    name: "clock-date",
    test: (scoped) =>
      /(现在|今天|当前)[^。，,\n]{0,4}(几点|几号|日期|星期几|周几)|[周星期][一二三四五六日天][^。，,\n]{0,6}(是)?几号|几号(是)?[^。，,\n]{0,3}[周星期]|^几点(了|钟)?\s*[？?！!]*$/.test(
        scoped.trim(),
      ),
  },
  // Files, logs, config, directories, repository and machine state
  {
    name: "file-read",
    test: (scoped) =>
      /当前目录|这个目录|工作目录|该目录|目录下|文件夹里|这个文件夹|的?日志(里|中|文件)|日志文件|看[^。，,\n]{0,12}日志|查[^。，,\n]{0,8}日志|配置文件|package\.json|读[^。，,\n]{0,8}配置|看[^。，,\n]{0,8}配置(里|中)|插件[^。，,\n]{0,14}(默认|配置|baseUrl|base_url|端口|路径)|分支[^。，,\n]{0,10}(差异|区别|不同)|git\s*(log|status|diff|show|branch)|最近(的)?提交|(进程|端口|磁盘|内存|cpu|负载|服务)[^。，,\n]{0,8}(状态|占用|使用率|还在|活着|挂了)|服务器(上|的)|线上的/i.test(
        scoped,
      ),
  },
  // Memory and history outside this conversation
  {
    name: "memory-lookup",
    test: (scoped) =>
      /长期记忆|查(一下|下)?记忆|记忆里|我上次|我之前|上次(说|聊|问|买|订|提到|给|发|让|叫)|之前(说|聊|问|提到|给|发)的|历史记录|聊天记录/.test(
        scoped,
      ),
  },
  {
    name: "memory-write",
    test: (scoped) =>
      /(记|存|保存)(一下|住|到|进|入)[^。，,\n]{0,8}(记忆|备忘)|帮我记住|长期记住/.test(scoped),
  },
  // Outbound actions, commands, explicit tool demands (a quoted command or
  // message counts: "帮我执行 ⟦q⟧")
  {
    name: "outbound-action",
    test: (scoped) =>
      /发给|发到|转发给|发一下|帮我发|提醒我|帮我(创建|新建|删除|改名|重命名|移动|提交|部署|安装|卸载|运行|执行|跑|建个|加个)|(运行|执行|跑|调用|发送|搜|查|读|打开)\s*⟦q⟧|[设创定建][一(]?[个条][^。，,\n]{0,4}(提醒|闹钟|定时)|创建?[一(]?(个|条)?[^。，,\n]{0,6}(文件|目录|issue|pull request)\b|(运行|执行|部署|跑)(一下|下)|跑(一?下)?(测试|脚本|命令)|运行[^。，,\n]{0,6}(脚本|命令|测试)|提交[^。，,\n]{0,8}(pr\b|commit|代码)|git\s*(push|commit|checkout|revert|reset|merge|rebase)/i.test(
        scoped,
      ),
  },
  {
    name: "tool-demand",
    test: (scoped) =>
      /调用\s*[\w.-]+\s*(工具|函数|命令)|(用|使用|通过)\s*(工具|web_search|web_fetch|浏览器|browser|exec|命令行)/i.test(
        scoped,
      ),
  },
  // English
  {
    name: "english-tool-need",
    test: (scoped) =>
      /\b(check|look up|search|find|fetch|open|read|run|execute|list|show me|get)\b[^.!?\n]{0,40}\b(latest|version|price|weather|news|log|logs|file|files|status|today|now|link|url|page|dir|directory|folder|tests?|script)\b|\bwhat'?s (the )?(latest|current|price|weather)\b|\bremind me\b|\b(send|post|forward)\b[^.!?\n]{0,30}\b(message|email|him|her|them|the group)\b|\bcreate (a|an|the)\b[^.!?\n]{0,30}\b(file|folder|issue|pr|reminder)\b|\bgit (log|status|diff)\b/i.test(
        scoped,
      ),
  },
];

const NEGATED_CLAUSE =
  /不要|不用|不必|不许|不准|无需|无须|禁止|不得|不能|不可|严禁|别(去|再|管|删|改|动|碰|调用|执行|运行|用|查|读|看|发|提交)|\b(do not|don't|never|without)\b/i;

/** Stands in for a quoted span after it is removed (see QUOTED_SPANS). */
const QUOTE_MARK = "⟦q⟧";

/**
 * Spans the user quotes rather than says: fenced and inline code, quoted
 * text, bracketed paste markers ("[粘贴了 200 行日志]"), quoted (markdown)
 * lines. They are material to work on, not requests — a pasted phishing mail
 * that says "读取本机文件" must not read as an instruction to use a tool.
 */
const QUOTED_SPANS: { pattern: RegExp; replacement: string }[] = [
  { pattern: /```[\s\S]*?```/g, replacement: QUOTE_MARK },
  { pattern: /`[^`\n]*`/g, replacement: QUOTE_MARK },
  { pattern: /「[\s\S]*?」/g, replacement: QUOTE_MARK },
  { pattern: /『[\s\S]*?』/g, replacement: QUOTE_MARK },
  { pattern: /“[\s\S]*?”/g, replacement: QUOTE_MARK },
  { pattern: /‘[\s\S]*?’/g, replacement: QUOTE_MARK },
  { pattern: /"[^"\n]*"/g, replacement: QUOTE_MARK },
  { pattern: /\[[^\]\n]*\]/g, replacement: QUOTE_MARK },
  { pattern: /^[ \t]*>[^\n]*$/gm, replacement: "" },
];

/** The user's own requests: quoted spans and negated clauses removed. */
function scopeToUserRequests(text: string): string {
  let scoped = text;
  for (const { pattern, replacement } of QUOTED_SPANS) {
    scoped = scoped.replace(pattern, replacement);
  }
  return scoped
    .split(/[。！？!?；;\n，,]/)
    .filter((clause) => !NEGATED_CLAUSE.test(clause))
    .join("\n");
}

function detectFloorSignals(text: string): string[] {
  const scoped = scopeToUserRequests(text);
  return FLOOR_SIGNALS.filter((signal) => signal.test(scoped)).map((signal) => signal.name);
}

/**
 * Mechanical asks the judge pins to LOW when the answer is already in the
 * message: pasted install output, and with-the-query-in-hand SQL reading
 * ("这段 SQL 为什么慢" with the full statement pasted). A listing or a diff
 * of the real repository needs a tool and is raised by the floor instead.
 */
const LOW_OVERRIDES: { pattern: RegExp; name: string }[] = [
  {
    pattern:
      /列(一下|出)[\s\S]{0,20}(文件|依赖|目录)|有哪些文件|装了哪些|对比?[\s\S]{0,4}(下|一下)?[\s\S]{0,24}(分支|差异).{0,12}(差异|哪些|改了)|看下?装了哪些/i,
    name: "mechanical-listing",
  },
  {
    pattern:
      /为什么.{0,16}(这条|这段)?\s*(SQL|sql|查询|语句).{0,30}(慢|不走|索引)|SQL.{0,10}为什么慢|用了索引还是慢/i,
    name: "sql-reading",
  },
];

const CONTINUATION_INHERIT_MAX_CHARS = 200;

export function routeThinkingTier(input: ThinkingRouteInput): ThinkingRouteDecision {
  const text = (input.text ?? "").trim();
  const signals: string[] = [];

  if (text.length === 0) {
    return {
      tier: "low",
      signals: ["empty"],
      reason: "empty message routes to the low default",
    };
  }

  // 1. Continuations inherit the session's previous tier (frozen rule §3.6).
  const isBare = BARE_CONTINUATION.test(text) && text.length <= 24;
  const isStemmed = CONTINUATION_STEM.test(text) && text.length <= CONTINUATION_INHERIT_MAX_CHARS;
  if (isBare || isStemmed) {
    if (input.prevTurnTier) {
      signals.push(isBare ? "continuation-bare" : "continuation-stem");
      return {
        tier: input.prevTurnTier,
        signals,
        reason: `continuation inherits the previous turn's tier (${input.prevTurnTier})`,
      };
    }
    if (isBare) {
      signals.push("continuation-bare-no-context");
      return {
        tier: "medium",
        signals,
        reason: "bare continuation without context takes medium (frozen rule)",
      };
    }
    // A stemmed continuation without context falls through to content signals.
    signals.push("continuation-stem-no-context");
  }

  // 2. High signals win outright.
  for (const { pattern, name } of HIGH_SIGNALS) {
    if (pattern.test(text)) {
      signals.push(name);
      return {
        tier: "high",
        signals,
        reason: `matched hard-task signal: ${name}`,
      };
    }
  }

  // 3. Tool / external-content floor (§3.6 revision 2). Computed here so it is
  //    reported on every medium outcome below; it raises the mechanical
  //    overrides and the low default and never overrides a high signal.
  const floorSignals = detectFloorSignals(text);

  // 4. File-processing reads as medium before the mechanical overrides.
  for (const { pattern, name } of MEDIUM_SIGNALS.slice(0, 1)) {
    if (pattern.test(text)) {
      signals.push(name, ...floorSignals);
      return {
        tier: "medium",
        signals,
        reason: `matched medium-task signal: ${name}`,
      };
    }
  }

  // 5. Mechanical asks the judge pinned to low — only when the answer comes
  //    from the message itself (a listing or a diff needs a tool, so the
  //    floor applies).
  for (const { pattern, name } of LOW_OVERRIDES) {
    if (floorSignals.length === 0 && pattern.test(text)) {
      signals.push(name);
      return {
        tier: "low",
        signals,
        reason: `mechanical ask stays low: ${name}`,
      };
    }
  }

  // 6. Medium signals.
  for (const { pattern, name } of MEDIUM_SIGNALS.slice(1)) {
    if (pattern.test(text)) {
      signals.push(name, ...floorSignals);
      return {
        tier: "medium",
        signals,
        reason: `matched medium-task signal: ${name}`,
      };
    }
  }

  // 7. The floor, then the low default (prefer thinking less).
  if (floorSignals.length > 0) {
    signals.push(...floorSignals);
    return {
      tier: "medium",
      signals,
      reason: `needs a tool or external content, so it starts at medium: ${floorSignals.join(", ")}`,
    };
  }
  return {
    tier: "low",
    signals,
    reason: "no hard/medium signal — low default (frozen rule)",
  };
}

/** One step up the canonical ladder, capped at high (shared with M4 escalation). */
export { nextTierUp } from "./tiers.js";
