# 进化：机器闸 3 → 6（可配置）· 不值得就静默但留记录（2027-01-02）

> 状态：**完成**（2027-01-02 晚立项并完成；与 `SPEC-session-running-state.md` 同一轮，证据在 `.goal/evidence/evolution-gate-record/`）。
> 来源：操作者当晚的话——「进化就通知，不进化不通知，但是会在机器里留下记录。这个机器闸是 ≥ 三次工具调用，我觉得可以把这个改为 6 次（或者你有更好的建议）」。它是 `.goal/SPEC-acp-boundary.md` 第 3 项（不值得就静默）的后续。

## 1. 查清的事实

- **判断点在哪**：是否值得做成技能，一直是心跳里智能体（大模型）的判断，机器只数工具调用。上一轮（ACP 边界）把判断挪到了调用工具之前——旧提示词第一步无条件调 `evaluate_skill_evolution`，而这个工具一被调用就生成并保存技能（生产记录 46 次调用里 39 次带保存路径）。操作者问「不值得就静默现在是机器判断是否值得？」——不是。
- **闸门 3 太松**：厂商的智能体内部读文件、搜网页都记作工具调用，一条实质回答就 4–10 次；KaijiBot 自己的回答多数也过 3。于是几乎每条消息后面都跟一次进化心跳（花一次模型轮次）。
- **静默没有痕迹**：上一轮的静默只是 runner 把 `HEARTBEAT_OK` 当作无声，不进化的时候什么都不留下——操作者要的是「在机器里留下记录」。

## 2. 做了什么

- **闸门**：新叶子模块 `src/cognitive/evolution/min-tool-calls.ts`（`DEFAULT_EVOLUTION_MIN_TOOL_CALLS = 6`、`resolveEvolutionMinToolCalls(config)`、`reachesEvolutionSignalThreshold(toolCount, config)`），硬触发、`after-turn.ts`、嵌入式循环自己的那一眼三处都读它；配置键 `cognitive.evolution.minToolCalls`（整数 1–100，缺省或不是可用整数一律按 6；五处改动 + 基线重生成）。为什么取 6：操作者给的数，我的建议是照取并做成配置键。它只挡得住一次查询和两三步的小事——厂商智能体读几个文件仍会过闸（当天记录的四条实质回答是 4、8、10 次工具调用），所以闸门不是让厂商会话安静下来的办法，安静来自心跳里的静默；要再收紧改配置即可，不必发版。
- **记录**：`src/cognitive/evolution/signal-record.ts`——`recordEvolutionSignalDismissed` 往进化审计日志（`cognitive/evolution/audit.jsonl`，`AuditLog` 轮转）写一条 `operation: "evolution_signal_dismissed"`、`outcome: "skipped"`、`actor: "heartbeat"`、`target: <会话键>`，`metadata` 带信号原文、从原文里读出的数字（工具调用数 / 种类数 / 持续秒数，读不到就不写）、解析到的 `userId`、智能体随令牌附带的话（截 500 字）。**由 runner 写，不由模型写**：静默本身就是结果，不依赖模型记得调工具；跑在厂商智能体上、没有进化工具的轮次留下同样的记录。智能体真做了技能，是工具自己的审计条目，不算「驳回」。
- **接线**：`src/infra/heartbeat-runner.ts` 的静默分支（`hasEvolutionSignal && replyPayload.text?.trim()`）在消费事件之前写记录；写失败只记一条 `error` 日志。提示词没动（首句不变，显示规则靠它认）。

## 3. 验证

见文末「验证记录」。

## 4. 留着的（操作者知情）

- 已切到厂商的会话里，厂商轮次自己的工具调用照样过闸（≥6 才过，比之前的 ≥3 少得多），过闸后那一次厂商心跳的额度照花——这是 ACP 边界第 2 项「系统轮次跟着会话走」的直接后果。
- 厂商模型对「不值得 → 只回 `HEARTBEAT_OK`」的服从只有 KaijiBot 自家模型的真模型证据（6/6），没有厂商真账号的一轮。

## 验证记录（2027-01-02，证据在 `.goal/evidence/evolution-gate-record/`）

先红后绿，红在实现之前：

| 步骤                                                                                 | 文件                                          | 结果                 |
| ------------------------------------------------------------------------------------ | --------------------------------------------- | -------------------- |
| 闸门（红）：`hard-trigger.test.ts` 以新规则改写后先跑                                | `red-hard-trigger.txt`                        | 3 失败 / 8 通过      |
| 闸门（绿）                                                                           | `green-hard-trigger.txt`                      | 11 / 11              |
| after-turn（红 / 绿）：入口自己按闸门拦                                              | `red-after-turn.txt` / `green-after-turn.txt` | 红 2 失败 → 绿 8 / 8 |
| 记录（红）：runner 静默分支应写 `evolution_signal_dismissed`                         | `red-dismiss-record.txt`                      | 1 失败 / 7 通过      |
| 记录（绿）：`signal-record.test.ts` + `heartbeat-runner.cognitive-evolution.test.ts` | `green-dismiss-record.txt`                    | 3 / 3、8 / 8         |

既有测试的改动（按操作者的新规则，断言方向不变）：`hard-trigger.test.ts` 重写为按阈值断言；`after-turn.test.ts` 的夹具从 3 次改为 6 次；实时 E2E 套件 `evolution-live-e2e.test.ts` 里三处「正好 3 次、期待出信号」的夹具改为 6 次、一处「少于 3 次不出信号」改为「少于阈值（5 次）」——否则它们会在闸门 6 下因错误的原因通过或失败。

门禁与车道：见 `SPEC-session-running-state.md` 的同名一节（同一棵树、同一轮跑）。
