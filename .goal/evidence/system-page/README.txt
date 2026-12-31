系统页面优化 —— 证据与经过（2027-01-01 01:40–02:50）
====================================================

缘起：operator 的指示是「先提交，再开一个对系统页面的审查，把系统页面也优化好之后再推送发版」；
审查的结论与建议由 operator 以「按照你的建议」定下（一级 8 项全做，二级 5 项，方向三项：
13b「常用」行、14a 系统页里的「用户」卡、15a 配置/控制台收进默认折叠的「高级」）。
每一项都先写红测试再改到绿；本目录里的 S*-red.txt / S*-green.txt 是 vitest 的原始输出（去色）。
提交 e60ddea2（U3 修复）在此之前已提交、未推送；本目录对应的工作尚未提交。

一、逐项
--------
S2+S13b+S15a（01:47）红 6 失败｜8 通过 → 绿 31
  - 删掉占位句「其余分区随后续卡片到来。」
  - 列表最上面加「常用」行：概览、机器人、模型、认知、安全（S13-390-zh-list.png）；片的标签永不折行
  - 配置、控制台移进第六组「高级」，默认折叠（S15-1280-zh-advanced-open.png 是点开后的样子）；
    打开其中任一页时折叠自动展开（aria-expanded）
S14a「用户」卡（01:5x）红：UsersSection 模块尚不存在（no tests）→ 绿 25
  - 列出名字、标出「正在用」「默认」；改名原地改（id 不变，在用的名字改了之后全应用跟着改）；
    删除要先确认，并说明哪些东西会留下；在用的名字被删后清除本地记忆并重连；多用户关着时说明情况
  - 界面：S14-390-zh-users.png、S14-320-zh-users.png、S14-390-en-users.png
S1 概览的记忆报错（01:56）红 3 失败｜1 通过 → 绿 4
  - 第一次录的红作废：夹具只答了 health 和 doctor.memory.status，没答 cognitive.status，
    Promise.all 永远不落，三行都是「找不到 overview-memory」——是夹具的错，不是组件的错。
    修好夹具后把 HEAD 的组件临时放回去重录（S1-red.txt：'MemoryMemory is down: No API key foun…'），
    再换回新组件录绿
  - 没配模型 → 「记忆还没起来：还没有配置模型。配好之后它会自己起来。」加「去配置模型」按钮
    （跳到模型页）；别的失败只留第一行、路径折成「…」；「向量正常/向量失败」改成人话
  - memory-state.ts 的纯函数测试 10 个断言
  - 界面：S1-390-zh-overview.png、S1-320-zh-overview.png、S1-390-en-overview.png
S4+S12 定时任务（01:58–02:0x）红 2 失败｜8 通过 → 绿 21（加布局契约 25）
  - schedule-text.ts：每天 / 每周几（周一开始排、7 当周日）/ 每月几号 / 每 N 天·小时·分钟·秒 /
    一次，读不出来的原样显示（*/20 9-21 * * *）；卡片上 title 保留原表达式，展开详情里第一枚标签是原表达式
  - 测试抓到一个我自己的错：90000 ms 是 90 秒不是 90 分钟（期望值写错，改的是测试）
  - 36 px：筛选片、开关的热区、全部按钮从 size="sm" 改成默认尺寸（data-size=md 由测试钉住）
  - 浏览器里看到并修掉：320 px 英文「Monday, Wednesday, Friday at 07:30」跑到开关底下
    （卡片文字区 padding-right: 44px，S4-320-en-cron.png 是修后的样子：两行、离开关 12 px）
  - 界面：S4-390-zh-cron.png、S4-390-zh-cron-open.png、S4-320-zh-cron.png、S4-480-zh-cron.png、S4-390-en-cron.png
S3 历史/模型（02:0x）红 3 失败｜7 通过 → 绿 10
  - 「在左侧…」三句改成不指方向的句子（历史、模型、控制台）
  - 历史的栅格在 960 px 以下堆叠（之前 320 px 手机上是 220 px 列表 + 70 px 预览）
  - 没有会话时不再开第二个空面板（一句「还没有会话」）
  - 界面：S3-390-zh-history.png（列表在上，预览在下）
S5 用量（02:1x）红 1 → 绿 2
  - 一分钱没花过：一句话（近 N 天还没有用量…），四张 0 卡、空图表、两张空表都不画；
    提供商的额度窗口照旧显示；「3 个用量接口有 N 个失败」改成「有 N 项用量没拿到」
  - 界面：S5-390-zh-usage.png、S5-390-en-usage.png
S6 渠道（02:1x）红 1 → 绿 9
  - 「还没有配置任何渠道。」旁边加「去配置渠道」，跳向导
  - 界面：S6-390-zh-channels.png
S7 开发用语（02:1x–02:2x）
  - 协调页：不再写 agents.defaults.subagents.allowAgents / tools.agentToAgent.enabled，
    改成「打开之后任何机器人都能把活派给任何机器人」这类话说清后果
    （S7-390-zh-coordination.png）；插件、心跳、定时任务关闭提示、更新说明同改，配置页搜索框占位改「搜索配置项…」
  - 文件路径：更新、安全、语音三处的整条路径收进 FilePath（「▸ 配置文件：kaijibot.json」点开才是全路径）
    红 2 失败（+模块不存在）→ 绿 24；界面 S7-390-zh-security.png、S7-390-zh-update.png
  - 桌面详情列的「相关方法」收进「▸ 给开发者：网关方法」：红 1 → 绿 9；
    界面 S7-1280-zh-cron-folded.png / -open.png
S8 术语（02:2x）红 3（62 条）→ 绿 31，i18n clean
  - 第一次录的红也作废：测试里相对路径少了一级（ENOENT），不是断言失败。
    修好路径后把 HEAD 的 zh-CN.ts 和 method-notes.ts 临时放回去重录：62 条值里有裸「bot」、
    「供应商」「提供方」；再换回新文件录绿
  - zh-CN.ts 58 行 + method-notes.ts 22 条：独立单词 bot/Bot → 机器人（kaijibot、KaijiBot 不动），
    供应商、提供方 → 提供商；中英之间的空格按中文习惯去掉（「默认机器人」「{count} 个机器人」，
    「机器人 ID」保留空格）
  - terminology.test.ts 守着：值里再出现裸 bot / 供应商 / 提供方就红
  - 英文不受影响（英文本来就说 bot / provider）；S8-390-en-bots.png 是机器人页的英文样子
S9 配置分组折叠（02:2x）红 4 失败｜4 通过 → 绿 8
  - 顶层每个对象属性是一个组头（▸），点开才渲染字段；搜索时命中的组自动展开，清空搜索回到手动展开的那几组
  - 顺手去掉根节点自己的 legend「KaijiBotConfig」（页头已经写着「配置」）
  - 量过（实验室网关，Mac，无头 Chrome，390 px）：折叠时 2,065 个节点、14 个输入框、主线程 0.11 s；
    之前是约 11,009 个节点、1,599 个输入框、约 1.6 s。打开 gateway 组后 2,467 个节点
  - 界面：S9-390-zh-config.png、S9-390-zh-config-open.png、S9-320-zh-config.png、S9-390-en-config.png
S10 技能（02:3x）红 2 → 绿 2
  - 同组里能用的排前面；描述超过 160 字符折成三行，点「展开」才全显示
  - 「缺少：x」→「缺 x：补上之前它用不了。」；「被白名单挡住」→「没在允许名单里」
  - 界面：S10-390-zh-skills.png
S11+S12 机器人卡与页签（02:3x）红 2 → 绿 25
  - 机器人卡第二行是模型或「未设置模型」，工作区路径留在详情里（S11-390-zh-bots.png）
  - 机器人详情页签、认知页签 36 px（之前 31/32 px；S12-390-zh-cognitive.png）

二、被替换的断言（都是为了上面的改动，逐条）
--------
- CronSection.test「卡片含 0 9 * * *」→「卡片含 Daily at 09:00，表达式在详情里」
- SystemInspector.test 两处「五组 / 24 项」→「六组 / 25 项」（多了「高级」组与「用户」）
- ConfigSection.test 三个用例在碰字段之前先点开所在组（折叠是新的默认）
- RoomsPage.test「2 个 bot」→「2 个机器人」
- SkillsSection.test「blocked by allowlist」「Missing」→ 新说法
- SystemInspector 的目录仍列六组 25 项（「常用」行只在列表与选择栏里，详情列不重复）

三、浏览器证据（40 张 PNG）
--------
实验室：一次性网关（仓库构建产物，--port 18796），HOME 与 KAIJIBOT_HOME 都指向临时目录
（状态在 $KAIJIBOT_HOME/.kaijibot/ 下；真实的 ~/.kaijibot 与 18789 的生产网关没有碰过，
生产网关 uptime 未中断）。没配模型（所以概览是「记忆还没起来」）；第二个名字用 ui.users.create 造；
六条定时任务用 cron.add 造（isolated 任务要求 payload.kind=agentTurn，先试的 systemEvent 被网关拒了）；
三个会话用 sessions.create 造。无头 Chrome 9223 + 临时 profile，Playwright 经 CDP 接上，
尺寸 320×740 / 390×844 / 480×900 / 1280×900，语言靠 localStorage["kaijibot.i18n.locale"] 加换参刷新。
界面由 pnpm ui:build 产出。踩到两件事：入口「谁在用？」要先点一个名字（两个名字时它本来就该出现）；
改完代码重拍时页面还拿着 Service Worker 缓存的旧包，注销 SW 后才是新的。
证据拍完实验室网关与 Chrome 都已停掉、临时目录已删。

四、判据（最终一次，全部改动之后）
--------
- pnpm test ui/：146 个文件、1335 条全过（gates-ui.txt）
- pnpm check：tsgo、oxlint 0/0、边界检查全过（gates-check.txt）；中间抓到一处 TS18047
  （UsersSection 的 state.current 可能为 null），已改
- oxfmt --check：48 个改动文件全部合格（gates-format.txt）
- ui:i18n:check：clean（gates-check.txt 末行）——注意 oxfmt 重排 locale 文件之后 meta 会脏，要再 sync --write
- pnpm build：见 gates-build.txt
- 文档：docs/web/control-ui.md 加了「The 系统 page」与「用户」页一段、系统页那一行重写；
  AGENTS.md 的 Coding Style 加了一条系统页规则

五、看到的代价
--------
- 「常用」行让列表多一行半（390 px 上两行片），日常组整体下移；桌面选择栏里五个常用项出现两次
  （常用行一次、日常组一次），这是 13b 的本意
- 配置页多一步：先点组再看字段；搜索不受影响
- 技能卡片长了（多了「展开」一行）
- 320 px 英文顶栏的连接词仍是「Co…」（U3 修复时已记录，不是这次引入的）
- 定时任务卡片在 320 px 英文下周几那句占两行

六、没做的、留给后面
--------
- 配置页组名与字段说明来自网关的 schema（英文 title/description），实验室里全是英文——
  没有在这次的范围里；标签的中文要网关的 schema.labels 提供
- 历史列表每行仍显示原始会话键与 token 数
- 手机上「历史」没有会话的空状态只有单元测试，没有截图（造会话在前、截图在后）
- 控制台页（现在在「高级」里）的 pickOne 文案改了，别的没动
