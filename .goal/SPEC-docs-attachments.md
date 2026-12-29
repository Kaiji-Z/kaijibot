# 文档类附件（文档随消息发给助手）· 规格（SPEC）

> 本文件是 goal 的自包含规格。goal 执行跨上下文压缩、换会话，以本文件为准。
> 若本文件与 goal 文本冲突，以 goal 文本的判据为准；机制细节按「停止条件」升级裁决。
> 状态：**立项稿**（2026-12-28，操作者：「1 你立项」；chat-parity C7 的文档类附件单独立项）。待操作者过目、用第 7 节的 goal 文本启动。

## 1. 背景

对话页现在只能附图片（chat-parity C7 查清的事实）：`chat.send` / `agent` 的附件逐张解码后 ≤ 5,000,000 字节、只收 `image/*`，其余在 `parseMessageWithAttachments` 里被 `log.warn` 后静默丢掉（支持图片的模型）或存媒体库后给模型一个路径（不支持图片的模型）；界面也明确说「目前只能附图片」。操作者决定文档类附件单独立项：让用户能把一份文档随消息发给助手，像主流对话产品那样。

判定基准：KaijiBot 是跑在用户自己安卓手机上的个人生活助手，以手机上的体验为准；不装新依赖是默认约束（见通用规则）。

### 1.1 现状（2026-12-28 在代码里核对过，改动前别重查的引用这里）

| 处             | 事实                                                                                                                                                                                                                                                                                                                                               |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 协议           | `chat.send` 的 `attachments` 是 `Type.Array(Type.Unknown())`（`src/gateway/protocol/schema/logs-chat.ts:45`；`agent` 的 `agent.ts:92`；`sessions.send` 的 `sessions.ts:102`）——附件项的字段不在 schema 里锁死，改的是 `ChatAttachment` 的语义（`src/gateway/chat-attachments.ts:11`：`{type?, mimeType?, fileName?, content?}`）                   |
| 网关解析       | `parseMessageWithAttachments`（`src/gateway/chat-attachments.ts:293`）：两条路（`supportsImages` 真/假）都只认 `isImageMime`；非图片 `log.warn` 后 `drop`（静默丢，不报错）；大小 > `maxBytes`（`chat.send` 传 5,000,000）整条 4xx；大图片走 offload 到媒体库                                                                                      |
| 调用点         | `src/gateway/server-methods/chat.ts:1835`（`chat.send`）与 `src/gateway/server-methods/agent.ts:392`（`agent` RPC）                                                                                                                                                                                                                                |
| 界面           | `ui/src/features/bot/composer/attachments.ts`：`attachmentProblem(file)` 非图片返回 `"not-image"`；`buildApiAttachments` 固定 `{type:"image", mimeType, content}`；`MAX_IMAGE_BYTES = 5_000_000` 与网关同数；整帧字节上界与握手 `policy.maxPayload` 比较（C7）                                                                                     |
| 界面文案       | `ui/src/i18n/locales/{en,zh-CN}.ts`：`composer.attachmentNotImage`（「目前只能附图片」）、`attachmentTooLarge`、`attachmentsTogetherTooLarge`、`attachmentsSendOnly`                                                                                                                                                                               |
| 现成的文档抽取 | `src/media/input-files.ts` 的 `extractFileContentFromSource`：白名单 `DEFAULT_INPUT_FILE_MIMES` = `text/plain`、`text/markdown`、`text/html`、`text/csv`、`application/json`、`application/pdf`；上限 5 MiB、`maxChars` 200,000；PDF 走已有依赖 `pdfjs-dist`（`src/media/pdf-extract.ts`，默认最多 4 页 / 4,000,000 像素 / 文字 < 200 字符才抽图） |
| 现成的文档块   | `src/media/file-context.ts` 的 `renderFileContextBlock` + `src/security/external-content.ts` 的 `wrapExternalContent`，渠道附件路径（`src/media-understanding/apply.ts`）已用它们把抽出的文本包成不可信文件块放进上下文                                                                                                                            |
| 没有的         | docx / xlsx / pptx 解析器（有 `jszip`，没有文档解析代码）；不靠新依赖做不了                                                                                                                                                                                                                                                                        |

## 2. 验证环境

沿用 chat-parity 的做法（长期记忆 `control-ui-verify-without-model-key`）：一次性开发网关（临时 `KAIJIBOT_CONFIG_PATH` / `KAIJIBOT_STATE_DIR`，端口 18796，固定实验令牌）+ 脚本化 OpenAI 兼容模型（应答 `/v1/chat/completions`，把收到的请求体记到文件，可用来断言「模型见到了文档文本」）+ Control UI（`ui/` 的 `pnpm dev` 代理，或直接用网关自带的构建）。浏览器核对 320 / 390 / 480 px，zh-CN 和 en 各一遍。证据放 `.goal/evidence/docs-attachments/`。收尾停掉实验进程、删临时目录、关实验页；不碰生产网关，不复制其认证文件。

## 3. 清单（7 项，两个阶段）

每项都先写回归测试（或先留复现记录），确认它在改代码前是红的，再改到绿。证据两份放 `.goal/evidence/docs-attachments/<编号>-red.txt` 与 `<编号>-green.txt`。完成一项就在这里打勾。

### 阶段一：网关（D1–D4）

- [x] **D1 查清并定方案（先查，后定）。** 把下面几件事在代码里核清、写成一页结论（放证据目录 `D1-notes.md`）：文档在附件项里怎么标（`type: "document"`，增量；不带 `type` 的仍按图片走）；首批格式（建议就取 `DEFAULT_INPUT_FILE_MIMES` 六种——都有现成抽取器、不装依赖；docx / xlsx 要新解析器，按停止条件来问）；文档进上下文的方式（抽文本 → 用 `renderFileContextBlock` + `wrapExternalContent` 接在用户话后，与渠道附件同款；不支持图片的模型也一样，因为文档是文本）；各上限（单份解码后 ≤ 5,000,000 字节，与图片同数；抽取文本 ≤ 200,000 字符；整帧仍受 `policy.maxPayload` 约束）；`chat.send` 的幂等重试（同一 `idempotencyKey`）不会把文档抽两遍；`agent` RPC 的同一路径是否一起接上。
- [x] **D2 网关：接受文档附件。** `parseMessageWithAttachments` 认 `type: "document"`（或按 D1 定的判法）：嗅探 mime 在白名单里才收；不在白名单给明确错误（整条 4xx，带文件名，不静默丢）；超 5,000,000 字节整条 4xx（与图片同）；图片路径与既有行为一字不变。测试：`src/gateway/chat-attachments.test.ts` 之类（按实际文件）加文档用例（一个文本类 + 一个 PDF 的 base64 小样；非白名单拒；超限拒；混在图片批次里各自归位）。
- [x] **D3 网关：文档进上下文。** 抽文本（复用 `extractFileContentFromSource`，超 200,000 字符截断并在块里标注截断）；用 `renderFileContextBlock` + `wrapExternalContent` 包成文件块接在消息文本后（含文件名）；模型收到的消息里不出现原始 base64；`supportsImages` 真/假两条路都能送文档；`agent` RPC 同步接上（若 D1 说接）。`chat.send` 路由测试：带文档的请求 → 模型请求体含文件块文本（脚本模型记录或 `runEmbeddedPiAgent` mock 两种做法按现有测试习惯择一）。
- [x] **D4 传输与边界。** 大一点的文本（接近 5 MB 但抽出文本 < 200,000 字符）能送；空文件 / 不是文本的二进制给明确错误；`idempotencyKey` 重放不重复抽取；既有的图片附件测试与 chat 路由测试全过。同步 `docs/gateway/protocol.md` 的附件字段说明（`type: "document"` 是增量，不改既有 image 语义）。

阶段判据：D1–D4 勾选；新增的网关测试与 `pnpm test src/gateway` 相关目录退出码 0；`pnpm check` 退出码 0；证据齐全。

### 阶段一补充（操作者 2026-12-29 的两个决定，阶段二开始前）

- [x] **开关改默认开。** `gateway.attachments.documents` 默认 `true`，设 `false` 才丢文档。测试先红后绿（`D5-switch-default-on-red.txt`、`A-switch-and-office-green.txt`）；帮助文字、`protocol.md`、配置参考、`AGENTS.md`、`D1-notes.md` 同步，schema / baseline 重新生成。
- [x] **docx / xlsx 加进首批。** 不装新依赖：`jszip` 开 zip，从 XML 读文字（`src/media/office-extract.ts`，9 个单元测试 `B-docx-xlsx-green.txt`；网关接线 3 个用例 `B-gateway-office-red.txt` → `B-gateway-office-green.txt`）。真文件核对见 `D1-notes.md` 第 2 节。

### 阶段二：界面（D5–D7）

- [x] **D5 界面：选文档、显示文档块、发送。** 输入框的文件选择 `accept` 加上文档（按 D1/D2 的白名单扩展名与 MIME）；`attachmentProblem` 区分图片与文档（图片的判定不变）；文档在附件条里显示为文档块（图标 + 文件名 + 大小，可移除；不渲染 `<img>`）；发送走 `chat.send` 的 `attachments`，每项 `{type: "document", mimeType, fileName, content}`；图片照旧。`types.ts`/`attachments.ts` 的类型相应扩展。
  - 测试：`ui/src/features/bot/composer/` 加用例——选入一份 .md/.txt 显示文档块；点发送 → `sendChat` 的 `attachments` 含 `type:"document"` 与 `fileName`；移除键把该项去掉；图片行为不变。
- [x] **D6 界面：错误与文案。** 不在白名单的文件按文件名说「不支持这种文件（目前支持 …）」；超过 5 MB 按文件名说上限；整帧超 `policy.maxPayload` 沿用现有「合在一起太大」；`attachmentsSendOnly`（只能随新消息发送）沿用并覆盖文档；`composer.attachmentNotImage` 的旧文案不再出现。中英双语同时改（`ui/src/i18n/locales/en.ts` 与 `zh-CN.ts` 手改键集一致，`pnpm ui:i18n:check` 过）。
  - 测试：`attachments.test.tsx` / `Composer.test.tsx` 加不支持类型、超限、发送带文档的用例。
- [x] **D7 实机浏览器证据。** 用一次性开发网关 + 脚本模型：在对话页选一份 .txt 或 .md、一份 .pdf，附件条显示文档块，发送后模型请求体里出现文件块文本（脚本模型的请求记录为准）；320 / 390 / 480 px 中英双语截图（文档块 + 至少一种错误提示）；窄屏不横向溢出（沿用现有布局契约）。

### 阶段二补充（2026-12-29，D7 的实验里查出来的）

- [x] **回合后的两位读者只拿用户的话。** 画像抽取、思维碎片收集读的是运行里模型看到的那一份，文档全文、发件人块、时间戳都被当成「用户说的话」；长文档还会把用户真正那句话挤出 2,000 字符的窗口。修：`src/agents/pi-embedded-runner/run/attempt.post-turn-words.ts`，用户那一行走 `storedUserWords`（从 `src/hooks/bundled/session-memory/transcript.ts` 导出，和会话摘要同一个入口）。先红后绿（`.goal/evidence/docs-attachments/D7-post-turn-readers-{red,green}.txt`），认知层打开的实验网关上复测（`D7-lab-requests.txt`）。连带：隐式反馈的「这句话长不长」、话题推断、回复归因改按用户真实字数算（「好」从 210 字符变成 1）。详见 `D7-notes.md` 第 3 节。

阶段判据：D5–D7 勾选；`pnpm test ui/`、`pnpm ui:i18n:check` 退出码 0；`pnpm check`、`pnpm build` 退出码 0；浏览器证据齐全。

### 收尾判据

全量 `pnpm test` 退出码 0（单独跑，按仓库说明）；`docs/web/control-ui.md` 与 `docs/gateway/protocol.md` 已更新；`.goal/SPEC-docs-attachments.md` 各项勾选；`.goal/evidence/docs-attachments/` 证据齐全。

## 4. 通用规则

- 动代码前读 `VERIFICATION.md` 并照做：先有红的回归测试，再改到绿；汇报时说清哪些验证过、哪些没有。
- 协议只做增量，不改既有字段的语义；`src/gateway/protocol/*` 是契约，改动要同步文档。
- 界面短标签永不折行；新增的栏、胶囊、徽标按 `ui/src/app/topbar-layout.test.ts` 的契约做，并在真实浏览器 320–480 px 中英双语核对。
- 不得为了达标去改测试、基准或判据；不得删减或放宽既有断言；不得改基线、快照、期望失败文件。
- 提交只用 `scripts/committer "<msg>" <file…>`，且每次都要操作者发话；不发话不提交、不推送、不发版、不改版本号。不用 git stash，不切分支。
- 不装新依赖、不动 `pnpm-lock.yaml`。生产网关（launchd、全局安装、`~/.kaijibot` 下的配置和认证）不碰。
- 仓库内文件引用用相对仓库根的路径。汇报用中文，结论先行。
- 文档文本是外部内容：进上下文必须走 `wrapExternalContent`（与渠道附件一致），防止文档里的指令当成用户指令。

## 5. 停止条件（遇到就停下汇报）

1. 任一阶段的判据全部通过：停下，等发话提交；未获发话不进入下一阶段。
2. 需要新增依赖（docx / xlsx 解析器一类），或做非增量的协议改动（改既有 `attachments` 里 image 的语义）。
3. 需要触碰生产网关或复制其认证文件。
4. 某一项用同一思路连续 3 轮没通过。
5. 本规格没覆盖的设计选择（首批格式要不要加 docx/xlsx、文档块的样式、单份大小上限是否要比图片更大）：带 2–3 个选项来问，不自行决定。
6. 该阶段的轮数用尽。

## 6. 预算

最多 40 轮迭代：阶段一 ≤ 20，阶段二 ≤ 20。每轮只推进一项，并跑它的判据。提交之后用同一段目标文本续跑，进度以第 3 节的勾选为准。

## 7. 启动用 goal 文本（建议，操作者可直接粘贴）

```
/goal .goal/SPEC-docs-attachments.md 里的目标：让用户能把文档类文件随消息发给助手（网关 chat.send 接受并抽取文档文本进上下文 + 对话页可选文档、显示文档块、发送与错误提示）。按 .goal/SPEC-docs-attachments.md 第 3 节的 D1–D7 逐项推进并勾选，每轮只推进一项并跑它的判据；先有红的回归测试再改到绿，不得改测试、基准或判据凑达标。停止条件：按 SPEC 第 5 节。预算最多 40 轮（阶段一 ≤ 20，阶段二 ≤ 20）。提交需操作者发话，不推送。汇报用中文，结论先行。
```
