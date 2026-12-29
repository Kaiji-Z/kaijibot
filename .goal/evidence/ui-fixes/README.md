# 界面小修 · 浏览器与真实网关证据（2026-12-29）

环境：一次性实验网关 18796（`pnpm build` 后的 dist，配置在 `/tmp/kaijibot-lab-docs/config/`，`gateway.attachments.documents: true`，`cognitive.enabled: false`）+ 脚本模型 18999（OpenAI 兼容的 SSE 应答，把收到的请求体记到文件）+ 网关自带的生产构建界面 + 无头 Chrome（Playwright，320×844）。模型是脚本，不是真的；生产网关没碰。

## #2 大写会话键

地址栏输入 `session=Lab-Upper-Key`（带大写）打开对话页 → 页面连接后地址被换成网关应答的规范键 `agent%3Amain%3Alab-upper-key`（replace 导航）；发一句话，**回复出现在页面里**（之前带大写时回复永远不出现）。截图 `uppercase-key-reply-320-zh-CN.png`。

读数：`header.connection-status[data-connection-status]` = `connected`；`location.href` 的 `session` 已是小写；用户气泡是用户的话（「你好，测试大写会话键」），回复气泡有内容。

## #3 不支持图片的模型下的 `[image attached: /路径]`

实验模型不在目录里，按「不支持图片」走：图片存媒体库，模型收到的是路径标记。对话页点「Attach an image」选一张 1×1 的 PNG，带一句话发出。页面里的实时镜像与刷新后从 `chat.history` 读回的历史，用户气泡都是 `看看这张图[image attached]`——没有路径；整页文字里没有 `/media/`、没有 `.png`。截图 `image-marker-320-en.png`（刷新后）。

## #4 窄屏表格的滚动提示

320 px，一张 562 px 宽的表在 288 px 的盒子里；页面不横向溢出（`documentElement.scrollWidth` 未超 `clientWidth`）。

| 位置                 | `data-scroll` | 右缘 `::after`                             | 左缘 `::before`                           |
| -------------------- | ------------- | ------------------------------------------ | ----------------------------------------- |
| 开头（scrollLeft 0） | `start`       | `inset -14px 0 10px -10px` 阴影，opacity 1 | 无                                        |
| 中间（140）          | `middle`      | 右阴影                                     | 左阴影                                    |
| 末尾（274）          | `end`         | 无                                         | `inset 14px 0 10px -10px` 阴影，opacity 1 |

zh-CN 与 en 各一遍，数值相同：`table-shadow-start-320-zh-CN.png`、`table-shadow-end-320-zh-CN.png`、`table-shadow-start-320-en.png`、`table-shadow-end-320-en.png`。en 下顶部「Chats」「Connected」「Idle」与底部四个标签都在一行；输入框里的「Thinkin…」「Model: I…」按既有契约省略号收尾，没有一字一行。

浏览器里查出来、顺手修掉的一处：第一版在「末尾」两条边都不画阴影——读到表的最右边时，没有任何东西提示左边还有。先给测试加断言（红：`table-end-left-shadow-red.txt`），样式表加一条 `[data-scroll="end"]::before`（绿：`table-end-left-shadow-green.txt`），`pnpm ui:build` 后在同一个页面复测得上表。

## 文档类附件 · 阶段一在真实网关上的端到端

界面要阶段二才会发文档，所以这一步用脚本通过真实 WebSocket 发 `chat.send`（`send-document.mts`，`KAIJIBOT_STATE_DIR` 指向实验目录）：

- 带一份 `notes.txt`（`type: "document"`）→ `{"status":"started"}`；脚本模型记录的请求体里，用户的话在前，然后是 `[document attached: notes.txt]`、`<file name="notes.txt" mime="text/plain">`、不可信边界里的笔记原文。截图无关，读数见 `requests.jsonl` 最后一条。
- 带一份 xlsx（`application/zip`）→ 网关拒收，错误带文件名与嗅出的类型：`attachment 表格.xlsx: unsupported file type (application/vnd.openxmlformats-officedocument.spreadsheetml.sheet); supported are plain text, Markdown, HTML, CSV, JSON and PDF`。
- 实验配置里写了 `gateway.attachments.documents: true`，网关正常启动——这是 zod 里那个 strict 对象的真配置验证（之前不声明这个键，整份配置加载失败）。

没验证的：真机；真实模型对文档块的理解质量（脚本是回显，不读文档）。

收尾：停掉实验网关、脚本模型和无头 Chrome，删实验目录。

## #5 对话页标题栏的状态胶囊（2026-12-29，做文档附件的阶段二时在截图里看到）

320 px、中文，会话标题较长时，标题栏右侧的状态胶囊「空闲」折成了两行（43×46 px）——胶囊是可收缩的 flex 项，中文又能逐字换行，正是 `AGENTS.md`「短标签不换行」那条写着的病（英文「Idle」短，没暴露）。胶囊是 `ui/src/features/bot/BotPage.tsx` 的 `.page-bot__status`，自界面迁入那次提交就在，本轮之前没人动过。

- 红：`ui/src/app/topbar-layout.test.ts` 加一例（`white-space: nowrap`、`flex: none`），样式表未动 → 15 个里 1 个红（`status-pill-red.txt`）。
- 绿：`ui/src/styles/index.css` 的 `.page-bot__status` 加这两行（`status-pill-green.txt`）；`pnpm ui:build` 后在同一个页面复测。

| 宽度 | zh-CN「空闲」  | en「Idle」  | 页面横向溢出 |
| ---- | -------------- | ----------- | ------------ |
| 320  | 56×26 px，一行 | 51×26，一行 | 无           |
| 390  | 56×26 px，一行 | 51×26，一行 | 无           |
| 480  | 56×26 px，一行 | 51×26，一行 | 无           |

让位的是旁边的会话标题（320 px 下 169 px，省略号收尾）。截图：`status-pill-320-zh-CN.png`、`status-pill-320-en.png`。
