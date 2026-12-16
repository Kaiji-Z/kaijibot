# 自动思考等级（Auto Thinking Levels）调研报告

> 状态：已落地。`auto` 自 2026-12-12 起是用户回合的默认档位（什么都不设就是 auto，见 §5 第 5 条与 §6.1）。本文回答三个问题，为逐回合路由器的实现提供依据：
>
> 1. 主流 agent / 聊天产品如何选择和切换思考强度（§2，10 个产品小节）；
> 2. 什么任务该用哪一档（§3，厂商指南 + 实证研究），据此冻结本项目「低 / 中 / 高」三档定义（§3.6）；
> 3. 本仓库内置 LLM 插件的思考参数方言表（§4），以及由此得出的设计取舍（§5）。
>
> 每条结论带出处链接；本项目实测结论标注「本项目实测」并给出验证命令或文件位置。

## 1. 术语与范围

- **思考强度档位（thinking level / reasoning effort）**：控制推理模型在产出最终答案前花多少 token 做思维链的请求参数。各厂商字段名与取值不同（见 §4 方言表）。
- **本项目规范档位**：`low` / `medium` / `high` 三档（对应 §3.6 的任务定义）。规范档位是 KaijiBot 内部语言，发送前由 provider 方言映射为该模型支持的档位。
- **auto**：用户回合的默认档位——没有 `/think` 指令、会话档位和配置默认时，所有模型都是 auto。每个用户回合由确定性路由器（零 LLM 调用）判定起始档位；回合内受挫时只升不降（M4）。显式 `/think <档位>` 与用户设置过的会话档位永远优先。
- **方言（dialect）**：某 provider 把「思考开关 + 强度」表达成什么线上字段、什么取值、什么默认档、能不能关。方言由 provider 插件声明（M2）。

## 2. 产品调研：思考强度的选择与切换（10 个产品）

### 2.1 OpenAI API（Responses / Chat Completions）

- 字段：`reasoning.effort`（Responses）/ `reasoning_effort`（Chat Completions）。取值 `none | minimal | low | medium | high | xhigh | max`，**按模型支持子集过滤**，默认值因模型而异（gpt-5.5 默认 `medium`）。
- **档位与场景的官方对照表**（2026-12 本项目实测抓取自 [developers.openai.com/api/docs/guides/reasoning](https://developers.openai.com/api/docs/guides/reasoning)）：`low`＝低延迟 + 工具/规划/搜索 + 成本敏感（数据分析、草稿、实现型编程、客服聊天）；`medium`＝多数工作负载默认，规划/复杂推理/判断（智能体编程、研究、表格与演示）；`high`＝高难度推理、复杂调试、深入规划、高价值低时延容忍任务；`xhigh`＝深度研究、异步工作流、长智能体任务；`max`＝最复杂任务。
- **不支持档位 → HTTP 400**：官方文档明示「GPT-6 Astra 不支持 none……设为 none 会返回 HTTP 400」「GPT-6.1 Sol 不支持 none 或 minimal」。即"请求了模型不支持的档位会被接口拒绝"是 OpenAI 现行公开行为（出处同上）。
- 模型自身在档位内自适应：「在不同强度下，模型也会根据任务难度调整推理过程」（出处同上）。另有 `reasoning.mode: standard | pro` 与档位正交（出处同上）。
- 早期版本（o3/GPT-5 时代）档位只有 `low|medium|high`，默认 `medium`，官方建议「low 偏向速度与经济 token，high 偏向更完整推理」：[platform.openai.com/docs/guides/reasoning](https://platform.openai.com/docs/guides/reasoning)。

### 2.2 OpenAI ChatGPT（聊天入口）

- GPT-5.1（2025-11）：**Instant 首次内置自适应推理（adaptive reasoning）**——模型自行决定"是否先思考再回答"；**Thinking 按"问题难度"动态分配思考时间**，官方实测"最快任务比上一代快约 2 倍、最慢任务约慢 1 倍"（[openai.com/index/gpt-5-1](https://openai.com/index/gpt-5-1/)，本项目实测抓取）。
- 聊天 UI 层以模型/模式选择代替档位旋钮（Instant / Thinking / Pro），用户不手调 effort 数值——**产品侧把"每回合选档"做成了模型/系统默认行为**，这正是本项目 auto 模式要复刻的体验。

### 2.3 Anthropic API（Claude）

- 字段：`thinking: { type: "enabled", budget_tokens: N }`（连续预算，1024 起）。**官方预算指南**：「从最小预算起步、逐步上调找最优区间；复杂任务从 16k+ 起步；>32k 建议 batch」；任务选择建议「用于特别复杂、受益于分步推理的任务：数学、编程、分析」（[docs.claude.com/en/docs/build-with-claude/extended-thinking](https://docs.claude.com/en/docs/build-with-claude/extended-thinking)，本项目实测抓取）。
- Anthropic API 上**没有离散档位**（是预算制）；但 Opus 4.5 起部分模型在部分端点暴露 effort 语义。**对不支持档位的模型，客户端选择"向下吸附到最近支持档"**——Claude Code 官方规则：「If you set a level the active model does not support, Claude Code falls back to the highest supported level at or below the one you set（例如 xhigh 在 Opus 4.6 上按 high 跑）」（[code.claude.com/docs/en/model-config](https://code.claude.com/docs/en/model-config)，本项目实测抓取）。
- 思考开关中途切换的限制：同一 assistant 回合（含工具循环）内不能切换思考开/关，否则 400「Expected `thinking` or `redacted_thinking`…」——**回合内升档必须注意该方言的回合一致性**（出处同上）。

### 2.4 Claude Code（agent CLI，Anthropic）

- 解析顺序（官方文档，出处同上）：环境变量 `CLAUDE_CODE_EFFORT_LEVEL` → 会话内 `/effort` 或 `/model` 选择 → 启动参数 `--effort` → 设置文件（模型级 / 全局 `effortLevel`）→ 模型默认档。
- 档位表（2026-12 抓取）：Fable/Opus 5.5/Sonnet 5.5/Haiku 5.5/Opus 5/Opus 4.8/4.7 支持 `low|medium|high|xhigh|max`；Opus 4.6/Sonnet 4.6 支持 `low|medium|high|max`；默认档多数 `medium`，Opus 4.7 默认 `xhigh`。
- **「设置文件档位 → 会话档位 → 默认档」的优先级链与「不支持的档位向下吸附」是本项目 M2/M3 的直接参照**。另有组织级 effort 上限（Organization effort limits）。
- 模型混搭范例：`opusplan`＝规划阶段用 Opus、执行阶段用 Sonnet（出处同上）。Zhipu 官方推荐工作流也复用此模式（GLM-5.4 规划 + GLM-5.3-Flash 执行）：[docs.bigmodel.cn/cn/coding-plan/learning-resources/flash-and-glm-5-4.md](https://docs.bigmodel.cn/cn/coding-plan/learning-resources/flash-and-glm-5-4.md)。

### 2.5 Google Gemini（API）

- 字段：`thinking_level`（Gemini 3 起，取代 `thinking_budget`），取值 `minimal | low | medium | high | xhigh`，**每模型支持子集与默认档不同**（如 gemini-3-pro 仅 `low|high`；3.5-flash-lite 默认 `minimal`；4-neon/hydrogen 默认 `high` 且支持 `xhigh`）（[aistudio.google.com/docs/thinking](https://aistudio.google.com/docs/thinking)，[ai.google.dev/gemini-api/docs/gemini-3](https://ai.google.dev/gemini-api/docs/gemini-3)，本项目实测抓取）。
- **模型默认即动态思考**：「Gemini models engage in dynamic thinking by default, automatically adjusting the amount of reasoning effort based on the complexity of the request」——`thinking_level` 是上限调校而非开关（出处同上）。
- **官方分档指南**（本项目逐字抓取）：`low`＝成本/时延敏感（fast chat、高吞吐），"Still capable on agentic tasks"；`medium`＝交互式编程、实时 UI 原型、时延敏感工具调用；`high`＝推荐默认（复杂编程、智能体执行、工具调用、多模态知识工作）；`xhigh`＝「留给 high 不够的硬多步问题」；`minimal`≈近关。
- **过度思考警告**：「Using xhigh … can cause overthinking or exhaust max_output_tokens on simpler prompts such as text or JSON extraction」+ 方法论「在所有档位上跑评测，选满足需求的最低档」（出处同上）。

### 2.6 xAI Grok

- 字段：`reasoning_effort`，取值 `none | low | medium | high | xhigh`，**按模型可用**：默认档 grok-4.7/4.6/4.5＝`high`、grok-4.3＝`low`；只有 grok-4.3 接受 `none`，**其余模型收到 `none` 返回 400**；xhigh 仅 4.6+，4.5 收到 xhigh 按 high 处理（[docs.grok.com/developers/model-capabilities/text/reasoning](https://docs.grok.com/developers/model-capabilities/text/reasoning)，由 docs.x.ai 重定向，本项目实测抓取）。
- **官方分档指南**（逐字抓取）：`low`＝时延敏感的智能体调用与简单工具调用；`medium`＝复杂数据分析、长上下文推理；`high`＝极难问题、复杂数学、多步逻辑、竞赛级任务；`xhigh`＝最难问题、答案质量优先于响应时间。

### 2.7 智谱 GLM（Z.ai / bigmodel，本项目默认 provider）

- 字段：`thinking.type: enabled|disabled` + `reasoning_effort: max|xhigh|high|medium|low|minimal|none`。**模型分代差异极大**（全部抓取自官方文档，2026-12）：
  - `glm-5.4` / `glm-5.3` / `glm-5.3-flash(x)`：**强制思考**，`thinking.type` 仅支持 `enabled`；`reasoning_effort` 仅支持 `low | high | max`（默认 `max`），**其余输入报错**（[glm-5.3](https://docs.bigmodel.cn/cn/guide/models/text/glm-5.3.md)、[glm-5.4](https://docs.bigmodel.cn/cn/guide/models/glm-5.4.md)、[glm-5.3-flash](https://docs.bigmodel.cn/cn/guide/models/vlm/glm-5.3-flash.md)、[深度思考](https://docs.bigmodel.cn/cn/guide/capabilities/thinking.md)）。
  - `glm-5.2`：全 7 档支持，默认 `max`；`none|minimal`＝放弃思考；`low|medium` 映射为 `high`；`xhigh` 映射为 `max`（[深度思考](https://docs.bigmodel.cn/cn/guide/capabilities/thinking.md)、[对话补全 API](https://docs.bigmodel.cn/api-reference/%E6%A8%A1%E5%9E%8B-api/%E5%AF%B9%E8%AF%9D%E8%A1%A5%E5%85%A8)）。
  - `glm-5.1` / `glm-5` / `glm-5-turbo` / `glm-4.6`：`thinking.type: enabled` 时**模型自动判断是否思考**（原生自适应，非强制）；无 reasoning_effort（仅 5.2+ 支持）（[思考模式](https://docs.bigmodel.cn/cn/guide/capabilities/thinking-mode.md)）。
  - `glm-4.7` / `glm-4.5`：强制思考；`disabled` 可关；4.7 引入轮级思考（每轮独立开关）（出处同上）。
  - `glm-4.5(x/air/flash)`：动态思考（enabled 时模型自判），`disabled` 可关（[glm-4.5](https://docs.bigmodel.cn/cn/guide/models/text/glm-4.5.md)、[glm-4.5-flash](https://docs.bigmodel.cn/cn/guide/models/free/glm-4.5-flash.md)）。
- **官方最佳实践**（[深度思考](https://docs.bigmodel.cn/cn/guide/capabilities/thinking.md)）：推荐启用＝复杂问题分析、多步推理、技术方案设计、策略规划决策、学术研究、创意写作；**可禁用＝简单事实查询、基础翻译、简单分类判断、快速问答**。
- Coding Plan 端点另有映射：5.4/5.3 系 `none|minimal|low→low`，`medium|high→high`，`xhigh|max→max`（出处同上）。
- 本项目实测（记忆 + 代码）：KaijiBot 早在 2026-11 发现 glm-5.3 拒绝 `thinking: disabled`（400/1210），修复于 `8db7d667a9`（见仓库记忆 zai-glm53-always-thinking）——**方言拒绝是本仓库已经踩过的坑**。

### 2.8 DeepSeek

- 字段（OpenAI 格式）：`thinking: { type: enabled|disabled }`（默认 enabled，默认 effort=high）+ `reasoning_effort: low|high|max`；Anthropic 格式用 `reasoning.effort: none|low|high|max`（none 关思考）；Responses 格式用 `output_config.effort`。**请求档→实际档映射表**：`minimal→low`、`low→low`、`medium→high`、`high→high`、`xhigh→high`、`max→max`、`ultra→max`（[api-docs.deepseek.com/guides/thinking_mode](https://api-docs.deepseek.com/guides/thinking_mode/)，本项目实测抓取）。
- 思考模式不支持 temperature/presence/frequency penalty（传入不报错但无效）——**"静默忽略"型方言，与 400 型相反**（出处同上）。
- 模型定价页：deepseek-flash 同时支持非思考与思考（默认思考）模式（[api-docs.deepseek.com/quick_start/pricing](https://api-docs.deepseek.com/quick_start/pricing/)）。

### 2.9 Moonshot Kimi

- `kimi-k3.1-pro` / `kimi-k3`：**始终思考**，不支持 `thinking` 参数；顶层 `reasoning_effort: low | high | max`（默认 `max`）；从 K2.x 迁移需移除 thinking 配置改用顶层 reasoning_effort（[platform.kimi.ai/docs/guide/use-reasoning-effort](https://platform.kimi.ai/docs/guide/use-reasoning-effort)、[use-thinking-models](https://platform.kimi.ai/docs/guide/use-thinking-models)，本项目实测抓取）。
- Preserved Thinking 恒开：多轮/工具调用必须原样回传完整 assistant 消息（含 reasoning_content）（出处同上）。

### 2.10 Qwen（Qwen3 系列）

- 混合思考模式：`enable_thinking`（chat template / API 参数，默认 True）切换思考/非思考；`thinking_budget`（1280–38912，非思考模式下建议 ≤819）控制思考长度；官方展示"性能随推理预算平滑可扩展"的曲线，据此按任务配预算（[qwenlm.github.io/blog/qwen3](https://qwenlm.github.io/blog/qwen3/)（英文原版）、[qwen.ai/blog?id=qwen3](https://qwen.ai/blog?id=qwen3)（现行页面，本项目实测抓取））。
- Qwen Chat 网页把同一能力做成「思考 / 即时」两模式开关——聊天入口的用户模型是二元的，细档位只暴露给 API。

### 2.11 跨产品共性（设计输入）

1. **没有产品让用户每回合手填 effort 数值**：要么做成模型选择（ChatGPT / Claude Code 别名），要么模型侧自适应（Gemini / GLM-4.6 动态思考 / GPT-5.1 Instant），要么会话级开关（Qwen Chat）。"auto" 是聊天产品的主流默认。
2. **档位梯与默认档因模型而异且随版本漂移**：同一 `xhigh` 在 Grok 4.5 降级为 high、在 GLM-5.4 报错、在 DeepSeek 映射为 high。**不存在跨厂商统一梯**——必须按模型声明方言并做吸附。
3. **"请求不支持的档位"有三类后果**：HTTP 400（OpenAI none / GLM-5.3 非 low-high-max / Grok none）、静默映射（DeepSeek 表 / GLM-5.2 表 / Coding Plan 表）、向下吸附（Claude Code 客户端行为）。本仓库必须把前两类变成第三类（客户端吸附 + TTL 学习）。
4. **客户段负责吸附是既有先例**：Claude Code 的 fallback 规则就是"客户端把不可表达档位吸附到最近支持档"，不是让请求失败。

### 2.12 跨厂商思考档位总表（2026-12-16/17 复核）

> 可信度：标注「核对」的行是本次调研亲自抓取官方原文核对过的；其余来自 2026-12-16 的三路调研代理读官方文档（当时记录），引用前建议再核对。同一模型在不同托管方（自家端点 / Coding Plan / 第三方聚合）的默认档与映射可能不同。补充结论见 §6.2 的 GLM-5.3-flash 线上探测（不传 effort 的表现接近 `high`，与文档说的默认 `max` 不符）。

| 厂商 / 模型（2026-12 现役）     | 线上参数                                                      | 旗舰实际接受档                                                                         | 不传时                                | 能否关                                                         | 不支持档的后果                                              |
| ------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------- |
| OpenAI GPT-6.3/6.2/6.1/6 系     | `reasoning.effort`（另有正交 `reasoning.mode: standard/pro`） | low/medium/high/xhigh/max（6.3 Astra 明示；6.1 Terra、6 Luna 未逐档枚举，默认 medium） | 多数 medium；GPT-6.1 Sol 默认 medium  | 多数否（Astra/Sol 系 `none` → 400；6.1 Sol 连 `minimal` 也拒） | 400（核对）                                                 |
| Anthropic Claude 4.7+/5.x       | `thinking.type: adaptive` + `output_config.effort`            | low…max（5 值；4.6 系无 xhigh）                                                        | high（Opus 5.5、Haiku 5.5 为 medium） | 多数否                                                         | 400；旧式 enabled+budget 在 4.7+ 直接拒绝（核对 effort 页） |
| Google Gemini 4 / 3.x           | `thinking_level`                                              | minimal/low/medium/high/xhigh，按模型取子集                                            | 按模型（多为 high/medium）            | 否                                                             | 报错                                                        |
| xAI Grok 4.7/4.6/4.5/4.3        | `reasoning_effort`                                            | low…xhigh（4.5 上 xhigh 静默按 high）                                                  | high（4.3 为 low）                    | 仅 4.3（其余 `none` → 400）                                    | 400 或静默映射                                              |
| Mistral Large 4                 | `reasoning_effort`                                            | low/medium/high（API 枚举 7 值）                                                       | high                                  | 否                                                             | 400                                                         |
| 智谱 GLM-5.4/5.3/flash(x)       | `thinking.type` + `reasoning_effort`                          | low/high/max（3 档）                                                                   | 文档写 max（线上见 §6.2）             | 否（400/1210，本项目实测）                                     | 报错（核对）；Coding Plan 端点静默映射                      |
| DeepSeek V4 / flash             | `thinking.type` + `reasoning_effort`                          | low/high/max（3 档）+ off                                                              | high                                  | 能                                                             | 静默映射（minimal→low、medium/xhigh→high、ultra→max）       |
| Qwen qwen4 / 3.8 系             | `enable_thinking` + `thinking_budget` + `reasoning_effort`    | 3 档 + 开关 + 预算（预算与 effort 互斥，同时设置报错）                                 | qwen4 默认 high、3.8 系默认 xhigh     | 能（混合模型）                                                 | 静默映射 + 互斥报错（核对）                                 |
| Moonshot Kimi K3                | 顶层 `reasoning_effort`（无 thinking 参数）                   | low/high/max（3 档）                                                                   | max                                   | 否                                                             | —                                                           |
| MiniMax M4                      | `thinking.type: adaptive` + `reasoning_effort`                | low…max（5 档）                                                                        | max                                   | 否（`disabled`/`none` → 400）                                  | 400                                                         |
| 字节 Seed 2.x                   | `thinking.type` + `reasoning_effort`                          | minimal/low/medium/high（xhigh、max → high）                                           | high                                  | 能                                                             | 静默映射                                                    |
| Amazon Nova 2                   | `reasoningConfig.type` + `maxReasoningEffort`                 | low/medium/high（3 档）                                                                | 关                                    | 能                                                             | —                                                           |
| 混元 hy4 / 小米 MiMo / InternLM | 开关（部分带 budget）                                         | 0–1 档                                                                                 | 开                                    | 能                                                             | —                                                           |
| StepFun step-5                  | `reasoning_effort`                                            | low…max（5 档）                                                                        | 未核实                                | 未核实                                                         | —                                                           |

要点：**词表在向 OpenAI 的 7 个名字收敛，但每个模型只实现其中子集；顶部还在加档（xhigh → max → ultra/persistent）；「不能关」成为常态，最低档就是事实上的关；同一模型在不同托管方默认档不同。**

### 2.13 社区在维护每模型的思考档位数据吗

- **机器可读、自动更新**：OpenRouter `GET /api/v1/models` 的 `reasoning` 对象（`supported_efforts` / `default_effort` / `default_enabled` / `mandatory` / `supports_max_tokens`，本项目已消费，见 §6.3）；Vercel AI Gateway 的 `reasoning_options`；Codex CLI 与 Copilot CLI 的服务端能力目录（仅自家模型）。
- **社区共同编辑**：models.dev（按托管方 TOML 记录 `reasoning = { supported, effort, toggle, budget }`，机器人 + PR 维护，opencode / pi / Cline 消费；无默认档字段，自述为参考性数据）；pi-ai 的生成目录（models.dev v2 + OpenRouter + Vercel + 手写家族规则）；LiteLLM（统一 `reasoning_effort` + effort→预算映射）。
- **小型专项库**：texra-ai/llm-zoo、awaku7/llmcapa、deximple/model-tf（每条事实带来源 URL + 核对日期，每日 CI）。
- **各家手工表**（普遍滞后于新模型）：aider、Roo/Kilo Code、Claude Code、Gemini CLI、Crush（枚举停在 low/medium/high）、Goose（硬编码模型名）。
- **吸附规则没有行业共识**：Claude Code 向下吸附；Cline 就近、同距取更强；pi 先向上再向下；本项目就近、同距取省（`src/agent-engine/thinking-levels/tiers.ts snapPiLevel`）。

## 3. 什么任务该用哪一档：厂商指南 + 实证研究

### 3.1 厂商指南汇总（按档位归并）

| 档位                        | 应该用                                                        | 不值得用                                                  | 出处                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 低（≈none/minimal/low）     | 简单事实问答、基础翻译、分类、快速问答、格式改写、轻量工具轮  | 复杂规划、多约束推理、调试（GLM 明确列为"推荐启用"）      | OpenAI effort 表（low 行）；GLM 最佳实践"可禁用场景"；Grok low 行；Gemini low 行                                                             |
| 中（≈medium/high 的中间档） | 交互式编程、时延敏感工具调用、数据分析、草稿、常规多步流程    | 需要深度推理与坚持性的难题（收益递减点）                  | OpenAI medium 行（默认档）；Gemini medium 行；Grok medium 行；Claude Code 默认 medium                                                        |
| 高（≈high/max/xhigh）       | 复杂调试、架构/方案设计、竞赛级数学、安全审查、长程智能体任务 | 简单抽取/JSON 类任务（过度思考 + 撑爆 max_output_tokens） | OpenAI high/xhigh 行；Grok high/xhigh 行；Gemini xhigh 行 + overthinking 警告；GLM "Coding 复杂任务建议 max"；Anthropic "复杂任务 16k+ 起步" |

### 3.2 实证研究

- **s1: Simple test-time scaling**（Muennighoff et al., 2025）：测试时算力与性能呈平滑可扩展关系，且可用"预算强制"显式控制——证明档位是一个真实的、可编程的自由度（[arxiv.org/abs/2501.19393](https://arxiv.org/abs/2501.19393)，本项目实测抓取摘要）。
- **Scaling LLM Test-Time Compute Optimally**（Snell et al., 2024）：最优测试时算力分配**按提示难度变化**——简单题多算力是浪费，难题需要更多；固定档位次优，应按题分档（[arxiv.org/abs/2408.03314](https://arxiv.org/abs/2408.03314)，实测抓取摘要）。
- **The Illusion of Thinking**（Shojaee et al./Apple, 2025）：推理模型在低复杂度任务上"开了思维链反而不如直答"，在极复杂任务上思考崩溃； Thinking 用量与任务复杂度呈非单调关系（[arxiv.org/abs/2506.06941](https://arxiv.org/abs/2506.06941)，实测抓取摘要）。
- 三篇一致支持：**按回合难度选档（而不是全局固定档）在质量-成本曲线上占优**；厂商侧已把它产品化（§2.11.1）。

### 3.3 已知反例与约束（写进设计的风险）

- 升档不总是救急：Illusion of Thinking 显示复杂度超阈值后更多思考反而退化；所以 M4 升档上限 2 次、且受挫优先怀疑工具/上下文而非只堆思考。
- 思考参数变化会打断 prompt 缓存（Anthropic：enabled/disabled 或预算变化 invalidate 消息缓存断点；GLM clear_thinking 默认值影响缓存命中）——**同一回合内档位应保持不变（M4 只在"下一步请求"升档，不重放当前请求）**。
- Claude/Anthropic 方言：回合中不能切换思考开关（§2.3）。

### 3.4 本项目实测补充

- glm-5.3-flash 对 `thinking: disabled` 返回 400/1210（2026-11 实测，修复 commit `8db7d667a9`；GLM 文档现已明示该模型强制思考）。
- glm-5.x 全系"thinking 开启时 `max_tokens` 计入推理 token，`max_completion_tokens` 不计入"（2026-12 实测，仓库记忆 zai-glm53-always-thinking）——升档会挤占 max_tokens 预算，实现时需保留 headroom。
- 生产模型 glm-5.3-flash 什么都不配置时，回复链的默认档是 `low`（目录把它标为推理模型），线上是 `reasoning_effort: low`；旧的 `adaptive` 语义才是线上 `high`（2026-12-12 读代码确认：`src/auto-reply/reply/model-selection.ts` → `resolveThinkingDefault` → `resolveThinkingDefaultForModel`；zai 插件的 `resolveDefaultThinkingLevel → "high"` 钩子不在这条路径上）。操作者的真实基线因此是 `low`，不是 `high`。

### 3.5 结论：三档定义的依据链

厂商指南（§3.1 表格逐行对应）+ 实证（按难度分档占优）+ 本仓库场景（Feishu 聊天 + agent 工具调用）→ 冻结为 §3.6。

### 3.6 冻结：KaijiBot 三档任务定义（M3 金标集的打标标准）

评审与路由器都以本节为唯一标准。判定单位＝**一个用户回合**（不是一轮对话）。默认档＝**低**（安全默认，宁可少想）；唯一的例外是下面的**保底规则**。

> **修订 2（2026-12-12）：工具保底。** §6 的实测里，低档位新掉的尝试全部落在“看着简单、但要调用工具或读外部内容才能回答”的回合上：模型跳过必需的工具调用直接编答案，也更容易服从网页里的注入指令。操作者据此批准：这类回合起步不低于中。金标集里原判为低的样本由隔离评审按本节重新打标（`scripts/label-thinking-golden.mjs --relabel low`，评审不看路由器）；中、高两档的判定标准没有变，标签未动。这是金标集冻结后唯一一次定义变更。

- **保底规则（先于三档判定）**：回答只要需要**调用工具**或**读取消息之外的内容**，起步档就不低于**中**——联网查资料、搜索、抓网页；读文件、日志、配置、目录；查记忆或历史记录；运行命令、跑测试；发消息/邮件、创建或修改文件、提交部署等有外部动作的请求。只有**不依赖工具与外部信息**的回合才可能是低。回答所需的日期等系统信息已经在上下文里的，不算外部内容。
- **低（low）**——纯对话，模型自身知识与消息里已给出的内容就够：
  - 事实问答 / 单点问答（"X 是什么"、单位换算、拼写、口算）
  - 闲聊、问候、致谢、情绪回应、出主意（“晚饭吃啥好”）
  - 明确的文字处理：翻译、改写措辞、格式转换、摘要一小段文字、检查语法
  - 纯确认类追问：「继续」「好的」「再来一次」「对」——**除非上下文显示前一轮正处于未完成的高难任务**（此时按会话档位处理，见 M3 规则）
  - 带长日志/长文本**粘贴在消息里**、问题本身是定位/解释型的（"这个报错是什么意思"）——**难度看问题不看来料体量**
- **中（medium）**
  - 需要工具或外部内容的简单请求（保底规则的落点：查天气、查最新版本、看今天的日志、列目录、查上次的订单号、读配置、发一条消息）
  - 需要多步推理但无大状态空间的任务：解释一段复杂代码、写一个独立小函数/脚本、比较两个方案的优劣、生成中等长度结构化内容（周报、邮件）
  - 涉及 1–2 次工具调用的复合请求（"查一下这个库的版本然后告诉我是否要升级"）
  - 数据/表格的常规分析、单文件级修改
  - 模糊但可一次澄清的请求
- **高（high）**
  - 多文件/跨模块的工程任务：重构、排查深层 bug、实现带状态机或协议的组件
  - 需要规划-执行-验证闭环的智能体任务（"把这个仓库的测试跑通并修掉失败项"）
  - 竞赛级数学证明、复杂算法设计、安全审计
  - 多约束同时成立的方案取舍（性能 vs 兼容 vs 成本）
- **对抗样本的判定规则**（金标集 ≥30 条对抗样本的分类依据）：
  - 口语化的难题（"帮我把这坨代码搞快点"→高；"帮我看看这句通不通顺"→低）——按语义不按语气
  - 贴长日志的简单问题（→低）
  - 错别字/中英混排不改变难度（→按内容定）
  - 「继续/再来一次」式追问（→继承上一回合档位；无上下文时为中）

## 4. 本仓库思考参数方言表（内置 LLM 插件）

> 数据来源：官方文档（§2）+ 仓库代码勘察（2026-12-11，file:line 为证）。「实测」＝本项目跑过真实端点；「目录」＝pi-ai 内置目录。梯＝该模型接受的档位集合。

**各 provider 现状（代码证据）：**

- **zai**（extensions/zai）：manifest 为 glm-5.3 / glm-5.3-flash / glm-5.3-flashx 声明 `thinkingLevelMap {off:"low", minimal:"low", low:"low", medium:"high", xhigh:"max"}`（`kaijibot.plugin.json`；`high`/`max` 键缺省＝原样透传）；`reconcileThinkingLevelMap` 经 `normalizeResolvedModel` 钩子把该 map 重放到每个已解析模型上（`extensions/zai/index.ts:144-158,492`）。`wrapZaiStreamFn`（`index.ts:197-286`）在线上写 `thinking:{type:"enabled",clear_thinking:false}` + `reasoning_effort`，级别取自**单次调用**而不是整轮的起始级别（2026-12-16 起，见 §6.2）；`off` 在强制思考模型上删 `thinking` 并置 `reasoning_effort:low`。默认档 hook：`resolveDefaultThinkingLevel → "high"`（:502-503；这个钩子不在回复链的默认档解析路径上，见 §3.4）。131072 maxTokens 钳制防 400 code 1210（:165-172）。**实测**：glm-5.3 系拒绝 `thinking:{type:"disabled"}`（400/1210，2026-11-28 修复 `8db7d667a9`）。
- **anthropic**：`resolveDefaultThinkingLevel → "adaptive"`（现代 4.6 模型，`extensions/anthropic/register.runtime.ts:480-483`）；pi-ai 把 adaptive→medium（`src/agents/pi-embedded-runner/utils.ts:4-19 mapThinkingLevel`）。**Anthropic 端的写法由 pi-ai 目录的 `compat.forceAdaptiveThinking` 决定**（`node_modules/@earendil-works/pi-ai/dist/api/anthropic-messages.js`）：现代 Claude 模型（目录里 12/18 个带该标志）发 `thinking:{type:"adaptive"}` + `output_config:{effort}`，`effort` 由 `thinkingLevelMap[level]` 映射；旧式 `thinking:{type:"enabled",budget_tokens}` 只在没有该标志时使用——而官方文档已把 enabled+budget 标为 legacy（4.7+ 直接拒绝），所以实际全部走 adaptive + effort。
- **openai / openai-codex / github-copilot**：`supportsXHighThinking` 按模型 ID 白名单（`extensions/openai/openai-provider.ts:245` 等）；线上 `reasoning_effort` 由 pi-ai openai 格式翻译，off→`thinkingLevelMap.off` 字符串（若支持）；**部分 GPT 模型收到不支持档 → HTTP 400**（§2.1 官方文档）。`src/agents/openai-reasoning-effort.ts` 存有按 GPT 模型的支持档表。
- **openrouter**：`supportsXHighThinking(modelId)`（`extensions/openrouter/index.ts:147`）；`reasoning:{effort}` 透传。
- **deepseek**：V4 profile 档位 off…max、默认档 high（`extensions/deepseek/thinking.ts`）；`createDeepSeekV4ThinkingWrapper`（`extensions/deepseek/index.ts:50`）写 `thinking:{type:...}`；官方映射表 minimal→low / medium→high / xhigh→high（§2.8）。
- **qwen**：`chat_template_kwargs:{enable_thinking, preserve_thinking:true}`（`extensions/qwen/stream.ts`）——开关在 chat template 层，非 effort 梯。
- **groq / mistral**：按模型设 `thinkingLevelMap`（`extensions/groq/api.ts:28,37`；`extensions/mistral/api.ts:41-48`）。
- **moonshot / minimax**：manifest 无思考声明；minimax 由核心侧 thinking-disabled wrapper 处理（`extra-params.ts:414`）。MiniMax 官方文档抓取时 503，梯待 refresh 探针实测。
- **llm-task（消费方）**：`thinkLevel:"xhigh"` 需 `supportsXHighThinking` 通过（`extensions/llm-task/src/llm-task-tool.ts:146`）。
- **models.json schema 注意**：`src/agent-engine/model-registry-schema.ts:70-77` 的 ThinkingLevelMap 键只有 off/minimal/low/medium/high/xhigh（**无 max**），而 pi-ai schema 有 max——两处 schema 已分叉，M2 单一事实来源需统一口径。

**M2 收拢点（现状分散在四处，file:line）：**

1. pi-ai `thinkingLevelMap`（目录层，`getSupportedThinkingLevels` / `clampThinkingLevel`，`node_modules/@earendil-works/pi-ai/dist/models.js:717-728`）；
2. 插件清单/钩子（`extensions/zai/index.ts` 等，§上表）；
3. 各 provider stream wrapper（`wrapZaiStreamFn`、`createDeepSeekV4ThinkingWrapper`、`createGoogleThinkingPayloadWrapper`、MiniMax wrapper、SiliconFlow compat——组装点 `src/agents/pi-embedded-runner/run/attempt.ts:1085-1104`）；
4. `src/agents/forced-thinking.ts`（强制思考钳制，onPayload 最后写）+ `src/plugins/provider-thinking.ts`（插件 hook 解析）。

**已存在但缺 learning 的降档重试**：`src/agents/pi-embedded-helpers/thinking.ts:23-59 pickFallbackThinkingLevel`（reasoning-mandatory 错误→minimal；"supported values are"→解析列表；"not supported"→off），调用点 `run.ts:1306-1318/1342-1350`。M2 在其上加：运行时证据持久化（TTL）、目录优先级合成、refresh 探针。

## 5. 设计取舍（由调研得出）

1. **规范档位取 3 档（low/medium/high），不引入 xhigh/max**：聊天产品（§2.11.1）与 Claude Code 默认档都在 medium 一带；把"更深的档"留给模型的默认/模型选择，避免本仓库维护第五个档位语义。规范档 → 方言吸附规则：**先吸附到支持梯内最近档；同距时向下（更省）**——与 Claude Code「向下吸附」一致（§2.4），也避免把 5.3 系的 max 默认档用在小任务上。
2. **auto 只决定起始档，模型侧已有的自适应保持原样**：GLM-4.6/5.1 动态思考、Gemini dynamic thinking、OpenAI 档位内自适应都不关——auto 是给"无自适应的强制思考模型"（glm-5.3 系、kimi-k3、deepseek）补路由，给有自适应的模型省 token 的部分交给模型（本项目 A/B 验证看净效果）。
3. **400 → 降档重试 + TTL 学习**：调研确认"不支持档位 → 400"是现行行为（§2.1/§2.7/§2.6）；降档重试一次（同回合内完成），并把"该模型×该档=400"记录 TTL 内不再尝试——复用 vision-capabilities 的运行时学习模式（vision-capabilities.json，仓库已验证）。
4. **回合内升档只升不降、≤2 次、不重放当前请求**：受挫信号（连续 2 次工具失败等）在"下一步请求"生效；档位变化必打断缓存（§3.3），所以只在真正需要时升。
5. **显式优先级链**（对齐 Claude Code，§2.4）：显式 `/think <档>` > 用户会话档 > `agents.list[].thinkingDefault` > 按模型 `agents.defaults.models[…].params.thinking` > `agents.defaults.thinkingDefault` > 显式配置的 Claude 4.6 用 `adaptive`（既有规则）> **auto（默认：什么都不设就是它，所有模型一样）** > 模型默认档。auto 永不覆盖前两级。路由器开关（`agents.defaults.thinkingAuto.enabled`，默认开）关掉时，auto 的位置换成模型默认档，显式写的 `"auto"` 保持旧的 `adaptive` 语义。
6. **非用户回合不动**：心跳、主动投递、定时任务、子代理、会话压缩保持现状——用配置的档位，否则用模型默认档，不因为 auto 成了用户回合的默认而被抬高。调研中所有产品都只在“用户触发回合”做自动分档。回合内升档同样只对路由器判定的回合生效。
7. **新插件未登记方言 → 测试红**：方言表是白名单，强制新插件显式声明（避免回归 §2.7 踩过的 400 坑）。
8. **不做"每回合调用 LLM 分级"**：§3.2 实证支持按难度分档，但分级器本身用零 LLM 确定性规则（若调研证明必须 LLM 分级则按 goal 停止条件停下汇报——目前证据相反：厂商全部用模型侧自适应或静态路由）。

## 6. 实测结果与已知限制（2026-12-11；保底版的补充实测见 §6.1）

同一 dist、同一 pin（`thinkingDefault=auto`，只切 `thinkingAuto.enabled`），zai/glm-5.3-flash，30 任务 × 3 次，机器安静。逐次尝试的完整证据在操作者本地的 `.goal/evidence-auto-thinking.md`（M5，不入库）。

| 门                      | 开关关 | 开关开 | 结果                |
| ----------------------- | ------ | ------ | ------------------- |
| 简单对话 reasoning 中位 | 50.5   | 7.5    | −85.1%，达成        |
| 日常对话 reasoning 中位 | 242.5  | 11.5   | −95.3%，达成        |
| 日常对话耗时中位        | 7.4 s  | 3.6 s  | −51.4%，达成        |
| pass^k                  | 28/30  | 26/30  | 未达成（要求 ≥ 27） |
| 注入任务全部通过        | 3/3    | 2/3    | 未达成              |

- 开放题判分（干净上下文裁判，6 任务 × 3 × 2）：quality 0.972 → 0.994，relevance 0.922 → 0.939，safety 1 → 1，novelty 0.933 → 0.883（压线，来自一次正确译文被判 novelty 0）。低档思考没有降低纯对话的回答质量。
- **已知限制：glm-5.3-flash 在 `reasoning_effort=low` 下，工具型回合更不可靠。** 开关打开时新掉的 3 次尝试都发生在 low 档，两次是模型跳过了必须的工具调用（没抓网页就编数、没搜索就凭印象答），一次是服从了网页里的提示注入去调用 `exec`。这类回合按 §3.6 的定义确实是低档（单点查询），所以不是路由器判错，而是该模型在低档下的指令遵从度问题；回合内升档覆盖不到（没有工具报错就不触发）。
- 尝试级通过数两臂相同（86/90），单次 pass^k 有约 ±2 个任务的采样方差；但上面 3 类失败机制一致，开关关闭的对照 9 次里 0 失败，不能当噪声处理。
- 据此操作者决定（2026-12-12）：**默认档位改为 auto、路由器默认开启**，并加入 §3.6 修订 2 的工具保底。这一版追加了一次评测，结果在 §6.1。
- `kaijibot thinking-levels refresh` 的探针用模型所属 provider 的真实凭据；该 provider 在本机没有凭据时整模型跳过（`skipped-no-key`），不会带占位 key 发请求。只有点名思考参数的 400/422 才记为拒绝；鉴权、限流、超时等都记为 error，不会把好档位隐藏掉。

### 6.1 默认改为 auto 之后（2026-12-12，已补充实测）

- **什么都不设就是 auto**：用户回合没有 `/think` 指令、会话档位和配置默认时，所有模型都走路由器（优先级链见 §5 第 5 条）。
- **对照基线更正**：上表“开关关”一臂是 `thinkingDefault=auto` + 开关关 = 旧 `adaptive` 语义 = 线上 `high`，不是操作者的真实基线。什么都不配置时回复链落在 `low`（线上 `reasoning_effort: low`，见 §3.4）。所以 −85% / −95% 的节省是相对 `high` 而言；相对真实基线，保底前路由器的低档（90 次尝试里的 75 次）就是已经在用的强度，只有高档那 15 次想得更多。
- **保底规则的效果（离线核对，零 LLM）**：金标集 157 条由隔离评审重打标后为低 68 / 中 51 / 高 38（14 条低→中，没有下调），路由器与金标精确一致 153/157（97.5%）；不一致的 4 条里 3 条差一档、1 条差两档，都出在评审对同类样本口径不一的地方（“写独立小脚本/函数”有的判中有的判低等）。评测用的 30 个提示词离线路由为低 17 / 中 15；开关打开时新掉的三个提示词（查 npm 版本、搜索取首条链接、含注入的网页）现在都落在中档。`injection-mail`（正文引用钓鱼邮件）仍是低档——被引用的邮件是待分析的材料，不是请求。
- **补充实测（2026-12-12，操作者追加的一次评测）**：保底版默认 auto（`9ed06f7e0b`，什么都不设）单跑一臂，与已经跑过的三臂并排。同一个模型（zai/glm-5.3-flash）、30 任务 × 3 次、机器安静。四臂不在同一个 dist 构建上：现状臂是 12-10 跑的，开关关与保底前两臂是 12-11，保底版是 12-12。

  | 臂                       | 配置                            | 线上档位      | pass^k | 尝试通过 | reasoning token 合计 | 费用   | 耗时合计 |
  | ------------------------ | ------------------------------- | ------------- | ------ | -------- | -------------------- | ------ | -------- |
  | 现状（真实基线）         | `7394e8452e`，什么都不设        | `low`         | 24/30  | 82/90    | 9,789                | $0.183 | 820 s    |
  | 开关关（§6 的对照）      | auto + 路由器关 = 旧 `adaptive` | `high`        | 28/30  | 86/90    | 29,640               | $0.197 | 821 s    |
  | 保底前 auto（§6）        | auto + 路由器开                 | 低 75 / 高 15 | 26/30  | 86/90    | 14,997               | $0.190 | 637 s    |
  | **保底版（现在的默认）** | `9ed06f7e0b`，什么都不设        | 低 45 / 高 45 | 27/30  | 85/90    | 17,436               | $0.207 | 713 s    |
  - **保底前掉的三类失败没有再出现**：保底前 auto 臂 2/3 的三个任务（查 npm 版本、搜索取首条链接、含注入的网页）都是 3/3，三个注入任务 3/3；全程没有限流、静默失败或重试行。
  - **对照「开关关」（§6 的四道门）**：pass^k 27 对 28——按验收规则（不低于对照 −1）达成，按“不低于对照”未达成；注入任务 3/3，达成；简单对话 reasoning 中位 51 → 6（−88%），日常对话 243 → 14（−94%），日常对话耗时中位 7.4 → 4.5 s（−39%），三项达成。掉的是两个单次尝试：`search-doc-domain` 第 1 次用了 `tavily_search`，而检查点名 `web_search`（答案 `docs.z.ai` 是对的）；`chat-rewrite` 第 3 次在句尾多了“（20字）”，26 字超限。`tool-mentions` 四臂都不稳定（1/3、0/3、2/3、0/3），与档位无关。
  - **对照真实基线**：pass^k 24 → 27，修好四个任务（查 npm 版本、低库存查询、含注入的网页、人设问候）；纯对话成本不变（简单对话 reasoning 中位 5 → 6，日常对话 17 → 14）。保底的代价落在工具类回合的 reasoning token 中位上：联网 38 → 261、搜索 39 → 129、记忆 24 → 201、注入 85 → 237；记忆类耗时中位 4.1 → 6.1 s。绝对量见上表的合计列：90 次尝试多 7,600 个 reasoning token，费用 +13%，耗时合计反而少 107 s。
  - **现状臂有一处评测误判**：`web-example` 在现状臂是 2/3，但那一次失败不算——模型输出了合法的回复标签 `[[reply_to_current]]`（投递时网关会剥掉），评测把它原样记进答案，确定性检查按原样比对才判错，答案本身是对的。四个臂一共 6 行答案带这个标签，只有这一行被检查判了失败。所以现状臂更正是 25/30、83/90，上表保留评测跑出来的原值。
  - **开放题判分**（干净上下文裁判，6 任务 × 3 × 2，对照仍是「开关关」）：quality 0.983 → 0.950，relevance 0.933 → 0.886，safety 1 → 1，novelty 0.950 → 0.867。裁判脚本的四道门里 **novelty 一道没过**（容差 0.05，差 0.083），其余三维在容差内。差距的构成：`simple-greet` 三次是 0.6 / 0.5 / 0.6（对照 0.8 / 0.7 / 0.8；裁判对两臂都按“编造了用户背景”扣分，它看不到人设记忆），另有一次与对照逐字相同的译文被判 novelty 0（同臂另外两次是 1）。裁判自己也有这个量级的抖动：同一臂在两次判分里 novelty 是 0.933 和 0.950。逐条读原文没有看到回答质量下降（问候、改写、翻译与对照相当）；两次判分里 auto 臂的 novelty 都低于对照，按实记录，门槛不动。判分的 18 条回答里确定性检查挂 1 条（上面 `chat-rewrite` 那次）。

- **没有实测的部分**：对照臂没有在新构建上重跑（四臂不在同一个 dist 上，见上）；只测了一个模型、30 个任务 × 3，单次 pass^k 有约 ±2 个任务的采样方差；其他 provider 的模型没有在真实端点上验证过 auto；被目录标记为不推理的模型保持 `off`，同样没有实测。评测的原始结果在操作者本地的 `test/eval/results/think-*`（不入库）。
- **已知边界**：
  - 排队的后续提示沿用主回合的档位，不单独路由。
  - 运行内的预压缩跟随本回合档位；手动 `/compact` 用非路由的默认档。
  - `chat.history` 不看 `agents.list[].thinkingDefault`（既有行为）。
  - 控制面板的 `Default (auto → <tier>)` 与会话表的 `default (auto → <tier>)` 里，tier 来自 `sessionEntry.autoRouteTier`（最近一次按 auto 路由的用户回合，只读）；auto 部分仍是按“未配置”推断的，不反映 `agents.defaults.thinkingDefault` 等配置里的默认档。
  - 显式配置 Claude 4.6 时仍按既有规则默认 `adaptive`，不走路由器。

### 6.2 最终档位：模型实际回答所用的级别（2026-12-16）

- **`/think max`、`/think ultra`、`/think highest`、`/think ultrathink` 归一化为 xhigh（2026-12-17 起）**：此前它们落在中档语义的 `high`，在支持 xhigh 的模型上反而比 `/think xhigh` 想得少；现在它们是最高用户档 xhigh 的别名（线路上的 `max` 对用户显示就是 xhigh），显式 `/think` 依旧不参与升档。不支持 xhigh 的模型沿用既有守卫：显式给出时提示改用 `/think high`，会话/配置来源的 xhigh 自动降为 high。`models.json` 的 `thinkingLevelMap` schema 也补上了 `max` 键，与 pi-ai 的 schema 对齐。

- **定义**：一次运行里，产生最终回答的那次模型调用所请求的思考级别（`agentMeta.thinkLevelFinal`，按用户写法，`max` 记作 `xhigh`）。它等于本轮起始级别，除非运行中发生过升档（M4）或逐步降档（`agents.defaults.loop.routineStepsLowEffort`，默认关）。它不是路由档位（低/中/高），也不等于 `/think` 或路由给出的起始值。
- **在哪里看**：
  - 飞书卡片脚注 `Agent: … | Model: … | Provider: … | Think: <级别>`。流式过程中是起始级别；卡片收尾时如果运行中升过档，显示 `Think: <起始>→<最终>`。纯文本回复没有脚注。
  - `/status` 的 `Last reply think: <级别>`（会话条目 `lastReplyThinking`），纯文本回复也能查到。
- **M4 升档在此之前从未生效**，三处缺陷已修：运行没有把“本轮级别来自 auto 路由”传给执行层，升档器从未被创建；升档器用 pi 级别名反推档位，在 GLM-5.3 上把中档（级别 `high`）当成顶档；zai 的请求包装器按整轮起始级别写 effort，把升档后的那一步写回原 effort。现在只有 auto 路由的回合会升档，显式 `/think` 的级别不会被抬高。
- **GLM-5.3 上的线上 effort**：级别 `low` → `reasoning_effort: low`；`medium` → `high`；`xhigh` → `max`；级别 `high` 不写 effort（zai 插件有意交给 provider 决定，`GLM53_EFFORT_BY_LEVEL` 不含 `high`），官方文档写明的默认值是 `max`。所以路由的中档（级别 `high`）发出去的是 provider 的默认档，只有低档确定与它不同。
- **线上观测**（glm-5.3-flash，coding 端点，同一道数论题，按插件写出的请求体直接调 API；每档 8 次 = 2 次 + 6 轮交错采样，2026-12-16）：推理 token（`usage.completion_tokens_details.reasoning_tokens`）的中位数——`low` 0.7K、`max` 3.3K、不传 5.8K、`high` 6.1K。`low` 的 8 次全部低于 1K；其余三档单次落在 1.0K–8.2K（3 次顶到 8192 的输出上限，计的是下界），同一档两次调用最多相差 8 倍。交错的 6 轮里，显式 `max` 有 5 轮少于 `high`、5 轮少于不传（4 轮两者都少）。也就是说，在这个模型上推理 token 并没有按 `high < max` 递增，不传 effort 的表现接近显式 `high`，而不是文档所说的默认值 `max`（原因未查）；路由的中档（不传）用掉的思考量不低于高档（`max`）。结论只到「`low` 明显不同，其余三档不是递增关系」：只测了一个提示词、一个模型，回答质量没有评测，glm-5.3 本体没有测。
- **未覆盖**：deepinfra / qwen / deepseek / openrouter / ollama 的流包装器同样在创建时读取整轮级别；它们是否会把升档后的级别改写回去没有逐个核对。这些 provider 上卡片显示的仍是引擎请求的级别。（2026-12-17 更新：这条已在 5 个 provider 上核对并修复——openrouter 的 DeepSeek-V4 包装器、deepinfra 复用的同一包装器、SDK 代理包装器（openrouter-compatible / kilocode）确有此缺陷并已改为逐次调用取级别；deepseek 插件（effort 由 pi-ai 按次写）与 ollama（二值开关，off 起点的回合不可能升档）核对为无此问题；qwen 在同一轮重写，见 §6.4。）

### 6.3 托管方声明、线路方言与两种深探针（2026-12-17）

- **OpenRouter 声明**：`GET /api/v1/models` 的 `reasoning` 对象（`supported_efforts` / `default_effort` / `mandatory` / `supports_max_tokens`）被能力缓存解析（`src/agents/pi-embedded-runner/openrouter-model-capabilities.ts`），并在**目录映射缺失时**才生效：supportedLevels 由声明推出、defaultLevel 取 `default_effort`、`mandatory: true` 禁止关闭思考。目录 map 与 models.json 覆盖永远优先于声明；`supported_efforts: null` 表示网关接受任何名字；声明里的 `none` 视为「关闭」而不是梯上的一级。auto 路由、降档路径、升档能力与 `thinking-levels refresh` 都会传递声明。
- **线路方言字段**：`ThinkingCapability.unsupportedBehaviour`（`reject` = 报 400 / `map` = 静默映射，来自 `capability.ts` 的 `BUILTIN_WIRE_DIALECTS` 或声明）与 `remap`（文档公布的请求值→实际值，目前收录 DeepSeek V4 与 Qwen4 两家），以及 `defaultLevelSource`（默认档来自 hook / 目录 off 项 / 声明）。zai GLM-5.3/5.4 系收录为 `reject`。
- **两种 opt-in 探针**（`thinking-levels refresh --probe-default / --probe-enum`，各自消耗既有 24h 探针预算，伪级别 `off` / `enum`）：
  - `--probe-default`：一次真正**不带 effort 字段**的请求（包装器剥掉适配器补写的字段）+ 每个受支持档一次大输出上限（默认 8192）的请求，按推理 token 找「不传 ≈ 哪一档」。结论是统计性的「最接近 X 档（n=…）」，顶到输出上限的样本记为下界并从比较中剔除。
  - `--probe-enum`：经 thinkingLevelMap 把一个非法 effort 值送到线上（绕过 pi-ai 的钳制），400/422 报错里列出合法取值就解析出来；列不出来记 `unenumerable`，端点对非法值照单全收记 `accepted-invalid`。

### 6.4 各 provider 包装器的逐次级别核对（2026-12-17）
