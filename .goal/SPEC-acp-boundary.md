# ACP 边界：厂商智能体只在会话层 · 进化心跳不值得就静默（2027-01-02）

> 状态：**完成**（2027-01-02 晚立项并完成；代码在 `8be314ad` 之上的工作树里，等操作者的提交指令）。
> 来源：操作者当晚报的两件事，与随后的三项选择（第 2 节）。证据在 `.goal/evidence/acp-boundary/`。
> 它改动了 `.goal/SPEC-antigravity-quota.md`（「机器人配置在厂商上」那一读法）与 `.goal/SPEC-model-picker-vendor.md`（§3.4 机器人页「默认运行在」），两份规格各加了一行后续说明。

## 1. 查清的事实

- **机器人页**：「默认运行在」写进配置是成功的（生产上 λ汪汪λ 当时带着 `runtime: { type: "acp", acp: { backend: "antigravity" } }`，它的飞书私聊确实跑在 agy 上）；下面「提供商 / 模型」两个下拉与概况页签的「模型」一行读的都是机器人自己的 `agents.list[].model`，界面上没有第二处显示 `runtime`——「不刷新」是设计缺口，不是写入失败。
- **认知层与 runtime**：洞察的生成与推送、画像提取、记忆整理、会话小结都直接调模型 API（`src/cognitive/evolution/standalone-generate.ts`，模型取机器人自己的），不经过智能体循环；经过智能体的只有技能进化那次心跳。群聊与定时任务本就留在 KaijiBot（`resolveAcpConversation` 只对一人对话生效）。机器人级默认真正改变的是：这个机器人的每段私聊 / 对话页会话从第一句起跑在厂商的智能体上，**这些会话的心跳（含进化心跳）也跑在厂商上**。
- **「每句话都跟一条技能进化」**：厂商的智能体内部读文件、跑 shell、搜网页都记作工具调用（当天会话里四条实质消息分别是 4 次读文件、8 次读文件、10 次网页搜索……），`src/cognitive/evolution/hard-trigger.ts` 的 ≥3 次就触发进化信号；心跳跟着会话跑在厂商上（`src/auto-reply/reply/heartbeat-reply.ts`）；心跳提示词（`src/infra/heartbeat-events-filter.ts`）写着「无论哪种情况，都必须输出一段自然语言回复给用户」，厂商又没有 `evaluate_skill_evolution`，只能照办——7 分钟里 3 次「主人，刚才系统触发了一条技能进化提示，我评估了一下……不值得保存」，每条都发到了飞书，还各花一次厂商额度。runner 还有意不让进化信号的 `HEARTBEAT_OK` 被当作静默（怕信号被吞），所以光改提示词不够。

## 2. 操作者的决定（2027-01-02，三问三答）

1. **机器人级默认：移除并清理。** 机器人只能默认 KaijiBot 自带 API key 的模型；核心不再读 `agents.list[].runtime` 决定一段会话跑在哪；生产上 λ汪汪λ 的这条设置删掉。理由（操作者原话）：洞察要在我们自己的项目里跑，不能出到 Antigravity，所以只有会话层才能切过去，更符合 ACP 的边界。
2. **系统轮次（心跳 / 进化信号 / 定时任务）在已切到厂商的会话里：保持现状**，跟着会话走。
3. **进化心跳「不值得也回一句」：改成不值得就静默。**

## 3. 做了什么

- **核心**：`resolveAcpConversation` 只剩 `switched`（`src/acp/control-plane/agent-default.ts`）；删掉 `resolveAgentAcpRuntimeDefault`、`isAcpConfiguredAgentConversation`、`startAcpSessionForConfiguredAgent`（同文件）、`isAcpConfiguredAgent`（`src/acp/policy.ts`）、`/model` 指令里的 `botRunsVendorAgent` 分支（`directive-handling.*`）；`kaijibot agent` 命令只接会话已有的会话，不再起（`src/agents/agent-command.ts`）。协议里 `conversation` 的 `"configured"` 字面量保留（给 v2027.1.2 的客户端），网关不再答它。`agents.list[].runtime` 这个键**保留**：它是 OpenClaw 时期 `bindings` 里 `type: "acp"` 绑定的默认值（`acp-configured-binding-consumer.ts`），与机器人自己的会话无关——所以没有加「加载时警告」（选项里那句写早了），只改了配置帮助文案（`src/config/schema.help.ts`，基线已重生成）。
- **进化心跳**：提示词改为「值得 → 调工具再说；不值得 / 没有这些工具 → 只回 `HEARTBEAT_OK`」（中英），首句不变（显示规则靠它认）。判断点因此挪到了调用工具之前（审查时补记，操作者知情）：旧提示词第一步无条件调 `evaluate_skill_evolution`，而这个工具一被调用就生成并保存技能（生产记录 46 次调用里 39 次带保存路径），「不值得」只是事后的一句话；现在一眼不值得的模式不再生成、保存技能。这与 AGENTS.md 一直写的流程（不值得 → 忽略信号）一致；`src/infra/heartbeat-runner.ts` 不再把进化信号的 `HEARTBEAT_OK` 还原成消息发出去。
- **界面**：机器人页去掉「默认运行在」（`ui/src/features/system/bots/BotsModelTab.tsx`，两条 i18n 键删除）；对话页的厂商分支只剩「切过去的会话」（`ui/src/rpc/acp.ts`、`picker-options.ts`、`BotPage.tsx`、`use-vendor-conversation.ts`）；模型保存不再碰 `runtime`，配置里残留的原样留着。
- **文档**：`AGENTS.md`（ACP 一节、消息流、配置、进化一节）、`docs/tools/acp-agents.md`、`docs/web/control-ui.md`、`docs/ACCEPTANCE.md`（§2 加 Silence 行与反向一条，§11/§12 的「配置在厂商上」改为 Legacy config）。

## 4. 验证

见文末「验证记录」。

## 5. 留着的（操作者知情）

- 已切到厂商的会话里，厂商轮次仍会按它自己的工具调用触发进化信号，并花一次厂商心跳——这是第 2 项「保持现状」的直接后果。提示词让没有工具的智能体只回 `HEARTBEAT_OK`，所以不再出声，但那一次厂商轮次的额度照花。要省掉它，就是「厂商轮次不发进化信号」（曾作为选项，未选）。
- 已登录态的「先读后搬 → 搬过去」浏览器路径仍只有单测覆盖（上一目标留下的）。
- 后续（2027-01-02 晚，操作者同一天定）：进化闸门从 3 次工具调用改为 6 次并做成配置键 `cognitive.evolution.minToolCalls`，「不值得」的静默由 runner 在进化审计日志里留一条 `evolution_signal_dismissed` 记录——见 `.goal/SPEC-evolution-gate-record.md`。上面第 1 条的「花一次厂商心跳」因此少得多（读几个文件的回答不再过闸），但过了闸的仍在。

## 验证记录（2027-01-02，证据在 `.goal/evidence/acp-boundary/`）

先红后绿，红在实现之前：

| 步骤                                                   | 文件                         | 结果             |
| ------------------------------------------------------ | ---------------------------- | ---------------- |
| 边界（红）：`agent-default.test.ts` 以新规则改写后先跑 | `red-agent-default.txt`      | 4 失败 / 8 通过  |
| 静默（红）：新提示词用例 + runner 静默用例先跑         | `red-evolution-prompt.txt`   | 2 失败 / 24 通过 |
| 边界（绿）                                             | `green-agent-default.txt`    | 12 / 12          |
| 静默（绿）                                             | `green-evolution-prompt.txt` | 20 / 20          |

门禁（最终树）：`pnpm tsgo` 0、`pnpm lint` 0 警告 0 错误、`pnpm format:check` 0、`pnpm check` 干净（terms red line `hits=0 (limit 0)`）、`pnpm check:ci` 9/9（基线、文档路径、文档链接 2793 / 0 断）、`pnpm build` 成功。

车道：

| 车道                                                                                                                                                         | 文件 / 测试                                                                                                                                                                                                                                                              | 证据                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| 完整 `pnpm test`（13 分片）                                                                                                                                  | 全部 exit 0（unit 335 / 4089，boundary 8 / 64，bundled 1 / 67，runtime-config 127 / 958，plugin-sdk 49 / 278，acp 34 / 333，plugins 112 / 1010，shared-core 41 / 371，extensions 434 / 4020，gateway 245 / 2628，commands 214 / 1413，infra 317 / 3613，hooks 22 / 252） | `full-suite.txt`、`full-summary.txt` |
| 界面 `pnpm test ui`                                                                                                                                          | 148 / 1363                                                                                                                                                                                                                                                               | `lane-ui.txt`                        |
| `src/auto-reply`（不在 13 分片里；第一轮 `lane-auto-reply-1.txt` 两条 bypass 用例失败，是测试夹具写错——mock 对任何会话键都答「已切换」，改对后整条车道复跑） | 179 / 1788                                                                                                                                                                                                                                                               | `lane-auto-reply-2.txt`              |
| `src/agents`（`agent-command.ts` 改过，不在 13 分片里）                                                                                                      | 598 / 5745（15 跳过）                                                                                                                                                                                                                                                    | `lane-agents-1.txt`                  |

真模型（`KAIJIBOT_LIVE_TEST=1 pnpm test src/cognitive/evolution/evolution-heartbeat-live.test.ts`，单独跑，两轮）：6 / 6、6 / 6。这一轮给套件**加了**两条用例（原有四条的断言一字未动）：不值得的模式（3 次工具调用、改一处错别字）→ 只回 `HEARTBEAT_OK`、零工具调用；没有进化工具、只有厂商自己的工具（`read_file` / `web_search`）→ 同样只回 `HEARTBEAT_OK`，连厂商的工具也没调。「静默」用交付路径自己的 `stripHeartbeatToken` 判（`heartbeat` 模式、默认 300 字），即 runner 真的不会发出去。原有四条在新提示词下照旧：值得的信号仍调 `evaluate_skill_evolution`，工具结果之后仍用自然语言回用户、不含 `HEARTBEAT_OK`。证据 `live-evolution-heartbeat-1.txt`、`live-evolution-heartbeat-2.txt`。

生产：没有写。网关日志显示操作者当天 17:11:01 自己在控制界面把 λ汪汪λ 改了回去（`config.patch write actor=kaijibot-control-ui`，随后热重载 `agents.list`），只读核对配置里已没有任何 `runtime`。那段对话的 agy 会话可能还开着，到网关重启或在那段对话里发 `/model zai/glm-5.3-flash` 为止。

未做：真浏览器。机器人页去掉一个字段、对话页厂商分支收窄，只有单测覆盖。

## 审查记录（2027-01-02，操作者：「提交，然后你审查一遍本会话做的内容有没有不合理的地方」）

五个原子提交之后重读全部改动（`ff790ff0` 核心、`d39af1f4` 进化静默、`b271aa8c` 界面、`51da72c6` 文档、`a481c54b` 规格与证据）。找到并修掉的：

| 发现                                                                                                                                                                                                                                               | 性质                                                                                                                          | 处理                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 已切到厂商的对话在网关重启后没有活的会话；此时在对话页点开厂商那格，走探针把会话拉起来——但不带这段对话切过去的模型，而探针结束时会话被保留。对话从此跑在厂商的默认模型上，界面显示的还是切过去的那个                                               | 上一个目标留下的缺陷（探针路径起会话没带模型），不是这次引入的；红色确认（`red-backend-models-revive.txt`：1 失败 / 11 通过） | `startConversationAcpSession` 统一从会话记录取模型，不管谁起会话；目标后端不是对话切过去的那个时不带（另一条用例钉住）。acp 车道 34 文件 / 335 通过（`lane-acp-2.txt`）                                                                                    |
| `docs/gateway/protocol.md` 还把 `conversation: "configured"` 写成现行行为；§11 的范围行「a bot configured to run on…」；系统页方法表把 `acp.backends` 挂在机器人节下、注释说是为「默认运行在」；四处注释说「已切换的对话在第一条消息之前没有会话」 | 这次改漏的残留与不准确的注释                                                                                                  | 逐处改正：协议文档写明只有 `switched`、`configured` 只为 v2027.1.2 客户端保留字面量；范围行改为「切过去的对话」；`acp.backends` 从机器人节移出（它属于对话页的选择器）；注释改为「网关重启后、下一条消息或 `/model` 之前没有活会话」（切换本身就会起会话） |
| `agent-default.ts` 里 `\|\| cfg.acp?.backend` 这一段走不到                                                                                                                                                                                         | 死代码                                                                                                                        | 随上一条一起去掉                                                                                                                                                                                                                                           |
| 判断点挪到调用工具之前（见 §3）                                                                                                                                                                                                                    | 是有意为之，但提交前没向操作者点明                                                                                            | SPEC 写明，汇报时说明                                                                                                                                                                                                                                      |

没有改、留着的（已向操作者说明）：

- `kaijibot agent` 命令与 OpenAI 兼容接口上的已切换对话，重启后不会把厂商会话拉起来（改动前后都如此：旧的 `startAcpSessionForConfiguredAgent` 只服务「配置在厂商上」的机器人）——那条路径落到嵌入式循环，而记录里的 `providerOverride` 指向的是后端名。
- 厂商自己的模型（Gemini）对新提示词的服从没有实测：真模型两轮都是 GLM，且代操作者登录不被允许。
