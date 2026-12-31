# U5 先查后定：主动洞察对控制界面用户的投递（2026-12-31）

结论先行：**非 `operator` 的控制界面用户，找落点这条路本来就通**（他们的主会话键 `agent:<机器人>:ui:<用户名>` 以 `:<用户名>` 结尾，`findSessionKeyForUserId` 的后缀循环直接命中；`:main` 兜底只给旧身份的 `agent:<机器人>:main` 用）。节奏调度的「24 小时内活跃」也按人各判各的：判据是各自画像文件里的 `lifecycle.lastActiveAt`，由每轮对话后的画像提取用发话人 id 写回（U2 起控制界面用户有自己的 id）。查下来发现两个真缺口，都在「找落点」的边上，已做增量修掉：(1) 同名用户开过 dashboard 会话时，后缀循环会先命中 `agent:<bot>:dashboard:<uuid>:sender:<id>`（排序在 `ui:` 前），洞察会落到 dashboard 而不是主会话；(2) 用户名 slug 若撞上会话键语法（`main` / `topic` / `thread` / `heartbeat`），身份解析会把它读成旧身份、线程范围或心跳会话。没有动调度，也没有给 webchat 加外推通道——那超出增量，记在下面。

## 1. 找落点：`src/gateway/cognitive-delivery.ts` 的 `findSessionKeyForUserId`

顺序（U5 之后）：

1. **具名控制界面用户先看主会话**（新增）：非 `operator` 时，若 `agent:<bot>:ui:<id>` 在会话库里，直接返回。U2/U3 规定具名用户的主会话是 `agent:<机器人>:ui:<用户名>`。
2. 直连键 `agent:<bot>:<userId>`（历史约定；具名用户没有这个键）。
3. 后缀循环 `key.endsWith(":<userId>")`（跳过 subagent / cron 键）：命中 `agent:<bot>:ui:<id>`，也会命中 `agent:<bot>:dashboard:<uuid>:sender:<id>`（`sessions.create` 给具名用户开的 dashboard 会话，U2）。
4. 线程范围循环：`stripCognitiveThreadScope(key)` 之后仍以 `:<userId>` 结尾的（topic/thread 会话）。
5. **`:main` 兜底（原 52–61 行，只给 `operator`）**：旧身份的主会话键是 `agent:<机器人>:main`，尾段是 `main` 不是 `operator`，后缀循环找不到，所以只有 `operator` 需要这步；具名用户的主会话以用户名结尾，用不到它。

`resolveCognitiveDeliveryTarget` 在找到会话键之后还要 `entry.lastChannel` 与 `entry.lastTo`：控制界面一轮的 `chat.send` 记的是 `Provider/Surface/OriginatingChannel = "webchat"`（`src/gateway/server-methods/chat.ts:1937-1939`），`lastChannel` 记成 `webchat`，而 `agent:<bot>:ui:<id>` 既不是 `isMainSessionKey` 也不是 `isDirectSessionKey`，`resolveLastToRaw` 不会给 webchat 填 `lastTo`（`src/auto-reply/reply/session-delivery.ts`）→ 没有 `lastTo`，`resolveCognitiveDeliveryTarget` 返回 undefined。

## 2. 节奏调度怎么判「用户 24 小时内活跃」

只有一处事实来源：`persona.lifecycle.lastActiveAt`（每人一份画像文件，键 `(agentId, userId)`）。

- **24 小时线**：`computeMomentum(persona, now)`（`src/cognitive/scheduler/gate.ts:195-213`）——`now - lastActiveAt > 24h` → 0（正常节奏通道关闭，只剩再联系预算）；≤0.5h → 1.3；≤2h 线性降到 1.0；≤24h 线性 1.0→0.85。`computeTimeFactor = clamp01(momentum/1.3 × 账本衰减)`，进 `computePNeed` → PRISM 门。
- 其他用到它的地方：`computeEngagementFactor` 的 recency（gate.ts:135-170）、`checkStochasticSpacing` 的「对话时刻」窗口 2h 与「发过之后用户是否回话」`lastActiveAt > lastProactiveAt`（`delivery-pacing.ts:89-99`）、`evaluateReEngagementBudget` 的用户沉默 `now - lastActiveAt ≥ 10d`（`re-engagement.ts:35-39`）、未回话账本的懒转换（`proactive-scheduler.ts:937`）。
- **谁写 `lastActiveAt`**：只有 `mergeExtraction`（`src/cognitive/persona/curator.ts:576`，`now = Date.now()`）。调用链：每轮对话结束后的画像提取（`src/agents/pi-embedded-runner/run/attempt.ts:2360-2410`）——`trigger === "user" | "manual"`（控制界面 `chat.send` 走 `trigger: "user"`，`agent-runner-execution.ts:947`）、`userId = params.senderId`（`get-reply-run.ts:869` → U2 的 `SenderId = user.id`）。LLM 提取失败会退到规则提取（`llm-extractor.ts:90-97`），`mergeExtraction` 照跑；fire-and-forget，aborted / 出错的轮不写。
- **调度看哪些人**：`listCognitiveEntries`（`src/gateway/server.impl.ts:1877-1889`）枚举 `cognitive/persona/<agentId>/*.json`，所以具名用户的画像文件（第一轮之后由上面的提取创建）自然进入调度；`PersonaStore.listUserIds` 会过滤 `userId === agentId`（`src/cognitive/persona/store.ts:281-283`）——这也是 id 不能叫 `main` 的另一个原因（`persona/main/main.json` 会被当成 agent 自己的目录名过滤掉，永远不出现在列表和调度里）。

结论：对具名控制界面用户，「24 小时内活跃」= 他自己的 `lifecycle.lastActiveAt` 距今 ≤24h，由他自己的轮次写回；不需要改调度。

## 3. 投递边界：webchat 不是可投递渠道（现状，未改）

- `onInsightReady`（`server.impl.ts` 的认知段）不调 `resolveCognitiveDeliveryTarget`：`findSessionKeyForUserId` 找到会话键 → 在会话上 `enqueueSystemEvent("[Cognitive Insight] …")` + `requestHeartbeatNow({reason:"cognitive-insight"})`。心跳在**基础会话**里跑（`cognitive-insight` 强制非 isolated，`heartbeat-runner.ts:805-809`）。
- 心跳的投递目标由 `resolveHeartbeatDeliveryTarget` 算：会话的 `lastChannel = "webchat"` 不是可投递渠道（`isDeliverableMessageChannel("webchat") === false`，`src/utils/message-channel-core.ts:21-26`）→ `channel: "none", reason: "no-target"`；心跳跑完 agent 后走 `if (delivery.channel === "none" || !delivery.to)` 提前返回（`heartbeat-runner.ts:1248-1266`）：不调 `deliverOutboundPayloads`，系统事件被消费，`reportInsightOutcome(false)` → 网关把该洞察重新放回 `pendingInsightDelivery` → 用户下一轮对话的握手段带「有条之前没来得及告诉你的洞察（未送达）：…」（`context-writer.ts` 的 Continuity Handshake）。
- 同一条路径对旧身份（只用控制界面的 `operator`）完全一样——这是多用户之前就有的「webchat 只做会话内投递」设计，不是多用户引入的回归。`resolveCognitiveDeliveryTarget` 只在认知任务的 `deliverProgress`（`cognitive.tasks.enabled`，默认关）里用，对控制界面用户返回 undefined 就跳过进度外发。
- 决定：**不改**调度/心跳/外推通道（给 webchat 加主动外推是另一个设计题，超出「增量」）；也不动 `pendingInsightDelivery` 的「未送达→握手」流程。

## 4. 查出的两个缺口与做法（已做，都是增量）

1. **dashboard 会话抢走落点**（`cognitive-delivery.ts`）：会话库键按字母序排，`agent:main:dashboard:…:sender:kaiji` 在 `agent:main:ui:kaiji` 之前，后缀循环先命中前者 → 洞察被投到 dashboard 会话，而不是用户的主对话。做法：非 `operator` 先查 `agent:<bot>:ui:<id>`，命中就用它（与旧身份的 `:main` 兜底对称）。备选（放弃）：按 `updatedAt` 挑最近的会话（行为随写入抖动，且主对话仍未必是目标）；把 dashboard 键从循环里排除（用户可能只在 dashboard 会话里聊过，仍需要一个落点）。
2. **slug 撞会话键关键字**（`src/gateway/ui-users.ts`，U1 的登记表模块）：`main`（尾段 `main` → `resolveCognitiveUserId` 读成 `operator`；`agent:main:main` 也以 `:main` 结尾，`directKey`/后缀都可能命中旧身份主会话；`listUserIds` 还过滤 `userId === agentId` → 画像不进调度）、`topic` / `thread`（`stripCognitiveThreadScope` 当成线程范围剥掉 → 尾段变成 `ui`）、`heartbeat`（`isHeartbeatSessionKey` 的 `endsWith(":heartbeat")` → `resolveCognitiveUserId` 返回 null）。做法：登记表 `create` 拒绝 `RESERVED_USER_IDS = { main, topic, thread, heartbeat }`（`INVALID_NAME`，文案说明是保留词），不落盘；`rename` 不改 id 所以无需再查；`Main 2` 之类 slug 是 `main-2`，照常可用。备选（放弃）：改 `src/cognitive/identity.ts` 的尾段规则去认识 `:ui:` 段（动的是所有认知子系统的公共解析器，超出 U5 可动的范围，也修不了 `listUserIds` 的 `userId === agentId` 过滤）；只在 `cognitive-delivery.ts` 里绕过（`identity` 与调度侧仍然错）。

## 5. 证据

- 红：`U5-red.txt`（3 红 36 绿——登记表拒绝保留词 1 红；ui 主会话优先于 dashboard / 优先于 operator 的 `:main` 2 红；其余 36 绿，含「具名用户 ui 键能被后缀循环找到」「只有 dashboard 会话时仍找到 dashboard」「webchat-only 的 resolveCognitiveDeliveryTarget 为 undefined」这些锁住现状的回归）。
- 绿：`U5-green.txt`（定向 39/39；`pnpm test src/gateway` 退出码 0；`pnpm test src/cognitive` 退出码 0；`pnpm check` 0/0）。
