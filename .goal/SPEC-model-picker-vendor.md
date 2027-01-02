# 对话界面三层模型选择器（智能体 → 提供商 → 模型）· 机器人页「默认运行在」· 规格（SPEC）

> 本文件是 goal 的自包含规格。goal 执行跨上下文压缩、换会话，以本文件为准。
> 状态：**完成**（2027-01-02 立项并完成；操作者批准了计划，条目全部勾选，证据在 `.goal/evidence/model-picker-vendor/`）。
> 来源：操作者 2027-01-02 的要求与两次选择（见 1.1）；探索结论见 `.goal/evidence/antigravity-quota/` 与本文件第 2 节。
> **后续（2027-01-02 晚）**：§3.4 机器人页「默认运行在」（D5）当天被操作者撤销——机器人只能默认 KaijiBot 自己的模型，厂商智能体只在会话层切；三层选择器与「先读后搬」不变。见 `.goal/SPEC-acp-boundary.md`。

## 1. 背景

目标 antigravity-quota 之后，一段对话已经能搬到厂商自己的智能体上（`/model antigravity/<id>`），但只有命令这一条路：对话界面的模型选择器只在对话**已经**在厂商上时才列出它的模型，普通对话没有入口；机器人也不能在界面上设成默认运行在厂商（`agents.list[].runtime` 是联合类型，配置表单把它画成字符串框，`ui/src/features/config-form/schema-analyze.ts` 的 `normalizeUnion` 原样透传）。

### 1.1 操作者的决定（2027-01-02）

| #   | 决定                                                                                                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1   | 对话界面随时能切到反重力，不必到机器人页去设置；机器人页只管默认。                                                           |
| 2   | 选择器三层：**智能体 → 提供商 → 模型**（「有的智能体里也能接入别的提供商」）。                                               |
| 3   | 点厂商时**先读后搬**：临时探针会话读出账号的模型就关掉并缓存，对话只在真正挑中模型时才搬。                                   |
| 4   | 计划（2027-01-02 批准）：搬对话一律走已验证的 `/model` 命令路径；新增一个只读的网关方法；机器人页模型 tab 加「默认运行在」。 |

## 2. 探索定下方案形状的三个事实

1. **搬对话必须走命令路径。** `switchAcpConversation`（`src/auto-reply/reply/dispatch-acp-switch.ts:151`）的确认回复里带 `HANDOVER_ACK_SENTENCE`，写进会话记录；下一轮带不带前文摘录，`handover-excerpt.ts` 的 `sessionAnsweredSinceItOpened` 就靠这句话判断。控制界面发出的命令带 `CommandAuthorized: true`（`src/gateway/server-methods/chat.ts:1945`），所以选择器用 `chat.send` 发 `/model …` 即可，**不新增写入接口**。
2. **对话自己的选择优先于机器人的默认**（`src/acp/control-plane/agent-default.ts:106-124`：`providerOverride` 不是后端就回嵌入式循环）。厂商配置的机器人下，挑 KaijiBot 自己的模型就能回来，核心层不用改。
3. **模型列表只能从活会话读**（`extensions/antigravity/src/runtime.ts:466` 的 `listModels` 要活句柄）。`startConversationAcpSession` 接受显式 `backendId`（`agent-default.ts:201`），是探针的现成先例。

## 3. 设计

### 3.1 第一层：智能体

- **KaijiBot**：今天的全部提供商分组；第二层提供商行、第三层模型，现有行为不变。
- **每个已注册的 ACP 后端一个智能体**（今天只有 Antigravity）。它今天只有一个提供商（自己），不画提供商行；数据结构按「智能体 → 多个提供商分组」建。
- 对话运行在哪个智能体上，哪一格选中；列表打开时停在那个智能体上。

### 3.2 「先读后搬」：`acp.backend.models { sessionKey, backend }`（ADMIN）

核心函数 `resolveAcpBackendModels`（`src/acp/control-plane/backend-models.ts`）：

1. 对话已在该后端且会话活着 → `listSessionModels`（`source: "session"`）。
2. 缓存新鲜（10 分钟，按后端）→ 直接答（`source: "cache"`）。
3. 否则探针：`startConversationAcpSession({ …, backendId })` → `listSessionModels` → **finally 里关掉**（`reason: "model-probe"`，`discardPersistentState` + `clearMeta`，与 `releaseAcpConversation` 的关法相同）；但若此刻对话已被搬到该后端就不关。结果进缓存（`source: "probe"`）。
4. 失败不报错：`{ models: [], reason, message, doctor? }`，`doctor` 来自后端自己的 `doctor()`。

探针只在用户点开厂商那一格时触发。对话在另一个后端上有活会话时不探针（搬过去之前那条命令会先关它）。

### 3.3 搬对话：六种挑选

| 情况                                       | 动作                                                                                                                       |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| 普通对话挑厂商模型                         | `chat.send("/model <backend>/<id>")`                                                                                       |
| 对话已在厂商上、会话活着，挑它的另一个模型 | `acp.session.model`（不变）                                                                                                |
| 厂商配置的机器人、还没发过消息，挑厂商模型 | 同第一行                                                                                                                   |
| 对话在厂商上，挑 KaijiBot 的模型           | `chat.send("/model <provider>/<model>")`（关掉厂商会话；`sessions.patch` 不关，是 antigravity-quota SPEC C2 ⑦ 记下的缺口） |
| 「搬过去」的对话点「恢复默认」             | `chat.send("/model <机器人默认模型>")`（`/model default` 不是释放命令）                                                    |
| 普通对话挑自己的模型 / 恢复默认            | `sessions.patch`（不变）                                                                                                   |

### 3.4 机器人页「默认运行在」（`BotsModelTab`）

模型页顶部一个下拉：KaijiBot / 每个已注册后端。写入 `entry.runtime`：厂商 → `{ type: "acp", acp: { backend } }`；KaijiBot → 删掉 `runtime`。模型选择保留。没有可用后端且机器人也没配运行时时不画这个字段。

## 4. 条目（红 → 绿，证据在 `.goal/evidence/model-picker-vendor/`）

- [x] D1 核心：`listAcpRuntimeBackends()`；`resolveAcpBackendModels`（活会话 / 缓存 / 探针读后关 / 中途被搬则不关 / 失败 → reason + doctor / TTL）。
- [x] D2 网关：`acp.backends`（READ）、`acp.backend.models`（ADMIN）：处理器、schema、校验器、方法表、归类、测试、`docs/gateway/protocol.md`。
- [x] D3 界面：`rpc/acp.ts`、`PickerAgent`、`ModelPicker` 智能体行与厂商三态、样式 nowrap、测试。
- [x] D4 `Composer`：六种挑选分流 + 测试。
- [x] D5 机器人页「默认运行在」+ 测试。
- [x] D6 登记：method-notes、system-sections、i18n（en + zh-CN）、coverage、terminology。
- [x] D7 文档：`docs/web/control-ui.md`、`docs/tools/acp-agents.md`、`AGENTS.md`、`docs/ACCEPTANCE.md`。
- [x] D8 门禁与实验室：`pnpm check`、`check:ci`（基线）、`format:check`、`ui:i18n:check`、`build`；车道 acp / gateway / auto-reply / ui；实验室浏览器 320–480 px 两语言。

## 5. 规则

- 每项 `scripts/committer` 原子提交；**不推送、不发版、不改版本号**。
- 禁碰：生产网关与 `~/.kaijibot`；pnpm-lock.yaml 与新依赖；既有断言、基线、快照、期望失败文件（基线漂移按记忆重生成并提交哈希）；OpenClaw 时期的 CLI 后端；git stash、切分支。
- 条款边界不变：只走 `agy acp` 的受支持接口；探针不读、不复制 agy 的凭据。
- 不代操作者做真实的 Google 登录：已登录的真实路径由假后端单测覆盖，搬对话本身是 antigravity-quota 已用真实账号验证过的同一条命令路径。
- 不得为了达标去改测试、基准或判据。

## 6. 不在本次范围

配置表单里直接编辑 `agents.list[].runtime`；回复元数据里显示额度；确认回复的中文化。
