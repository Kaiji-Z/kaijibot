# 「需要你」与「动态」重做 · 命令权限两档 · 入口前置的多用户画像 · 规格（SPEC）

> 本文件是 goal 的自包含规格。goal 执行跨上下文压缩、换会话，以本文件为准。
> 若本文件与 goal 文本冲突，以 goal 文本的判据为准；机制细节按第 5 节的推进规则裁决。
> 状态：**执行中**（2026-12-30 立项，2026-12-31 用第 7 节的 goal 文本启动；进度看第 3 节的勾选）。2026-12-31 操作者把停止条件改为「目标完成前不再停下，一切由执行者判断」（第 5 节）——阶段判据过了即提交并继续。来源：设计评审 `.goal/evidence/ui-review-needs-you-activity/review.md`（现状截图在它旁边的 `current/`）和操作者 2026-12-30 的决定（第 1.1 节）。第 1.2 节的判断操作者已复核并改了两条。

## 1. 背景

控制界面（`ui/`）的两个 tab——「需要你」（`ui/src/features/inbox/`）和「动态」（`ui/src/features/activity/`）——要配得上一个 24 小时在线、跑在用户自己安卓手机上的个人生活助手。2026-12-30 的设计评审核实了现状（需要你页 22 条缺口、动态页 11 条缺口，评审稿第 3 章，均带 `路径:行号`，每条由两个人各读一遍代码），操作者据此做了决定。

判定基准：KaijiBot 是住在中国用户自己手机里的生活助手，以手机上的体验为准；不装新依赖。

### 1.1 操作者的决定（2026-12-30）

| #   | 决定                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 跑命令的权限给用户选，**默认完全访问**（从不问）。原定三档，同日改为**先做两档**：**请求批准**（每条命令都等用户点）和**完全访问**；「自主模式」（只有危险命令问）先不做，连它要用的危险命令判定器一起放到后续目标。 |
| 2   | 问了之后**是否等待由档位决定**：请求批准等用户，完全访问从不等。                                                                                                                                                     |
| 3   | 完成通知移出「需要你」（按评审推荐；等新启动器发出后生效，见 N1）。                                                                                                                                                  |
| 4   | 「动态」的日记流成为**全端默认**，看板降为一种视图。这推翻 2026-12-22「看板为默认」的决定（`ui/src/features/activity/activity-params.ts:3-6`）。                                                                     |
| 5   | 画像**入口前置**：用户配自己的用户名，可以配多个；每个用户名有自己的画像，每个机器人都能认出他；进界面时选哪个用户名，用的就是谁的画像。所有控制界面用户共用 `operator` 的做法是旧的，不再沿用。**多用户默认开。**   |
| 6   | 后台任务保持默认关，本目标不动它。                                                                                                                                                                                   |
| 7   | 出错要推送、不计数；免打扰不在本目标（等第 2 项的落地稳定后再定）。                                                                                                                                                  |
| 8   | 「稍后」不在本目标。                                                                                                                                                                                                 |
| 9   | 重跑的结果只落控制界面；重跑本身属于后续目标。                                                                                                                                                                       |

**两档卡的文案（2026-12-31 定：A 套「直白」）。** 规格只定了两张卡的名字和「一句说明 + 到点会怎样」；文案曾带三个选项（A 直白 / B 用户视角 / C 短句加提醒）问过操作者，没有等到回答，先按 A 套落地；同日操作者授权「一切由你判断」，A 套即为定稿。落地的两句——

- 完全访问：「它跑命令前不问你，直接做。」/「不会停下来等你。」（Full access: It runs commands without asking you first. / Nothing stops to wait for you.）
- 请求批准：「它每跑一条命令都先问你。」/「30 分钟没人回，就不执行。」（Ask first: It asks you before every command. / No answer in 30 minutes: it does not run.）

文案只在 `ui/src/i18n/locales/zh-CN.ts` 与 `en.ts` 的 `security.mode` 里，换哪一套都是改这几行，不影响测试（测试按行为写，不按文案写）。

### 1.2 判断（写规格的人定的；操作者 2026-12-30 已复核，改了两条，其余没有异议）

1. **请求批准问了没人答：30 分钟后停下、不执行**，卡上事先写明「到点它会停下」。今天已经设成「询问」的用户，他的回退设置不动——不替用户改已有的选择。理由：睡一觉醒来看到「它夜里想删 X，你没回，停了」，比醒来发现一条没见过的命令已经跑了要好。
2. **两档是两组预设**（见阶段一的表），不加新的配置取值；高级折叠里保留现有的四个下拉。界面显示的「生效档位」按两处配置取严后的结果算，不只看界面写的那一份。
3. **身份就是入口选的用户名**（握手增量字段带上来），不做一人一个令牌：设备配对和操作者令牌仍是准入；同一个人在几台设备上选同一个用户名，读到的是同一份画像。
4. **第一个用户名接在现有 `operator` 的数据上**，不搬任何文件；其余用户名各自新建。旧用户的会话键仍是 `agent:<机器人>:main`，新用户是 `agent:<机器人>:ui:<用户名>`——认知层从会话键末段取用户号（`src/cognitive/identity.ts:118-124`），解析器不用改。
5. **第一版只隔离「画像 + 与机器人的主对话」。** 从界面打开的其他会话、机器人的记忆文件（`MEMORY.md`、每日记忆）、待办清单仍按机器人共享、全员可见。要不要继续隔离，见停止条件 5。
6. **开关 `gateway.controlUi.multiUser` 默认开**（操作者 2026-12-30）；关掉即回到今天的单用户行为。**只有一个用户名时不出现选择屏**，登记表在第一次改动时才落盘——所以老用户升级后看到的和今天一样，默认开才是安全的。

前两个阶段不需要开关：它们不改任何现有用户的默认行为，或者是对操作者已选定的呈现方式的替换。

### 1.3 现状（2026-12-30 在代码里核对过；改动前别重查，引用这里）

**命令审批**

| 处           | 事实                                                                                                                                                                                                                                                                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 配置         | `tools.exec.security`（`deny` / `allowlist` / `full`）与 `tools.exec.ask`（`off` / `on-miss` / `always`）在 `src/config/types.tools.ts:244-246`、`src/config/zod-schema.agent-runtime.ts:441-442`；回退 `askFallback`（`deny` / `allowlist` / `full`）只存在于 `~/.kaijibot/exec-approvals.json`（`src/infra/exec-approvals.ts:122-141`、清洗 `:311-314`） |
| 默认值       | `security: full`、`ask: off`、`askFallback: full`、超时 30 分钟（`src/infra/exec-approvals.ts:167-172`）——今天的默认安装就是「完全访问」，且问了没人答 30 分钟后照跑                                                                                                                                                                                       |
| 生效策略     | `kaijibot.json` 与策略文件两处取更严：`effectiveAsk = maxAsk(...)`（`src/infra/exec-approvals-effective.ts:199-201`）；`maxAsk` 的顺序表 `{ off: 0, "on-miss": 1, always: 2 }`（`src/infra/exec-approvals.ts:932-935`）                                                                                                                                    |
| 何时问       | `requiresExecApproval`（`src/infra/exec-approvals.ts:699-717`）：`always` 必问；已有「总是允许」记录的不问；`on-miss` 且白名单模式且未命中才问。到点回退 `resolveBaseExecApprovalDecision`（`src/agents/bash-tools.exec-host-shared.ts:169-190`）                                                                                                          |
| 危险命令判定 | **不存在。** 安全模型纯白名单，默认白名单为空（`src/infra/exec-approvals.ts:389-391`、`:420-423`）；仓库里没有任何危险模式表，也没有模型判定——这是「自主模式」放到后续目标的原因                                                                                                                                                                           |
| 「总是允许」 | `ask === "always"` 时网关不允许（`src/infra/exec-approvals.ts:944-952`、`src/gateway/server-methods/exec-approval.ts:367-376`）；界面照画这个按钮                                                                                                                                                                                                          |
| 界面入口     | `ui/src/features/system/security/SecuritySection.tsx:16-17`（四个下拉：安全级别、询问、回退、技能自动允许）；文案 `ui/src/i18n/locales/zh-CN.ts:1029-1050`、`en.ts:1088-1104`；读写 `exec.approvals.get` / `exec.approvals.set`（`src/gateway/server-methods/exec-approvals.ts:99-130`）                                                                   |

**控制界面的身份**

| 处             | 事实                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 聊天时的用户号 | `chat.send` 一律映射成 `operator`：`SenderId: resolveOperatorSenderId(clientInfo?.id) ?? clientInfo?.id`，名字取 `clientInfo.displayName`（`src/gateway/server-methods/chat.ts:1947-1949`）。`OPERATOR_USER_ID = "operator"`、五个映射的客户端 id 在 `src/cognitive/identity.ts:17`、`:30-36`                                                                                                                                                                              |
| 界面写死的名字 | `displayName: "KaijiBot Control UI"`、角色 `operator`（`ui/src/gateway/gateway.ts:143-146`、`:385-394`）——模型看到的「发话人」是这个名字，不是用户的名字                                                                                                                                                                                                                                                                                                                   |
| 认证           | 网关只有一个令牌（`gateway.auth.token` 是单个 `SecretInput`），没有多令牌；配对设备各有一份 ed25519 身份和按角色签发的设备令牌，但设备记录里没有用户（`src/infra/device-pairing.ts:65-81`）。握手参数里没有可自由填写的用户字段（`src/gateway/protocol/schema/frames.ts:20-70`）                                                                                                                                                                                           |
| 会话键         | 控制界面固定用 `agent:<机器人>:main`（`src/routing/session-key.ts:156-163`）；飞书私聊是 `agent:<机器人>:direct:<open_id>`。界面写死 `agent:<机器人>:main` 的地方：`ui/src/domain/session-list.ts:34-36`、`ui/src/features/bot/BotPage.tsx:59-66`、`ui/src/app/panes.tsx:78`、`ui/src/features/conversations/ConversationNav.tsx:210`、`ui/src/features/home/HomePage.tsx:185`、`ui/src/features/system/bots/BotsToolsTab.tsx:75`、`ui/src/features/activity/board.ts:174` |
| 认知数据的键   | 画像、纠错、演化、洞察、碎片、任务都是 `cognitive/<子系统>/<agentId>/<userId>.json`（各 `store.ts`）；发话人优先于会话键（`src/cognitive/identity.ts:88-98`、`src/auto-reply/reply/get-reply-run.ts:308-326`）。两个控制界面用户会撞在同一个 `(agentId, "operator")` 上                                                                                                                                                                                                    |
| 读画像的页面   | 认知页默认读列表里第一个人，不管是谁（`ui/src/features/system/cognitive/CognitiveSection.tsx:125`）；主动洞察对 `operator` 的投递靠找任何一个以 `:main` 结尾的会话（`src/gateway/cognitive-delivery.ts:52-61`）                                                                                                                                                                                                                                                            |
| 启动器         | 每个网关档案存 `wsUrl / deviceToken / scopes / notifyEnabled`，没有用户名；网页里的令牌是网关注入给本机客户端的                                                                                                                                                                                                                                                                                                                                                            |

**「动态」的默认视图**

| 处     | 事实                                                                                                                                                                      |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 默认   | 不带 `view` 的地址就是看板（`ui/src/features/activity/activity-params.ts:37-51`、`:54-62`）                                                                               |
| 钉住的 | `ui/src/features/activity/activity-params.test.ts:13-16`、`:47`、`:69`、`:93`；`ActivityPage.test.tsx:29`；`ActivityNav.test.tsx:141`；`docs/web/control-ui.md:34`、`:82` |

两页的其余缺口与证据见评审稿第 3 章。

### 1.4 已经做好、不要弄坏的地方

命令许可卡的「允许一次 / 拒绝」、提问卡的选项加自己输入、tab 徽标与首页横条、事件墙和泳道时间线两个视图、「从通知点进来落到那一条」的深链（`ui/src/domain/deep-link.ts:69-80`）、设备配对、文档附件，以及 chat-parity 修好的流式对话（C1–C8）。顶栏的短标签不折行契约（`ui/src/app/topbar-layout.test.ts`）。

## 2. 验证环境

沿用 chat-parity 的做法（长期记忆 `control-ui-verify-without-model-key`，评审的截图员 2026-12-30 按它跑通过一遍）：一次性开发网关（临时 `KAIJIBOT_CONFIG_PATH` / `KAIJIBOT_STATE_DIR`，端口 18796 起，`gateway.mode: "local"`，固定实验令牌经 `#token=` 打开）+ 脚本化 OpenAI 兼容模型（应答 `/v1/chat/completions`，记录请求体）+ Chrome 无头（`--remote-debugging-port=9223`）。浏览器核对 320 / 390 / 480 px，zh-CN 和 en 各一遍。证据放 `.goal/evidence/needs-you-activity/`。收尾停掉实验进程、删临时目录、关实验页；不碰生产网关，不复制其认证文件。

多用户阶段的实验配置要有两个用户名；权限阶段要让脚本模型发起一次工具调用。权限阶段起，实验室把 `HOME` 和 `KAIJIBOT_HOME` 一起指进临时目录，只设状态目录不够：审批策略文件的路径写死为 `~/.kaijibot/exec-approvals.json`（`src/infra/exec-approvals.ts:183-185`），不跟 `KAIJIBOT_STATE_DIR` 走，界面上的 `exec.approvals.set` 会写到操作者的生产审批设置（P1 的发现，2026-12-31）。

## 3. 清单（16 项，四个阶段）

每项都先写回归测试（或先留复现记录），确认它在改代码前是红的，再改到绿。证据两份放 `.goal/evidence/needs-you-activity/<编号>-red.txt` 与 `<编号>-green.txt`。完成一项就在这里打勾。

### 阶段一：命令权限两档（P1）

两档是两组预设，落在现有的键上，不加新取值；`security` 两组都不动（今天是 `full`）：

| 模式     | `ask`    | `askFallback`    |
| -------- | -------- | ---------------- |
| 完全访问 | `off`    | （不问，用不上） |
| 请求批准 | `always` | `deny`           |

- [x] **P1 界面：两种模式。** `ui/src/features/system/security/SecuritySection.tsx` 顶部两张单选卡（完全访问 / 请求批准），每张一句说明和到点会怎样；选中即写入上表（走现有的 `exec.approvals.set`，仍要确认）。四个原有下拉收进「高级」折叠。两组都对不上现有配置时显示「自定义」并保留原值，直到用户点了一档；生效档位与写入的不一致时（`kaijibot.json` 更严，`src/infra/exec-approvals-effective.ts:199-201`）在卡下说明。「请求批准」下许可卡不画「总是允许」（网关会拒，`src/gateway/server-methods/exec-approval.ts:367-376`）。
  - 测试：`SecuritySection` 的测试——读出两组预设各显示对应的档位；点每一档写入对应的键；自定义配置不被改写；高级折叠展开后四个下拉仍在；`AttentionCard` 的测试——「请求批准」下没有「总是允许」。
  - 文案：中英同时加，`pnpm ui:i18n:check` 过。
  - 落地记录（2026-12-31，第 1 轮）：预设与取严的算法在 `ui/src/features/system/security/permission-mode.ts`；测试是同目录的 `SecuritySection.test.tsx`（13 条）与 `ui/src/features/inbox/AttentionCard.permissions.test.tsx`（5 条）。写规格时没想到、实现时定下的四点：(1) 点卡立刻出确认条（手机上点完只等「保存」会让人以为已经生效），取消只是收起确认条、改动留在表单里；(2) 「完全访问」只把 `ask` 写成 `off`，回退留原值（不问就用不上），`security` 两档都不动；(3) 「完全访问」的判定还要求 `security` 是 `full`——白名单或全部拒绝会不问就拦下命令，不算完全访问；(4) 取严后的结果可能哪一档都不是（策略文件从不问、`kaijibot.json` 总是问，回退停在默认的「全部放行」：每条都问，但到点照样跑），这时说明里列出三个实际值，不冒充「请求批准」。许可卡不猜配置：它用 `exec.approval.get` 问网关这条命令允许哪些决定（`allowedDecisions`），按答案画按钮，查不到或查失败就保持今天的三颗按钮（`ui/src/rpc/approvals.ts` 的 `fetchExecApprovalInfo`）。证据：`P1-red.txt`（同一套测试对原始代码 16 红 2 绿）、`P1-green.txt`（44/44）、`P1-lab.txt` 与 9 张截图（390 px 中英、一张确认条、一张宽屏并排）。实验室要把 `HOME` 和 `KAIJIBOT_HOME` 一起指进临时目录，因为审批文件的路径不跟状态目录走（`src/infra/exec-approvals.ts:183-185`）。收尾判据里属于 P1 的部分同日做完：`docs/web/control-ui.md` 多了一节「Command permission (系统›安全)」；`pnpm check:ci` 9/9（门禁输出摘录在 `P1-gates.txt`）。

阶段判据：P1 勾选；`pnpm test ui/`、`pnpm check` 退出码 0；浏览器证据（390 px 中英，两档各一张，「请求批准」下的一张许可卡）。

### 阶段二：「需要你」的口径与诚实（N1–N5）

只改界面和浏览器通知，不改协议。

- [x] **N1 徽标只数决定。** 徽标与首页横条只数许可、提问、配对三类（`ui/src/app/AppShell.tsx:75-91`、`ui/src/features/home/HomePage.tsx:430-434`）；运行出错单独成组「出错了」，推送、挂不带数字的红点、不进徽标；只有出错而没有待决定的事时，横条写「N 件出错」。完成通知先收进「今天完成」折叠、每张带「知道了」，等新启动器发出后移到「动态」（决定 3）。
  - 测试：`AppShell.badge.test.tsx`、`InboxNav.test.tsx`、`HomePage` 的测试——一条许可 + 一条出错 → 徽标 1、红点在；只有一条出错 → 徽标无、红点在。
  - 落地记录（2026-12-31）：开着的条目分三份的决定在 `ui/src/features/inbox/inbox-groups.ts`（`partitionOpen`、`attentionBadgeOf`），页面、选择栏、徽标和首页横条都读它；这个版本不认识的种类留在「决定」里——照样显示、照样计数，不当通知收走。红点 `nav-inbox-dot` 没有数字，读屏说明是「N 件出错，不需要你决定」。页面与 ≥960 px 的选择栏是同一副样子：「出错了」自成一组，完成通知在「今天完成」折叠里（折叠的开关只在选择栏，页面在没有选择栏的布局才自己画，和「已处理」同一个规矩），从通知点进来时折叠为那张卡打开；完成卡与转交卡的确认按钮写「知道了」。被这条决定取代的断言四处，都已改写：`AppShell.badge` 原先把出错也数进数字；`NeedsYouStrip` 原先一条许可加一条出错写 2，现在写 1；`InboxPage` 原先把出错的卡放在 `inbox-open` 里；`InboxNav` 原先把「运行出错」当作决定里的一个种类组。推送那一半（出错照推、不计数）在 N5。证据：`N1-red.txt`（26 条里 19 红 7 绿；选择栏补的三条另记在末尾）、`N1-green.txt`（94/94；门：`pnpm test ui/` 1148/1148、`pnpm ui:i18n:check` 干净、`pnpm check` 0 警告 0 错误）。
- [x] **N2 卡片四行。** ① 类型词 + 「已等 X」，每分钟走字，有「天」单位（`ui/src/features/inbox/AttentionCard.tsx:128`、`ui/src/domain/bot-status.ts:197-217`）；② 为什么停：提问卡「它要你选：…」，许可卡写是哪件事引出的（这一行要等条目带会话键，现在先留空）；③ 具体内容只出现一次；④ 按钮。卡上写到点会怎样，按生效设置写（读 `exec.approvals.get`）：请求批准「到点它会停下」，完全访问不出现这张卡。
  - 测试：`AttentionCard.test.tsx`——「已等」每分钟变化、超过 24 小时显示「天」；提问只画一次；两种设置下的到点文案。
  - 落地记录（2026-12-31）：实现时定下的五点。(1) 「已等」数整分（`formatWaited`，`ui/src/domain/bot-status.ts`）：卡一分钟才重读一次钟，带秒数的话那两位一分钟里站着不动，不如一个每分钟加一的数诚实；一分钟以内仍读秒。走字对齐到整分，一页上的卡一起翻。(2) 时长格式从一天起读「天」（`duration.d`），首页、动态里超过一天的时长跟着变。(3) 「为什么停」：提问卡的问题行改写成「它要你选：…」，问题在卡上只出现这一次（开着的提问不再画卡自己的详情行；对话页里的提问卡同一句）。许可卡「是哪件事引出的」没有做——条目不带会话键，要第三步网关补字段。(4) 到点会怎样按生效的回退值写三种：停下（`deny`）、照做（`full`）、「清单里的命令照做，其余停下」（`allowlist`，界面分不出某条命令在不在清单里）；生效值照网关的规矩算——策略文件与 `kaijibot.json` 逐项取严，机器人自己的条目压过 `*`、`*` 压过默认值，机器人自己的 `agents.list.<id>.tools.exec` 压过全局的（`ui/src/features/inbox/exec-expiry.ts`）。一页上的命令卡共用一次读取；读不到或值不认识就不写这一行，也不算卡出错，按钮照旧。卡上不写钟点，「还剩 18 分钟」是第三步的事。(5) 没有被取代的断言；卡片右上角原来写「{时长}前活跃」，现在写「已等 {时长}」，选择栏的「等了」也统一成「已等」。证据：`N2-red.txt`（10 红 19 绿）、`N2-green.txt`（94/94；门：`pnpm test ui/` 1160/1160、`pnpm ui:i18n:check` 干净、`pnpm check` 0 警告 0 错误）。
- [x] **N3 点开就能做决定。** 手机上点卡片 = 底部抽屉，动作按钮固定在抽屉底部（`ui/src/components/Sheet.tsx` 的 `footer`）；从通知点进来直接开抽屉；通知类点开即「知道了」并且抽屉随之关闭（今天抽屉还开着、底下的卡已经没了，`ui/src/features/inbox/InboxPage.tsx:47-72`）；「出错了」组有「都算了」，逐条确认（现有的「全部标为已确认」会连完成一起清，`src/gateway/attention-registry.ts:712-726`，不用它）。
  - 测试：`InboxPage.test.tsx`、`AttentionCard.test.tsx`——抽屉里有按钮；点「详情」后通知类条目被确认且抽屉关闭；「都算了」只确认出错类。
  - 浏览器：390 px，软键盘不会盖住抽屉底部的按钮（盖住就把按钮挪到抽屉顶部，并在汇报里说明）。
  - 落地记录（2026-12-31）：卡片的按钮抽成一个组件（`ui/src/features/inbox/AttentionActions.tsx`），卡片和抽屉底部画的是同一份；抽屉底部的测试 id 用 `drawer-` 前缀，和卡片的同时在屏上也不重名（`InboxDecisionFooter.tsx`）。实现时定下的六点。(1) 「点卡片」是点卡片头：有 `onOpen` 时卡片头是一个按钮，卡上的按钮各管各的。(2) 决定类点开 = 抽屉（底部是它的按钮）；通知类在手机上点开即确认、不开抽屉——没有可决定的，也就不会有抽屉开在一张已经没了的卡上；确认被拒时才打开抽屉，那里有它的按钮和报错。从通知进来的深链接同理：决定类自己打开抽屉（每个条目只请求一次，关上后不会被后续的清单变化再顶开），通知类到达即确认。(3) 抽屉随条目走：在底部做了决定、在底下的卡上做了、或在别的屏幕做了，抽屉都关闭（`AppShell.tsx`）。(4) 抽屉「属于打开它的那个标签页」改成派生状态：原来靠一条换页就重置的 effect，它在挂载时也跑，会把页面同一帧里请求打开的抽屉顺手关掉——深链接到达时抽屉打不开，就是这么来的。(5) 抽屉正文里的两句旧话跟着改：「决定要在中间的卡片上做」只在没有底部按钮的布局显示；开着的提问在正文里不再重复一遍（底部已经在问）。(6) 「都算了」逐条确认，只碰出错类；页头的「全部标为已确认」照旧。软键盘：无头浏览器没有键盘，用缩视口模拟（可见区域缩到 500 px、400 px，输入框聚焦），抽屉最高 85dvh、正文自己滚动，底部按钮始终在视口内，没有挪到顶部；这是模拟不是真机。没有被取代的断言。证据：`N3-red.txt`（9 红 33 绿）、`N3-green.txt`（463/463；门：`pnpm test ui/` 1175/1175、`pnpm ui:i18n:check` 干净、`pnpm check` 0 警告 0 错误）、`N3-lab.txt` 与 11 张 390 px 截图（中英：清单、许可抽屉、拒绝后、提问抽屉、两种缩小的视口、都算了之后、通知深链接、点通知卡）。
- [x] **N4 状态说实话。** 拉取失败整页「没拿到清单 · 重试」（`ui/src/state/initial-sync.ts:152-172`、`InboxPage.tsx:163-168`）；老版本网关写「不支持」（`initial-sync.ts:92-96`）；界面和网关断开时出黄条、按钮变灰；动作失败先给中文（`AttentionCard.tsx:100-101`、`question-card.tsx:78`）；网关重启后有未决条目对不上时写「重启时有 N 件没等到你，已失效」，只在网关运行时长（`uptimeMs`，`src/gateway/protocol/schema/snapshot.ts:51`）短于上次间隔时才立，分得清「重启了」和「你已经在别处批了」；页面重新可见时重拉清单。
  - 测试：`InboxPage.test.tsx`——拉取失败一次后重试按钮出现并可用；不支持时不出「现在没有需要你的事」；短运行时长立「已失效」、长运行时长不立。
  - 落地记录（2026-12-31）：六件事的落点与定下的选择。(1) 拉取失败：`ui/src/state/initial-sync.ts` 把拒绝留在存储的 `error` 上——存原始原因，不存翻译好的句子（语言换了它不跟着变）；原因经 `ui/src/domain/error-reason.ts` 的 `errorReasonText` 去掉 `…Error:` 前缀、并成一行、截 160 字。清单还没到手时整页「没拿到清单：{原因} · 重试」；已有清单立着时在清单上方一行说。「重试」和页面重新可见（visibilitychange 回到可见且连着）走同一个重拉（`InboxPage.tsx`）。放弃的备选：重试只放在顶栏——那是在说连接，不是在说清单。(2) 不支持：存储的 `unsupported`（hello 里没有 attention.list）之外，页面同时看连接的能力 `capabilities.attention`——hello 一到就写，不等拉取。(3) 断开：只在 `reconnecting` 时出黄条「和网关断开了，连上后清单会自己更新。」，卡上的按钮没连上就变灰（`AttentionActions.tsx`、`question-card.tsx`）；网关从一开始就没连上时仍是「加载中…」，那时没有东西被拒绝。(4) 动作失败：`ui/src/features/inbox/action-error.ts` 的 `describeActionError`——「没办成。{原因}」，原因三选一：没送到（和网关断开了，没送到）/ 网关没接受：{原始原因} / 出错了：{原始原因}；卡片、提问卡、「知道了」共用。出错卡上运行本身的报错仍是原文（本条只管动作失败）。(5) 重启：`ui/src/state/stale-decisions.ts` 在 localStorage 记着上次开着的决定（`kaijibot.attention.decisions`，只记决定，不记通知）；每次带 attention.list 的 hello 之后，网关的启动时刻（now − hello.snapshot.uptimeMs）晚于它们被看见的时刻、而清单里已经没有它们，才立「重启时有 N 件没等到你，已失效。」加「知道了」；网关一直开着 = 在别处批了，不出声；运行时长不知道，不出声；拉取被拒绝 = 清单未知不是空，不判。只说一次，「知道了」同时清存储和记录。没有被取代的断言；新增 `error-reason.test.ts`、`stale-decisions.test.ts`、`action-error.test.ts`（4 + 13 + 4 条），`initial-sync.test.ts` 三条，`InboxPage.test.tsx` 六条。证据：`N4-red.txt`（6 红，另 3 个文件因模块还不存在而失败）、`N4-green.txt`（55/55；门：`pnpm test ui/` 1207/1207、`pnpm ui:i18n:check` 干净、`pnpm check` 0 警告 0 错误、`pnpm format:check` 干净）、`N4-lab.txt` 与 11 张 390 px 截图（中英：清单、断开黄条、拉取失败、不支持；重试后与重启 zh-CN）。实验室抓到并修掉的一处：「没拿到清单：GatewayRequestError: …」带着错误类的名字。
- [x] **N5 通知与锁屏。** 出错照推、不计数；浏览器通知点开即确认（现状）；安卓锁屏只写「KaijiBot 需要你」，不露原始命令（`android/app/src/main/java/com/kaiji/launcher/core/AttentionEvents.kt:58-63`）；完成与转交的通知落到那段对话（`#session=<key>`，`ui/src/domain/deep-link.ts:67-80` 的解析路径）。
  - 安卓那一处需要本机构建；构建不了就停下汇报（停止条件 3）。
  - 落地记录（2026-12-31）：(1) 出错照推、不计数：推送一半原本就在（`ui/src/features/notifications/notifier.ts` 的 run.error 走提醒一档、同一机器人 10 分钟内合并），计数一半在 N1；本条加了一条测试把「照推」钉住，没有改行为。(2) 落到那段对话：网关的条目不带会话键（`attention-registry.ts` 的条目只有 agentId 和 detail.runId），而阶段二不改协议，所以界面自己记：每条连接都会收到运行开始的 `sessions.changed`（phase=start，带 runId 和 sessionKey），`install.ts` 把 runId → sessionKey 交给 notifier 记着（最多 500 条，`rememberRun`）；run.done、run.error（id 里带 runId）和 handoff.done（detail.runId）的通知点开时，按 `resolveSessionRedirect` 的形状落到 `{ route: "bot", params: { id, session } }`；这一页没见过它开始的运行，照旧打开机器人的页面。条目自带 sessionKey 时直接用。handoff.done 记得被转交那轮运行的会话时打开它（结果在那里），否则照旧打开发起人的页面。只对通知类（通道 2）这么做；普通回复的通知（通道 1）没动。顺带修掉一处：run.done 吞掉自己那轮最终回复的去重原先只认条目顶层的 runId，而网关把它放在 detail 里，线上一直没生效——现在 `runIdOf` 两处都认。放弃的备选：给条目加 sessionKey 的协议增量（更准，但违反阶段二「不改协议」）。没有被取代的断言；新增 `notifier.test.ts` 六条、`install.test.tsx` 一条。(3) 浏览器通知点开即确认：现状，没动。(4) 安卓锁屏：本机能构建（SDK 与 Gradle 8.7 缓存都在，`ANDROID_HOME=~/Library/Android/sdk ./gradlew --offline :app:testDebugUnitTest :app:assembleDebug` 改动前后都通过），所以改了：通知本身照旧带原文，另建公开版本「KaijiBot / 需要你」，通知设 `VISIBILITY_PRIVATE` 挂上它（`AttentionEvents.lockScreenVersion`、`NotificationService.postAttentionNotification`）；新增 `AttentionEventsTest` 一条。没验证的：锁屏上的实际显示（没有模拟器也没有真机）。普通的聊天回复通知不在本条范围，仍带回复预览上锁屏，等操作者定。证据：`N5-red.txt`（界面 6 红 + 安卓编译失败）、`N5-green.txt`（25/25；安卓 10/10、BUILD SUCCESSFUL；门：`pnpm test ui/` 1214/1214、`pnpm ui:i18n:check` 干净、`pnpm check` 0 警告 0 错误、`pnpm format:check` 干净）、`N5-lab.txt` 与 1 张 390 px 截图（真实的通知对象、点开落到出错的那段对话）。

阶段判据：N1–N5 勾选；`pnpm test ui/`、`pnpm ui:i18n:check`、`pnpm check` 退出码 0；浏览器证据（320 / 390 / 480 px 中英，至少：有一条许可、一条提问、一条出错、只有出错、拉取失败、抽屉里做决定）。

- 阶段判据记录（2026-12-31）：N1–N5 都已勾选。门：`pnpm test ui/` 134 个文件 1214/1214、`pnpm ui:i18n:check` 干净、`pnpm check` 0 警告 0 错误、`pnpm format:check` 干净。浏览器证据 42 张（`S2-<宽>-<语言>-<状态>.png`，320 / 390 / 480 px × zh-CN / en × 七种状态：一条许可、一条提问、抽屉里做决定、在抽屉底部做了决定之后、一条出错加一条许可、只有出错、拉取失败），说明在 `S2-lab.txt`。

### 阶段三：「动态」的日记流（D1–D4）

- [x] **D1 日记流成为全端默认。** `ActivityView` 多一个 `diary`，不带 `view` 的地址落到它；看板、事件墙、时间线降为视图（`ui/src/features/activity/activity-params.ts:37-62`）。1.3 列出的钉住的测试与 `docs/web/control-ui.md` 同步改，注释里写明是操作者 2026-12-30 的决定取代了 2026-12-22 的。
  - 测试：`activity-params.test.ts`、`ActivityPage.test.tsx`、`ActivityNav.test.tsx` 的默认视图用例先红后绿；三个旧视图各自的用例原样通过。
  - 落地记录（2026-12-31）：`ActivityView` 多了 `diary`，不带 `view` 的地址落到它；带 `row` 不带 `view` 的旧链接照旧落到事件墙。看板、事件墙、时间线的地址各写自己的 `view`（日记的默认地址不写）。选择栏和手机页头的视图开关第一项是「日记」；种类筛选只在事件墙出现（原先看板也躲开了，日记同样没有种类）。日记的容器是 `ui/src/features/activity/DiaryStream.tsx`（D1 只放视图和空态，卡片是 D2 的，页头是 D3 的）。被这条决定取代的断言（都是「不带 view 的地址是看板」这一个意思），注释里写明操作者 2026-12-30 的决定取代了 2026-12-22 的：`activity-params.test.ts` 五处（空地址、不可用的值、只带种类的地址、`writeActivityParams({}, BOARD)` 现在写出 `view=board`、patch 与 same 对日记也成立）；`ActivityPage.test.tsx` 看板的三条用例改从 `?view=board` 打开，断言原样；`ActivityNav.test.tsx` 两条（空地址是日记；手机页头点看板后地址带 `view=board`）。`docs/web/control-ui.md` 的两处（页面一览表、动态一节）同步改。证据：`D1-red.txt`（35 条里 7 红 28 绿）、`D1-green.txt`（35/35；门：`pnpm test ui/` 1215/1215、`pnpm ui:i18n:check` 干净、`pnpm check` 0 警告 0 错误、`pnpm format:check` 干净）。
- [x] **D2 日记卡。** 一张卡一件事，从同一份缓冲区来；卡头一枚来源章，第一步三种：替你做了、在等你、出错了；三行：一句结果（第一步用回复的首行）、为什么（用户当时的话截一行，或它的理由）、动了什么和时间；点卡 = 抽屉：结果 → 为什么 → 经过（工具行默认收起）→ 参数。
  - 落地记录（2026-12-31）：一张卡是一轮运行，由 `ui/src/features/activity/diary.ts`（`diaryCardsOf`）从同一份缓冲区折叠，`DiaryStream.tsx` 画。章：回复落地是「替你做了」，用户停掉的一轮也算（带着已说出的话，不算出错了）；等提问或等批准是「在等你」；出错是「出错了」。正在跑、没有在等的轮次不立卡（它是 D3「现在」行的）；子代理的轮次不立卡（是父轮次的事）。三行：结果（回复首行去记号；出错的取错误首行）、为什么（缓冲区里有的用户原话截一行）、动了什么和时间（最多三个名字加「等 n 项」，一次提问和一次等批准不算动了东西；时刻与用时）。**为什么的来源**：网关的实时帧不带用户的话（不广播用户消息，`sessions.changed` 也不带），所以今天只有回填的轮次有——回填的开始帧带 `userText`（`ui/src/domain/timeline.ts` 的 `stripRowText` 去掉信封和每轮上下文，截一行）；尾巴截断、开始帧被拿掉的开放轮次，话挂在它的工具帧上。实时看到的轮次暂无这一行；要让它有，需要网关在增量字段里带上用户的话——记为后续项，本条不做。**点卡 = 详情**：地址写 `?item=<runId>`（`activity-params.ts` 的 `item`，只在日记视图下有效，换视图放手）；宽屏是详情栏，960 起是抽板，手机和窄屏是抽屉（`ActivityInspector.tsx` 的日记分支）。顺序：结果 → 为什么 → 经过（一个按钮展开；每条工具行里的参数各自收着）→ 参数（开始、用时、运行、会话）→ 打开对话；再点一次选中的卡收起。「在等你」的卡另带去「需要你」的链接（去回答 / 去处理），链接的点击不冒泡到卡。`ask_user` 的动词从「使用」改成「问你」（事件墙的行与经过都用），对象取 `question`。被这条取代的断言：无。放弃的备选：整卡用 `<button>`（链接不能嵌在里面，改用 role=button 的 article）；每轮实时结束后读一次对话记录补「为什么」（每轮一次 chat.history，规格没要）；把提问和等批准算进「动了什么」（读成「动了 {空}」）。证据：`D2-red.txt`、`D2-green.txt`，实验室截图 `D2-390-zh-CN-list.png`、`D2-390-zh-CN-steps.png`、`D2-320-zh-CN-drawer.png`、`D2-480-en-list.png`、`D2-480-en-details.png`。门：`pnpm test ui/` 1233/1233、`pnpm ui:i18n:check` 干净、`pnpm check` 0 警告 0 错误、`pnpm format:check` 干净。
  - 测试：`derive` 的新函数——一次有工具调用的运行折成一张卡，结果行取回复首行；出错的运行章是「出错了」；等待中的运行章是「在等你」。
- [x] **D3 页头与各种空。** 标题「动态」加日期，「从 hh:mm 连接起」降为页脚小字；离开超过 30 分钟回来给一句「你不在的这段时间」，写明覆盖范围（只含最近 24 小时、最近 12 段对话，不含定时与心跳）；「现在」压成一行可横滑的状态胶囊，点开才列卡；动态 tab 不挂数字徽标。空（今天真没事）、没读到记录、断线各有文案。手机上的可见标题改 `ui/src/app/panes.tsx:33` 的名单与 `ui/src/app/AppShell.test.tsx:221-227` 的断言。
  - 落地记录（2026-12-31）：**页头**：`PAGES_WITH_OWN_HEADING` 加了 `activity`——手机和窄屏上页面自己写 `<h1>动态</h1>`，日期（`Intl.DateTimeFormat`，中文「12月31日」、英文「December 31」）是标题旁的独立标签，不进 h1（这样「页面自带标题时壳的标题让位」那条用例的 `[title]` 断言对所有页一致）；960 起顶栏的 tab 标题照旧。「从 hh:mm 连接起」和「含连接前的记录」挪到页脚 `activity-footer`（测试 id 不变）。**「现在」行**：`DiaryStream` 顶上一行胶囊（看板四列压成一行：在做 / 等你 / 出错了 / 做完，各带数），横向可滑，为 0 的不画；点一枚只列那一类（地址写 `?stamp=`，再点放开），正在跑的轮次只在这里成卡（`diary.ts` 多了 `running` 一枚章和 `doing`——它正做着的那次调用；默认流不画它）。**离开摘要**：离开的时刻记在 localStorage（`kaijibot.activity.seenAt`，页面隐藏或卸载时写，打开时也写一次——紧接着刷新不算离开），超过 30 分钟回来给一句「你离开了 {时长}：做完了 {n} 件，出错了 {m} 件。只含最近 24 小时、最近 12 段对话，不含定时与心跳。」，只数这次到访开始之前的卡；没有就写「没有读到它做的事」。**不含定时与心跳怎么做到**：回填时认出网关自己起的轮次——存的用户行以 `System: [时间]` 开头、后面是网关写给模型的提示（`ui/src/domain/run-reason.ts`，判定用 `src/shared/system-event-turn.ts`，开头的提示句逐条配了起因：心跳、定时、主动洞察、技能进化信号、异步命令跑完；一份测试保证 `RUN_PROMPT_OPENERS` 每一条都有起因），开始帧带 `system`/`reason`，摘要不计它们；卡上的「为什么」一行对这类轮次写「起因：心跳」。实时帧里认不出（网关不带），实时看到的轮次照旧计。**各种空**：安静的一天「今天它没做什么。」（连上且读完了、没有卡）；没读到「没读到今天的记录」+「重试」（回填每段对话都被拒时就出，自动重试照旧，重试按钮从零再读；在所有视图之上）；断线时页脚多一行「断线了：连上之前看不到新的。」（连着网关时不出安静的话）；读的时候写「正在读今天的记录…」；点开一枚空的胶囊写「这一类没有。」。**徽标**：动态 tab 从来没有过徽标，加了一条钉住的用例。**被这条决定取代的断言**：`AppShell.test.tsx` 手机那段——原断言壳的 h1 藏在屏幕外（给读屏），现在页面自带可见标题、壳的不画（那段改为把 `ActivityPage` 当子元素渲染）；D2 今早写的「正在跑的轮不是卡」改写为「正在跑的轮是在做的一张卡」；`activity-params.test.ts` 的常量和字面量加了 `stamp: "*"`、`ActivityPage.test.tsx` 的 `beforeEach` 装了假的 localStorage。放弃的备选：日期放进 h1（破坏「页面标题只有名字」的断言）；摘要右侧的「读给我听」（评审提过，规格没列，操作者不要自动朗读，按钮也不加）；空态里的「定时任务下次 08:00 跑」（要网关给定时表，第一步没有）；实时轮次的心跳认别（要协议加字段，归到 D2 记的后续项）。证据：`D3-red.txt`（17 红）、`D3-green.txt`，实验室截图 `D3-390-zh-CN-away.png`（标题、日期、离开摘要、「现在」行、第一张卡在首屏）、`D3-390-zh-CN-pill-failed.png`、`D3-320-zh-CN.png`、`D3-480-en.png`、`D3-480-en-away.png`、`D3-390-zh-CN-read-failed.png`、`D3-480-en-read-failed.png`、`D3-480-en-offline.png`。门：`pnpm test ui/` 1248/1248、`pnpm ui:i18n:check` 干净、`pnpm check` 0 警告 0 错误、`pnpm format:check` 干净。
  - 测试：`ActivityPage.test.tsx`——三种空态文案；离开摘要只在超过 30 分钟时出现并写明覆盖范围；手机布局有可见标题。
- [x] **D4 回填与断线。** 重连后补读重做：只读上次读到之后、这次连上之前结束的轮次，与实时帧按时间戳去重，给回填的轮次一个稳定键（今天整段替换、只有上界，重读会让同一件事出现两次：`ui/src/state/activityBuffer.ts:78-86`、`:143`，`ui/src/features/activity/backfill.ts:19-21`、`:40-47`）；断线时横幅「hh:mm–hh:mm 的记录没读到 · 重试」；页面重新可见时补读；时间线的时钟往上翻时暂停、离开再回来还在（`ActivityPage.tsx:87`）。
  - 落地记录（2026-12-31）：**重连后补读**（`ui/src/features/activity/backfill.ts` 的 `ReadWindow`、`ui/src/state/activityBuffer.ts` 的 `coveredUntil`）：上次读到之后（`since` = 缓冲区里最后一件事的事件时刻，帧的 `ts`，不是到达时刻）到这次连通（`until` = 新 hello 或页面重新可见的时刻）之间结束的轮次才读；开始早于 `since` 的轮次整轮跳过，除非它正是还开着的实时轮次（同一会话、开始时刻相差 ≤2 秒）——这一轮认领到实时运行自己的 id 下，开始帧带原话，把断线期间落地的回复接在它后面。**稳定键**：回填的轮次 id 从「会话 + 尾巴里的序号」改成「会话 + 这一轮开始的时刻」（`hist:<session>:<startedAt>`），重读不再把同一件事变成另一件。**去重**：缓冲区按边合并（`edgeKeyOf`：工具边是 事件|runId|phase|toolCallId，其余是 事件|会话|runId|phase|id|到达时刻）；补读给出的边从 `items` 里拿掉实时那份（转写那份带原话）。**横幅**：补读每一段对话都被拒（或抛错）时出「hh:mm–hh:mm 的记录没读到」+「重试」，起点是缓冲区最后一件事的时刻，终点是新 hello 的时刻；重试按原来的两端再读一次。只有一部分对话被拒不横幅（和首次读的规矩一致）。**页面重新可见**：隐藏 ≥2 秒再显示，且连着网关，就补读（`until` = 现在）；`<2` 秒什么也不读。**时间线暂停**：事件墙往上翻（离底 ≥80 px）时时钟停住、回到底部继续；暂停按钮的状态存 localStorage（`kaijibot.activity.paused`），离开再回来还在。**第一次读在路上时来了 hello**：那次读落地后补发一次补读（先红后绿的一条用例）。**被这条取代的断言**：`backfill.test.ts` 里 `hist:${KEY}:0` 这类按序号的键（三处）与 `hist:${KEY}:0/1/2` 的集合（一处），改成稳定键，注释写明。放弃的备选：横幅按到达时刻算起点（漏掉迟到帧之后开始的轮次）；部分被拒也横幅（和首次读不一致，噪声大）；补读自动重试（横幅上给重试按钮，不自动打网关）。证据：`D4-red.txt`（9 红：缓冲/回填 5、页面 4）、`D4-green.txt`，实验室截图 `S3-*-gap.png`、`S3-390-zh-CN-offline.png`、`S3-480-en-offline.png`、`S3-*-after-retry.png`（390 中、480 英）。门：`pnpm test ui/` 1256/1256、activity 一族加缓冲区 115/115、`pnpm ui:i18n:check` 干净、`pnpm check` 0 警告 0 错误、`pnpm format:check` 干净。
  - 测试：`backfill.test.ts`、`activityBuffer` 的测试——同一轮次补读两次只出现一次；断线期间的轮次在重连后被读到；暂停状态跨离开保留。

阶段判据：D1–D4 勾选；`pnpm test ui/`、`pnpm ui:i18n:check`、`pnpm check` 退出码 0；浏览器证据（320 / 390 / 480 px 中英，至少：默认落在日记流、有替你做了 / 在等你 / 出错了三种卡、离开摘要、断线横幅、三个旧视图各一张）。

### 阶段四：入口前置的多用户画像（U1–U6）

- [x] **U1 开关与用户名登记表。** 新配置键 `gateway.controlUi.multiUser`，**默认 `true`**（五个地方同步：zod、标签、帮助、类型、生成文件）。登记表放状态目录 `users.json`（原子写），第一项是旧身份 `{ id: "operator", legacy: true }`，名字可改；其余项 `{ id: 用户名的 slug, name }`。登记表在第一次改动时才落盘，不为只有旧身份的安装创建文件。四个增量方法：`ui.users.list` / `create` / `rename` / `remove`，都要 `operator.admin` 范围。删用户名不删画像数据（文件留在原地，同名重建可接回）。开关关掉时这些方法回「不支持」，握手不带用户，其余行为与改前逐字相同。
  - 测试：`src/config` 的回归测试走 `validateConfigObject`（默认值与关闭两种）；登记表的增改删、slug 冲突、删除保留数据、未改动不落盘；方法在开关关掉时的回应。
  - 落地记录（2026-12-31）：**开关** `gateway.controlUi.multiUser` 五个地方齐了：zod（`src/config/zod-schema.ts` 的 controlUi 对象里 `z.boolean().default(true)`，所以 `gateway.controlUi: {}` 解出来就是 `true`）、标签（Control UI Multi-User）、帮助、类型（`src/config/types.gateway.ts`）、生成文件（`schema.base.generated.ts`、`docs/.generated/config-baseline.{json,core.json,sha256}`；`plugin-sdk-api-baseline.sha256` 跟着重生成了——config baseline 的散列在它里面）。判定函数 `isMultiUserEnabled`（`src/gateway/ui-users.ts`）：只有显式 `false` 算关。**登记表** `src/gateway/ui-users.ts`，状态目录下 `users.json`（`resolveStateDir()`；`server.impl.ts` 建一个 `createUiUsersStore` 放进 context 的 `uiUsers`），内容 `{ version: 1, users }`，原子写（`writeJsonAtomic`）。默认只有旧身份 `{ id: "operator", name: "Operator", legacy: true }`；**第一次改动才落盘**（只 list 不写）；文件坏了或没有时读成只有旧身份，下一次改动重写成合法文件。**slug**（`userIdForName`）：小写；任何文字的字母数字都留（中文留原字，所以「凯继」就是 id），空白和标点折成 `-`，连续折叠去首尾，最多 32 个码点；名字去掉首尾空白、内部空白并成一个空格，最多 40 字；名字没有可做 id 的字（如「!!!」）回 INVALID_NAME。**四个方法** `ui.users.list` / `create` / `rename` / `remove`（`src/gateway/server-methods/ui-users.ts`，协议 schema 在 `src/gateway/protocol/schema/ui-users.ts`，列表进 `BASE_METHODS`，范围全在 `operator.admin`）。create 回 `{ user, users }`；rename 回 `{ user, users }`；remove 回 `{ users }`；list 回 `{ users }`。名字或 slug 撞了（不分大小写；operator 也算）→ INVALID_REQUEST，details.reason = NAME_TAKEN；删旧身份 → LEGACY_REMOVAL；删新用户只删登记表一项，画像文件原地不动，同名重建拿回同一个 id。并发改动由 store 的锁串行。**开关关**：四个方法都回 INVALID_REQUEST，消息 `not supported: gateway.controlUi.multiUser is off`，details.reason = MULTI_USER_OFF，不写文件；其余行为今天逐字不变（U2 起握手不带 user）。context 没有登记表（如精简测试网关）时回 UNAVAILABLE。**定下的**：旧身份默认名字 `Operator`（可改）；改名也要求名字能过 slug；remove 不接受旧身份。被这条取代的断言：无。证据：`U1-red.txt`（config 1 红、method-scopes 4 红、两个新文件因模块不存在失败）、`U1-green.txt`（定向 70 + 14；`pnpm test src/config` 957、`pnpm test src/gateway` 2599、`pnpm check` 0/0、`pnpm format:check` 干净、`pnpm check:ci` 9/9）。
- [x] **U2 握手带用户。** `connect` 参数增量加 `user?: { id }`（`src/gateway/protocol/schema/frames.ts:20-70`），`hello-ok` 回显生效的用户；`chat.send` 的发话人取它：旧身份仍是 `operator`，其余是用户名，名字是用户起的名字（`src/gateway/server-methods/chat.ts:1947-1949`）。新用户的会话键是 `agent:<机器人>:ui:<用户名>`；从 `sessions.create` 开的会话也归这个用户。协议文档 `docs/gateway/protocol.md` 同步。
  - 测试：握手带用户与不带用户的两种连接；`chat.send` 的 `SenderId` / `SenderName`；会话键的形状；`resolveCognitiveUserId("agent:main:ui:kaiji")` 得 `kaiji`。
  - 落地记录（2026-12-31）：**协议** `ConnectParamsSchema` 加 `user?: { id }`（`src/gateway/protocol/schema/frames.ts`，additionalProperties:false），`HelloOkSchema` 加 `user?: UiUserSchema`（id/name/legacy?）；`GatewayWsClient` 与 `GatewayClient` 各加 `user?: UiUser`。**握手**（`src/gateway/server/ws-connection/message-handler.ts`，认证通过之后）：role=operator 且 `isMultiUserEnabled(loadConfig())` 时读 `buildRequestContext().uiUsers` 的 list——wanted 缺省或 `operator` → 旧身份（登记表里 `legacy:true` 那项，名字取登记的；读不到就退默认 `{ id:"operator", name:"Operator", legacy:true }`，不拒绝连接）；登记过的 id → 该用户；没登记的 id → 回 INVALID_REQUEST `unknown user: <id>`（details.reason UNKNOWN_USER）并关连接（UI 里过期的选择不能写进别人的画像）。解析出的用户进 `helloOk.user` 与 `nextClient.user`；开关关时字段被忽略、hello-ok 不带 user、其余逐字不变。节点连接不读 user。**发话人**（`src/gateway/server-methods/chat.ts:1947`）：`client?.user` 在 → `SenderId = user.id`、`SenderName`/`SenderUsername = user.name`；不在 → 原映射。**会话键**：`sessions.create` 不带 key 时 `buildDashboardSessionKey(agentId, client?.user)` —— 非 legacy 且非 operator 的用户得 `agent:<agent>:dashboard:<uuid>:sender:<id>`（`resolveCognitiveUserId` 读 :sender: 段得该用户），旧身份/无用户不变；新用户的 Control UI 主会话键 `agent:<agent>:ui:<id>` 由 U3 在界面侧用，尾段同样解析成该用户（`identity.test.ts` 两条新断言）。`sessions.compaction.branch` 不取 client，检查点分支保持原键（决定，分支属于原会话的延伸）。**文档** `docs/gateway/protocol.md`：握手一节写 connect.user / hello-ok.user 与发话人、会话键，新增「Control UI user registry」小节写 `ui.users.*` 四个方法和开关关的回应。被这条取代的断言：无。证据：`U2-red.txt`（握手 5 红，chat.sender 2 红 2 绿）、`U2-green.txt`（定向 44 条；`pnpm test src/gateway` 2608；`pnpm check` 0/0；format 干净；`pnpm check:ci` 9/9，protocol 类型进了 plugin-sdk API 面，`pnpm plugin-sdk:api:gen` 重生成了 hash）。
- [x] **U3 界面入口：谁在用。** 连上后，用户名多于一个时第一屏列出它们（记住上次的选择；有「添加用户名」），选一个再进界面；顶栏菜单里可切换。只有一个用户名时不出现这一屏，和今天一样。界面里写死 `agent:<机器人>:main` 的地方（1.3 列了七处）改成「当前用户的主会话」；对话页列表里当前用户的主会话排最前。
  - 测试：`AppShell` / 新的入口组件的测试——两个用户名时出现选择屏，选择后连接带上用户；一个用户名时不出现；切换后主会话键随之变化。
  - 浏览器：390 px 中英，选择屏、添加用户名、切换。
  - 落地记录（2026-12-31）：**状态** `ui/src/state/uiUserStore.ts`（每份 `createAppStores()` 一个 `uiUser` store：`users`、`current`、`loaded`、`unsupported`、`error`、`rev`）+ 纯助手 `ui/src/domain/ui-user.ts`（`namedUserIdOf`、`mainSessionKeyFor`、localStorage `kaijibot.uiUser` 的读写清、`userInitialOf`）。**何时问** `entranceNeeded`：清单到了、`hello.user` 在（开关开）、名字多于一个、并且记住的名字 ≠ `hello.user.id`。**选择** `chooseUiUser`：写 localStorage、bump `rev`，选的不是当前连接用户时 `getGatewayConnection().retryNow()` 重连（一次重连）。**连接**：`GatewayBrowserClientOptions.user` / `GatewayConnectParams.user` / `GatewayHelloOk.user`；`GatewayConnectionDeps` 加 `loadUser`/`clearUser`（浏览器默认读写 localStorage）；选人时每次造 client 读 `loadUser` 带上 `user: { id }`。`UNKNOWN_USER`（U2 的 details 补了 `code: "UNKNOWN_USER"`）：`clearUser` 清掉过记忆就立刻无用户重连、入口再问，没得清按普通失败重试。**hello 后** `syncUiUsers`（`createOnHello` 里、`runInitialSync` 前）：`hello.user` 在 → 问 `ui.users.list`；不在 → `unsupported: true`、不问；清单被拒只记 `error`、不挡启动（入口不出现，按 hello 解析到的用户跑）。**界面**：`ui/src/features/users/UserEntrance.tsx`（整屏卡片：「谁在用？」/ Who's using KaijiBot?，每行首字母头像 + 名字 + 「当前」/ Current 徽标；「添加用户名」/ Add a name 展开 `AddUserForm`），`AppShell` 在 `entranceNeeded` 时只画入口、不画壳，窗口标题跟入口；`AddUserForm` 调 `ui.users.create` 后立刻选新用户（新建即用）；`ui/src/app/UserMenu.tsx` 顶栏用户菜单（仅 `current && users.length > 1` 出现，头像+名字、<560 px 只留头像，`role=menu`/`menuitemradio`+`aria-checked`，可切可添加，点外/Esc 关）。**主会话键** `sessionMainKey(botId, user?)`（`domain/session-list.ts`→`mainSessionKeyFor`：具名用户 `agent:<bot>:ui:<id>`，旧身份/无用户 `agent:<bot>:main`）；`useCurrentUiUser()` 钩子；改过的七处：`BotPage.tsx`（两处）、`panes.tsx` 的 `BotInspector` 默认键、`ConversationNav.tsx` 的 `BotRow` 停止兜底、`HomePage.tsx` 的 `confirmStop` 兜底、`BotsToolsTab.tsx` 的 `tools.effective` 键、`board.ts` 的 `homeCardOf`（`boardCardsOf` 加 `user`，`ActivityBoard` 传入）；`info-panel/sessions.tsx` 给 `listableSessions` 传 `user`，当前用户的主会话在置顶之后排最前。**定下的**：会话清单不过滤其他用户开的 dashboard 会话（只换主会话；隔离不扩大）；清单被拒不让入口出现也不挡启动；`ui.users.rename`/`remove` 没有界面入口，进 `method-coverage` 的 `CONSOLE_ONLY` 写原因（入口与菜单只列出、添加、切换；改名/删除是少见的 operator.admin 运维操作，留在控制台），并给四个 `ui.users.*` 补了 `METHOD_NOTES`。**外观**：`styles/index.css` 末尾 User 段（新容器查询阈值 560 / 380 px，不动 `topbar-layout.test.ts` 钉住的阈值）；i18n 加 `user` 节并 `sync --write` 重生 `zh-CN.meta.json`。被这条取代的断言：无。证据：`U3-red.txt`（8 文件 12 红）、`U3-green.txt`（定向 89；`pnpm test ui/` 1281；i18n clean；check 0/0；format 干净；`pnpm build` 0）与实验室截图 `U3-320/390/480-{zh-CN,en}-{entrance,add,menu}.png`、`U3-390-{zh-CN,en}-single.png`（单用户名：无选择屏、无用户菜单）。
- [x] **U4 每个机器人认得出他。** 发话人名字进模型的上下文（`SenderName`，`src/auto-reply/reply/get-reply-run.ts:869-871`）；画像与纠错按 `(agentId, 用户名)` 各读各的（`get-reply-run.ts:308-326` 现状即如此）；认知页读当前用户（`ui/src/features/system/cognitive/CognitiveSection.tsx:125` 不再取列表第一个人）。先在 `docs/ACCEPTANCE.md` 加一节「控制界面多用户画像」的 happy path 与 reverse acceptance，再写测试。
  - 测试：两个用户名、两份不同的画像 → 模型请求体里的「User Cognitive Profile」不同、发话人名字不同；一个用户的新画像不写进另一个的文件。
  - 落地记录（2026-12-31）：**验收文档** `docs/ACCEPTANCE.md` 新增第 10 节「Control UI Multi-User Profile（控制界面多用户画像）」：happy path 六行（入口、握手、对话、模型上下文、画像隔离、认知页）+ Passes iff + 五条 reverse acceptance。**服务端没有新的生产代码**：U2 的 `chat.send` 已把具名用户的 `SenderId=user.id`、`SenderName/SenderUsername=user.name` 写进消息上下文（`src/gateway/server-methods/chat.ts:1951-1954`），`get-reply-run` 的认知段按 `resolveCognitiveUserId(undefined, sessionCtx.SenderId)` 读各自的画像与纠错（现状），`inbound-meta` 的 `Sender (untrusted metadata)` 块把名字写进用户消息；新测试 `src/auto-reply/reply/get-reply-run.users.test.ts` 用真实 PersonaStore/CorrectionStore/identity/context-writer/inbound-meta + 临时状态目录锁住「凯继一轮只带凯继的画像/纠错/发话人名、旧身份一轮只带旧身份的」「凯继一轮只清他自己的 pendingInsightDelivery，operator 的 persona 与 correction 文件逐字节不变」。**认知页** `ui/src/features/system/cognitive/CognitiveSection.tsx` 用 `useCurrentUiUser()`：`pickInitialTarget` 首次选中当前用户（有画像选他所在的 agent；没画像也选他本人，不落回列表第一个），`pickUserForAgent` 切 agent 时同样优先，`withCurrentUserOption` 在当前用户还没有数据条目时把他的注册名补进下拉，纠错页 `corrections.users` 也优先当前用户；空态改按 `userId` 判断（当前用户没画像说「该用户还没有画像数据」）。没有 StoresProvider 时 `useCurrentUiUser` 为 null，旧行为不变。**被取代的断言**：无（原有 5 条认知页测试不动，新加 3 条）。**红/绿**：`U4-red.txt`（认知页 3 红 5 绿；服务端测试在 U2 后本来就是绿的，是回归锁）、`U4-green.txt`（定向 3 + 8；`pnpm test ui/` 1284/1284；`src/auto-reply/reply/` 1198/1198；`pnpm check` 0/0；`pnpm format:check` 干净；`pnpm ui:i18n:check` 干净）。
- [ ] **U5 先查后定：主动洞察对控制界面用户的投递。** 查清 `src/gateway/cognitive-delivery.ts:52-61` 对非 `operator` 的控制界面用户怎么找落点、节奏调度怎么判定「用户 24 小时内活跃」，写成一页结论（证据目录 `U5-notes.md`）再定做法；需要改调度或投递的部分超出「增量」就停下汇报。
- [ ] **U6 启动器。** 先查：入口选择在网页里做完后，启动器要不要改 Kotlin 才能在手机上达成「入口前置」（记住用户名、档案与用户名的对应）。要改且本机构建不了 → 停下汇报。

阶段判据：U1–U6 勾选；`pnpm test src/config`、`pnpm test src/gateway`、`pnpm test src/cognitive`、`pnpm test ui/`、`pnpm check`、`pnpm check:ci` 退出码 0；`node scripts/regression-flag-diff.mjs src/gateway --flag gateway.controlUi.multiUser` 退出码 0（开关开与关各跑一遍）；浏览器证据（两个用户名各自的对话与认知页；只有一个用户名时没有选择屏）。

### 收尾判据

全量 `pnpm test` 退出码 0（单独跑，按仓库说明）；`docs/web/control-ui.md`、`docs/gateway/protocol.md`、`docs/ACCEPTANCE.md` 已更新；`AGENTS.md` 里「操作者身份」那段改成新的做法；本规格各项勾选；证据齐全。

### 不在本目标里（后续目标）

自主模式（仅危险命令问）和它的危险命令判定器——加一个 `ask` 取值要动这些地方：`src/infra/exec-approvals.ts`（含 `maxAsk` 的顺序表 `:932-935`）、`src/config/zod-schema.agent-runtime.ts`、`src/config/schema.base.generated.ts`（生成）、`src/config/types.tools.ts`、`src/node-host/invoke.ts`、`src/commands/doctor-security.ts`、`src/auto-reply/commands-registry.shared.ts`、`src/auto-reply/reply/exec/directive.ts`、`src/gateway/sessions-patch.ts`、`ui/src/features/system/security/SecuritySection.tsx`、两份语言文件。认知层接进两页（「主动找你」「学到了」「忍住没说」「在盯」）；飞书、微信里直接回答提问与审批；条目补字段（会话键、运行号、过期时间、来源）、过期时广播、`attention.ack_all {kinds}`、重跑、稍后、24 小时以外的读法；免打扰。

## 4. 通用规则

- 动代码前读 `VERIFICATION.md` 并照做：先有红的回归测试，再改到绿；汇报时说清哪些验证过、哪些没有。
- 协议只做增量，不改既有字段的语义；`src/gateway/protocol/*` 是契约，改动要同步文档。
- 新配置键走五个地方（zod、标签、帮助、类型、生成文件），回归测试走 `validateConfigObject`。
- 界面短标签永不折行；新增的栏、胶囊、徽章按 `ui/src/app/topbar-layout.test.ts` 的契约做，并在真实浏览器 320–480 px 中英双语核对。语言文件两份手改，键集一致。
- 不得为了达标去改测试、基准或判据；不得删减或放宽既有断言；不得改基线、快照、期望失败文件。D1 改默认视图时改的是被决定取代的断言，要在提交说明里写明。
- 提交只用 `scripts/committer "<msg>" <file…>`。操作者 2026-12-31 授权：阶段判据过了即提交并进入下一阶段，不再等发话；仍不推送、不发版、不改版本号。不用 git stash，不切分支。
- 不装新依赖、不动 `pnpm-lock.yaml`。生产网关（launchd、全局安装、`~/.kaijibot` 下的配置和认证）不碰。
- 不替用户改已有的审批设置：两档只在用户点选时写入。
- 仓库内文件引用用相对仓库根的路径。汇报用中文，结论先行。

## 5. 推进规则（原「停止条件」；操作者 2026-12-31 改为：目标完成前不再停下，一切由执行者判断）

操作者原话：「我不希望在目标完成前再有停下，你修改目标条件，不要再等我操作，一切由你判断」。原来的七条停止条件改写如下——能做的直接做，做不了的如实记下、继续下一项：

1. 任一阶段的判据全部通过：用 `scripts/committer` 提交（不推送），直接进入下一阶段，不等发话。
2. 危险命令相关、自主模式相关的内容仍不在本目标：遇到就绕开，记进「不在本目标里」。
3. 要改安卓启动器但本机构构建不了，或需要新增依赖、做非增量的协议改动：该子项记为「做不了」并写明原因，继续其余项，不等待。
4. 要搬动或改写 `~/.kaijibot/cognitive/` 下的现有数据：仍然不做（这是禁碰，不是等待）；改用不碰数据的做法，换不了的子项记为「做不了」。生产网关、其认证文件、`pnpm-lock.yaml`、既有测试断言、用户已有的审批设置、版本号同理——禁碰清单不变。
5. 多用户的隔离范围要扩大时（从界面开的其他会话、机器人的记忆文件、待办清单按用户分开）：不扩大，按第 1.2 节判断 4 执行（v1 只隔离画像和主对话）；问题和备选记进规格，留给后续目标。
6. 本规格没覆盖的设计选择（入口选择屏的样子、日记卡的版面、两档卡的文案）：自行决定，把决定和放弃的备选记进规格，操作者事后可改。
7. 某一项用同一思路连续 3 轮没通过：换思路；预算用尽仍不过的，如实不勾、写明卡在哪，继续下一项。第 6 节的轮数是参考，不是停点。

## 6. 预算

最多 74 轮迭代：阶段一 ≤ 6，阶段二 ≤ 20，阶段三 ≤ 20，阶段四 ≤ 28。每轮只推进一项，并跑它的判据。提交之后用同一段目标文本续跑，进度以第 3 节的勾选为准。

## 7. 启动用的 goal 文本（操作者 2026-12-30 确认并启动的就是这一版）

```
目标：先读 .goal/SPEC-needs-you-activity.md 再执行。命令权限两档（请求批准 / 完全访问，默认完全访问；请求批准问了没人答，30 分钟后停下不执行）、「需要你」只数决定并点开就能做决定、「动态」的日记流成为全端默认、控制界面入口前置的多用户画像（默认开；每个用户名自己的画像，每个机器人认得出他）。按规格第 3 节的 P1、N1–N5、D1–D4、U1–U6 共 16 项逐项推进并勾选，每轮只推进一项并跑它的判据；先有红的回归测试再改到绿。范围：只许动规格各项点名的文件——界面 ui/src 下的 inbox、activity、system/security、system/cognitive、home、notifications、app、state、domain、gateway、components、rpc、i18n；网关与协议仅做增量（src/gateway/protocol/schema、server-methods、server/ws-connection，以及 U5 定了之后的 cognitive-delivery.ts）；新配置键的五个地方与生成文件（src/config）；U4 需要的认知层增量（src/cognitive、src/auto-reply/reply/get-reply-run.ts）；文档 docs/web/control-ui.md、docs/gateway/protocol.md、docs/ACCEPTANCE.md 与 AGENTS.md 的「操作者身份」一段；安卓仅 N5、U6，且只在本机能构建时改；证据写 .goal/evidence/needs-you-activity/，勾选写规格第 3 节。禁碰：生产网关（launchd、全局安装、~/.kaijibot 下的配置和认证）；pnpm-lock.yaml 与任何新依赖；既有测试断言、基线、快照、期望失败文件（D1 改默认视图时被决定取代的断言除外，提交说明里写明）；用户已有的审批设置（两档只在用户点选时写入）；版本号；git stash、切分支、推送、发版。完成判据：(1) 规格第 3 节 16 项全部勾选，每项在证据目录有 <编号>-red.txt 与 <编号>-green.txt；(2) pnpm test ui/ 退出码 0；(3) pnpm ui:i18n:check 退出码 0；(4) pnpm test src/config、pnpm test src/gateway、pnpm test src/cognitive 退出码均为 0；(5) node scripts/regression-flag-diff.mjs src/gateway --flag gateway.controlUi.multiUser 退出码 0 且输出没有 REGRESSIONS；(6) pnpm check 与 pnpm check:ci 退出码均为 0；(7) pnpm build 退出码 0；(8) 全量 pnpm test 退出码 0（单独跑，只看退出码）；(9) 各阶段判据列出的浏览器截图齐全（320 / 390 / 480 px，zh-CN 与 en），含「只有一个用户名时没有选择屏」。停止条件（2026-12-31 操作者改为「目标完成前不再停下，一切由你判断」，细则见第 5 节）：(1) 任一阶段判据全部通过——用 scripts/committer 提交（不推送），直接进入下一阶段，不等发话；(2) 危险命令相关、自主模式相关的内容不在本目标，遇到就绕开并记下；(3) 要改安卓启动器但本机构构建不了，或要新增依赖、做非增量的协议改动——该子项记为「做不了」并写明原因，继续其余项；(4) 要搬动或改写 ~/.kaijibot/cognitive/ 下的现有数据——仍然不做，改用不碰数据的做法，禁碰清单不变；(5) 多用户的隔离范围要扩大——不扩大，按规格判断 4 执行，问题和备选记进规格；(6) 规格没覆盖的设计选择——自行决定，把决定和放弃的备选记进规格；(7) 某一项用同一思路连续 3 轮没通过——换思路，仍不过的如实不勾、写明卡在哪，继续下一项；(8) 提交用 scripts/committer，每个阶段判据过了就提交，不推送。汇报用中文，结论先行。预算：最多 74 轮迭代（阶段一 ≤ 6，阶段二 ≤ 20，阶段三 ≤ 20，阶段四 ≤ 28）。
```

提交之后续跑，用同一段文本前面加 `/goal` 即可；进度以第 3 节的勾选为准。
