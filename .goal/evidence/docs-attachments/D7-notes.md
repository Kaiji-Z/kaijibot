# 阶段二（D5–D7，对话页界面）结论 · 2026-12-29

操作者的两个决定（2026-12-29）：「做阶段二并默认开」「docx / xlsx 也做」。阶段一的两个补充项见规格「阶段一补充」与 `D1-notes.md` 第 2、7 节；本页只记界面。

## 1. 界面做了什么（D5、D6）

- 选文件：`accept` 从只有图片扩到文档（`ui/src/features/bot/composer/attachments.ts` 的 `ATTACHMENT_ACCEPT`，按扩展名与 MIME）。判定规则：名字里有扩展名时按扩展名（图片 / 文档），没有扩展名才信浏览器给的类型——浏览器对 `.md` 常常不给类型。
- 附件条：文档显示为一张小卡（文件图标 + 文件名 + 大小，可移除，`data-testid="composer-attachment-document"`），不渲染 `<img>`；图片照旧是缩略图。卡片的宽上限 `min(240px, 70vw)`，名字一行、省略号收尾。
- 发送：每份文档作为 `attachments` 里的一项 `{type: "document", mimeType, fileName, content}` 随 `chat.send` 走，由网关读文本（阶段一的 D2–D4）。文档不能随「追加 / 插话」发送，沿用现有的「附件只能随新消息一起发送」。
- 文案（中英同时改，`pnpm ui:i18n:check` 过）：按钮「添加附件 / Attach a file」；不支持的文件按名字说「不支持「{name}」这种文件，目前支持图片、Word、Excel、PDF 和文本文件。」；超限说「附件最大 5 MB」。旧的 `composer.attachmentNotImage` 删掉。

测试：`attachments.test.tsx`、`Composer.test.tsx` 先红后绿（`D5-red.txt` → `D5-green.txt`、`D6-green.txt`）。

## 2. 真实浏览器里的证据（D7）

一次性实验网关（仓库构建产物，端口 18796，一次性状态目录；配置里**不写** `gateway.attachments`，所以文档能发本身就在验证「默认开」），脚本化的 OpenAI 兼容替身模型记录每个请求体；无头 Chrome 320 / 390 / 480 px，中文、英文各一遍。

- 附件条：`D7-documents-strip-{320,390,480}-{zh-CN,en}.png`。三个宽度都不横向溢出；卡片 56 px 高，文件名一行。
- 不支持的文件：选一份 `.pptx`，附件条不收，输入框上方提示「不支持「slides.pptx」这种文件……」（`D7-unsupported-320-en.png`，英文）。
- 发送：附 `plan.md` + `notes.txt` 发「这两份帮我看看」→ 替身模型的主对话请求里有用户的话、`[document attached: plan.md]`、`[document attached: notes.txt]` 和两份文件块（不可信边界包着，没有 base64）；回复照常。
- 真 Word 与 Excel：附 `季度计划.docx`（3.6 KB）、`预算.xlsx`（1.4 KB）→ `D7-office-attachments-320-zh-CN.png`；主对话请求里是抽出来的文字（段落、表格行、`## Sheet: 预算`），逐字见 `D7-lab-requests.txt`。
- 发送后的对话页：用户气泡里只有话和一行 `[document attached: plan.md]`，没有发件人块、模式段落、文档原文（`D7-after-send-320-{zh-CN,en}.png`）。

## 3. 实验里查出来的一处，已修：回合后的两位读者拿到了文档全文

回合结束后，认知层有两次「事后读这回合」的调用——画像抽取、思维碎片收集（`src/agents/pi-embedded-runner/run/attempt.ts` 里回合完成后发的那一段）。它们读的是运行里模型看到的那一份：发件人元数据块、时间戳、文档**全文**都在，被当成「用户说的话」（修复前的请求逐字见 `D7-lab-requests.txt` 前两段）。两个后果：一份最长 200,000 字符的文档会再送一次给模型（费钱）；这两位读者各只取最后 2,000 字符，文档一长，用户真正说的那句话反而被挤掉了。

这不是阶段一漏测的那条路——会话摘要、记忆整理读的是会话文件，走 `preprocessSessionTranscript`，文档块在那里收成一行；这两位读的是运行里的快照，没经过同一个入口。

修法：`attempt.ts` 里取词的那几行搬进 `attempt.post-turn-words.ts`（先原样搬出，让测试对着它跑红），用户那一行改成走和会话摘要同一个入口 `storedUserWords`（从 `src/hooks/bundled/session-memory/transcript.ts` 导出）——发件人块、每回合上下文、时间戳都拿掉，文档只留标记行，图片不带网关目录；助手的原话不动。

- 红：`attempt.post-turn-words.test.ts`，7 个里 6 个红（`D7-post-turn-readers-red.txt`）；绿：全过（`D7-post-turn-readers-green.txt`）。`src/agents/pi-embedded-runner/run/` 整个目录 30 文件 327 测试、`src/hooks/bundled/session-memory` 94 测试通过。
- 复测：重建并重启实验网关，这次把认知层打开（和生产布局一致：发件人块 → 模式段落 → 时间戳 + 用户的话 + 文档块）再发一次。主对话请求照旧带文档全文；画像抽取、思维碎片收集收到的「用户说的话」只有「周末的计划帮我看看，顺便记一下我喜欢放风筝」和一行 `[document attached: plan.md]`（`D7-lab-requests.txt` 后两段与 Word/Excel 那段）。

**连带的行为变化（同一处文本的另外三个用途，需要知道）：** 隐式反馈里的「这句话长不长」（`extractImplicitSignals` 的 `response_length`）、话题推断（`inferTopicFromContext`）、回复归因现在都按用户真实的字数算。实测（同一组测试的第 7 例）：以前每一句话前面都挂着发件人块和时间戳，「好」量出来是 210 字符，超过「长」的阈值 100，被算成「长」（engaged）；现在是 1，算「短」。按代码推算（没有单独实测）：发件人块里的「KaijiBot Control UI」还可能让画像里叫「KaijiBot」的领域每回合都被关键词命中，以后不会。20–100 字算中性，100 字以上算长。

## 4. 没验证的

- 真机（这台 Mac 上做不了）：手机上点回形针弹出的选择器认不认 `accept` 里的文档类型、各大文件管理器能不能把 .docx 交进来。
- 真实模型对文档块的理解质量（替身模型是回显，不读文档）；认知层开着时真实模型对「标记行」的抽取效果。
- `server-node-events.ts` 那条按设计不接（20K 上限会把块截断）。

## 5. 顺手修的一处（不属于本目标）

截图里看到对话页标题栏的状态胶囊「空闲」在 320 px 中文下折成两行；按 `AGENTS.md`「短标签不换行」修了，证据在 `.goal/evidence/ui-fixes/README.md` 第 5 节。
