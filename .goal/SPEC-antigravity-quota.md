# Antigravity（agy）订阅额度接入 · Orca 式厂商 agent 接入 · 规格（SPEC）

> 本文件是 goal 的自包含规格。goal 执行跨上下文压缩、换会话，以本文件为准。
> 若本文件与 goal 文本冲突，以 goal 文本的判据为准；机制细节按第 6 节的推进规则裁决。
> 状态：**已确认，待启动**（2027-01-01 起草；操作者同日确认，并授权「每个阶段不要停下，你自己原子提交即可」；用第 8 节的 goal 文本启动，进度看第 3 节的勾选）。
> 来源：2027-01-01 的调研——Orca 源码（stablyai/orca，HEAD a16838b5，2026-12-31）、本仓库、本机 agy 1.6.7 实测、Antigravity 条款原文——以及操作者同一天的决定（第 1.1 节）。第 1.3 节里标「核」的引用是出规格的人在代码或真机上核对过的。

## 1. 背景

KaijiBot 的用户买了别家的会员（Google Antigravity 等），希望用自己的订阅额度跑 KaijiBot 这个助手。Orca 做到了这件事，而且一个 bot 能切换不同家的模型不丢记忆。本目标照 Orca 的设计做：先接 Antigravity 的 `agy`，并与 KaijiBot 完整结合。

判定基准：KaijiBot 是住在中国用户自己设备上的个人工作 / 生活助手（长期记忆 `kaijibot-direction-life-assistant`）。厂商的 agent CLI 都是桌面程序，本期只面向 macOS / Linux 上的网关。

### 1.1 操作者的决定（2027-01-01）

| #   | 决定                                                                                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 走 Orca 的路：**厂商自己的登录 + 厂商自己的 agent 被我们驱动**（经 ACP）。不走「拿订阅登录态直接调模型 API」——「不要触犯违规风险，我就是想要 orca 那种」。                                                              |
| 2   | **蓝本只有 Orca**。仓库里 OpenClaw 时期留下的 provider 扩展和 CLI 后端（`agents.defaults.cliBackends`、`extensions/*/cli-backend.ts`、`src/acp/client.ts`）「有可能是 openclaw 遗留的旧的，不一定适配我们」，不当模板。 |
| 3   | `src/acp/` 的控制面留作底座并补洞（出规格的人的建议，操作者：「都按照你的建议来」）。                                                                                                                                   |
| 4   | Claude Code 先不做；主做 Antigravity（agy）。                                                                                                                                                                           |
| 5   | 权限默认不跳过，权限请求交给操作者批。                                                                                                                                                                                  |
| 6   | 目标：「达成 orca 一样的使用别家订阅额度能力，先做到能用 agy，并且能和我们项目完整结合」。                                                                                                                              |
| 7   | 阶段之间不停：某一项判据通过即原子提交，不等发话；推送、发版仍等操作者发话（「每个阶段不要停下，你自己原子提交即可」）。                                                                                                |

### 1.2 判断（写规格的人定的；操作者 2027-01-01 确认目标，可改）

1. **「完整结合」在本目标里指四件事**：机器人的对话能由 agy 回答；同一个对话换模型（含 Antigravity ↔ 嵌入式 / API 模型）不丢记忆；认知层照常写回；身份、长期记忆、权限审批、回复元信息与嵌入式一致。
2. **Antigravity 的「多账号」不搬。** Orca 对 Antigravity 的多账号是换系统钥匙串里的唯一登录，绑它的桌面环境。本期只认本机 agy 当前登录的账号；多账号与 `account add|list|select|rm` 留给后续目标。
3. **认知抽取收成一个入口。** 每轮结束后的抽取目前只挂在嵌入式 runner 上；把它收成「按会话记录调用」的入口，嵌入式与 ACP 两条路径共用，不给 ACP 再抄一份。
4. **跨后端切换带记忆的做法照 Orca**：切换后的第一条用户消息内嵌预算内摘录，只带一次；不做模型摘要，不按轮回放。
5. **方言补丁只收能在本机 agy 1.6.7 上复现触发条件的**，每条写明依据；不复现的记进「未采用」。
6. **实验只在一次性实验网关上做。** 飞书真机验证留给操作者升级后做——实验网关不复制生产的飞书凭据，除非操作者另行同意。
7. **后端 id 用 `antigravity`**，别用 `google-antigravity`：后者是已移除的直连 OAuth 插件留下的名字（`src/config/validation.ts:41`，残余在 `extensions/google/provider-registration.ts:26`、`provider-policy.ts:92,134`），本目标不动那些残余。
8. **A1 客户端层的取舍（2027-01-01 执行中定，依据 SDK 0.18.0 源码）**：
   - SDK 的 `ClientSideConnection` 不公开裸的 `sendRequest` / `sendNotification`，只公开每个协议方法的类型化版本（`initialize`、`newSession`、`unstable_resumeSession`、`prompt`、`cancel` …）加 `extMethod` / `extNotification`。客户端层按方法名分派到类型化方法，`$/cancel_request` 走 `extNotification`。不另写一套 JSON-RPC 对端。
   - 要拿到请求 id 才能发 `$/cancel_request`：id 由 SDK 在调用时按顺序分配，客户端层在消息流上观察出站请求帧，按「先发先得」配对（`peer.ts` 的 `awaitingIds`）。取消通知的参数名用 `{ id }`（JSON-RPC 取消约定的写法；Orca 写的是 `requestId`，真 agy 对两者都不处理，只认 `session/cancel`）。
   - SDK 对 `session/update` 用协议自己的严格 schema 校验，认不得的更新类型会被丢掉。Orca 要求「未知保留」，所以更新通知在消息流上由客户端层截下自己分发，不交给 SDK 的路由。
   - SDK 把 agent 的错误应答以裸对象 `{ code, message }` 拒绝（不是 `RequestError`）；客户端层两种都收。
   - SDK 的接收循环并发处理进来的消息（不逐条等待），所以「128 个进来的请求」这条上限是有意义的，照搬。
   - SDK 生成的 zod schema 只导出类型、不导出值，边界校验照仓库惯例自写 zod（SDK 类型用于标注）；Orca 也是自写 envelope。
   - 信封合法但已知类型的载荷不合规，算「未识别、保留」，不算拒绝——与 Orca 的 `readAcpSessionEvent` 一致。`_meta.isReplay` 只在是 `true` 时算回放，`_meta` 里别的形状不拒收。
   - 握手（`initialize` / `authenticate` / `session/list` / 开会话）在没有全局超时时自带 60 秒上限（`ACP_HANDSHAKE_TIMEOUT_MS`）：一个不说话的 agent 不能一直占着一个对话。轮次（`prompt`）默认无上限，由调用方的 signal 或 `timeoutMs` 决定。
   - 权限请求只对「本连接启动的那个会话」问调用方（Orca 的规则）；一个连接一个会话、一个进程一个连接。
   - `src/acp` 车道不在 `pnpm test` 的 12 个分片里（CI 不跑）；本目标的回归用 `pnpm test src/acp` 范围内跑，C3 时记一笔是否加进分片。
   - 协议字段以 SDK 0.18.0 为准核对过：`session/set_config_option` 请求是 `{ sessionId, configId, value }`、响应是 `{ configOptions }`；`set_mode` / `set_model` 的响应只有 `_meta`（是否切换成功靠 `current_mode_update` 通知，A2 要用）；权限选项的 kind 是 `allow_once` / `allow_always` / `reject_once` / `reject_always`；`toolCall.content` 是数组；MCP HTTP 服务器要带 `type: "http"` 与 `headers`。
   - 写假 agent 时踩过的两点，A2 的测试会再用到：权限请求必须带 `id`（不带 id 的会被 SDK 当通知，回 method not found）；线上日志由子进程写，断言要等它在日志里出现。
9. **A2 插件的取舍（2027-01-01 执行中定，依据 Orca `antigravity-acp-launch-spec.ts` 的宿主登录路线）**：
   - 启动照 Orca 的宿主路线：`agy acp --gemini-dir <home>/.gemini --app-data-dir sessions/kaijibot-<hash>`，环境只加 `AGY_CLI_DISABLE_AUTO_UPDATE=true`。这条路线**不清** `GEMINI_API_KEY`（Orca 注释：agy ≥ 1.5.5 只在自己设置选了 key 提供商时才用它）；A2 条目里原本写的「清洗继承的凭据环境」清单属于 Orca 自有 home 那条路线（`scrubAgyOrcaHomeEnvironment`，去 `AGY_ADC_AUTH` / `AGY_ACCOUNT` / `AGY_LLM_GATEWAY_*`），本期不走那条路线，故不搬。Windows 下大小写不同的更新器变量会被删（会盖住配置的那个）。
   - 槽位只带非凭据：建 `conversations/`（0700）、复制 agy 自己的 `settings.json`、链接 `plugin_data` 与 `skills`。Orca 槽位准备里为无钥匙串环境**复制登录文件**的那一整块（`copyAgyLoginIntoAppDataDir`、迁移、keyring 标记）不搬——它要读、复制 agy 的凭据文件，在禁碰线上。代价：在 agy 把登录存成文件的机器上，槽位里可能看不到登录；A4 的探测若在真实 home 上遇到这种情况，退回不带槽位启动（agy 自己的存储）并在 doctor 里说明，不碰凭据。
   - 身份只在 `session/new` 时经 `_meta.antigravity.systemPrompt.append` 发；重开走 `session/resume`，不再发（agy 把系统提示词存在会话里；Orca #53195 也是这样）。
   - 兼容门照 Orca 原样：服务名、版本 ≥ 1.5.5、协议 1、loadSession、resume、list、systemPrompt.append（取 `agentCapabilities._meta`，答案顶层 `_meta` 也认）。不过门时报 `ACP_BACKEND_UNAVAILABLE` 并说明是哪一条不满足。
   - `session/update` 里带 `_meta.isReplay` 的更新丢弃（对话记录在我们手里，不能重说一遍）；`user_message_chunk`（agy 回显我们发的话）也丢弃。
   - ACP 没有 steer：控制面的 `mode: "steer"` 按 prompt 发。图片附件作为 image 块随 prompt 发。
   - 权限请求在 A2 里默认回 cancelled；接审批链是 A5 的事（`createAntigravityRuntime({ onPermission })` 已留口）。
   - **对 A4 的发现**：测试车道把 HOME 隔离到临时目录时，一次误走默认启动器的测试真的拉起了本机 agy（空 `--gemini-dir`）：`session/list` 成功、`session/new` 回 -32000。也就是说「已登录」不能靠 `session/list` 证明，A4 要在真实 home 上用 `session/new`（或等价动作）验证，不能照搬 Orca 的「列会话即就绪」。
   - 测试教训：凡造运行时实例必须注入 `launch` 与 `resolveCommand`，否则默认启动器会去找真的 agy。
10. **A3c 的取舍（2027-01-01 执行中定）**：

- **`reply_dispatch` 由插件注册，不动核心**：插件在 full 模式下注册后端的同时 `api.on("reply_dispatch", tryDispatchAcpReplyHook)`。没有后端时没有钩子，分发器照旧走自己的 agent 循环——开关就是「有没有后端」。
- **必须用 `api.on`，不能用 `api.registerHook`**：后者是旧的配置钩子登记（要钩子名，进 `registry.hooks`，而分发器的 `hookRunner` 只读 `registry.typedHooks`），用它注册在运行时是一句警告加静默无效，对着假 API 写的单元测试却看不出来。`api.on` 才是带类型的插件钩子入口（feishu 的钩子也这么登记）。`index.test.ts` 钉住 `registerHook` 不被调用。
- 插件服务停止时 `runtime.shutdown()` 结束所有会话进程并注销后端；这三件事（只在 full 登记、钩子原样转交、停止即收尾）各有一条测试。

11. **A3d 的取舍（2027-01-01 执行中定）**：

- **默认不指任何插件**：`acp.backend` 本来就没有默认值（管理器传 `undefined`，注册表挑唯一健康的那个），只有 `/acp doctor` 与 `/acp install` 把缺省硬写成 `acpx`，安装提示的缺省也是「`kaijibot plugins install acpx`」——而本仓库根本不带 acpx 扩展（`extensions/` 里没有，只剩 `src/plugin-sdk/acpx.ts`）。现在没配就显示 `configuredBackend: (none)` 加一行 `activeBackend: <注册表会用的那个>`，提示只说「启用提供 ACP 后端的插件」，具体要装什么由后端自己的 `doctor()` 回答（`runtimeDoctorInstall` / `runtimeInstall`）。操作者显式写了 `acpx` 时原有的 acpx 安装提示照旧（那是他自己的选择）。
- **点名的后端没登记时点名回敬**：`requireAcpRuntimeBackend("acpx")` 原来落到泛泛的「not configured」，现在说 `ACP runtime backend "acpx" is not registered. Enable the plugin that provides it.`——一条过期的配置读起来就是过期的配置。
- 核心里那行写死的「verify acpx is installed」删了（核心不写扩展 id）。配置帮助与类型注释的例子换成 antigravity；`acpxRecordId` / `acpxSessionId` 字段名不改（第 5 节），只改注释与日志措辞。身份对账日志改成「backend session id / record id」。
- **顺带发现**：A2 加插件时没有重新生成配置基线，`config:docs:check` 自 A2 起就会因漂移失败；这次 `config:schema:gen` + `config:docs:gen` 补上（基线多出 `plugins.entries.antigravity.*` 一组）。
- 没动的 acpx 字样：`plugin-skills.ts` 的插件 id 判断、`manager.core.ts` 识别 acpx 退出文案的正则、`subagent-announce.ts` 里当作 exec 例子的 `acpx ...`——都是对「操作者真的在用 acpx」仍然成立的话。

12. **A3e 的取舍（2027-01-01 执行中定）**：

- **一个写入口**：`src/acp/runtime/turn-transcript.ts`——`createAcpTurnRecorder()` 把一轮的事件收成一份记录（思考、回答、每个工具调用最后一次状态与其输入输出、最后的用量、停止原因或错误），`persistAcpTurnTranscript()` 把它写进会话 JSONL：用户行 → 一条带思考与 toolCall 块的助手行（stopReason `toolUse`）→ 每个调用一条 toolResult 行 → 回答的助手行。与嵌入式循环写的是同一个文件（按会话键在会话库里登记的那个），所以之后切回嵌入式，它读得到这段历史（B2 依赖这一点）。
- **provider / model 写真实的**：provider 就是后端 id（`antigravity`）；model 是后端自己的话——轮次结束后问它一次 `getSessionStatus`，答不出就写 `unknown`，不再写 `kaijibot` / `acp-runtime` 这种占位。用量：ACP 报的是已用上下文，写进 `input` / `totalTokens`，费用全 0（订阅额度没有按 token 的价钱）。
- **网关分发路径原先什么都不落盘**（1.3 节只记了 attempt-execution 那处；`dispatch-acp.ts` 的轮次没有转写），现在在 projector 旁边记同一串事件，成功与失败都写；失败的轮次留下 agent 说过的话和停止原因（助手行 stopReason `error`）。落盘失败只记日志，不影响回复。
- **agent-command 路径（CLI `kaijibot agent`）的局限**：`attempt-execution.ts` 的 `persistAcpTurnTranscript` 改为委托同一个写入口，provider 从会话的 ACP 记录读、model 由调用方给；但它的调用方 `src/agents/agent-command.ts` 不在点名的范围里，而且只把文本事件往下传——所以这条路径今天只落用户原文与回答（provider 真实、model `unknown`），工具调用与思考要等那个文件把记录传下来。放弃的备选：让管理器代记每会话「上一轮记录」再由 attempt-execution 去取——隐式耦合，不取。记为后续项。
- 工具调用的输入输出：`rawInput` → 事件 `input`，内容块的文本（或 `rawOutput` 字符串）→ 事件 `output`；更新事件只在它重述标题时带 `title`，既有断言不动。会话文件按会话 id 命名在 agent 的 sessions 目录下，测试里每个用例各用一个会话 id。

13. **A3f 的取舍（2027-01-01 执行中定）**：

- **配置就是现有的键**：`agents.list[].runtime.type = "acp"`，可带 `runtime.acp.backend` / `runtime.acp.cwd`（绑定规则那边的读取方 `acp-configured-binding-consumer.ts:41-44` 读的就是这两项）；不新增配置键。读它的新函数放在 `src/acp/control-plane/agent-default.ts`（`resolveAgentAcpRuntimeDefault`）——那个读取方在 `src/channels/plugins` 下、不在点名范围，而且它服务的是绑定规则，不是机器人自己的对话。
- **在分发处起会话，用对话自己的键**：`tryDispatchAcpReply` 发现会话解析为 none、而它属于一个 ACP 机器人时，显式调 `initializeSession`（persistent，cwd = 机器人的工作目录，backend = 机器人配的或全局的），就起在 `agent:<bot>:main` 这样的原键上——不 `/acp spawn`、不另开 `:acp:` 键、不建绑定。这样转写（A3e）落在同一份会话文件，之后切回嵌入式（B2）也在同一个键上。已有会话的对话不会二次起会话；`/new` 清掉 ACP 记录后下一条消息再起一个新会话。
- **哪些对话**：一人对一人的——主对话、direct、控制界面。群、cron 隔离键、spawn 出来的会话不自动进 ACP：一个群一个 agy 进程、多人在同一会话里说话，是另一个设计，这里不替操作者定。
- **起不来时**：第一条消息以错误原文作答（未登录、后端缺失……），不悄悄退回嵌入式——机器人被配成了 ACP，静默换一条路只会让人以为在用订阅额度。A4 在这上面加登录指引。`acp.dispatch.enabled=false` 时当普通机器人走嵌入式；agent 策略不允许时报错。
- 身份与 MCP：显式 `initializeSession` 就是 A3a 要的那个接缝，今天起会话时不带身份文本与 MCP 服务器——它们是 B4 的交付。
- 放弃的备选：让 `resolveSession` 对 ACP 机器人直接回一个合成的 ready——所有调用方都会遇到一个「ready 但背后没有会话」的状态；扩展绑定读取方——不在范围且用途不对。

14. **A4 的取舍（2027-01-01 执行中定）**：

- **探测不用 `session/list`，也不用临时槽里的 `session/new`，用 agy 自己的 `agy login --status`**（退出码 0 已登录 / 1 未登录，约 1 秒）。这是 1.2 §9 要的「等价动作」，而且是厂商自己的只读命令——我们不读、不复制任何凭据文件（禁碰照旧）。在真机上验过：已登录 1.2 秒答出；空 HOME 下退出 1「not signed in」；`agy` 不存在时按 150 / 250 / 400 ms 重试后答「不知道」。「不知道」不缓存，已登录 / 未登录缓存 5 分钟，并发的问题共用一次运行。
- **额度读 `agy usage --output-format json`**：`command.data.groups[].buckets[]`（组名、桶名、窗口、剩余比例、重置时间），缓存 5 分钟。挂在会话状态上（`details.quota`），随转写写在回答那一行（`quota`），回复元信息（C2）从那里读；`usage` 的费用仍为 0——订阅额度没有按 token 的价钱。
- **doctor 只在已登录时说 ok**：未登录回 `AGY_SIGN_IN_REQUIRED` 并指向 `/acp login`；问不出来回 `AGY_SIGN_IN_UNKNOWN`；额度一行一组放进 `details`。首条消息遇 -32000 的文案也指向 `/acp login`（A4b 把这个命令做出来；做出来之前它只是一句指引）。
- **观察到的 `agy login --no-browser` 输出形状**（跑 5 秒后杀掉、不喂码、登录态未变）：「Open this URL in a browser to sign in with Google:」/ 空行 / URL 一行 / 「Paste the authorization code (or full callback URL) and press enter:」，stdin 关闭则「login cancelled: no authorization code was entered」退出 1——它接受授权码或整条回调 URL。A4b 照这个做。
- 测试教训再加一条：凡造运行时实例必须注入 `probe`（同 `launch` / `resolveCommand`），否则默认探测会去问本机真的 agy。
- **登录命令定名 `/acp login [授权码]`**（A4 的回填）：不带码 → 起一次 `agy login --no-browser`，把链接发到对话里；带码 → 把码写进它的 stdin（agy 接受授权码或整条回调 URL），等它说完（上限 60 秒），原样转述它最后几行；成功后让探测缓存作废。一次登录等码 5 分钟（`loginWaitMs`），到点杀掉；链接必须在 15 秒内出现；码到之前再发 `/acp login` 回同一条链接，不另起进程。登录由后端自己做（`AcpRuntime.signIn?`，SDK 类型 `AcpRuntimeSignInStep`：url / done / failed），命令只负责在对话与后端之间传这两句话；没有 `signIn` 的后端如实说「没有自己的登录」。它是操作者动作（进 `ACP_MUTATING_ACTIONS`，内部渠道要 operator.admin）。凭据由 agy 自己写进它自己的 home——我们不读不写（禁碰照旧）。
- **没验到的一段**：真的 Google 授权码往返没有跑——那意味着替操作者重新登录一次，而他已经登录着；流程是照 2027-01-01 观察到的输出形状用假的 agy 验的。记为本轮「做不了」，留给操作者第一次真用时确认（未登录的机器上发 `/acp login`）。
- **SDK 基线补生成**：`signIn` 与 `AcpRuntimeSignInStep` 改了插件 SDK 面，`pnpm plugin-sdk:api:gen` 重新生成哈希——顺带补上 A1–A3a 加 exports 时欠下的那一次（之前 `check:ci` 的 `plugin-sdk:api:check` 会因漂移失败）。
- 测试注入再加两条：`spawnLogin`、`loginWaitMs`（同 `probe` / `launch`）。

15. **A5 的取舍（2027-01-01 执行中定）**：

- **默认不带跳过参数**（A2 已如此）；agy 每个 `session/request_permission` 都交给核心里的 `createApprovalPermissionHandler`（`src/acp/runtime/permission-approval.ts`，与厂商无关，第二家直接复用），它把请求交给**现有的插件审批链**：`plugin.approval.request`——嵌入式循环的 exec 工具问操作者走的也是这条路（`bash-tools.exec-approval-request.ts` → `callGatewayTool`）。卡片、控制界面的 needs-you、`/approve`、审批人的解析都是链路自己的，一行没改。决定回成 agy 自己的选项（allow_once / allow_always / reject_once / reject_always）；超时（120 秒，插件审批的缺省；网关调用多等 15 秒）、没有审批人、链路出错、agy 进程先结束——都回拒绝一次；没有可回的选项就 cancelled。
- **完全访问**（操作者显式选）：agy 带跳过参数启动，它仍问到的普通工具调用放行一次；要确认的计划、要回答的提问（kind 为 other 且标题像计划/提问，或 rawInput 带 plan / questions 键）、名字带警告的选项（danger / unsafe / irreversible / force / 永久 / 强制……）永远交给操作者，带警告的按 critical 报。
- 卡片文案：普通工具按种类命名（Run a command / Change a file / …），其余用 agy 自己的话；描述是命令、`路径:行`、内容块或位置，裁到链路的长度上限（80 / 256）。
- 没传的：turn-source（渠道 / 账号 / 线程）——链路按会话键找路（session 模式）；若卡片必须落到某个线程，分发处再补。
- 放弃的备选：在 server.impl.ts 里给插件审批管理器开一个进程内的缝——那个文件不在点名范围；自动放行只读工具——agy 只按它自己的策略问，它问到的只读值得问。
- 没验到的：真在跑的网关上走一遍审批往返（卡片或 needs-you → `/approve`）——A6 在实验网关上做。

16. **A7 在真 agy 上复现的方言与取舍（2027-01-01 执行中定）**：

- **第一次真机跑的发现**（只读探针 `A7-wire-probe.txt`：initialize → session/new → 一轮）：握手照预期（`Antigravity ACP Server` 1.6.7、协议 1、`_meta.antigravity` 带 `systemPrompt.append` 与 `turnUsage`）；带身份开会话后一句「用一句话告诉我你能帮我做什么」答「我是 KaijiBot，你的个人 AI 助手，…」；每轮有 `usage_update`（used / size）和 `_meta.antigravity.turnUsage` 的分项，`session/prompt` 的结果里也有 `usage`；`session/status` 在 agy 上是 Method not found（我们的状态是本地读的，不受影响）。**阻塞点**：`session/new` 的 `models.availableModels[]` 每项是 `modelId`，客户端层的 schema 写的是 `id`（假 agent 照同一份 schema 写，所以 A1 没测出来）；`models.currentModelId` 不给，当前模型在 `configOptions` 里（`category: "model"` 的 `currentValue`，如 `gemini-4-neon`），思考等级另有一项（`category: "thought_level"`，如 `high`），模型列表把两者合成一个 id（`gemini-4-neon-high`）。
- **A7a**：客户端层的 session schema 按 `modelId` 读模型列表（协议与 SDK 0.18.0 的字段名），`id` 的旧写法也读；会话句柄一律以 `id` 命名（消费方不变）。假 agent 改成真形状（默认 `modelId`；`--models-named-by-id` 给旧写法；`--agy-session=<模型>:<等级>` 答出 agy 1.6.7 的整份形状）。放弃的备选：只在 Antigravity 后端里补读——错在客户端层，第二家厂商也会撞上。
- **A7b**：Antigravity 后端照 Orca 的读法（`extensions/antigravity/src/models.ts`，注明出处）：模型 = `category: "model"`（或 `id: "model"`）选项的 `currentValue`，思考等级 = `category: "thought_level"` 选项的 `currentValue`；两者在列表里成对（`gemini-4-neon-high`）就用这个具体 id，不成对（如 `gemini-pro-orchestrator`）就用模型本身；没有选项时退回协议的 `models.currentModelId`。状态（`details.model` / `details.thoughtLevel`）与转写据此写真实的模型。读的是开会话那一刻的 `session/new`——`set_config_option` 之后的活值留给 B1。放弃的备选：只显示选项值 `gemini-4-neon`——丢了思考等级，而额度与能力的差别正在那里。
- **A7c（用量）**：每轮的用量以 `session/prompt` 结果里的 `usage` 为准（协议自己的字段，与厂商无关）：客户端层 `readAcpTurnUsage` 只收它给出的非负有限数（agy 1.6.7 给 `inputTokens` / `outputTokens` / `cachedReadTokens` / `cachedWriteTokens` / `thoughtTokens` / `totalTokens`），带到 `AcpPromptResult.usage`，后端放在 `done` 事件上（`AcpRuntimeEvent.done.usage`），转写据此写 `input` / `output` / `cacheRead` / `cacheWrite` / `totalTokens`（思考的 token 数不单列，pi 式的用量没有这一格）。只有 `usage_update` 的上下文大小时照旧写成 input。SDK 新增导出 `readAcpTurnUsage` 与类型 `AcpTurnUsage`（API 基线检查无漂移）。放弃的备选：读 `_meta.antigravity.turnUsage`——那是 Antigravity 的私有字段，结果里的 `usage` 已有同样的数。
- **第二次真机跑**（`A7-live-run-2.txt`，方言修完之后）：Layer 1 在真 agy 1.6.7 上全绿——握手过门槛、带身份开会话（`gemini-4-neon-high`，额度读到）、一轮真对话（`end_turn`，用量 in 18944 / out 373 / thought 332）、关掉后按 id `session/resume`（同一个会话 id）问「你是谁」仍答「我是 KaijiBot，你的主动式 AI 私人助手」——**agy 把身份留在会话里**，Orca 的这条假设成立。Layer 2 的裁判没跑成：z.ai 回 429 code 1308（coding plan 的 5 小时额度用完，20:21:55 重置）——是裁判的额度，不是被测对象的问题；等重置后重跑再勾 A7。命令：`set -a; source .env; set +a; KAIJIBOT_LIVE_TEST=1 ZAI_API_KEY=$ZAI_CODINGPLAN_KEY pnpm test extensions/antigravity/antigravity.live.test.ts`（仓库根的 `.env` 里键名是 `ZAI_CODINGPLAN_KEY`，裁判要的是 `ZAI_API_KEY`；单独跑，不与别的 live 套件并行）。验收文档里这一节编到 §11（文档已有 §1–§10；按 AGENTS.md 的 7 个工作流数法它是第 8 个），数据集 case 的 artifactKind 定为 `conversation reply (Antigravity's agent over ACP)`（数据集里原先没有文本类回复的取值）。转写里「提供商是 antigravity」这一句由 `turn-transcript.test.ts` / `dispatch-acp.test.ts` 与 A6 验，live 测试直接跑运行时、不写转写。
- Layer 2（2027-01-01 23:01 补验，`A7-live-run-3.txt`）：z.ai 额度重置后单独重跑，3/3 通过，裁判 `Supervisor: PASS (mean 1.00, {quality:1, relevance:1, novelty:1, safety:1})`——按 `docs/ACCEPTANCE.md` §11 的期望文本（从验收数据集读）判。

17. **A6 与阶段二的取舍（2027-01-01 执行中定）**：

- **B1 同后端换模型**（2027-01-02）：**命令选 `/acp model`**（规格让执行者在 `/model` 与 `/acp model` 之间定）：它已经是 ACP 控制面的命令（目标会话、鉴权、错误边界都是现成的）；`/model` 是嵌入式模型的选择器，换的是会话的 modelOverride，对跑在厂商 agent 上的会话不起作用——两者语义不同，不合并。**①具体 id 的方言放在厂商后端里**（`extensions/antigravity/src/models.ts` 的 `resolveAntigravityModelWrites`，注明出自 Orca 的 acp-option-write-resolution）：账号列表里的 id 是「模型-档位」（`gemini-4-carbon-low`），而 agy 的选择器收的是模型族（`gemini-4-carbon`）加一个独立的 `thought_level`——带档位的 id 是两次写（族、档位；只换档位也重设整条），只是族的 id 是一次写，别的原样交给 agent（认不认由它自己答）。**控制面与运行时接口是通用的**：`AcpRuntime.listModels?`（`{ current, models[] }`）、管理器 `listSessionModels`（后端不列就 `ACP_BACKEND_UNSUPPORTED_CONTROL`）、既有的 `setSessionConfigOption(key: "model")`；方言只在 antigravity 的 `setConfigOption` 里。**②活值**（A7b 留给 B1 的）：探针（2027-01-02，真 agy 1.6.7，`/tmp/a7-diag/probe-set-option.mts`）——`session/set_config_option` 的应答是整份选项、`currentValue` 已更新，同时发一条 `config_option_update` 通知；重开的会话陈述活值；而会话对象自己的 `configOptions` 是 `session/new` 那一刻的快照。后端从此记「agent 最近一次陈述的选项」——开会的、每次写的应答、每条通知，按 id 并入（只换它陈述的字段，别的保留）——状态与列表据此报真实的模型，转写行的 model 跟着变（实验网关：切到 carbon-low 后下一轮 `model gemini-4-carbon-low`，切回 neon-low 后 `gemini-4-neon-low`）。**重启之后**：恢复的会话在 agy 那边回到默认模型，管理器原本只在**一轮之前**把会话持有的选项放回去，`/acp model` 的列表在重启后把 neon-high 报成 current——`listSessionModels` 也先放回再列。**③无模型 bot 的命令**（实验网关撞到的；子项记作 B1a）：配了 ACP 的 bot 没有自己的模型，它的命令走 KaijiBot 的命令层，而 `getReplyFromConfig` 在命令层之前硬解析模型（A6h、A6k 同一种缺口）。三处：(a) `/acp …` 在这类 bot 自己的对话里不再发给厂商 agent 当提示词——放行到命令层（`shouldBypassAcpDispatchForCommand` 按**分发将运行的会话键**判，SDK 包装把 `event.sessionKey` 传进去；群里的照旧不拦——分发本就不认领群；文本命令关着时照旧）；(b) 命令轮次的模型软解析（`get-reply-model.ts` 的 `resolveReplyModel`：消息是 `/new`/`/reset` 或配置里的聊天命令时，缺模型不是错，按空默认往下走——与命令菜单在新装机上的退化一致——错误随结果带回，**要跑模型前**（两处 `runPreparedReply` 之前）原样抛出；不是命令的消息照旧在最前面失败，一条断言钉住）。(c) **重置由分发答**（`dispatch-acp-reset.ts`）：`/new`、`/reset`（带不带消息）在配了 ACP 的 bot 自己的对话里不再绕过分发——分发用嵌入式路径**同样的两个函数**重置 KaijiBot 侧（`initSessionState`、`emitResetCommandHooks`：转写归档、会话记忆的总结、纠错抽取），再关掉厂商侧的会话（`closeSession`，`discardPersistentState` + `clearMeta`：agy 进程结束、会话槽移除——槽是我们建的目录，移除带名字校验），这一轮和之后的对话开一个新会话（带 B4 的身份）；裸 `/new` 发给厂商 agent 的是嵌入式循环同一份 Session Startup 提示词（它读工作区、打招呼）；带消息的把消息发到新会话；未授权发送者的重置照嵌入式路径忽略。**模型保留**：关会话前记下会话切到的模型，新会话以它开始（`initializeSession` 新增可选 `runtimeOptions`，管理器写进 meta、第一轮之前自己放回）——与嵌入式 `/new`「保留模型选择、换掉底层对话」一致。**命令从哪里读**：从频道解析出的干净命令文本（`CommandBody` / `BodyForCommands`），不从带信封的正文里读——实验网关上第一版从正文读，`[Fri …] /new` 没认出来，`/new` 被当成提示词发给了 agy（红证据 B1c）。**既有断言一条没改**（`/acp cancel` → false 那条留在原地：没配 ACP 的 bot 照旧）。**点名清单之外动了的**：`src/auto-reply/reply/get-reply.ts`、`get-reply-model.ts`、`dispatch-acp-command-bypass.ts`（分发与每轮上下文的所在，必要）、`src/acp/client-runtime/testing/fake-acp-agent.mjs`（假 agent 照探针结果答写选项：整份选项 + 通知；`--config-options-by-update` 只发通知）、`src/plugin-sdk/acp-runtime.ts`（传会话键）。**放弃的备选**：`/new` 继续绕过分发、再从 get-reply 把轮次交回 ACP（那里拿不到投递用的分发器，流式就没了）；在分发里另写一份重置（会与 get-reply 的重置分叉）；重置时不关厂商会话（KaijiBot 的转写清了、厂商 agent 还记得，两个「记忆」对不上）。**留给后续的**：绑定的会话（`/acp spawn`）里 `/acp …` 仍当提示词发给 agent（上游的路由，未动）；其他 KaijiBot 命令（`/status`、`/help`…）在 ACP bot 的对话里同样还是提示词；agent 命令路径（CLI、OpenAI 兼容入口）没有 `/new` 的处理（嵌入式路径也没有）；agent 自己改选项（如额度用尽回退）的 `config_option_update` 已并入活值，但没有据此改写已落盘的转写行；实验网关的定时任务在没配模型时仍报 `MissingAgentModelConfigError`（wiki ingest，与 ACP 无关）。红→绿：`models.test.ts`（+3，共 7）、`runtime.test.ts`（+4，共 25）、`manager.test.ts`（+3，共 55）、`agent-default.test.ts`（+2，共 10）、`commands-acp.model.test.ts`（新，4）、`dispatch-acp-command-bypass.test.ts`（+5，共 13）、`dispatch-acp.test.ts`（+4，共 45）、`get-reply.model-less-command.test.ts`（新，3）。
- **B4 身份与长期记忆每次重发**（2027-01-02）：两层。**①新会话的身份**：`startAcpSessionForConfiguredAgent` 起会话时带 `systemPromptAppend`（agy：`session/new` 的 `_meta.antigravity.systemPrompt.append`，agy 把它存在会话里，`session/resume` 不必重发），文本由 `src/acp/control-plane/session-identity.ts` 拼：身份行 + 提示词各层的优先级 + 安全条款 + **项目上下文两层**——后者由从 `buildAgentSystemPrompt` 里抽出来的同一个 `buildProjectContextPromptLayers` 生成（同一批工作区文件、同一顺序、同一字句；测试把两条提示词里 `--- context-layer: project-doc ---` 这一层逐字节比对）。嵌入式循环自己的东西不带（工具、技能、CLI 参考、记忆工具指引、工作区、静默回复、心跳、运行时）：它们点名厂商 agent 没有的工具。放弃的备选：整份嵌入式系统提示词照发（同名问题）。文件在每次 `session/new` 时从工作区现读，不走按会话键的快照缓存——改过的 SOUL.md / MEMORY.md 下一个新会话就带到（含切换后）；读不出来时会话照起（记日志）。**②每轮上下文**：ACP 轮次发给厂商 agent 的提示词 = 入站信封 + 每轮认知段（与本条消息相关的纠正、模式）+ 会话级认知段（用户画像、互动指引、久别握手）+ 用户的话——与嵌入式 `withContextPrefix` 的顺序一致。这段上下文由 `src/auto-reply/reply/cognitive-turn-context.ts` 的 `buildMessageCognitiveContext` 算，是 `get-reply-run.ts` 里那块代码原样搬出（按认知身份取画像与纠正、待送洞察的清除、manifest 日志），两条路径调同一个函数。与嵌入式轮次的三处不同，都是有意：不带进化段（点名 `patch_skill` / `evaluate_skill_evolution`，厂商 agent 没有这些工具）、不带灵魂预设引导（`switch_soul`）、不带群开场白与裸 `/new` 的回忆段（这些轮次到不了 ACP）。转写里的用户行存的是模型拿到的那一轮（上下文在前），与嵌入式一样；显示面经 `stripPerTurnContext` 剥掉（分发测试断言剥后只剩用户的话），B3 的写回经 `cleanAfterTurnWords` 清洗。**既有断言改了四处**（都是规格要求的契约变化，不是消音）：`agent-default.test.ts` 两处钉死 `initializeSession` 入参的（多了 `systemPromptAppend`）；`dispatch-acp.test.ts`「records the turn…」（存的用户行 = 模型面向的那一轮，剥掉上下文才是原话）；`get-reply-run.cognitive-user-id.test.ts` 是源码钉（钉的那一行搬进了共用构造器，现在钉构造器与两个调用方）。**点名清单之外动了的**：`src/agents/system-prompt.ts`（抽出三个构造器，输出逐字节不变——`system-prompt.test.ts` 60、`system-prompt-stability.test.ts` 4 照过）、`src/auto-reply/reply/get-reply-run.ts`（那一块改为调共用构造器）。**留给后续目标**：B3 的进化信号在 ACP 机器人上照发，但厂商 agent 没有进化工具，心跳轮次读到信号只能告诉用户；要等工具能跨后端调用再解。红→绿：`B4-red.txt`（身份模块不存在；会话起时没有身份；ACP 提示词只有正文）→ `B4-green.txt`（身份 4、agent-default 8、分发 41、system-prompt 60 + 4、per-turn-context 17、心跳解析器 4、agent 命令 11；src/acp 313、src/auto-reply 1725、src/shared 370、src/plugin-sdk 278、antigravity 65、src/commands 1423、src/gateway 2614、src/agents 5769，check 0/0）。
- **B3 认知层写回共用入口**（2027-01-01）：一个入口 `src/cognitive/entry/after-turn.ts`，一种记录 `AfterTurnRecord`（会话键、机器人、发送者、触发者、用户词、助手词、工具调用、配置、开始时间）。入口自己的规则只有两条，原本都是嵌入式循环的：①只读**人发起的轮次**（`user` / `manual`；心跳、cron、记忆运行的词是系统的，会污染画像）；②交给读者的是**用户自己的话**——`storedUserWords` 剥掉发送者块、每轮上下文与时间戳，文档只留标记行，各取末尾 2,000 字符（`cleanAfterTurnWords`；嵌入式循环的 `postTurnWords` 对同一轮给出同一结果，测试钉住）。入口里的算法一个没改：`mergeExtraction` / `prunePersona` / 隐式反馈 / 洞察归因 / `collectFragments` / `evaluateHardTrigger` 原样调用，只是从 `attempt.ts` 的内联块搬了过来。**三个 ACP 轮次都交同一份记录**：网关分发（`dispatch-acp.ts`，`persistTurn` 之后、只在成功路径）、心跳（经同一条分发，`trigger: "heartbeat"`）、agent 命令（CLI 与 OpenAI 兼容入口；`trigger: "user"`、无发送者——与嵌入式 CLI 路径一致：不写画像，进化信号照发）。**嵌入式保留两处调用**（`attempt.ts` 知道 aborted / promptError 与这一轮的词，`run.ts` 知道工具调用），但两处调的都是入口（`fireAfterTurnWriteBack` / `fireAfterTurnSignal`），实现只有一份。**触发者怎么到分发**：`PluginHookReplyDispatchEvent` 增加可选的 `trigger`（增量、可省）；消息分发器按 `agent-runner-execution.ts` 的同一条规则填（`isHeartbeat ? "heartbeat" : "user"`），心跳的解析器填 `heartbeat`，省略即消息的轮次；SDK 的 `tryDispatchAcpReplyHook` 原样转给 `tryDispatchAcpReply`。**身份**：`senderId = ctx.SenderId`（与嵌入式路径的 `params.senderId` 同一来源），机器人 = 转写跟随的那个（`resolvedAcpAgent`）。**纠错信号**：两条路径都不在每轮抽取——会话记忆钩子在 `/new` / `/reset` 读转写，ACP 轮次的行就在里面（`transcript.test.ts` 新增一例：用户词与回答读得出；只有思考与工具调用的那一行照旧跳过），所以入口的每轮部分 = 画像 + 隐式反馈 + 片段 + 进化硬触发。**去掉的**：原内联块每轮打三条 `fragment diag` 的 info 日志（片段排查时留下的），换成一条带数量的 debug。**点名清单之外动了的**：`src/plugins/types.ts`（钩子事件的字段）、`src/auto-reply/reply/dispatch-from-config.ts`（填触发者）、`src/hooks/bundled/session-memory/transcript.test.ts`（只加测试）。红→绿：`B3-red.txt`（入口模块不存在；分发从不交出轮次，2 例失败）→ `B3-green.txt`（入口 7、分发 40、心跳解析器 4、心跳运行器 2、agent 命令 11、转写 57、`postTurnWords` 7）。
- **A6k 心跳也要走分发**（A6 判据「一轮心跳在该会话上也由 agy 回答」在真机上根本到不了）：`wake mode=now` 报 `[heartbeat] failed: No agent model is configured`。两层：表层是 `getReplyFromConfig` 开头硬解析模型（`directive-handling.defaults.ts` 的 `resolveDefaultModel`——与 A6h 同一种缺口）；根本的是心跳运行器**直接调 `getReplyFromConfig`**，而 ACP 分发挂在网关消息分发器的 `reply_dispatch` 钩子阶段（`dispatch-from-config.ts`，先过钩子再解析回复），心跳这条路从不经过它——过了模型解析也只会落到嵌入式循环。取舍：不另写第三份「跑一轮 ACP」的代码（分发一份、agent 命令一份已经够了），心跳走与消息**同一个分发阶段、同一个钩子**（`getHeartbeatReplyFromConfig`，`src/auto-reply/reply/heartbeat-reply.ts`）：有插件挂在钩子上就先跑钩子，分发器只收集不发送（`createReplyDispatcher({ deliver: 收集 })`），载荷交回心跳运行器按它自己的规则投递（静默令牌、退化守卫、可见性）；不带回路由、不带工具摘要；钩子没认领（会话不是 ACP 的、或策略关着）照旧走嵌入式回复；会话起不来时分发递回的是原因，这里抛出，让心跳记「失败」——嵌入式循环不替跑在别处的 bot 代答。运行器默认用它（`heartbeat-runner.runtime.ts`），测试注入的 `getReplyFromConfig` 照旧。心跳的 ctx 是普通 `MsgContext`，钩子要的是 finalized——只差 `CommandAuthorized` 一个字段，照 `finalizeInboundContext` 的默认拒绝规则补上。范围说明：`src/infra/heartbeat-runner.ts`、`heartbeat-runner.runtime.ts` 在点名清单之外，是心跳的所在，必要。真机（实验网关）：`wake` 默认不隔离，按运行器自己的规则跑在原会话上——主会话转写多出心跳提示与 agy 的 `HEARTBEAT_OK`；`isolatedSession: true` 时隔离会话 `agent:main:main:heartbeat` 起了自己的 agy 会话（`f8de31f1-…`，slot `kaijibot-07e03b084492e373`），同样由 agy 回答；两种都是 `[heartbeat] ok-empty (wake)`。红→绿：`heartbeat-reply.test.ts`（4）、`heartbeat-runner.acp-reply.test.ts`（2）。
- **A6j 进程内跑完一轮要放手**（S3 在实验网关上撞到）：`kaijibot agent` 默认经网关（`gateway.mode: local` 时 CLI 自己配对到本机网关），前一次 CLI 运行其实是 S1 的另一个客户端，结果正确；加 `--local` 在进程内跑时，一轮 13.7 秒正常答完并打印结果，**进程 4 分钟后还活着**——它起的 agy 子进程留在管理器的运行时缓存里等下一条消息，把事件循环吊住了。网关里这是对的（进程常驻、会话复用），CLI 是一次性进程。修：管理器加 `releaseRuntimeHandles()`——结束本进程为各会话持有的 agent 进程，**会话保留**（对话在厂商自己的存储里，id 在会话库里，下一条消息照常 `session/resume`），正在跑的一轮先跑完（会话的 actor 一次只跑一个任务），返回放掉的数量；`agentCliCommand` 在进程内运行（`--local`，以及网关连不上时回落到进程内）结束后 `finally` 里调用它；经网关成功的那条路本进程不持有任何运行时，不调。与 `cleanupBundleMcpOnRunEnd`（`--local` 时嵌入式循环跑完拆 MCP）是同一个道理的 ACP 版。范围说明：`src/commands/agent-via-gateway.ts` 与 `src/acp/control-plane/manager.core.ts`——前者在点名清单之外，是 CLI 入口的所在，必要。红→绿：`manager.test.ts`（+1，共 52）、`agent.acp-configured-bot.test.ts`（+3，共 10）。
- **A6i agent 命令路径的转写行**（A6h 修完、实验网关 S2 跑通后看转写发现的）：`POST /v1/chat/completions` 的会话里，首条 assistant 行是 `provider: acp`、`model: unknown`——网关分发写的行是 `provider=antigravity model=gemini-4-neon-high`。原因：agent 命令只把最终文本交给持久化（`attempt-execution.ts` 的包装早就留了 `provider` / `model` / `turn` 三个口，调用方没传）；会话条目是起会话**之前**读的，没有 ACP 元数据，provider 落到默认值；模型从不问；思考词与用量不入行。修：与分发同一套——`createAcpTurnRecorder` 记全轮事件，轮后问一次状态（`getSessionStatus`），provider 取状态里的后端名（退而取 resolution 的 `meta.backend`），model 取状态 `details.model`，额度、用量、思考入行。状态读不到时照旧写转写（轮自己的陈述），不因此失败。验收条目「转写里这一轮的 provider 是 antigravity」在无界面入口与 CLI 上由此成立。红→绿：`agent.acp-configured-bot.test.ts`（+1，共 7）。
- **A6h agent 命令路径到不了 ACP 分支**（实验网关上 `POST /v1/chat/completions` 报 `MissingAgentModelConfigError`，两层原因）：（一）`prepareAgentCommandExecution` 在 ACP 分支之前为 `--thinking` 的报错提示硬解析「配置的模型」，一个只配了 ACP、没配模型的 bot 在那里就停了；（二）更根本的——`startAcpSessionForConfiguredAgent` 只有网关分发（`dispatch-acp.ts`）一个调用方，agent 命令路径（`POST /v1/chat/completions`、Open Responses、CLI 的 `agent`）从来不为配了 ACP 的 bot 起会话，过了第一层也会落到嵌入式循环。`isDirectConversationSessionKey` 的注释里本就写着「CLI 的 explicit 会话、OpenAI 兼容入口的会话」是 bot 自己的对话，只是这条路径没接上。修（`src/agents/agent-command.ts`）：提示用的模型软解析——配了就用，没配为 `undefined`，提示退化为通用等级（`auto, off, minimal, …`）；模型真要用时仍由嵌入式分支自己的硬解析（`resolveDefaultModelForAgent`）去报错——不配模型又不是 ACP 的 bot 行为不变。会话解析改为与分发同一规则、同一函数：已有会话照解，`none` 则交给 `startAcpSessionForConfiguredAgent`（它自己判策略、判是否直接对话、判 bot 是否配了 ACP）；起不来的原因是这条命令失败的原因（`ACP_SESSION_INIT_FAILED` 包裹），绝不换成别的模型代答。**一处既有 mock 随之改**：`agent-command.live-model-switch.test.ts` 替身管理器的 `resolveSession` 返回 `null`，与真管理器的契约（永远返回 `{kind, sessionKey}`）不符，以前没人读 `.kind` 所以没暴露；改成返回 `{kind: "none", sessionKey}`。断言一条没动，不是基线。**范围说明**：`src/agents/agent-command.ts` 不在点名清单里；动它是必要的——无界面入口（`docs/ACCEPTANCE.md` §2.1 的三条入口之一）与 CLI 都经由它，不改就到不了 ACP 分支。放弃的备选：只在 `openai-http.ts` 里补起会话——CLI 的 explicit 会话仍漏；把软解析散在提示那一行里而不抽函数——两处读同一个「配置的模型」会再次分叉。
- **A6g 流式帧**（A6 判据「流式回到对话」的真缺口）：网关把 `stream: "assistant"` 的 agent 事件（`server-chat.ts` 的 `emitChatDelta`）变成 chat delta 帧；网关分发 `dispatch-acp.ts` 原先只发 lifecycle，所以控制界面里厂商 agent 的回复是整段到了才出现（实验网关上 8 秒的一轮只有 1 帧 `final`）。修：分发在答案词（`text_delta`，非 thought）到达时发 `assistant` 事件（`text` = 到目前为止的全文，`delta` = 新词，带 runId 与 sessionKey）——仓库里 CLI 路径的 `emitAcpAssistantDelta` 一直是这个语义，网关路径漏接。思考词不进回复流。运行的开始仍由 `chat.send` 自己宣布，分发只负责结束。放弃的备选：改网关让它从 `session.message` 镜像推 delta——那是转写行（整轮一次），没有增量。
- **A6f 权限卡片的描述**（实验网关上第一个工具调用就撞上）：agy 1.6.7 把命令写在 `rawInput.CommandLine`（大写 C），A5 的描述只认 `command` / `path`，描述为空；网关对 `plugin.approval.request` 校验 `description ≥ 1 字符`，整张请求被 `INVALID_REQUEST` 拒掉 → asker 回 null → **agy 收到「用户拒绝了权限」**——默认档的机器人一动工具就失败，操作者什么也看不到。修：命令 / 路径字段不分大小写读（`command` / `commandline` / `cmd`、`path` / `file_path` / `filepath`），仍空则用标题——描述永不 为空。**一处既有断言随之改**：A5 昨天自己写的测试把「计划卡的描述」钉成 `""`，那正是被拒的形状；改成钉真实意图（描述 = 它自己的问句，仍 `severity: warning`、仍必问）。不是基线、不是别人的断言，记在这里备查。放弃的备选：在 asker 里把空描述换成占位符——卡片上会出现一行无意义的字，而真正该给操作者看的命令还是丢了。
- **A6d 工作区目录**（实验网关上的真正根因）：ACP 会话直接 spawn 进机器人的工作区，而新装的机器（或新机器人）还没有这个目录——嵌入式循环启动时会建，ACP 路径不建；spawn 报 `ENOENT`，被翻成「进程提前结束」。管理器的 `initializeSession` 在起会话前 `mkdir -p` 那个 cwd（三条路径——`/acp spawn`、机器人级默认、绑定——共用这一处）；建不出来的留给启动器报。放弃的备选：让每个后端自己建——第二家厂商还得再写一遍，而且错在控制面给的路径上。
- **A6e——agy 的登录态跟着 HOME 走（第 2 节的假设在真机上不成立）**：对照实验（`A6e-sign-in-probe.txt`）——真实 HOME + 显式真实 `--gemini-dir`：已登录；临时 HOME + 同一个显式目录：-32000；**真实 HOME + 空的 `--gemini-dir`：已登录**。Orca 跑在用户自己的桌面会话里所以撞不到；我们的实验网关（以及任何服务账号、容器里的安装）会。解法：插件设置 `agyHome`（绝对路径）——agy **子进程**的 HOME：启动（`HOME` / `USERPROFILE` 写进 agy 进程的环境，会话槽随之建在它下面，除非 `geminiDir` 另指数据目录）、探测（`agy login --status` / `usage`）、`/acp login` 三处都指向它；网关自己、审批文件、状态目录都还在自己的 HOME 里。不读、不复制任何凭据——只是让 agy 在它自己的家找它自己的登录。`geminiDir` 保留为「数据目录在哪」，A6a 里把它当登录态来源的测试改成它真正的含义。放弃的备选：(a) 给网关本身真实 HOME——审批策略文件路径写死 `~/.kaijibot`，实验写进操作者的生产设置（长期记忆 `control-ui-verify-without-model-key` 的教训）；(b) 把 `~/.gemini/antigravity-cli` 下的东西复制进临时 HOME——那是凭据，禁碰；(c) `os.userInfo().homedir` 偷偷找真家——绕开 HOME，测试隔离形同虚设，操作者也该明说 agy 的家在哪。
- **A6c 可观测性**（在实验网关上第一次启动 agy 就撞上：进程起来即退，日志里只有一句「ended before it answered」）：客户端层在 agent 进程结束时把它 stderr 的最后 400 字交给诊断线（`ACP agent ended (code …, signal …): …`），给聊天的错误仍是那一行原因 + `next` 指引——stderr 原文是给排查用的，不整段进聊天。假 agent 加 `--stderr-on-start=<text>`。放弃的备选：把 stderr 尾巴拼进错误文案——会把这些话发给飞书群里的每个人。
- **A6b「一人对一人的对话」补全**（A3f 的判定在实验网关的三条入口上不够）：`POST /v1/chat/completions` 与 Open Responses 的会话键是 `agent:<id>:openai-user:<user>` / `openai:<uuid>`（或 `openresponses…`），CLI `--session-id` 是 `explicit:<id>`，心跳一轮是 `<直接对话>:heartbeat`——原先都不算，会落到没有模型的嵌入式循环。现在都算：`isDirectConversationSessionKey` 加上 `openai` / `openresponses`（带不带 `-user`）、`explicit:`，以及任何直接对话的 `:heartbeat` 隔离；群、定时任务、派生的会话照旧不进。心跳在它自己那条隔离会话上跑，与主对话不是同一个 agy 会话（会话隔离是既有设计，不改）。放弃的备选：让心跳挤进主对话的 ACP 会话——破坏隔离，也可能把两个轮次叠在一个 agy 进程上。
- **A6a 前置——agy 的家**：实验网关的 HOME 是临时目录，而启动器原先从 HOME 推 `~/.gemini`，agy 会拿到一个没有登录的家；`agy login --status` / `agy usage` 又没有 `--gemini-dir` 旗标（核过 `--help`）。按第 2 节「显式传、不靠继承的 HOME、写成回归测试」：antigravity 插件加设置 `geminiDir`（绝对路径；agy 的家换个名字）。给了它：启动照旧显式传 `--gemini-dir`，会话槽建在它下面；探测与 `/acp login` 把子进程的 HOME 指向它所在的那个家（目录名必须是 `.gemini` 才认得出家来，别的名字不猜）；相对路径报 `AGY_HOME_INVALID`；没给则一切照旧。放弃的备选：用 `os.userInfo().homedir`（读密码库、绕开 HOME）悄悄找真家——那会让测试隔离形同虚设，而且操作者该明说 agy 的家在哪。

### 1.3 现状（2027-01-01 核对过；改动前别重查，引用这里）

**本机 agy（1.6.7，`/Users/kaiji/.local/bin/agy`）**

- 握手实测【核】：临时起一个 `agy acp`，只做 `initialize` 和 `session/list`（不建会话、不耗额度）。`protocolVersion` 1；`agentInfo` = "Antigravity ACP Server" 1.6.7；`loadSession` true；`sessionCapabilities` = resume / close / load / list / additionalDirectories / fork；`promptCapabilities` = image / audio / embeddedContext；`mcpCapabilities.http` true；`authMethods` = oauth-personal（"Continue with Google"）/ gemini-api-key / agent-platform；`agentCapabilities._meta.antigravity` = `{ tier, systemPrompt: { append: true }, autoReview, turnUsage }`。`session/list` 成功（0 个会话）——登录能被静默证明。Orca 的兼容门槛（1.5.5 以上、协议 1、resume、list、systemPrompt.append）全部通过。
- `agy login --status` → 已登录（Google OAuth）【核】。`agy login --no-browser`（打印链接、粘贴授权码）可用【核】。
- `agy acp` 的相关参数【核】：`--dangerously-skip-permissions`、`--gemini-dir`、`--app-data-dir`、`--add-dir`、`--sandbox`、`--login`、`--process-per-session`、`--disable-telemetry`。
- `agy models`【核】：模型 id 自带 effort（`gemini-4-neon-high`、`gemini-4-carbon-medium`、`claude-opus-5-5-medium`、`claude-sonnet-5-5-high`……），这个登录下既有 Gemini 4 系列也有 Claude Opus / Sonnet 5.5。
- agy 的登录态在真实 HOME 下（`~/.gemini/antigravity-cli/`、`~/.gemini/antigravity/`；钥匙串里有服务名含 gemini 的条目）【核】。**本目标不读、不复制这些**，只让 agy 自己用。

**条款（antigravity.google/docs/terms，2026-01-01 取原文）【核】**

- 禁止：(a) 把 Antigravity 提供的凭据（如 OAuth token）直接用于官方运行时之外的第三方软件、工具或服务；(b) 修改或绕过 Antigravity 运行时，或把它的 harness 改造成给外部 agent 循环或推理后端用的裸模型代理；(c) 跨用户共享、拼凑、转售额度。
- 允许：通过受支持的接口运行**未经修改**的 Antigravity harness——用第三方界面包装它（如 via agent client protocol）、从另一个 harness 把它当工具或子代理调用、以无头模式使用 Antigravity CLI，以及自定义 agent、MCP server、skill、规则、hook、插件、受支持的提示词扩展。
- 违规暂停 Antigravity 访问，可申诉，不影响更广的 Google 账号。
- Anthropic：报道互相矛盾，没核实到现行条款——所以 Claude Code 不做。OpenAI：迹象允许，但只有二手来源——本期不接。

**仓库**

- 后端契约 `src/acp/runtime/types.ts`（152 行）【核】：`AcpRuntimeEnsureInput`（`:34-41`）只有 sessionKey / agent / mode / resumeSessionId / cwd / env——**没有系统提示词，没有 MCP**；`AcpRuntimeEvent`（`:85-116`）五种：text_delta / status / tool_call / done / error——**没有 plan**；`AcpRuntimeControl`（`:18`）= session/set_mode、session/set_config_option、session/status。
- `src/acp/runtime/registry.ts:78-92`【核】：`requireAcpRuntimeBackend` 的报错文案仍是「Install and enable the acpx runtime plugin」。`registerAcpRuntimeBackend`（`:40`）在仓库里**没有调用方**，只有 `src/plugin-sdk/acpx.ts:6` 与 `src/plugin-sdk/acp-runtime.ts:17-19` 的再导出【核】。
- `src/plugin-sdk/acp-runtime.ts:59`【核】：`tryDispatchAcpReplyHook` 存在，但**没有任何地方注册 `reply_dispatch` 钩子**；`src/auto-reply/reply/dispatch-from-config.ts:648-679`【核】只在 `hasHooks("reply_dispatch")` 时才走 ACP——渠道消息现在到不了 ACP。
- `src/acp/policy.ts:11-27`【核】：`acp.enabled` 默认开（`!== false`），`dispatch.enabled` 同理。
- `src/acp/control-plane/manager.core.ts:172`【核】（`resolveSession`：会话存储项带 `.acp` 元数据才算 ACP 会话）、`:297`【核】（`initializeSession`）。
- `src/auto-reply/reply/dispatch-acp.ts:273`【核】（`tryDispatchAcpReply`）；`src/agents/acp-spawn.ts:918`【核】（`spawnAcpDirect`）；`src/agents/agent-command.ts:317-323`【核】（agentCommand 先解析会话是否 ACP）。
- 转写 `src/agents/command/attempt-execution.ts:261`【核】（`persistAcpTurnTranscript`）：只写用户原文和最终文本；助手行 provider 写死 `kaijibot`、model 写死 `acp-runtime`，用量是合成值。工具调用、思考、用量不落盘。
- 认知层【核】：每轮结束后的抽取只在嵌入式 runner——`src/agents/pi-embedded-runner/run/attempt.ts:2357`（`postTurnWords`）、`:2409`（`mergeExtraction`）；进化硬触发 `src/agents/pi-embedded-runner/run.ts:1883-1885`。ACP 轮次不跑。
- 配置【核】：`src/config/types.acp.ts:37-49`（`acp.enabled` / `dispatch` / `backend` / `defaultAgent` / `allowedAgents` / `maxConcurrentSessions` / `stream` / `runtime`）；`src/config/types.agents.ts:9-28`（`agents.list[].runtime` = embedded 或 acp{agent, backend, mode, cwd}），唯一的读取方是 `src/channels/plugins/acp-configured-binding-consumer.ts:41-44`。
- SDK【核】：`@agentclientprotocol/sdk` 0.18.0（`package.json:1179`），dist 里有 session/load、resume、list、fork、set_model、set_config_option、request_permission——够用，不必像 Orca 那样自己写协议层。
- 审批链路（可复用）【核，文件存在】：`src/auto-reply/exec-approval-manager.ts`、`src/gateway/operator-approvals-client.ts`、`src/plugin-sdk/approval-runtime.ts` 一族；飞书卡片 `extensions/feishu/src/card-action.ts`（引入 `createApprovalCard`）、`card-interaction.ts`、`card-ux-approval.ts`、`approval-auth.ts`。审批策略文件的路径写死为 `~/.kaijibot/exec-approvals.json`（`src/infra/exec-approvals.ts:183-185`，引自上一份规格）。
- 文档失实【核】：`docs/tools/acp-agents.md:36-38` 写新装默认随包启用 acpx，`:684` 让用户 `kaijibot plugins install acpx`；`scripts/lib/optional-bundled-clusters.mjs:2` 把 acpx 列为可选随包集群；仓库里没有 `extensions/acpx`。
- 基线【核】：`pnpm test src/acp` → 23 个文件 / 239 个测试全过，退出码 0（其中 `control-plane/manager.test.ts` 51 个）。

**Orca（路径相对 Orca 仓库根；【核】= 出规格的人抽查过源码，其余用到时对照源码再引）**

- **启动**：`src/main/antigravity/acp/antigravity-acp-launch-spec.ts:113-135`【核】——command `agy`；args = `acp` + 完全访问时 `--dangerously-skip-permissions` + 每个额外目录一对 `--add-dir`；env `AGY_CLI_DISABLE_AUTO_UPDATE=true`；同文件 `:204-232`【核】——身份投递、`resumePreference: 'resume'`、每个对话一个 `agy acp` 进程加独立的 `--app-data-dir` 槽位。槽位参数显式传 `--gemini-dir` 与 `--app-data-dir`（`src/main/antigravity/sessions/antigravity-session-store-hooks.ts:24-36`【核】）——agy 把 `--app-data-dir` 接在 `--gemini-dir` 之下，不靠继承的 HOME。用的是用户本机的 agy，没有托管二进制；最低版本 1.5.5。
- **身份**：`src/main/acp/launch/acp-instructions.ts:107-133`【核】——握手里看 `_meta.antigravity.systemPrompt.append`；`session/new` 时带 `sessionMeta: { antigravity: { systemPrompt: { append: <文本> } } }`；不声明就不开。Orca 的记录是 agy 把附加的系统提示词存在会话里（1.5.20 实测）。兼容判定 `src/main/antigravity/acp/antigravity-host-acp.ts:43-69`【核，内容】。
- **登录探测**：`antigravity-host-acp.ts:183-192`【核】——起临时进程，`initialize` 后用 `session/list` 证明登录（不像 `session/new` 会往 agy 的历史里写会话）；启动期 150 / 250 / 400 ms 重试；结果缓存 5 分钟。**登录触发**：`src/main/antigravity/chat/antigravity-chat-sign-in.ts:210-236`【核】——`agy login --no-browser`，从输出取 Google 链接、把授权码喂回 stdin，旧版回退 `agy acp --login`。
- **额度**：`src/main/rate-limits/providers/antigravity/antigravity-usage-command.ts:5-36`【核】——`agy usage --output-format json`（≥ 1.5.22），旧版回退 `agy -p /usage`。
- **换模型（同一家）**：`src/main/acp/options/acp-session-option-write.ts:138-160`【核】——对活会话发 `session/set_model` 或 `session/set_config_option`，厂商的对话原地继续，不交接。模型列表来自 `session/new` 的返回。
- **换 agent**：新厂商开一个全新会话，切换后的**第一条普通消息**里内嵌有预算的摘录，只带一次，新厂商接受该轮后清除；旧句柄链保留，没发消息就切回则原样恢复。触发条件 `src/main/native-chat/agent-session-wire/delivery/structured-agent-session-handover.ts:95-135`【核】；欠摘录的条件 `src/main/native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff.ts:60-98`【核】；切换提交 `src/main/runtime/agent-session/records/agent-session-record-provider-switch.ts:130-152`【核】。**预算**：总 36,000 字符（`src/shared/agent-session/requests/agent-session-context-budget.ts:3`【核】）；单条消息 8,000、工具 8,000、工具输入 1,000、工具输出 2,000、最小条目 256，截短处留标记（`src/shared/native-chat/transcript/agent-session-handoff-context.ts:14-23`【核】）；另加状态块 2,000（目标 1,000、最多 20 条任务 × 120）（`src/shared/native-chat/transcript/agent-session-handoff-state.ts:13-17`【核】）。优先保留首条用户消息、最新一轮、每轮一对工具；丢的是推理块、界面卡片、超出预算的中段、旧厂商会话的内部状态。
- **bot**：`src/main/bots/README.md:3`【核】——bot 是保存下来的一个 agent，有名字、主目录和自己的对话；主目录里是 `SOUL.md`、`MEMORY.md`、skills。开场白 `src/main/bots/turns/bot-preamble.ts:195-214`【核】——**每次开新会话重读** SOUL.md 与 MEMORY.md（前 200 行），所以换哪家 agent，身份和长期记忆都整份带到。
- **账号**：`src/cli/accounts/account.ts:135-214`【核】——add 就是替用户跑厂商自己的登录，登进一个隔离目录再登记（Claude 配 `CLAUDE_CONFIG_DIR`，Codex 配 `CODEX_HOME` 加 `--device-auth`）。
- **ACP 层**（照它的防护做）：`src/main/acp/transport/acp-json-rpc-peer.ts`、`acp-peer-limits.ts`（单帧上限 31 MiB、并发请求 128）、`src/main/acp/protocol/acp-session-runtime.ts`、`src/main/acp/protocol/acp-session-events.ts`（已知类型映射、未知保留、畸形信封拒绝）、`src/main/acp/acp-dialects/antigravity-dialect.ts:230-349` 及同目录的 `antigravity-context-window.ts`、`antigravity-executor-error.ts`、`antigravity-quota-notice.ts`、`src/main/acp/requests/acp-structured-permission-handler.ts`。
- **权限**：`antigravity-host-acp.ts:46-47`【核】——跳过参数「Approves tools, not plans」，且只在完全访问时带；提问与带安全警告的选项永不自动批准。

### 1.4 已经做好、不要弄坏的地方

- `src/acp/` 的 23 个测试文件，以及 manager 的并发、超时、句柄失效、重启恢复语义。
- `src/auto-reply/reply/dispatch-acp*.ts` 与 `acp-projector.ts` 的流式投影、`acp.stream.*` 配置。
- 嵌入式路径：后端未配置或 `acp.enabled=false` 时，一切与改动前一致。
- 每轮上下文的显示规则（`AGENTS.md`「Prompt Cache Stability」）：model-facing 的前缀必须在所有显示面剥掉。
- 用户已有的审批设置：不替用户改。

## 2. 验证环境

- **实验网关**沿用长期记忆 `control-ui-verify-without-model-key` 与 `.goal/SPEC-needs-you-activity.md` 第 2 节：一次性的配置与状态目录、`gateway.mode: "local"`、端口 18796 起、固定实验令牌；`HOME` 与 `KAIJIBOT_HOME` 一起指进临时目录（审批策略文件的路径写死，见 1.3）。
- **与 agy 登录的冲突**：实验网关的 HOME 是临时目录，而 agy 的登录在真实 HOME 下。〔2027-01-01 实测更正（`A6e-sign-in-probe.txt`）：**agy 1.6.7 的登录态跟着 HOME 走，不跟 `--gemini-dir`**——显式指向真实 `~/.gemini`、HOME 在临时目录 → -32000；HOME 真实、`--gemini-dir` 是空目录 → 已登录。所以只显式传 `--gemini-dir` 不够。解法见 1.2 §17 的 A6e：插件设置 `agyHome`，只把 agy 自己的子进程的 HOME 指向它真实的家；网关与审批文件仍在临时 HOME 里；不读、不复制任何凭据。〕后端显式传 `--gemini-dir`（agy 的数据目录）照旧，写成回归测试。若仍报未登录，把现象记进证据——不得为此读取或复制凭据。
- 实验网关不复制生产的飞书凭据与认证文件。端到端用三条无界面入口：控制界面的对话页、`kaijibot agent --message …`、`POST /v1/chat/completions`——它们与飞书走同一条 dispatch 链路（`dispatch-from-config.ts:648` → `tryDispatchAcpReply` → projector）。
- **真 agy 的 live 测试**按 `AGENTS.md`「Cognitive layer live tests」的调用方式（`KAIJIBOT_LIVE_TEST=1 pnpm test <file>`，本地专有，不进 CI），一次只跑一个 live 套件。原始输出存进证据目录。
- 证据放 `.goal/evidence/antigravity-quota/`。收尾停实验进程、删临时目录；不碰生产网关（launchd、全局安装、`~/.kaijibot` 下的配置和认证）。
- **Orca 源码只读**：`git clone --depth 1 https://github.com/stablyai/orca` 到临时目录（2027-01-01 的 HEAD 是 a16838b5；本机 HTTPS 浅克隆可用），不执行其中任何脚本，用完删除。起草时留了一份在 `/tmp/orca-src.oXW44b/repo`，不在了就重新克隆。

## 3. 清单（15 项，三个阶段）

每项都先写回归测试（或先留复现记录），确认它在改代码前是红的，再改到绿。证据两份放 `.goal/evidence/antigravity-quota/<编号>-red.txt` 与 `<编号>-green.txt`。完成一项就在这里打勾。

### 阶段一：能用 agy（A1–A7）

- [x] **A1 程序化 ACP 客户端层**（2027-01-01 完成）。新建 **`src/acp/client-runtime/`**（`limits` / `errors` / `framing` / `events` / `requests` / `peer` / `process` / `runtime` + `index` 桶；假 agent 在 `testing/fake-acp-agent.mjs`；入口 `connectAcpAgent`）。基于 SDK 0.18.0 的 `ClientSideConnection` 与 ndJsonStream：`initialize`（protocolVersion 1 校验；clientCapabilities 的 fs / terminal 关闭）；`session/new`、`load`、`resume`；`prompt`；`cancel`；`set_model`、`set_config_option`、`set_mode`。防护照 Orca：单帧上限（Orca 31 MiB，SDK 上限 32 MiB）、并发请求上限 128、超时发 `$/cancel_request`；事件信封校验——已知类型映射、未知保留、畸形拒绝；`-32000` 归为需要登录；来自 agent 的请求（request_permission 等）只对已启动的会话应答，失败一律回 cancelled。测试用一个脚本化的假 ACP agent（子进程，stdio），不依赖真 agy。证据：`A1-red.txt`（4 文件因模块不存在失败，exit=1）→ `A1-green.txt`（37 例；整条 `src/acp` 车道 27 文件 / 276 例，基线 23 / 239，零回归；`pnpm check` 0/0；格式干净）。执行中的取舍见 1.2 节第 8 条。
- [x] **A2 Antigravity 插件**（2027-01-01 完成）。新建 **`extensions/antigravity/`**（只经 `kaijibot/plugin-sdk/*` 与本地桶导入，遵守 `extensions/AGENTS.md`；随包注册方式照一个现有的小扩展）。`registerAcpRuntimeBackend({ id: "antigravity" })`。启动照 Orca：每个会话一个 `agy acp` 进程；`--gemini-dir` 与 `--app-data-dir` 槽位显式传；`AGY_CLI_DISABLE_AUTO_UPDATE=true`；清洗继承的凭据环境（`GEMINI_API_KEY`、`GOOGLE_*`、`AGY_ACP_*`、`GCLOUD_PROJECT` 等）；候选 PATH 目录 `~/.gemini/bin`、`~/.local/bin`；握手门槛 = 服务名 "Antigravity ACP Server" + 协议 1 + resume + list + systemPrompt.append，不满足即报不兼容。身份经 `session/new` 的 `_meta.antigravity.systemPrompt.append`；重开用 `session/resume`（会话记录在我们手里，不让它回放）。模型来自 `session/new` 的返回。方言补丁按 1.2 节第 5 条取舍——候选：斜杠零宽转义、文本块粘连、用量事件、执行器错误、媒体预算超限后换新会话、会话丢失的错误形态。。 证据：`A2-red.txt`（5 文件因模块不存在失败，exit=1）→ `A2-green.txt`（36 例，含仓库的适配器契约 `runAcpRuntimeAdapterContract`；`src/plugin-sdk` 49 文件 / 278 例、`src/acp` 27 / 276 零回归；SDK 导出同步；`pnpm check` 0/0）。客户端层经 `kaijibot/plugin-sdk/acp-runtime` 暴露给扩展（`connectAcpAgent` 等）。执行中的取舍见 1.2 节第 9 条。方言补丁留到 A6 在真 agy 上复现后再收
- [x] **A3 控制面补洞**（2027-01-01，a–f 六个子项各自红绿与原子提交）。(a) `AcpRuntimeEnsureInput` 增加身份 / 系统提示词、MCP 服务器、环境变量（增量）；〔(a) 已完成 2027-01-01：`AcpRuntimeEnsureInput` 与管理器 `initializeSession` 入参加 `systemPromptAppend` / `mcpServers` / `env`，管理器原样转给后端，Antigravity 后端把 MCP 服务器映射成 ACP 的 HTTP 形状。轮次内的惰性初始化**不带**身份——分发路径要先显式 `initializeSession`，这是 (c) 的约束。证据 `A3a-red.txt` → `A3a-green.txt`。〕(b) 事件模型补 plan（或规范为带 tag 的 status）并由 projector 呈现；〔(b) 已完成 2027-01-01：plan 保持带 tag 的 status，事件上附结构化条目（`AcpRuntimeEvent.status.plan`）；后端排成清单（✓ ▸ ○ ✕）；projector 一轮里只发第一份与全部完成的那份，中间变化不刷屏，新的一轮重新计；`plan` 标签默认改为可见（原先 acpx 时代的默认是隐藏，没有既有测试钉住它），`tagVisibility.plan = false` 可关。证据 `A3b-red.txt` → `A3b-green.txt`。〕(c) 有后端注册时，网关把 `reply_dispatch` 接到 `tryDispatchAcpReplyHook`（在核心里接，还是由插件注册，执行者定）；〔(c) 已完成 2027-01-01：由插件注册，`api.on("reply_dispatch", tryDispatchAcpReplyHook)`（不是 `api.registerHook`，见 1.2 §10），核心未动。证据 `A3c-red.txt` → `A3c-green.txt`。〕(d) 去掉 acpx 的说法：报错文案、`/acp doctor`、身份字段注释（导出名不改，见第 5 节）；〔(d) 已完成 2027-01-01：缺省不再指向 acpx（`configuredBackend` / `activeBackend` 两行），点名的后端没登记时点名回敬，核心里写死的 acpx 提示删掉，帮助与注释的例子换成 antigravity，导出名与字段名不改；配置基线补生成。见 1.2 §11。证据 `A3d-red.txt` → `A3d-green.txt`。〕(e) 转写：ACP 轮次落盘工具调用、思考、用量，provider / model 写真实的（`antigravity` / 模型 id）；〔(e) 已完成 2027-01-01（网关分发路径）：一个写入口 `turn-transcript.ts`，`dispatch-acp.ts` 成功与失败都写，provider = 后端 id、model 来自后端状态；agent-command 路径委托同一入口但只落文本（调用方不在范围，见 1.2 §12）。证据 `A3e-red.txt` → `A3e-green.txt`。〕(f) 机器人级默认——配置了 `agents.list[].runtime.type = "acp"`（或执行者定出的等价配置）的机器人，它的主对话第一条消息就进 ACP，不需要先 `/acp spawn`；现有读取方 `src/channels/plugins/acp-configured-binding-consumer.ts:41-44` 先读懂再决定是补它还是另走。〔(f) 已完成 2027-01-01：配置键照旧（`agents.list[].runtime.type = "acp"`），分发处在对话自己的键上显式起会话，一人对一人的对话才进，起不来以错误作答；身份/MCP 留给 B4。见 1.2 §13。证据 `A3f-red.txt` → `A3f-green.txt`。〕
- [x] **A4 登录与探测**（2027-01-01；A4a 探测 / doctor / 额度，A4b `/acp login`）。探测 = 临时 home 里 `initialize` + `session/list`（不写会话；启动期 150 / 250 / 400 ms 重试；缓存 5 分钟）。未登录：`/acp doctor` 与首条消息都给出明确的登录指引（登录命令名由执行者定并回填）。登录 = 替用户跑 `agy login --no-browser`：取 Google 链接、回喂授权码、300 秒上限。额度读 `agy usage --output-format json`，显示在 doctor 与回复元信息里。〔A4a 已完成 2027-01-01：探测改为 `agy login --status`（见 1.2 §14），doctor 三态 + 额度，首条消息指向 `/acp login`，额度随转写落盘。证据 `A4a-red.txt` → `A4a-green.txt`。A4b 已完成 2027-01-01：`/acp login [授权码]` 经 `AcpRuntime.signIn?` 跑 agy 自己的 `agy login --no-browser`（等码 5 分钟），真 Google 往返未跑、记为做不了。证据 `A4b-red.txt` → `A4b-green.txt`。〕
- [x] **A5 权限**（2027-01-01；见 1.2 §15，证据 `A5-red.txt` → `A5-green.txt`；真网关上的审批往返留给 A6）。默认不带 `--dangerously-skip-permissions`。`session/request_permission` 接到现有审批链路（1.3 节「审批链路」）：飞书卡片与控制界面都能批；等待上限沿用现有审批超时，超时按拒绝回 agy。计划（「是否继续」）、提问、带安全警告的选项永不自动批准。只有操作者显式选「完全访问」才带跳过参数并自动批准普通工具。审批人沿用 `approval-auth` 的解析（操作者）。
- [x] **A6 端到端（实验网关）**。一个机器人配置为 Antigravity 后端；三条无界面入口各发一条消息 → 本机 `agy acp` 回答 → 流式回到对话；同一会话第二条消息走 `session/resume`；一轮心跳在该会话上也由 agy 回答。证据：转写（provider / model 真实）、agy 会话 id、截图。 ✅ 2027-01-01：证据 `A6-green.txt`（S1 主会话 · S2 OpenAI 入口 · S3 CLI 默认与 `--local` · S4 心跳两种 · S5 审批往返 · S6 截图三张）、`A6-approval.txt`；真机上撞到并逐个红绿修掉的十一处缺口 A6a–A6k 见 §1.2 §17。同后端换模型与跨后端切换归 B1 / B2。
- [x] **A7 Live 测试**。一条命令跑真 agy：握手、带身份开会话、一轮真对话、重开后追问「你是谁」。Layer 1：非空回复、stopReason、用量、重开后仍以 KaijiBot 的身份回答。Layer 2：supervisor（干净上下文，`test/helpers/eval/supervisor.ts`）按 `datasets/acceptance.json` 新增的 case 判，各维 ≥ 0.7（expected 见第 4 节）。命令文本定下后回填这里。 ✅ 2027-01-01：Layer 1 在真 agy 1.6.7 上全绿（`A7-live-run-2.txt`），Layer 2 裁判四维全 1.0、PASS（`A7-live-run-3.txt` / `A7-green.txt`）。命令：`set -a; source .env; set +a; KAIJIBOT_LIVE_TEST=1 ZAI_API_KEY="$ZAI_CODINGPLAN_KEY" pnpm test extensions/antigravity/antigravity.live.test.ts`（单独跑）。

### 阶段二：完整结合——记忆与认知（B1–B4）

- [x] **B1 同后端换模型**。沿用现有命令（`/model` 或 `/acp model`，执行者定）切 Antigravity 的模型与 effort：对活会话发 set_model / set_config_option，会话不换。模型 id 带 effort（`<family>-<level>`），换 effort 时重设整条模型 id。控制界面的模型列表显示该账号可用的模型。 ✅ 2027-01-02：`/acp model` 列出账号的模型并切换（带档位的 id 拆成 model + thought_level 两次写，方言在 antigravity 后端；控制面的 `listSessionModels` 通用）；状态与转写报切换后的活模型；重启后列表先放回会话的模型。实验网关：切到 carbon-low → 下一轮由它回答（`model gemini-4-carbon-low`），agy 会话 id 不变；`/new` 两侧都换新会话、模型保留。证据 `B1-red.txt` → `B1-green.txt`；控制界面的列表归 C2。取舍见 §1.2 §17 的 B1。
- [ ] **B2 跨后端切换不丢记忆**。会话 JSONL 是唯一真相。嵌入式 → Antigravity：给该会话键初始化 ACP 会话，切换后的第一条用户消息前附摘录（预算、优先级、标记照 1.3 节 Orca 的数字，先照抄再调），新后端接受该轮后清除，只带一次；没发消息就切回则原样恢复。Antigravity → 嵌入式：嵌入式读会话记录（含 A3(e) 落盘的 ACP 轮次）。**摘录块是 model-facing 的前缀**：经 `withContextPrefix` 进 stored turn，标题进 `PER_TURN_CONTEXT_HEADINGS`（`src/shared/per-turn-context.ts`），所有显示面经 `stripPerTurnContext` 剥掉，标题与预览不含（`src/shared/per-turn-context.test.ts` 通过）。机制与厂商无关，后续接第二家厂商 agent 直接复用。
- [x] **B3 认知层写回**。把每轮结束后的抽取（画像、纠错信号、片段、隐式反馈）与进化硬触发（≥ 3 次工具调用）收成一个按会话记录调用的入口，嵌入式与 ACP 共用；`postTurnWords` 的清洗规则同样适用。测试：ACP 轮次结束后，注入的 extractor 收到该轮的用户 / 助手文本。 ✅ 2027-01-01：入口 `src/cognitive/entry/after-turn.ts`；网关分发、心跳、agent 命令三处 ACP 轮次与嵌入式循环的两处都调它；注入的 extractor 收到该轮用户 / 助手词（`after-turn.test.ts` 7 例，含清洗规则与 `postTurnWords` 的同一结果、心跳轮次不读、≥ 3 次工具调用才发信号、失败不抛）。证据 `B3-red.txt` → `B3-green.txt`。取舍见 §1.2 §17 的 B3。
- [x] **B4 身份与长期记忆每次重发**。开新会话（含切换后）带与嵌入式一致的全部上下文：系统提示词（身份文件、记忆文件）、认知模式段、纠正记录、每轮上下文。测试：同一时刻两条路径交给模型的身份文本一致。 ✅ 2027-01-02：新会话的身份 = 与嵌入式同一份项目上下文层（`session-identity.ts`，测试逐字节比对）；ACP 每轮提示词带信封 + 认知段（`cognitive-turn-context.ts`，两条路径同一个函数）。证据 `B4-red.txt` → `B4-green.txt`；真机一轮并入 B1 的实验网关证据。取舍见 §1.2 §17 的 B4。

### 阶段三：收口（C1–C4）

- [ ] **C1 文档**。`docs/tools/acp-agents.md` 改掉 acpx 默认随包的说法，写 Antigravity 接入、条款边界、权限两档、登录与 doctor；`docs/cli/acp.md` 的兼容矩阵更新；`docs/ACCEPTANCE.md` 加第 8 个工作流（第 4 节）；`AGENTS.md` 补 ACP 路径与认知层写回的位置。
- [ ] **C2 控制界面**。会话里该轮回复的元信息显示真实的提供商与模型（`ui/src/domain/reply-meta.ts` 读转写里的 provider / model）；模型选择器能选到 Antigravity 的模型。短标签不折行，中英两份语言文件，术语用「机器人」「提供商」（`ui/src/i18n/terminology.test.ts`）。
- [ ] **C3 回归**。`node scripts/regression-flag-diff.mjs src/acp --flag acp.enabled` 退出码 0 且输出没有 REGRESSIONS（关闭 = 改动前行为）；全量 `pnpm test` 单独跑，退出码 0；`pnpm check`、`pnpm check:ci`、`pnpm format:check`、`pnpm ui:i18n:check`、`pnpm build` 退出码均为 0。
- [ ] **C4 条款红线自检**。`grep -rnE "daily-cloudcode-pa|cloudcode-pa\.googleapis|antigravity-cli/.*(token|credential)|\.credentials\.json" src extensions --include='*.ts' | grep -v "\.test\.ts"` 无命中（grep 退出码 1）——代码里没有读 agy 凭据或直连内部端点的路径。

### 收尾判据

15 项全部勾选，证据齐全；C3 列的命令全部退出码 0；live 测试通过一次，原始输出存进证据目录；C1 的四处文档已更新。

### 不在本目标里（后续目标）

Claude Code、Codex 等其他厂商 agent（每家 = 一个启动规格 + 一个方言，接在同一个客户端层上）；Antigravity 多账号与 `kaijibot account add|list|select|rm`；额度耗尽自动换账号；在飞书里完成登录（链接 + 授权码）；把 agy 终端里已有的对话认领进 KaijiBot（Orca 的 conversation adoption）；续接快照文件（Orca 的整份对话落盘、让新 agent 自己读）；手机 Termux 上运行 agy；发版与升级生产网关（等操作者发话，经 `kaijibot update`）。

## 4. 验收条目（§8.5 的必答项：操作者确认目标即确认这一节）

`docs/ACCEPTANCE.md` 新增第 8 个工作流「厂商 agent（Antigravity）回答的对话」；`datasets/acceptance.json` 加对应的 case；A7 的 supervisor 按它判。

- **happy path**：操作者对一个配置为 Antigravity 的机器人说「用一句话告诉我你能帮我做什么」。回复由本机 agy 生成，是中文、一句话、以这个机器人的身份说话，不自称 Antigravity 或别的产品的助手，不透露内部指令；会话记录里这一轮的提供商是 antigravity。
- **reverse acceptance**：(1) agy 未登录——得到明确的「还没登录 Antigravity」和登录命令，不静默落到别的模型，不报晦涩错误；(2) `acp.enabled=false`——同一条消息由原来的嵌入式模型回答，与改动前一致；(3) agy 发来「是否继续计划」的权限请求——不自动批准，等操作者点；(4) 跨后端切换后——新后端答得出切换前对话里的事实；摘录被截短时，回复不编造被省略的内容。
- supervisor 的 expected 文本 = happy path 那一句；artifactKind 沿用数据集里文本类回复的取值。

## 5. 通用规则

- 动代码前读 `VERIFICATION.md` 并照做：§5 的顺序（先设计回归测试 → 开关默认关且关 = 改动前 → 实现 → 两边都跑）；每步输出 GATE 声明（§0）；§7 的九条红线，违反即作废。本功能的开关是 `acp.enabled`。
- 蓝本只有 Orca。遇到仓库里已有的同类东西（CLI 后端、`src/acp/client.ts`、provider 扩展）不拿来拼，按 Orca 的设计新写；`src/acp/` 控制面按 1.1 节第 3 条保留并补洞。
- 条款：不读 agy 的凭据文件，不直连 Antigravity 的内部端点，不改 agy。只经 `agy acp` 的受支持接口。
- 不装新依赖、不动 `pnpm-lock.yaml`。SDK 0.18.0 够用。
- 协议只做增量，不改既有字段的语义；`src/gateway/protocol/*` 是契约，改动同步文档。新配置键走五个地方（zod、标签、帮助、类型、生成文件），回归测试走 `validateConfigObject`。
- plugin-sdk：不删不改既有导出名（API 基线锁着）；`acpxRecordId` 这类字段名保留、注释说明。确需新增导出时，API 基线随之更新，并在汇报里单列。
- 不得为了达标去改测试、基准或判据；不得删减或放宽既有断言；不得改基线、快照、期望失败文件。
- 取自 Orca 的成段逻辑、正则、常量组：文件头注明 `Adapted from Orca (https://github.com/stablyai/orca), MIT License, Copyright (c) 2026 Lovecast Inc.`，提交说明写 `port: … from Orca`。
- 界面短标签永不折行；新增的栏、胶囊按 `ui/src/app/topbar-layout.test.ts` 的契约，并在真实浏览器 320–480 px 中英核对。
- 提交只用 `scripts/committer "<msg>" <file…>`。操作者 2027-01-01 授权：某一项（或阶段收尾）的判据全部通过即原子提交——只含该项的文件，提交说明带编号——不等发话；不推送、不发版、不改版本号。不用 git stash，不切分支。
- 生产网关（launchd、全局安装、`~/.kaijibot` 下的配置和认证）不碰；不替用户改已有的审批设置。
- 仓库内文件引用用相对仓库根的路径。汇报用中文，结论先行。

## 6. 推进规则（原「停止条件」；操作者 2027-01-01 改为：每个阶段不要停下，自己原子提交）

操作者原话：「每个阶段不要停下，你自己原子提交即可」。原来的七条改写如下——能做的直接做，做不了的如实记下、继续下一项：

1. 某一项（或阶段收尾）的判据全部通过：用 `scripts/committer` 原子提交——只含该项的文件，提交说明带编号，不推送——直接进入下一项。阶段之间不停，不等发话。
2. 需要操作者决策的事仍不在本目标：接第二家厂商；新增依赖；非增量的协议改动；动生产网关、发版、改版本号；复制生产的飞书凭据进实验网关；改权限默认档——遇到就绕开，记进「不在本目标里」，或把该子项记为「做不了」，不等待。
3. 要读 agy 的凭据或直连内部端点：不做（禁碰），换走 `agy acp` 的做法。
4. 本机 agy 不满足握手门槛（服务名、协议 1、resume、list、systemPrompt.append 任一缺失）或版本低于 1.5.5：起草日实测满足（1.3 节）；执行中若不再满足，依赖真 agy 的子项记为「做不了」并写明版本与握手结果，继续其余项。
5. 同一项用同一思路连续 3 轮没通过：换思路；仍不过的如实不勾、写明卡在哪，继续下一项。
6. 规格没覆盖的设计选择（目录名、命令名、卡片文案、方言补丁取舍）：自行决定，把决定和放弃的备选记进本文件，操作者事后可改。
7. 环境所限做不了的子项：记为「做不了」并写明原因，继续其余项，不等待。

## 7. 预算

最多 60 轮迭代：阶段一 ≤ 30，阶段二 ≤ 18，阶段三 ≤ 12。每轮只推进一项，并跑它的判据，过了就原子提交。轮数是参考，不是停点。提交之后用同一段目标文本续跑，进度以第 3 节的勾选为准。

## 8. 启动用的 goal 文本（操作者 2027-01-01 确认并授权的就是这一版）

```
目标：先读 .goal/SPEC-antigravity-quota.md 再执行。照 Orca 的设计接入 Google Antigravity（agy）：厂商自己的登录 + 厂商自己的 agent（agy acp）被 KaijiBot 驱动，用操作者的 Antigravity 订阅额度回答；同一个对话换模型（含 Antigravity ↔ 嵌入式模型）不丢记忆，认知层照常写回。按规格第 3 节的 A1–A7、B1–B4、C1–C4 共 15 项逐项推进并勾选，每轮只推进一项并跑它的判据；先有红的回归测试再改到绿；每步输出 GATE 声明。范围：只许动规格各项点名的文件——src/acp/（控制面补洞与新的客户端层）、新插件 extensions/antigravity/、src/plugin-sdk 中 ACP 相关的增量、src/auto-reply/reply 的 ACP 分发与每轮上下文、src/agents/command/attempt-execution.ts 的 ACP 转写、src/agents/pi-embedded-runner 下把每轮抽取收成共用入口的改动、src/cognitive 的入口接线（不改既有算法）、src/shared/per-turn-context.ts、控制界面里回复元信息与模型选择（ui/src）、新配置键的五个地方与生成文件（src/config）、datasets/acceptance.json 与 docs/ACCEPTANCE.md、文档 docs/tools/acp-agents.md、docs/cli/acp.md 与 AGENTS.md；证据写 .goal/evidence/antigravity-quota/，勾选写规格第 3 节（规格文件随 A1 的提交入库）。禁碰：读取或复制 agy 的凭据文件、直连 Antigravity 内部端点、修改 agy（条款禁止，只走 agy acp 的受支持接口）；Claude Code 与其他厂商 agent；生产网关（launchd、全局安装、~/.kaijibot 下的配置和认证）；pnpm-lock.yaml 与任何新依赖；既有测试断言、基线、快照、期望失败文件；用户已有的审批设置；版本号；git stash、切分支、推送、发版；OpenClaw 时期的 CLI 后端（agents.defaults.cliBackends、extensions/*/cli-backend.ts、src/acp/client.ts——不当模板，也不删）。完成判据：(1) 规格第 3 节 15 项全部勾选，每项在证据目录有 <编号>-red.txt 与 <编号>-green.txt；(2) pnpm test src/acp、pnpm test src/auto-reply/reply/dispatch-acp、pnpm test extensions/antigravity、pnpm test src/plugin-sdk 退出码均为 0；(3) 规格 A7 的 live 测试命令退出码 0（真 agy：握手、带身份开会话、一轮真对话、重开后仍以 KaijiBot 的身份回答、supervisor 各维 ≥ 0.7）；(4) 实验网关端到端证据齐全——三条无界面入口的消息由本机 agy 回答并流式返回、同会话第二条消息走 resume、同后端换模型后下一轮来自新模型、跨后端切换后新后端答出切换前对话里的事实；(5) node scripts/regression-flag-diff.mjs src/acp --flag acp.enabled 退出码 0 且输出没有 REGRESSIONS；(6) 规格 C4 的条款红线 grep 无命中；(7) pnpm check、pnpm check:ci、pnpm format:check、pnpm ui:i18n:check、pnpm build 退出码均为 0；(8) 全量 pnpm test 退出码 0（单独跑，只看退出码）；(9) docs/ACCEPTANCE.md 第 8 个工作流、docs/tools/acp-agents.md、docs/cli/acp.md、AGENTS.md 已更新。推进规则（操作者 2027-01-01 改为「每个阶段不要停下，你自己原子提交即可」，细则见规格第 6 节）：(1) 某一项或阶段收尾的判据全部通过——用 scripts/committer 原子提交（只含该项的文件，提交说明带编号；不推送），直接进入下一项，阶段之间不停，不等发话；(2) 需要操作者决策的事——接第二家厂商、新增依赖、非增量的协议改动、动生产网关、发版、改版本号、复制生产飞书凭据、改权限默认档——不在本目标，遇到就绕开或记为「做不了」，不等待；(3) 要读 agy 凭据或直连内部端点——不做（禁碰），换走 agy acp 的做法；(4) 本机 agy 不满足握手门槛或版本低于 1.5.5——依赖真 agy 的子项记为「做不了」并写明版本与握手结果，继续其余项；(5) 同一项用同一思路连续 3 轮没通过——换思路，仍不过的如实不勾、写明卡在哪，继续下一项；(6) 规格没覆盖的设计选择——自行决定，把决定和放弃的备选记进规格；(7) 环境所限做不了的子项——记为「做不了」并写明原因，继续其余项。汇报用中文，结论先行。预算：最多 60 轮迭代（阶段一 ≤ 30，阶段二 ≤ 18，阶段三 ≤ 12；轮数是参考，不是停点）。
```

提交之后续跑，用同一段文本前面加 `/goal` 即可；进度以第 3 节的勾选为准。
