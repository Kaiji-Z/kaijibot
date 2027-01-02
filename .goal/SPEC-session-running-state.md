# 「在干活」卡死：会话行的运行状态（2027-01-02）

> 状态：**完成**（2027-01-02 晚立项并完成；与 `SPEC-evolution-gate-record.md` 同一轮，证据在 `.goal/evidence/session-running-state/`）。
> 来源：操作者当晚报的问题——「生产环境的 ui 里一直显示 肉包 在干活。但其实肉包并没有任何工作。是不是这个部分的代码设计有问题」——与随后的一句「把问题都修好……按照你的建议修」（两头都修：网关 + 界面）。

## 1. 查清的事实（只读诊断，生产网关没有写）

- **那一行**：`kaijibot gateway call sessions.list` 里 27 行，恰好一行 `status: "running"`——`agent:main:cron:9a340450-7535-46f3-bd9b-17f7e66faac3`，定时任务「GitHub每日热门解读」的会话（每天 08:30）：`startedAt` 2026-12-30 08:30:01，没有 `endedAt`，`updatedAt` 却是每天 08:30（任务每天写模型与用量时刷新）。跨两次网关重启，卡了三天。`cron.list` 里这个任务当天的运行是 165 秒后出错（`📝 Edit: in data/github-trending/index.md failed`）；同机器人其它定时任务的行停在 12-31 的终态，当天的运行同样没有碰它们。
- **界面为什么信**：`ui/src/domain/bot-status.ts` 的 `deriveBotStatus`——有任何一行 `running` 就是 working；唯一的防线 `staleRunning` 只在页面自己看到该会话的 run 结束时才不信，定时任务 / 心跳 / 隔离会话的 run 页面不跟踪，永远不成立。
- **行为什么会说谎**（代码里读到的五件事）：
  1. 行的 `status` 只有一个写者：网关聊天通道的 `persistGatewaySessionLifecycleEvent`（`src/gateway/session-lifecycle-state.ts`），靠智能体事件——`start` 立即写；`end` / `error` 经 `finalizeLifecycleEvent`，`error` 有 15 秒宽限、同一 run 的任何后到事件都会取消它且不再重排；写入 fire-and-forget、错误吞掉；事件没有会话键就跳过。
  2. 定时任务从头到尾不写自己行的运行状态（`runCronIsolatedAgentTurn` 跑前跑后只写模型、系统提示、用量）。
  3. `executeJobCoreWithTimeout` 超时只是让 job 记为失败并 reject，隔离运行在后台继续，行没有人收尾。
  4. 网关启动时没有任何收尾。
  5. 界面不设时限。
- **同一症状的上一回**：2026-12-22，被中止的 `chat.send`（证据 R37），当时只在界面上加了 `staleRunning`。

给操作者的回答：是，两层都有问题——一个尽力而为、没有对账的写者，和一个无条件下相信它的读者（还把隔离会话也算进去）。

## 2. 做了什么

- **定时任务写自己的行**（`src/cron/isolated-agent/run-session-state.ts`、`run.ts`）：`markCronSessionRunStarted`——跑前 `running`、`startedAt` = 现在、`endedAt` / `runtimeMs` 清空；`markCronSessionRunEnded`——`runCronIsolatedAgentTurn` 每一条出路都按**任务自己的结果**写终态：`ok → done`、`error → failed`、中止信号已触发 → `timeout`（定时服务只有一个中止来源：超时），`endedAt` = 现在，`runtimeMs` = 本次结束 − 本次开始（旧值是「结束 − 这行第一次开跑」，隔了几天），随后再持久化一次。写失败只记一条 `warn`，不让任务失败。字段与网关那位写者写的完全相同，两者不会打架；`abortedLastRun` 不碰（它是子智能体孤儿恢复读的标志）。
- **网关启动收尾**（`src/gateway/session-running-reconciliation.ts`，由 `startGatewaySidecars` 在任何通道启动之前调用）：`closeLeftoverRunningSessions` 看每个机器人的会话存储，把 `status: "running"` 的行收成 `killed`——`endedAt` / `updatedAt` = 启动时刻，`runtimeMs` = 启动时刻 − 行的 `startedAt`（起跑时间缺失或在将来则不动它），与网关自己的 kill 写法一致；先读、有遗留才写（写入只动读到的那几行：读与写之间新起来的运行不算遗留）；一个存储写不了只记警告，其它的照做；`abortedLastRun` 不碰。启动日志在有遗留时说一声收了哪几行（只说会话键）。
- **界面时限**（`ui/src/domain/bot-status.ts`）：`STALE_RUNNING_ROW_MS = 2 小时`；`runningRowBelieved(row, now)`——行说 `running`，且 `startedAt`（缺失时看 `updatedAt`，都没有则给面子）距今不超过 2 小时；`sessionBusy(row, runs, now)` 与 `deriveBotStatus` 先看页面有没有在飞的 run（有就照信），再过这条时限。机器人卡片、动态看板、会话侧栏（`session-list.ts`、`sessions.tsx` 的「在处理」与停止按钮、`BotPage.tsx` 的时间线）三处读同一个判断。

## 3. 取舍

- **时限取 2 小时而不是我起先说的 30 分钟**：定时任务的安全上限是 60 分钟（`AGENT_TURN_SAFETY_TIMEOUT_MS`），30 分钟会把一个还在跑的长任务判成空闲。2 小时是「按网关自己的规则不可能还活着」的界，只在页面没有在飞 run 时才起作用。
- **按 `startedAt` 判断，不按 `updatedAt`**：生产那行的 `updatedAt` 每天都是新的，`startedAt` 才是实话。
- **启动收尾写 `killed` 而不是 `failed`**：被重启切断的运行在网关自己的词汇里就是「被杀」；`failed` 留给真出错。
- **聊天通道的尽力而为写者没改**：它的三个缺口（没有会话键就跳过、宽限被取消后不重排、错误吞掉）现在有启动收尾和界面时限兜底；改它要动事件时序，风险大于这一轮的范围（§4）。

## 4. 留着的（操作者知情）

- 心跳会话行、子智能体行不经定时任务这条路，它们的终态仍只靠聊天通道那位的写入；漏掉的由启动收尾（下次重启）与界面时限（2 小时）兜住。
- 聊天通道那位写者的缺口本身没有修：一次 `error` 事件被后到的事件取消后，这一 run 的终态不会再写；`runtimeMs` 对长寿命会话行仍是「结束 − 第一次开跑」。
- 界面时限用的是浏览器时钟：手机时钟与网关差 2 小时以上才会误判。
- 生产那一行要等网关重启（升级到这一版）才会被收成 `killed`；在那之前，新界面 2 小时的时限让它立刻不再算「在干活」。

## 验证记录（2027-01-02，证据在 `.goal/evidence/session-running-state/`）

先红后绿，红在实现之前：

| 步骤                                                                                           | 文件                          | 结果                                                    |
| ---------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------- |
| 定时任务写终态（红）：`run.session-run-status.test.ts` 先跑                                    | `red-cron-status.txt`         | 6 失败 / 1 通过（`expected undefined to be 'running'`） |
| 定时任务写终态（绿）                                                                           | `green-cron-status.txt`       | 7 / 7                                                   |
| `src/cron/isolated-agent` 整目录                                                               | `green-cron-isolated-dir.txt` | 19 文件 / 187 通过                                      |
| 启动收尾（红）：模块尚不存在                                                                   | `red-boot-reconcile.txt`      | Cannot find module                                      |
| 启动收尾（绿）：关闭、不动 `abortedLastRun`、无遗留不写盘、写不了只报告、起跑时间缺失 / 在将来 | `green-boot-reconcile.txt`    | 9 / 9                                                   |
| 界面时限（红）：`bot-status.test.ts` + `session-list.test.ts`                                  | `red-ui-bound.txt`            | 6 失败（`expected 'working' to be 'idle'`——生产的症状） |
| 界面时限（绿）                                                                                 | `green-ui-bound.txt`          | 35 / 35                                                 |
| 界面整车道                                                                                     | `green-ui-lane.txt`           | 148 文件 / 1370 通过                                    |

中途：界面整车道第一遍 3 条 `BotPage.test.tsx` 失败——那些用例的行时间是夹具里的（`startedAt: 1000`），页面按真实时钟读，按新规则成了「57 年前的 running」；给这三条用例 `vi.useFakeTimers({ toFake: ["Date"] })` 把时钟设成夹具的时间（`green-botpage.txt` 17 / 17），断言一字未动。

门禁与车道：见下（同一棵树、与 `SPEC-evolution-gate-record.md` 同一轮跑）。

门禁（最终树）：`pnpm tsgo` 0、`pnpm lint` 0 警告 0 错误、`pnpm format:check` 0、`pnpm check` 0（terms red line `hits=0 (limit 0)`、导入循环与配对检查全过）、`pnpm check:ci` 9/9（配置基线、插件 SDK 导出与 API 基线、断链 0）、`pnpm build` 成功。第一遍 lint 报了两处未使用声明、format 报了一份新规格的表格对齐，改掉后重跑全绿。

车道：

| 车道                        | 结果                                                                                                                                                                                           |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 完整 `pnpm test`（13 分片） | 13 片全部 exit 0：19117 通过 / 0 失败 / 200 跳过（`full-suite.txt`）                                                                                                                           |
| `src/cron`                  | 602 / 602（`lane-cron.txt`）                                                                                                                                                                   |
| `src/gateway`               | 2637 通过 / 2 跳过（`lane-gateway.txt`）                                                                                                                                                       |
| `src/infra`                 | 3615 通过 / 7 跳过（`lane-infra.txt`）                                                                                                                                                         |
| `src/cognitive`             | 1579 通过 / 64 跳过（`lane-cognitive-2.txt`；第一遍 `lane-cognitive.txt` 1 条 `identity-live-e2e.test.ts` 失败——它的硬触发夹具也是正好 3 次工具调用，按新闸门改为 6 次，断言未动）             |
| `src/config`                | 958 通过 / 12 跳过（`lane-config.txt`）                                                                                                                                                        |
| `src/auto-reply`            | 1788 / 1788（`lane-auto-reply.txt`）                                                                                                                                                           |
| `src/agents`                | 5745 通过 / 15 跳过（`lane-agents-2.txt`；第一遍 `lane-agents.txt` 1 条 `sessions_spawn` 生命周期用例在并行负载下等 `waitFor` 超时——与本轮改动无关的路径；单文件重跑 5 / 5，整条车道重跑全绿） |
| 界面 `pnpm test ui`         | 148 文件 / 1370 通过（`lane-ui-2.txt`）                                                                                                                                                        |

实时（真模型，单独跑）：`evolution-live-e2e.test.ts` 19 / 19（`../evolution-gate-record/live-evolution-e2e.txt`，含这一轮按新闸门改过的硬触发夹具）——但它的 Phase 4「LLM 生成技能」这次其实是规则兜底：模型端点的 5 小时额度已用完，两次调用都失败，`generateSkillDraftLLM` 按设计退回规则草稿（输出里的名字与「… Use when user needs similar feishu-meeting operations.」正是 `generateSkillDraft` 的形状），断言只查形状所以照过；这一条不能算真模型的证据。`evolution-heartbeat-live.test.ts` 同样被额度挡住（`Usage limit reached for 5 hour ... reset at 2027-01-02 21:33:18`，6 条全在 150–490 毫秒内因这一条错误失败，`../evolution-gate-record/live-evolution-heartbeat.txt`；19:58 再试一次仍是同一错误）——真模型证据是当天 17:27 / 17:49 两轮 6 / 6（`.goal/evidence/acp-boundary/`，静默提示词那轮），这一轮 runner 的改动只是静默时多写一条记录、闸门 3 → 6 不改提示词，单测覆盖（8 / 8）；额度 21:33 重置后补跑。
