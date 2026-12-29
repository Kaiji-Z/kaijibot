# 文档类附件 · 阶段一（D1–D4，网关）证据索引（2026-12-29）

规格：`.goal/SPEC-docs-attachments.md` 第 3 节。每项先红后绿；红、绿两份原始输出都在本目录。

| 项              | 红                                                                         | 绿                                                                               | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1 查清并定方案 | `D1-config-key-red.txt`                                                    | `D1-config-key-green.txt`、`D1-notes.md`                                         | 结论一页 `D1-notes.md`。附带发现：`gateway` 在 zod 里是 `.strict()`，开关不声明则整份配置加载失败——回归测试 `src/config/config.schema-regressions.test.ts` 先红（`validateConfigObject({ gateway: { attachments: { documents: true } } }).ok === false`），在 `src/config/zod-schema.ts` 声明 `attachments.documents` 后绿；同时补 `schema.help.ts` / `schema.labels.ts`，重新生成 `src/config/schema.base.generated.ts` 与 `docs/.generated/config-baseline.{json,core.json,sha256}`（diff 只有这一个键）。整个 `src/config` 测试道 127 文件 956 测试通过。 |
| D2 接受文档附件 | `D2-red.txt`（17 个里 14 个红）                                            | `D2-D4-parser-green.txt`                                                         | `src/gateway/chat-attachments.documents.test.ts`（18 测试）：文本 / Markdown（浏览器 mime 为空，按文件名）/ PDF 小样收；非白名单（docx 的 zip 容器）、其实是图片、超 5,000,000 字节都拒，错误带文件名；混在图片批次里各自归位（支持图片与不支持的模型两条路）；开关关时文档照旧被丢；不带 `type` 的仍按图片。                                                                                                                                                                                                                                                |
| D3 文档进上下文 | `D3-routing-red.txt`（把 `chat.send` 调用点的开关临时关掉：5 个里 3 个红） | `D3-routing-green.txt`、`D3-agent-rpc-green.txt`                                 | 解析器：块 = 标记行 + `<file name mime>` + 不可信边界，无 base64；截断说明；文档里伪造的边界标记被换掉。路由：`src/gateway/server-methods/chat.documents.test.ts`（5 测试）——支持图片与纯文本模型收到的都是「话 + 块」、无 base64；拒收回 `INVALID_REQUEST` 带文件名、不派发；同一 `idempotencyKey` 重放只派发一次且应答 `cached`；开关关只有话。`agent` RPC：`agent.test.ts` 加 2 例（开：块到 `agentCommand`；关：只有话并 `warn` 带文件名）。                                                                                                             |
| D4 传输与边界   | 同上                                                                       | `D4-existing-and-routing-green.txt`、`stage-1-all-green.txt`、`gateway-lane.txt` | 4,950,000 字节、文字只有一行的 PDF 整份送出、不截断；空文件 / 只有空白、二进制（NUL 字节）、按文本名给的二进制、没有文字层的 PDF 都明确拒；UTF-16 按 BOM 读；带换行 / 方括号的文件名在标记里是一行。既有图片附件测试、`chat.native-vision` 路由测试、`chat-sanitize` 全过。文档：`docs/gateway/protocol.md` 新增「Attachments on `chat.send` and `agent`」一节，`docs/gateway/configuration-reference.md` 加开关一条。                                                                                                                                       |

红的三种来路，如实记：

- D2 的红是真实的：测试先写，解析器当时不认 `type: "document"`。
- D3 路由的红是**事后造的**：路由测试写在实现之后，为了拿到红，把 `chat.ts` 调用点的 `documentsEnabled` 临时换成 `false` 跑了一次（输出即 `D3-routing-red.txt`），随后原样恢复（`grep` 确认那一行回来了）。
- D1 配置键的红是真实的：先写测试再声明键。

验证过的：以上测试；`pnpm check` 退出码 0；`pnpm format:check` 退出码 0；`src/config` 道与 `src/gateway` 道（见 `gateway-lane.txt` 末行退出码）。

没验证的：真机与真实浏览器里发文档（阶段二 D7 的事）；真实模型对块的理解质量（没有跑 live）；`server-node-events.ts` 那条按设计没接。

留给操作者的决定（见 `D1-notes.md` 第 7 节）：开关默认关；阶段二发布前是否改成默认开。docx / xlsx 不在首批（要新解析器，按停止条件不自行决定）。

---

# 文档类附件 · 阶段一补充与阶段二（D5–D7，对话页界面）证据索引（2026-12-29）

操作者的两个决定（2026-12-29）：「做阶段二并默认开」「docx / xlsx 也做」。结论一页 `D7-notes.md`。

| 项                      | 红                                                | 绿                                                                                                                                                                               | 内容                                                                                                                                                                                                             |
| ----------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 开关改默认开            | `D5-switch-default-on-red.txt`                    | `A-switch-and-office-green.txt`                                                                                                                                                  | `resolveDocumentAttachmentsEnabled`：不设 `false` 就读；解析器自身同样。帮助文字、`protocol.md`、配置参考、`AGENTS.md` 同步。                                                                                    |
| docx / xlsx             | `B-docx-xlsx-red.txt`、`B-gateway-office-red.txt` | `B-docx-xlsx-green.txt`、`B-gateway-office-green.txt`                                                                                                                            | `src/media/office-extract.ts`（`jszip`，不装依赖，9 个单元测试）；网关接线 3 个用例；真文件核对见 `D1-notes.md` 第 2 节。                                                                                        |
| D5 选文档、文档块、发送 | `D5-red.txt`                                      | `D5-green.txt`                                                                                                                                                                   | `accept` 扩到文档；按扩展名判定（名字没有扩展名才信浏览器类型）；附件条里的文档卡（图标 + 文件名 + 大小，可移除，不渲染 `<img>`）；`chat.send` 每项 `{type: "document", mimeType, fileName, content}`。          |
| D6 错误与文案           | 同上                                              | `D6-green.txt`                                                                                                                                                                   | 不支持 / 超 5 MB 都按文件名说；「附件只能随新消息一起发送」覆盖文档；`attachmentNotImage` 删掉；中英键集一致（`pnpm ui:i18n:check` 过）。                                                                        |
| D7 真实浏览器           | —                                                 | `D7-documents-strip-{320,390,480}-{zh-CN,en}.png`、`D7-unsupported-320-en.png`、`D7-after-send-320-{zh-CN,en}.png`、`D7-office-attachments-320-zh-CN.png`、`D7-lab-requests.txt` | 一次性实验网关（配置不写开关）+ 替身模型 + 无头 Chrome。三个宽度、两种语言不横向溢出；`.pptx` 被拒并提示；发送后模型请求里有文件块、无 base64；真 Word / Excel 走通全链路。                                      |
| 回合后的两位读者        | `D7-post-turn-readers-red.txt`（7 个里 6 个红）   | `D7-post-turn-readers-green.txt`                                                                                                                                                 | 实验里查出来的：画像抽取、思维碎片收集拿到了文档全文与发件人块。修法：`run/attempt.post-turn-words.ts`，用户那一行走 `storedUserWords`（从 `session-memory/transcript.ts` 导出）。复测见 `D7-lab-requests.txt`。 |

红都是先看到的（测试先写）；`D7-post-turn-readers-red.txt` 的文件是事后复跑存的，来历写在文件头。

没验证的：真机（手机上的文件选择器）；真实模型对文档块的理解质量；`server-node-events.ts` 那条按设计不接。
