# D1 · 查清并定方案（2026-12-29，代码里核过）

结论先行：文档附件做成**纯增量**——附件项带 `type: "document"` 才算文档，不带 `type` 的仍按图片走；首批六种格式都有现成抽取器，不装依赖；文档抽出文本后用渠道附件同款的 `<file>` 块接在用户话后进上下文；由一个默认关的配置键 `gateway.attachments.documents` 控制，关着时一切与改动前一字不变。

## 1. 文档在附件项里怎么标

- **`type: "document"`**。`ChatAttachment.type` 今天只当缺省文件名用（`chat-attachments.ts` 的 `normalizeAttachment`：`att.fileName || att.type || attachment-N`），不参与判定，所以拿它做判别是增量。
- **不带 `type`**（或 `type: "image"`）的项走原来的图片路径，行为不变：非图片今天在那里是 `log.warn` 后静默丢掉（两条路都是），关着开关时文档也这样丢，即「关 == 改动前」。
- 开关：`gateway.attachments.documents`（布尔，默认 `false`，VERIFICATION §5「flag 默认关」）。三个调用点里 `chat.send`（`server-methods/chat.ts`）和 `agent` RPC（`server-methods/agent.ts`）都读它；`server-node-events.ts` 那条不接（它对解析后的消息有 20,000 字符上限，一份文档必超，接了也是被那条上限吞掉），文档在那里照旧被丢。
- **开关要在 zod 里声明**（2026-12-29 查出来的坑）：`gateway` 在 `src/config/zod-schema.ts` 里是 `.strict()` 对象，不在里面的键会让整份配置加载失败（`INVALID_CONFIG`）。先写的回归测试 `config.schema-regressions.test.ts` 在改之前是红的（`validateConfigObject({ gateway: { attachments: { documents: true } } }).ok === false`，证据 `D1-config-key-red.txt`），加上 `attachments: z.object({ documents: z.boolean().optional() }).strict().optional()` 后绿（`D1-config-key-green.txt`）。同时补了 `schema.help.ts` / `schema.labels.ts` 的说明文字，并重新生成 `src/config/schema.base.generated.ts` 与 `docs/.generated/config-baseline.{json,core.json,sha256}`（`pnpm config:schema:gen`、`pnpm config:docs:gen`，diff 里只有这一个键）。

## 2. 首批格式

就取 `DEFAULT_INPUT_FILE_MIMES` 六种：`text/plain`、`text/markdown`、`text/html`、`text/csv`、`application/json`、`application/pdf`——都走现成的 `extractFileContentFromSource`（`src/media/input-files.ts`），不装依赖、不动 lockfile。

**docx / xlsx 加进来了（操作者 2026-12-29：「也做了」）**，没有装新依赖：两者都是 zip 装的 XML，用已是运行时依赖的 `jszip` 打开，再从 XML 里读文字——`src/media/office-extract.ts`。Word 一个段落一行、表格一行一条、单元格之间制表符；Excel 每个 sheet 一块（`## Sheet: <名>`），一行一条、单元格之间制表符，数字按存储的原样（日期在文件里是数字，读出来也是数字），公式给上次算出的值。每个部件解压上限 64 MiB（5 MB 的 zip 可以声称解压出几个 GB，所以边解压边计数、超了就停）。只读正文：不读页眉页脚、批注、图片；pptx 没做。真文件核对：macOS `textutil` 写的 .docx，段落与实体读得与 `textutil -convert txt` 一致（textutil 把 HTML 表格写成了段落，所以表格布局只在按 OOXML 结构搭的夹具上验过）。

**mime 怎么定**：`detectMime({ buffer, headerMime: 声明值, filePath: 文件名 })`（`src/media/mime.ts`）——魔数嗅探优先（PDF、以及 docx/xlsx 这类 zip 容器都能嗅出来），嗅不出（纯文本类）按扩展名表（`.txt` `.md` `.csv` `.html` `.json`），再退到声明值。结果不在白名单就整条 4xx，错误带文件名：嗅出 docx/xlsx 会明确说「暂不支持这种文件」；嗅出是图片则说「这是图片，请按图片附」。浏览器对 `.md` 给的 `file.type` 是空的，所以按扩展名兜底是必要的。

## 3. 文档进上下文的方式

与渠道附件同款（`src/media-understanding/apply.ts`）：`wrapExternalContent(text, { source: "unknown", includeWarning: false })` 包一层不可信边界（随机 id 的标记，文档里伪造的标记会被 `replaceMarkers` 换掉），再 `renderFileContextBlock({ filename, mimeType, content })` 包成 `<file name="…" mime="…">…</file>`，接在用户话后。每份文档前面加一行固定标记：

```
[document attached: 报告.pdf]
<file name="报告.pdf" mime="application/pdf">
<<<EXTERNAL_UNTRUSTED_CONTENT id="…">>>
Source: External
---
…抽出文本…
<<<END_EXTERNAL_UNTRUSTED_CONTENT id="…">>>>
</file>
```

- 这行标记是给**显示面**用的：`chat.history`、会话预览、Control UI 的气泡把「标记 + `<file>` 块」收成一行 `[document attached: 报告.pdf]`（`src/shared/attachment-markers.ts`，与 `[image attached]` 同处），用户气泡里不会出现整份文档；模型看到的仍是全文。存储、重试、后续轮次都保留全文（后续追问「第二段什么意思」靠的就是它在对话历史里）。
- **不支持图片的模型**：文档是文本，与图片能力无关，两条路（`supportsImages` 真/假）都能送；图片路径本身不动。
- 截断：抽出文本超过 200,000 字符（`DEFAULT_INPUT_FILE_MAX_CHARS`）时截到 200,000，并在 `</file>` 前（不可信边界之外）加一行说明「只给了前 200,000 / 共 N 字符」。
- 模型收到的消息里**不出现 base64**（块里只有抽出的文本）。

## 4. 各上限

| 项         | 值                                                                                                                             | 来源                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| 单份解码后 | ≤ 5,000,000 字节（与图片同数，超出整条 4xx）                                                                                   | 调用点传的 `maxBytes`                                            |
| 抽出文本   | ≤ 200,000 字符，超出截断并标注                                                                                                 | `DEFAULT_INPUT_FILE_MAX_CHARS`                                   |
| PDF        | 最多 4 页；只抽文字层（`minTextChars: 0`，从不渲染成图），所以扫描件得到「没有可抽取的文字」的明确错误                         | `DEFAULT_INPUT_PDF_MAX_PAGES`；`minTextChars` 在文档路径里设为 0 |
| 整帧       | 仍受握手 `policy.maxPayload` 约束（网关默认 25 MiB；5 MB 的文件 base64 后约 6.7 MB，一份放得下，几份合在一起由界面按 C7 称重） | `src/gateway/server-constants.ts`                                |

空文件、不是文本的二进制（扩展名是文本类、内容却含 NUL 字节）：明确 4xx。UTF-16 文本（带 BOM）按其字符集解码。

## 5. 幂等重试

不会抽两遍：`chat.send` 先查 `context.dedupe.get("chat:<idempotencyKey>")`（`chat.ts:1806`）和进行中的 `chatAbortControllers`（`:1814`），两处都在 `parseMessageWithAttachments`（`:1835`）**之前**返回，重放根本到不了解析。D4 的测试用同一个 `idempotencyKey` 发两次，断言派发只发生一次。

## 6. `agent` RPC

一起接上：三个调用点用的都是同一个 `parseMessageWithAttachments`，且都取 `parsed.message`，文档块进了 `message` 就自然到了。`agent` RPC 与 `chat.send` 同样读开关。

## 7. 阶段一没碰的（留给阶段二或操作者）

- 界面选文件、附件条里的文档块、错误文案：D5–D6。
- 开关默认值：**操作者 2026-12-29 定了默认开**（`cfg.gateway.attachments.documents !== false`），解析器自身也是「不传 `false` 就读」；`server-node-events.ts` 那条显式传 `false`（20K 上限会把块截断，按设计不读）。
- 用户气泡里收成的那一行怎么渲染成文档块（图标 + 文件名）：D5。
- 摘要 / 记忆整理交给模型的对话记录：走 `preprocessSessionTranscript`，文档块在那里同样收成一行（否则一份 200K 字符的文档会把 16K 的记录预算挤光）。
- 回合刚结束时的两位读者（画像抽取、思维碎片收集，`attempt.ts`）读的是运行里的快照，**不走**上面那条——2026-12-29 在阶段二的实验里查出来拿到了文档全文，已修：`run/attempt.post-turn-words.ts` 走同一个 `storedUserWords`（见 `D7-notes.md` 第 3 节）。
