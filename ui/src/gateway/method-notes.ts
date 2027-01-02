// Per-method notes for the console (§9.13): one bilingual one-liner per BASE_METHODS name,
// danger flags (confirmed against the schemas + the §9.13 draft list), and example params the
// call area can prefill. The method-coverage test proves every BASE_METHODS name has an entry
// and is either referenced by a dedicated screen or listed in CONSOLE_ONLY with a reason.
// Summaries were written from docs/gateway/protocol.md and the handlers' schemas (2026-12-21).

export type MethodNote = {
  en: string;
  zh: string;
  danger?: boolean;
  exampleParams?: string;
};

export const METHOD_NOTES: Record<string, MethodNote> = {
  "acp.session.models": {
    en: "Lists the vendor account's models for a conversation that runs on the vendor's own agent (the chat page's model picker).",
    zh: "列出厂商账号的模型——对话跑在厂商自己的智能体上时（对话页的模型选择器）。",
    exampleParams: '{"sessionKey":"agent:main:main"}',
  },
  "acp.session.model": {
    en: "Switches that conversation's live session to one of the models; the conversation goes on in the same session.",
    zh: "把该对话的会话切到其中一个模型——同一会话继续，不换会话。",
    exampleParams: '{"sessionKey":"agent:main:main","model":"gemini-4-carbon-low"}',
  },
  "acp.backends": {
    en: "Names the registered vendor backends — one agent each in the chat page's model picker.",
    zh: "列出已注册的厂商后端——对话页的模型选择器里各是一个智能体。",
    exampleParams: "{}",
  },
  "acp.backend.models": {
    en: "Reads a vendor's models for a conversation not on it yet, without moving it (a probe session lists them and is closed again).",
    zh: "为一段还没搬过去的对话读厂商的模型，不搬对话（探针会话读完就关）。",
    exampleParams: '{"sessionKey":"agent:main:main","backend":"antigravity"}',
  },
  agent: {
    en: "Internal run channel: the chat page follows runs through chat events instead of calling this.",
    zh: "内部运行通道：机器人页经 chat 事件跟随运行，不直接调用。",
  },
  "agent.identity.get": {
    en: "Reads one agent's identity card (persona shown on the bot page).",
    zh: "读取一个机器人的身份卡（机器人页展示的画像）。",
    exampleParams: '{"agentId":"main"}',
  },
  "agent.wait": {
    en: "Waits until the agent's current run ends; the UI drives runs event-first, so this stays console-only.",
    zh: "等待 agent 当前运行结束；UI 以事件驱动为主，此方法留在控制台。",
  },
  "agents.list": {
    en: "Lists the configured bots.",
    zh: "列出已配置的机器人。",
    exampleParams: "{}",
  },
  "agents.create": {
    en: "Creates a bot (the 系统 › 机器人 new-bot form).",
    zh: "新建机器人（系统 › 机器人的新建表单）。",
    danger: true,
    exampleParams: '{"name":"Writer","workspace":"~/.kaijibot/workspace-writer"}',
  },
  "agents.update": {
    en: "Updates a bot's settings (bot page header and the bot form).",
    zh: "修改机器人配置（机器人页头部与机器人表单）。",
    exampleParams: '{"agentId":"main","name":"Main"}',
  },
  "agents.delete": {
    en: "Deletes a bot and its sessions — irreversible.",
    zh: "删除机器人及其会话——不可撤销。",
    danger: true,
    exampleParams: '{"agentId":"writer"}',
  },
  "agents.files.list": {
    en: "Lists a workspace's editable files (bot 修改 tab).",
    zh: "列出工作区可编辑文件（机器人 › 修改）。",
    exampleParams: '{"agentId":"main"}',
  },
  "agents.files.get": {
    en: "Reads one workspace file's content.",
    zh: "读取一个工作区文件的内容。",
    exampleParams: '{"agentId":"main","name":"AGENTS.md"}',
  },
  "agents.files.set": {
    en: "Writes one workspace file (bot 修改 editor save).",
    zh: "写入一个工作区文件（机器人 › 修改编辑器保存）。",
    exampleParams: '{"agentId":"main","name":"AGENTS.md","content":"…"}',
  },
  "attention.list": {
    en: "Lists the 需要你 items (approvals, questions, errors).",
    zh: "列出「需要你」条目（审批、提问、错误）。",
    exampleParams: '{"status":"all","limit":200}',
  },
  "attention.ack": {
    en: "Acknowledges one 需要你 item (the inbox card actions).",
    zh: "确认一条「需要你」条目（收件卡操作）。",
    exampleParams: '{"id":"…"}',
  },
  "bots.handoff": {
    en: "Hands a conversation to another bot (retired from the UI 2026-12-22; kept for other clients).",
    zh: "把对话转交给另一个机器人（UI 已于 2026-12-22 退场；为其他客户端保留）。",
    exampleParams: '{"fromAgentId":"main","toAgentId":"writer","message":"…"}',
  },
  "channels.status": {
    en: "Channel and account status (系统 › 渠道).",
    zh: "渠道与账号状态（系统 › 渠道）。",
    exampleParams: '{"probe":true}',
  },
  "channels.logout": {
    en: "Logs a channel out on the gateway (渠道卡 › 登出).",
    zh: "把渠道从网关登出（渠道卡 › 登出）。",
    danger: true,
    exampleParams: '{"channel":"feishu"}',
  },
  "chat.history": {
    en: "Loads a session's transcript (the bot page opens with it).",
    zh: "载入会话记录（机器人页打开时调用）。",
    exampleParams: '{"sessionKey":"agent:main:main","limit":50}',
  },
  "chat.abort": {
    en: "Stops the running turn (the stop button).",
    zh: "停止正在运行的轮次（停止按钮）。",
    exampleParams: '{"sessionKey":"agent:main:main","runId":"…"}',
  },
  "chat.snapshot": {
    en: "Reads the words a running reply has shown so far (asked when a streamed frame was dropped).",
    zh: "读取正在生成的回复目前已显示的文字（流式帧丢失时调用）。",
    exampleParams: '{"sessionKey":"agent:main:main"}',
  },
  "chat.send": {
    en: "Sends a message and starts a run (the composer).",
    zh: "发消息并启动一轮运行（输入区）。",
    exampleParams: '{"sessionKey":"agent:main:main","message":"hi","idempotencyKey":"…"}',
  },
  "cognitive.status": { en: "Cognitive layer status.", zh: "认知层状态。", exampleParams: "{}" },
  "cognitive.persona.list": {
    en: "Lists per-user persona profiles (系统 › 认知 › 画像).",
    zh: "列出每个用户的画像（系统 › 认知 › 画像）。",
    exampleParams: "{}",
  },
  "cognitive.persona.detail": {
    en: "One user's persona detail.",
    zh: "一个用户的画像详情。",
    exampleParams: '{"agentId":"main","userId":"operator"}',
  },
  "cognitive.insights.list": {
    en: "Lists generated insights (认知 › 洞察).",
    zh: "列出生成的洞察（认知 › 洞察）。",
    exampleParams: '{"agentId":"main","userId":"operator"}',
  },
  "cognitive.insights.feedback": {
    en: "Rates an insight (👍/👎 on the insight card).",
    zh: "给洞察打分（洞察卡的 👍/👎）。",
    exampleParams: '{"agentId":"main","userId":"operator","id":"…","feedback":"positive"}',
  },
  "cognitive.evolution.list": {
    en: "Lists skill-evolution records (认知 › 进化).",
    zh: "列出技能进化记录（认知 › 进化）。",
    exampleParams: '{"agentId":"main","userId":"operator"}',
  },
  "cognitive.evolution.audit": {
    en: "Reads the evolution audit log (认知 › 进化 › 审计).",
    zh: "读取进化审计日志（认知 › 进化 › 审计）。",
    exampleParams: "{}",
  },
  "cognitive.corrections.list": {
    en: "Lists learned corrections (认知 › 纠错).",
    zh: "列出学到的纠错（认知 › 纠错）。",
    exampleParams: '{"agentId":"main","userId":"operator"}',
  },
  "cognitive.corrections.users": {
    en: "Lists users that have correction records.",
    zh: "列出有纠错记录的用户。",
    exampleParams: '{"agentId":"main"}',
  },
  "config.get": {
    en: "Reads the config snapshot the forms render.",
    zh: "读取表单渲染用的配置快照。",
    exampleParams: "{}",
  },
  "config.set": {
    en: "Writes the whole config file — guarded by baseHash; refused while the file does not parse.",
    zh: "写入整个配置文件——以 baseHash 守卫；文件解析不了时拒绝。",
    danger: true,
    exampleParams: '{"raw":"…","baseHash":"…"}',
  },
  "config.apply": {
    en: "Writes the config AND delivers it to a session; refused while the file does not parse.",
    zh: "写入配置并投递给会话；文件解析不了时拒绝。",
    danger: true,
    exampleParams: '{"raw":"…","baseHash":"…"}',
  },
  "config.patch": {
    en: "Merge-patches the config (coordination switches, plugin toggles); refused while the file does not parse.",
    zh: "对配置做合并补丁（协调开关、插件启停）；文件解析不了时拒绝。",
    danger: true,
    exampleParams: '{"raw":"…","baseHash":"…"}',
  },
  "config.schema": {
    en: "The config JSON schema + UI hints the form renders.",
    zh: "配置表单渲染用的 JSON schema + UI 提示。",
    exampleParams: "{}",
  },
  "config.schema.lookup": {
    en: "Looks up one schema path; the config form navigates without it.",
    zh: "查询单个 schema 路径；配置表单不依赖它。",
    exampleParams: '{"path":"agents.list"}',
  },
  "coordination.get": {
    en: "Reads the coordination store (orchestrator, rooms).",
    zh: "读取协调存储（总管、房间）。",
    exampleParams: "{}",
  },
  "coordination.setOrchestrator": {
    en: "Sets the 总管 pointer — it decided who received handoffs (retired from the UI 2026-12-22).",
    zh: "设置总管指针——它决定谁接收转交（UI 已于 2026-12-22 退场）。",
    danger: true,
    exampleParams: '{"agentId":"main"}',
  },
  "cron.list": { en: "Lists scheduled jobs.", zh: "列出定时任务。", exampleParams: "{}" },
  "cron.status": {
    en: "Scheduler state: enabled, job count, next wake (定时任务 strip).",
    zh: "调度器状态：开关、任务数、下次唤醒（定时任务概况条）。",
    exampleParams: "{}",
  },
  "cron.add": {
    en: "Creates a scheduled job (the job form).",
    zh: "新建定时任务（任务表单）。",
    exampleParams:
      '{"name":"brief","schedule":{"kind":"cron","expr":"0 9 * * *"},"sessionTarget":"main","wakeMode":"next-heartbeat","payload":{"kind":"agentTurn","message":"…"}}',
  },
  "cron.update": {
    en: "Updates a job (toggle/edit/clone).",
    zh: "修改任务（开关/编辑/克隆）。",
    exampleParams: '{"id":"…","patch":{"enabled":true}}',
  },
  "cron.remove": {
    en: "Deletes a scheduled job — the card confirms first.",
    zh: "删除定时任务——卡片先确认。",
    danger: true,
    exampleParams: '{"id":"…"}',
  },
  "cron.run": {
    en: "Runs a job now (立即运行).",
    zh: "立即运行一个任务（立即运行）。",
    exampleParams: '{"id":"…","mode":"force"}',
  },
  "cron.runs": {
    en: "A job's recent runs.",
    zh: "任务的最近运行记录。",
    exampleParams: '{"scope":"job","id":"…"}',
  },
  "dialogues.list": {
    en: "The dialogue log files of every bot, with each file's date and size (系统 › 对话日志).",
    zh: "每个机器人的对话日志文件，带日期和大小（系统 › 对话日志）。",
    exampleParams: "{}",
  },
  "dialogues.get": {
    en: "One dialogue log file's text.",
    zh: "读取一份对话日志的原文。",
    exampleParams: '{"agentId":"main","filename":"2026-12-20-0930.md"}',
  },
  "device.pair.list": {
    en: "Pending + paired control devices (系统 › 设备).",
    zh: "待配对与已配对的控制端设备（系统 › 设备）。",
    exampleParams: "{}",
  },
  "device.pair.approve": {
    en: "Approves a device pairing (设备卡 › 批准).",
    zh: "批准设备配对（设备卡 › 批准）。",
    exampleParams: '{"requestId":"…"}',
  },
  "device.pair.reject": {
    en: "Rejects a device pairing.",
    zh: "拒绝设备配对。",
    exampleParams: '{"requestId":"…"}',
  },
  "device.pair.remove": {
    en: "Unpairs a device — it pairs again from scratch.",
    zh: "解除设备配对——之后需从头重新配对。",
    danger: true,
    exampleParams: '{"deviceId":"…"}',
  },
  "device.token.rotate": {
    en: "Rotates a device token; the old one stops working.",
    zh: "轮换设备令牌；旧令牌随即失效。",
    danger: true,
    exampleParams: '{"deviceId":"…","role":"operator"}',
  },
  "device.token.revoke": {
    en: "Revokes a device token.",
    zh: "吊销设备令牌。",
    danger: true,
    exampleParams: '{"deviceId":"…","role":"operator"}',
  },
  "doctor.memory.status": {
    en: "Memory/embedding health (概览 subsystem strip).",
    zh: "记忆/向量健康（概览子系统条）。",
    exampleParams: "{}",
  },
  "doctor.memory.resetGroundedShortTerm": {
    en: "Clears the grounded short-term memory — data loss.",
    zh: "清空有据短期记忆——数据丢失。",
    danger: true,
    exampleParams: "{}",
  },
  "exec.approvals.get": {
    en: "Reads the global command-approval policy (系统 › 安全).",
    zh: "读取全局命令审批策略（系统 › 安全）。",
    exampleParams: "{}",
  },
  "exec.approvals.set": {
    en: "Writes the approval policy (安全页保存, baseHash-guarded).",
    zh: "写入审批策略（安全页保存，baseHash 守卫）。",
    danger: true,
    exampleParams: '{"file":{"version":1,"defaults":{"security":"allowlist"}}}',
  },
  "exec.approvals.node.get": {
    en: "Reads a node's own approval policy.",
    zh: "读取节点本地的审批策略。",
    exampleParams: '{"nodeId":"…"}',
  },
  "exec.approvals.node.set": {
    en: "Writes a node's own approval policy.",
    zh: "写入节点本地的审批策略。",
    danger: true,
    exampleParams: '{"nodeId":"…","file":{"version":1}}',
  },
  "exec.approval.get": {
    en: "Reads one exec approval request (the inbox card's detail).",
    zh: "读取一条 exec 审批请求（收件卡详情）。",
    exampleParams: '{"id":"…"}',
  },
  "exec.approval.list": {
    en: "Lists pending exec approvals.",
    zh: "列出待决的 exec 审批。",
    exampleParams: "{}",
  },
  "exec.approval.request": {
    en: "Creates an approval request (the engine uses it; the UI receives events).",
    zh: "创建审批请求（引擎侧使用；UI 接收事件）。",
  },
  "exec.approval.waitDecision": {
    en: "The engine parks on this while waiting; the UI answers via resolve.",
    zh: "引擎等待决定的挂起调用；UI 用 resolve 回答。",
  },
  "exec.approval.resolve": {
    en: "Decides an exec approval (the inbox card's 允许/拒绝).",
    zh: "裁决 exec 审批（收件卡的 允许/拒绝）。",
    danger: true,
    exampleParams: '{"id":"…","decision":"allow"}',
  },
  "gateway.stop": {
    en: "Stops the gateway process.",
    zh: "停止网关进程。",
    danger: true,
    exampleParams: "{}",
  },
  "gateway.identity.get": {
    en: "The gateway's own identity (host, versions) for the about/pairing views.",
    zh: "网关自身身份（主机、版本），用于关于/配对视图。",
    exampleParams: "{}",
  },
  health: {
    en: "The health snapshot (概览 page, header status).",
    zh: "健康快照（概览页、头部状态）。",
    exampleParams: "{}",
  },
  "last-heartbeat": {
    en: "The last heartbeat event (心跳 card).",
    zh: "上次心跳事件（心跳卡）。",
    exampleParams: "{}",
  },
  "logs.tail": {
    en: "Tails the gateway log (系统 › 日志).",
    zh: "尾读网关日志（系统 › 日志）。",
    exampleParams: '{"limit":200}',
  },
  "models.list": {
    en: "Selectable models (model pickers).",
    zh: "可选模型（模型选择器）。",
    exampleParams: "{}",
  },
  "auth.listProviderStatus": {
    en: "The providers that have a credential set up (the model pickers mark them as ready).",
    zh: "已配置凭据的提供商（模型选择器据此标出哪些可用）。",
    exampleParams: "{}",
  },
  "auth.listProviderAuthOptions": {
    en: "Every provider the gateway can serve (runtime plugins + manifest entries) with its auth options — the model page's provider list.",
    zh: "网关能服务的全部提供商（运行时插件 + 清单条目）及其认证方式——模型页的 provider 列表。",
    exampleParams: "{}",
  },
  "auth.storeApiKey": {
    // Since 2026-12-25 an empty allowlist stays empty here: the favorites (系统 › 模型) are
    // starred by hand, and "every model" is the state a page starts from.
    en: "Saves a provider API key into the auth-profile store. With favorites saved (系统 › 模型) the provider's default model joins them; with none saved, the model picker keeps listing every model.",
    zh: "把 provider 的 API key 存进凭据存储。已有收藏时，该 provider 的默认模型并入收藏；没有收藏时保持为空，模型选择器继续列出全部模型（系统 › 模型）。",
    exampleParams: '{"provider":"zai","apiKey":"…"}',
    // One click on the example replaces the real credential of that provider with 「…」: it
    // passes the gateway's check (any non-empty string), so the call asks first (review
    // 2026-12-23).
    danger: true,
  },
  "node.pair.request": {
    en: "A node requests pairing (nodes answer it; the UI sees the pending entry).",
    zh: "节点发起配对请求（由节点侧调用；UI 看到待处理条目）。",
  },
  "node.pair.list": {
    en: "Pending + paired node pairings (节点 pending strip).",
    zh: "待配对与已配对节点（节点待处理区）。",
    exampleParams: "{}",
  },
  "node.pair.approve": {
    en: "Approves a node pairing (节点卡 › 批准).",
    zh: "批准节点配对（节点卡 › 批准）。",
    exampleParams: '{"requestId":"…"}',
  },
  "node.pair.reject": {
    en: "Rejects a node pairing.",
    zh: "拒绝节点配对。",
    exampleParams: '{"requestId":"…"}',
  },
  "node.pair.verify": {
    en: "Verifies a node token during pairing (the node side calls it).",
    zh: "配对时校验节点令牌（节点侧调用）。",
  },
  "node.rename": {
    en: "Renames a node (节点卡 › 改名).",
    zh: "给节点改名（节点卡 › 改名）。",
    exampleParams: '{"nodeId":"…","displayName":"Desk"}',
  },
  "node.list": {
    en: "Known nodes + live state (系统 › 节点).",
    zh: "已知节点与在线状态（系统 › 节点）。",
    exampleParams: "{}",
  },
  "node.describe": {
    en: "One node's capabilities/commands (节点卡 › 详情).",
    zh: "一个节点的能力/命令（节点卡 › 详情）。",
    exampleParams: '{"nodeId":"…"}',
  },
  "node.pending.drain": {
    en: "Node command-queue maintenance (the transport's own bookkeeping).",
    zh: "节点命令队列维护（传输层自身的簿记）。",
  },
  "node.pending.enqueue": {
    en: "Enqueues a command for an offline node (invocations route through it).",
    zh: "为离线节点排队命令（调用经它路由）。",
  },
  "node.invoke": {
    en: "Invokes a command on a node (screen/camera etc.) — runs on the device.",
    zh: "在节点上执行命令（截屏/相机等）——会真的在设备上运行。",
    danger: true,
    exampleParams: '{"nodeId":"…","command":"screen.capture","params":{},"idempotencyKey":"…"}',
  },
  "node.pending.pull": {
    en: "A node pulls its queued commands (transport internal).",
    zh: "节点拉取排队的命令（传输内部）。",
  },
  "node.pending.ack": {
    en: "A node acknowledges a queued command (transport internal).",
    zh: "节点确认排队命令（传输内部）。",
  },
  "node.invoke.result": {
    en: "A node reports an invocation result (transport internal).",
    zh: "节点上报调用结果（传输内部）。",
  },
  "node.event": {
    en: "A node streams events (transport internal).",
    zh: "节点流式上报事件（传输内部）。",
  },
  "node.canvas.capability.refresh": {
    en: "Refreshes a node's canvas capability announcement (transport internal).",
    zh: "刷新节点的画布能力声明（传输内部）。",
  },
  "plugin.approval.list": {
    en: "Lists pending plugin approvals.",
    zh: "列出待决的插件审批。",
    exampleParams: "{}",
  },
  "plugin.approval.request": {
    en: "Creates a plugin approval request (engine-side).",
    zh: "创建插件审批请求（引擎侧）。",
  },
  "plugin.approval.waitDecision": {
    en: "The engine parks while waiting; the UI answers via resolve.",
    zh: "引擎等待决定的挂起调用；UI 用 resolve 回答。",
  },
  "plugin.approval.resolve": {
    en: "Decides a plugin approval (the inbox card).",
    zh: "裁决插件审批（收件卡）。",
    danger: true,
    exampleParams: '{"id":"…","decision":"allow"}',
  },
  "question.ask": {
    en: "The ask_user tool creates a question (engine-side; the UI shows the card).",
    zh: "ask_user 工具创建提问（引擎侧；UI 展示卡片）。",
  },
  "question.wait": {
    en: "The tool parks while waiting for the user's answer.",
    zh: "工具等待用户回答的挂起调用。",
  },
  "question.answer": {
    en: "Answers a bot's question (the question card's options).",
    zh: "回答机器人的提问（提问卡的选项）。",
    // On the spec's danger list (§9.13): answering settles a run the bot parked on it.
    danger: true,
    exampleParams: '{"id":"…","answer":"…"}',
  },
  "question.cancel": {
    en: "Cancels a waiting question (the card's cancel).",
    zh: "取消等待中的提问（提问卡的取消）。",
    exampleParams: '{"id":"…"}',
  },
  "rooms.create": {
    en: "Creates a multi-bot room (房间页 › 新建).",
    zh: "新建多机器人房间（房间页 › 新建房间）。",
    exampleParams: '{"name":"发布小组","memberAgentIds":["main","writer"]}',
  },
  "rooms.patch": {
    en: "Updates a room's members/name (房间 › 管理).",
    zh: "修改房间成员/名字（房间 › 管理）。",
    exampleParams: '{"roomId":"…","addAgentIds":["writer"]}',
  },
  "rooms.delete": {
    en: "Dissolves a room — member sessions stay, the room goes.",
    zh: "解散房间——成员会话保留，房间消失。",
    danger: true,
    exampleParams: '{"roomId":"…"}',
  },
  "rooms.send": {
    en: "Sends a message into a room (the room composer).",
    zh: "往房间发消息（房间输入区）。",
    exampleParams: '{"roomId":"…","message":"…"}',
  },
  "secrets.reload": {
    en: "Re-reads every secret source without a restart.",
    zh: "不重启网关重读全部密钥来源。",
    danger: true,
    exampleParams: "{}",
  },
  "secrets.resolve": {
    en: "Resolves secret refs for a command (密钥 page shows paths only).",
    zh: "解析某命令的密钥引用（密钥页只显示路径）。",
    exampleParams: '{"commandName":"gateway","targetIds":[]}',
  },
  send: {
    en: "The webchat send bridge (the UI uses chat.send).",
    zh: "webchat 发送桥（UI 走 chat.send）。",
  },
  "sessions.list": {
    en: "Lists sessions (历史 page).",
    zh: "列出会话（历史页）。",
    exampleParams: "{}",
  },
  "sessions.subscribe": {
    en: "Subscribes to session row changes (bot/home pages).",
    zh: "订阅会话行变化（机器人/首页）。",
    exampleParams: "{}",
  },
  "sessions.unsubscribe": {
    en: "Drops the row subscription.",
    zh: "退订会话行变化。",
    exampleParams: "{}",
  },
  "sessions.messages.subscribe": {
    en: "Subscribes to a session's messages (the chat page live tail).",
    zh: "订阅一个会话的消息（chat 页实时跟读）。",
    exampleParams: '{"key":"agent:main:main"}',
  },
  "sessions.messages.unsubscribe": {
    en: "Drops a message subscription (leaving the page).",
    zh: "退订会话消息（离开页面时）。",
    exampleParams: '{"key":"agent:main:main"}',
  },
  "sessions.preview": {
    en: "A short preview of one session (home page cards).",
    zh: "单个会话的短预览（首页卡片）。",
    exampleParams: '{"keys":["agent:main:main"],"limit":50}',
  },
  "sessions.compaction.list": {
    en: "A session's compaction checkpoints (历史 › 压缩点).",
    zh: "会话的压缩点列表（历史 › 压缩点）。",
    exampleParams: '{"key":"agent:main:main"}',
  },
  "sessions.compaction.get": {
    en: "Reads one compaction checkpoint.",
    zh: "读取一个压缩点。",
    exampleParams: '{"key":"agent:main:main","checkpointId":"…"}',
  },
  "sessions.compaction.branch": {
    en: "Branches a new session from a checkpoint (历史, confirm).",
    zh: "从压缩点分出新会话（历史页，确认）。",
    exampleParams: '{"key":"…","checkpointId":"…"}',
  },
  "sessions.compaction.restore": {
    en: "Restores a session to a checkpoint — stops the run first.",
    zh: "把会话恢复到压缩点——会先停止运行。",
    danger: true,
    exampleParams: '{"key":"…","checkpointId":"…"}',
  },
  "sessions.create": {
    en: "Creates a session (rooms, and the bot page's independent-dialog flows).",
    zh: "创建会话（房间与机器人页的独立对话流程）。",
    exampleParams: '{"agentId":"main","label":"research"}',
  },
  "sessions.send": {
    en: "Queues a message into a session (排队 send mode).",
    zh: "往会话排队一条消息（排队发送模式）。",
    exampleParams: '{"key":"agent:main:main","message":"…"}',
  },
  "sessions.abort": {
    en: "Aborts a session's run (the step bar's stop).",
    zh: "中止会话的运行（步骤条停止）。",
    exampleParams: '{"key":"agent:main:main","runId":"…"}',
  },
  "sessions.patch": {
    en: "Patches a session (model/thinking chips).",
    zh: "修改会话（模型/思考档位 chip）。",
    exampleParams: '{"key":"agent:main:main","model":"zai/glm-5.3-flash"}',
  },
  "sessions.reset": {
    en: "Starts a new topic in the same session — history is archived.",
    zh: "同会话开启新话题——历史被归档。",
    danger: true,
    exampleParams: '{"key":"agent:main:main","reason":"new"}',
  },
  "sessions.delete": {
    en: "Deletes a session and optionally its transcript.",
    zh: "删除会话（可选连转录文件）。",
    danger: true,
    exampleParams: '{"key":"…","deleteTranscript":true}',
  },
  "sessions.get": {
    en: "A session's recent messages (the newest `limit`, 200 by default).",
    zh: "一个会话最近的消息（最新的 limit 条，默认 200）。",
    exampleParams: '{"key":"agent:main:main","limit":200}',
  },
  "sessions.usage": {
    en: "Tokens and cost per session over a date window (用量 page).",
    zh: "各会话在一段时间内的 token 与费用（用量页）。",
    exampleParams: '{"limit":50}',
  },
  "sessions.compact": {
    en: "Compacts a session's context now (历史 › 立即压缩).",
    zh: "立即压缩会话上下文（历史 › 立即压缩）。",
    exampleParams: '{"key":"agent:main:main"}',
  },
  "set-heartbeats": {
    en: "The gateway-wide heartbeat switch (心跳 card).",
    zh: "网关级心跳开关（心跳卡）。",
    exampleParams: '{"enabled":true}',
  },
  "skills.status": {
    en: "Skills overview (系统 › 技能).",
    zh: "技能总览（系统 › 技能）。",
    exampleParams: "{}",
  },
  "skills.search": {
    en: "Searches installed skills.",
    zh: "搜索已装技能。",
    exampleParams: '{"query":"…"}',
  },
  "skills.detail": {
    en: "One skill's body (技能卡 › 详情).",
    zh: "单个技能内容（技能卡 › 详情）。",
    exampleParams: '{"slug":"weather"}',
  },
  "skills.bins": {
    en: "Executables that skills require, merged across every agent — the exec auto-allow reference.",
    zh: "所有 agent 的技能各自声明的依赖可执行文件，合并成一份清单（exec 自动放行的依据）。",
    exampleParams: "{}",
  },
  "skills.install": {
    en: "Installs a skill from a source.",
    zh: "从来源安装技能。",
    danger: true,
    exampleParams: '{"source":"clawhub","slug":"…"}',
  },
  "skills.update": {
    en: "Updates an installed skill.",
    zh: "更新已安装的技能。",
    danger: true,
    exampleParams: '{"skillKey":"weather","enabled":false}',
  },
  status: {
    en: "The status summary (also served at /api/status; the UI reads hello+health instead).",
    zh: "状态摘要（也挂在 /api/status；UI 读 hello+health）。",
  },
  "stt.transcribe": {
    en: "Voice input transcription (the composer's recorder).",
    zh: "语音输入转写（输入区录音）。",
  },
  "system-event": {
    en: "Feeds a system event into a session (hooks/CLI bridge; the wake form uses wake).",
    zh: "向会话注入系统事件（hook/CLI 桥；唤醒表单走 wake）。",
  },
  "system-presence": {
    en: "Presence bookkeeping (the gateway updates it from hello/events).",
    zh: "在线登记（网关经 hello/事件自行更新）。",
  },
  "talk.config": {
    en: "The talk (voice runtime) config snapshot.",
    zh: "talk（语音运行时）配置快照。",
    exampleParams: "{}",
  },
  "talk.speak": {
    en: "Speaks text through a connected mobile node.",
    zh: "通过已连接的手机节点说话。",
    exampleParams: '{"text":"…"}',
  },
  "talk.mode": {
    en: "Toggles the talk mode broadcast (needs a connected mobile node).",
    zh: "切换 talk 模式广播（需要已连接的手机节点）。",
    exampleParams: '{"enabled":true}',
  },
  "tasks.list": {
    en: "Every bot's tasks: goal, status and how many steps each has used (系统 › 任务).",
    zh: "各个机器人的任务：目标、状态和已用的步数（系统 › 任务）。",
    exampleParams: '{"includeFinished":false}',
  },
  "tasks.get": {
    en: "One task in detail: its steps so far, its budget and its result.",
    zh: "一个任务的详情：到目前为止的步骤、步数预算和结果。",
    exampleParams: '{"taskId":"…","userId":"…"}',
  },
  "tools.catalog": {
    en: "The tool catalog (系统 › 机器人 › 工具).",
    zh: "工具目录（系统 › 机器人 › 工具）。",
    exampleParams: '{"includePlugins":true}',
  },
  "tools.effective": {
    en: "The effective tool set for an agent.",
    zh: "一个 agent 生效的工具集。",
    exampleParams: '{"sessionKey":"agent:main:main"}',
  },
  "tts.status": { en: "TTS state (语音 page).", zh: "TTS 状态（语音页）。", exampleParams: "{}" },
  "tts.providers": {
    en: "TTS providers and voices.",
    zh: "TTS 提供商与音色。",
    exampleParams: "{}",
  },
  "tts.enable": {
    en: "Enables TTS (语音, confirm).",
    zh: "开启 TTS（语音页，确认）。",
    exampleParams: "{}",
  },
  "tts.disable": {
    en: "Disables TTS (语音, confirm).",
    zh: "关闭 TTS（语音页，确认）。",
    exampleParams: "{}",
  },
  "tts.convert": {
    en: "Synthesizes speech for read-aloud (the message Speak button).",
    zh: "为朗读合成语音（消息的朗读按钮）。",
    exampleParams: '{"text":"…","includeAudio":true}',
  },
  "tts.setProvider": {
    en: "Switches the TTS provider (语音, confirm).",
    zh: "切换 TTS 提供商（语音页，确认）。",
    exampleParams: '{"provider":"microsoft"}',
  },
  "update.run": {
    en: "The gateway builds, installs and restarts itself.",
    zh: "网关自行构建、安装并重启。",
    danger: true,
    exampleParams: "{}",
  },
  "usage.status": {
    en: "Usage snapshot (用量 page).",
    zh: "用量快照（用量页）。",
    exampleParams: "{}",
  },
  "usage.cost": { en: "Cost breakdown.", zh: "费用分解。", exampleParams: "{}" },
  "voicewake.get": {
    en: "Wake trigger phrases (语音).",
    zh: "语音唤醒词（语音页）。",
    exampleParams: "{}",
  },
  "voicewake.set": {
    en: "Saves the wake triggers (语音, confirm).",
    zh: "保存唤醒词（语音页，确认）。",
    exampleParams: '{"triggers":["kaijibot"]}',
  },
  wake: {
    en: "Queues a system event and can trigger a turn now (心跳 › 立即唤醒).",
    zh: "排队系统事件并可立即触发一轮（心跳 › 立即唤醒）。",
    exampleParams: '{"mode":"now","text":"…"}',
  },
  "wizard.start": {
    en: "Starts the first-run setup wizard; the first step comes back in the response. One wizard at a time.",
    zh: "启动首次设置向导；第一步随响应返回。同时只允许一个向导。",
    exampleParams: '{"mode":"local"}',
  },
  "wizard.next": {
    en: "Answers the current step (answer.stepId + value) and advances; without an answer it returns the current step.",
    zh: "回答当前步（answer.stepId + value）并前进；不带 answer 则返回当前步。",
    exampleParams: '{"sessionId":"<uuid>","answer":{"stepId":"<uuid>","value":true}}',
  },
  "wizard.cancel": {
    en: "Cancels the wizard session and purges it server-side.",
    zh: "取消向导会话并在服务端清除。",
    exampleParams: '{"sessionId":"<uuid>"}',
  },
  "wizard.status": {
    en: "The wizard session's status ({status, error}); the UI resumes from wizard.next without an answer.",
    zh: "向导会话状态（{status, error}）；UI 靠不带 answer 的 wizard.next 续接当前步。",
    exampleParams: '{"sessionId":"<uuid>"}',
  },
  "ui.users.list": {
    en: "Lists the Control UI users (the entrance screen, the topbar's user menu and 系统 › 用户).",
    zh: "列出控制界面用户（入口选择屏、顶栏的用户菜单与系统 › 用户）。",
    exampleParams: "{}",
  },
  "ui.users.create": {
    en: "Adds a Control UI user by name (the entrance's 添加用户名, the user menu and 系统 › 用户).",
    zh: "按名字添加控制界面用户（入口的「添加用户名」、用户菜单与系统 › 用户）。",
    exampleParams: '{"name":"Kaiji"}',
  },
  "ui.users.rename": {
    en: "Renames a Control UI user (系统 › 用户; the legacy identity may be renamed too — its id and data stay).",
    zh: "给控制界面用户改名（系统 › 用户；旧身份也可改名——id 和数据不变）。",
    exampleParams: '{"id":"kaiji","name":"Kaiji"}',
  },
  "ui.users.remove": {
    en: "Removes a Control UI user from the registry (系统 › 用户, behind a confirm) — irreversible; the profile files stay. The legacy identity cannot be removed.",
    zh: "从登记表删除一个控制界面用户（系统 › 用户，带确认）——不可撤销；画像文件留在原地。旧身份不能删除。",
    danger: true,
    exampleParams: '{"id":"kaiji"}',
  },
};

/** Methods with no dedicated screen yet; the console is their home. Reasons are binding —
 * not "no time" (§9.13). */
export const CONSOLE_ONLY: Record<string, { en: string; zh: string }> = {
  agent: {
    en: "Runner plumbing: the bot page drives runs through chat.send + events, never polling agent.",
    zh: "运行器底层通道：机器人页用 chat.send + 事件驱动运行，从不轮询 agent。",
  },
  "agent.wait": {
    en: "Blocking wait helper for CLI scripts; the event-driven UI has no call for it.",
    zh: "CLI 脚本用的阻塞等待；事件驱动的 UI 用不上它。",
  },
  send: {
    en: "Webchat bridge kept for external webchat clients; the UI's composer is chat.send.",
    zh: "给外部 webchat 客户端保留的发送桥；UI 输入区走 chat.send。",
  },
  "bots.handoff": {
    en: "Handoffs were retired from the UI (2026-12-22): bots work together through rooms and spawned subtasks, so no screen sends one.",
    zh: "转交已从 UI 退场（2026-12-22）：机器人只通过房间和派生子任务协作，没有页面再发起转交。",
  },
  "coordination.setOrchestrator": {
    en: "The 总管 pointer only decided who received handoffs; with handoffs retired (2026-12-22) nothing in the UI needs to set it.",
    zh: "总管指针只决定谁接收转交；转交退场后（2026-12-22）UI 里没有地方需要再设置它。",
  },
  status: {
    en: "Legacy summary also served over /api/status; the UI reads hello + health.",
    zh: "旧状态摘要（/api/status 同源）；UI 读 hello + health。",
  },
  "system-event": {
    en: "Hook/CLI injection bridge; the UI's wake form covers the same path via wake.",
    zh: "hook/CLI 注入桥；UI 的唤醒表单经 wake 走同一条路。",
  },
  "system-presence": {
    en: "Presence bookkeeping the gateway updates itself; the UI only reads the stream.",
    zh: "网关自行维护的在线登记；UI 只读事件流。",
  },
  "config.schema.lookup": {
    en: "Single-path schema query; the config form renders the whole tree without it.",
    zh: "单路径 schema 查询；配置表单整树渲染，不需要它。",
  },
  "doctor.memory.resetGroundedShortTerm": {
    en: "Destructive short-term memory reset; deliberate ops action, console with confirm.",
    zh: "破坏性的短期记忆清空；刻意的运维动作，控制台调用并确认。",
  },
  "exec.approval.get": {
    en: "Detail read for one approval; the inbox card already renders the payload from the event.",
    zh: "单条审批的详情读取；收件卡已从事件渲染全部内容。",
  },
  "exec.approval.list": {
    en: "Pending list duplicate: attention.list already carries the queue the inbox renders.",
    zh: "与 attention.list 重复：收件箱渲染的队列就是它。",
  },
  "exec.approval.request": {
    en: "Engine-side creation of approval requests; the UI only decides them.",
    zh: "引擎侧创建审批请求；UI 只做裁决。",
  },
  "exec.approval.waitDecision": {
    en: "The engine's park-while-waiting call; not callable from a UI.",
    zh: "引擎等待决定的挂起调用；UI 不该调它。",
  },
  "plugin.approval.list": {
    en: "Pending list duplicate: attention.list already carries the queue the inbox renders.",
    zh: "与 attention.list 重复：收件箱渲染的队列就是它。",
  },
  "plugin.approval.request": {
    en: "Engine-side creation of plugin approvals; the UI only decides them.",
    zh: "引擎侧创建插件审批；UI 只做裁决。",
  },
  "plugin.approval.waitDecision": {
    en: "The engine's park-while-waiting call; not callable from a UI.",
    zh: "引擎等待决定的挂起调用；UI 不该调它。",
  },
  "question.ask": {
    en: "The ask_user tool's engine-side creation; the UI answers, it never asks on the bot's behalf.",
    zh: "ask_user 工具的引擎侧创建；UI 负责回答，不替机器人提问。",
  },
  "question.wait": {
    en: "The tool's park-while-waiting call; not callable from a UI.",
    zh: "工具等待回答的挂起调用；UI 不该调它。",
  },
  "node.pair.request": {
    en: "The node side's own pairing entry; the UI sees the request via node.pair.list.",
    zh: "节点侧发起配对的入口；UI 经 node.pair.list 看到请求。",
  },
  "node.pair.verify": {
    en: "Token verification step of the pairing handshake (node side).",
    zh: "配对握手的令牌校验步骤（节点侧）。",
  },
  "node.pending.drain": {
    en: "Queue maintenance on the node command transport; the console exposes it for ops.",
    zh: "节点命令传输的队列维护；控制台供运维调用。",
  },
  "node.pending.enqueue": {
    en: "Transport-internal queueing (invocations route through it automatically).",
    zh: "传输内部排队（调用自动经过它）。",
  },
  "node.pending.pull": {
    en: "The node pulls its own queue; a UI has no reason to pull on a node's behalf.",
    zh: "节点自己拉取队列；UI 没有理由代拉。",
  },
  "node.pending.ack": {
    en: "The node acknowledges its commands; a UI has no reason to ack on a node's behalf.",
    zh: "节点自己确认命令；UI 没有理由代确认。",
  },
  "node.invoke.result": {
    en: "The node reports invocation results; the UI receives the same via events.",
    zh: "节点上报调用结果；UI 从事件收到同一份数据。",
  },
  "node.event": {
    en: "The node's event stream channel (transport internal).",
    zh: "节点的事件流通道（传输内部）。",
  },
  "node.canvas.capability.refresh": {
    en: "Canvas capability announcement refresh (transport internal).",
    zh: "画布能力声明的刷新（传输内部）。",
  },
  "talk.speak": {
    en: "Voice output through a connected iOS/Android node; the desktop/phone UI has no talk node of its own.",
    zh: "经已连接的 iOS/Android 节点发声；桌面/手机面板本身不是 talk 节点。",
  },
  "talk.mode": {
    en: "Talk-mode broadcast for mobile talk sessions; requires a connected mobile node (the gateway refuses otherwise).",
    zh: "移动语音会话的 talk 模式广播；需要已连接手机节点（无节点时网关直接拒绝）。",
  },
  "exec.approvals.node.get": {
    en: "Per-node approval policy read; the security page covers the global file, node-local policies are ops",
    zh: "节点本地审批策略的读取；安全页覆盖全局文件，节点策略属运维场景，控制台调用。",
  },
  "exec.approvals.node.set": {
    en: "Per-node approval policy write; ops-only, console with confirm.",
    zh: "节点本地审批策略的写入；仅运维场景，控制台调用并确认。",
  },
  "talk.config": {
    en: "Talk (mobile voice runtime) config snapshot; the voice page covers TTS + wake, talk belongs to mobile nodes.",
    zh: "talk（移动语音运行时）配置快照；语音页覆盖 TTS 与唤醒词，talk 属移动节点运行时。",
  },
  "skills.detail": {
    en: "One skill's full body; the skills page lists and searches, full-body reads are low-frequency.",
    zh: "单个技能全文；技能页已可列表与搜索，全文读取属低频操作，控制台调用。",
  },
  "skills.bins": {
    en: "The exec auto-allow reference (executables skills require, merged across agents); nothing on a page operates on it.",
    zh: "exec 自动放行的依据（各 agent 技能所需可执行文件的合并清单）；页面上没有可操作的对象。",
  },
  "gateway.stop": {
    en: "Stops the gateway — a deliberate ops action from the console, behind the danger confirm.",
    zh: "停止网关——刻意的运维动作，控制台调用并走危险确认。",
  },
  "sessions.unsubscribe": {
    en: "Row-subscription teardown; the gateway cleans subscriptions up on disconnect, so the UI never calls it.",
    zh: "会话行订阅的退订；网关在断连时自动清理订阅，UI 生命周期无需显式调用。",
  },
  "sessions.messages.unsubscribe": {
    en: "Message-subscription teardown; the gateway cleans subscriptions up on disconnect.",
    zh: "会话消息订阅的退订；网关在断连时自动清理，UI 无需显式调用。",
  },
  "sessions.preview": {
    en: "Short session preview; the home cards take their rows from the health snapshot instead.",
    zh: "会话短预览；首页卡片的数据来自 health 快照，不走这个方法。",
  },
  "sessions.compaction.get": {
    en: "Single checkpoint read; the history page's list already renders every checkpoint field.",
    zh: "单个压缩点读取；历史页的列表已渲染压缩点全部字段。",
  },
  "sessions.create": {
    en: "Rooms create through rooms.create and bot sessions already exist; no UI flow needs a raw create.",
    zh: "房间走 rooms.create，机器人会话本就存在；没有 UI 流程需要裸建会话。",
  },
  "sessions.abort": {
    en: "The step bar stops runs via chat.abort (same effect on the wire); abort stays console-only.",
    zh: "步骤条经 chat.abort 停止运行（线上同效）；sessions.abort 留在控制台。",
  },
  "device.token.rotate": {
    en: "Pairing-recovery flow: rotating a token kills the old one; console with confirm.",
    zh: "配对恢复流程：轮换令牌会使旧令牌失效；控制台调用并确认。",
  },
  "device.token.revoke": {
    en: "Pairing-recovery flow: revoking a token cuts the device off; console with confirm.",
    zh: "配对恢复流程：吊销令牌会切断该设备；控制台调用并确认。",
  },
  "node.invoke": {
    en: "Executes a command on a real device (screen/camera); console with the danger confirm.",
    zh: "在真实设备上执行命令（截屏/相机等）；控制台调用并走危险确认。",
  },
  "gateway.identity.get": {
    en: "Gateway identity read; the about page takes the same facts from hello.",
    zh: "网关身份读取；关于页从 hello 拿到同一组事实。",
  },
  "question.cancel": {
    en: "Cancels a waiting question; the question card answers, cancel is an ops escape hatch.",
    zh: "取消等待中的提问；提问卡负责回答，取消是运维兜底入口。",
  },
};

/** True when the method is flagged dangerous (§9.13 list, schema-checked). */
export function isDangerousMethod(method: string): boolean {
  return METHOD_NOTES[method]?.danger === true;
}
