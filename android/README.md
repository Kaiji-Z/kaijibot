# KaijiBot Android Launcher

手机上连接 KaijiBot 的统一入口。每次打开先问一句「KaijiBot 安装在哪里？」：装在本机，就走 Termux 引导；装在远端，就连上已经部署好的远端网关。Termux、它的两个插件 Termux:Boot 和 Termux:API，以及 Tailscale 四份安装包都内置在 APK 里，不联网也能装好；Control UI 直接在 App 内使用；退到后台后新消息变成系统通知，点一下回到那段会话。

**下载**：[GitHub Release `launcher` tag](https://github.com/Kaiji-Z/kaijibot/releases/tag/launcher) — `kaijibot-launcher.apk`（内置 Termux、Termux:Boot、Termux:API 与 Tailscale，约 160 MB）

**升级**：APK 用固定的发布密钥签名（CI 从仓库 secrets 取），新版直接覆盖安装，不用卸载旧版；`versionCode` 随主分支提交数递增，App 版本号（设置里的「版本」）就是构建时仓库的版本。例外只有一次：签名密钥启用（2026-12-26）之前装过的旧版是按构建机临时密钥签的，从那一版升上来要卸载一次，之后就一直平滑了。

## 使用

### 首屏

打开 App 先是 KaijiBot 的 ASCII logo 和它下面的一行「Think. Learn. Reach out.」（`ascii_banner.png` 是 CLI 启动横幅那幅字的位图，按主题着色），然后是一个问题和两个固定答案：**本机**（这台手机）、**远端**（电脑或服务器）。整页可以滚动；横屏时保持竖屏时的宽度，居中显示。每个答案是一张卡片，带一个状态点——绿色是已就绪，琥珀色是在等网络，其余是中性——状态点后面是当前状态（「未安装 Termux」「已连接：<网关>」等）。**已就绪的答案卡片上直接有一个「打开」按钮，一次点按进入 Control UI**；点卡片本身仍然进入引导页。首屏底部的「帮助」是常用命令和内置组件的列表。

### 本机 · 这台手机

| 状态                                                 | 主按钮                | 做了什么                                                                                                                                                                                                   |
| ---------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 没有装 Termux（`com.termux`）                        | 安装 Termux           | 从 APK 内部解压 `termux.apk`，交给系统安装器，不需要联网                                                                                                                                                   |
| 装了 Termux，没有装 Termux:Boot（`com.termux.boot`） | 安装 Termux:Boot      | 从 APK 内部解压 `termux_boot.apk`，交给系统安装器。这是唯一可以跳过的一步（主按钮下面的「暂时跳过」）：从别的来源装的 Termux（F-Droid 的签名不同）装不上内置的这份，跳过后照常往下走；下次打开引导还会再问 |
| 装了 Termux 和 Termux:Boot，网关没有应答             | 复制命令并打开 Termux | 把安装命令复制到剪贴板并打开 Termux，长按粘贴、回车                                                                                                                                                        |
| 网关在运行（`http://127.0.0.1:18789`）               | 打开 KaijiBot         | 进入 App 内的 Control UI                                                                                                                                                                                   |

新手机从打开启动器到第一次进入界面共 5 下（2026-12-27 定的，之前是 4 下）：选「本机」、安装 Termux、安装 Termux:Boot、复制命令并打开 Termux、打开 KaijiBot。上限写在 `core/EntryState.kt` 的 `TapBudget` 里，`EntryStateTest` 守着它。

本机网关的页面不需要配对：网关自己把共享令牌交给回环地址上的页面，页面生成自己的设备身份。

### 远端 · 电脑或服务器

手机上要先装好 Tailscale（内置）并登录。然后在远端电脑上做三件事：

1. 安装并登录 Tailscale，和手机用同一个账号。
2. 让 KaijiBot 通过 Tailscale 提供访问：把 `gateway.tailscale.mode` 设为 `serve`。已经配置过的，重启网关即可。
3. 出二维码，用本 App 扫：

   ```bash
   kaijibot qr --full-scopes
   kaijibot devices approve <requestId>   # 手机扫码后，在电脑上批准一次
   ```

   二维码 10 分钟内有效，只绑定第一台使用它的设备。不带 `--full-scopes` 的二维码没有 App 内 Control UI 需要的权限，App 会提示重新出码。

批准后网关出现在「已保存的网关」列表里，点一下进入 App 内的 Control UI。列表列出所有保存过的网关，连不上的也在——连不上的那一行标着「连不上」，正是需要能删掉的；每行有一个「通知」开关和「解除配对」，点「解除配对」会先确认（解除后要回电脑重新扫码）。「手动输入地址」可以添加 `https://机器名.tailnet.ts.net` 或 `wss://…` 的网关，这样的网关要先在页面里完成配对才会有通知。

远端电脑连不上时，页面会提示先打开 Tailscale，每 3 秒自己重试，连上后自动继续。「手动输入地址」和三件事说明只听用户的：三件事在第一次没有网关可开时自动展开一次，之后重试、状态变化、转动屏幕都不会收起用户展开的那一块（只有没装 Tailscale 时两块都收起）。

### 通知

打开任意一个网关页面后，App 启动一个前台服务（常驻通知「KaijiBot 正在监听」）跟着最近打开的那个网关：

- App 停在该网关页面（前台）：新消息不弹通知，页面自己显示。
- 退到后台：每条助手消息弹一条系统通知，标题「KaijiBot · <网关地址>」，正文是消息的前 300 个字符。点通知回到该网关的那段会话，这条通知随即被取消。
- 断线期间错过的消息，在重连后补报一次（只补最新的几条）；第一次连接只记下时间基线，不补报。
- Android 13 及以上，第一次打开网关页面时申请通知权限。不想收通知，关掉网关列表里的开关即可。
- 点通知时如果已经有网关页面开着（比如刚才按了 Home 退到后台），App 不会再叠一个新的页面：同一个网关就带着深链重新加载，换了网关就把这一页换成它的。任何时刻只有一个 WebView。

### 返回键

系统返回键和页面顶栏的返回按钮是同一件事（2026-12-27 定的导航规则，见 `docs/web/control-ui.md` 的 Navigation 一节）：回到这一页打开之前的那个画面。

- 先问网页：弹层（详情面板、抽屉、菜单）开着时，返回键先把它关掉，第二次按才回上一页。
- 一段会话、房间列表、一个房间、「系统」里的一个分区：回到打开它的那一页。同类页面互相切换不叠层级；点通知直达的页下面没有上一页，返回就回到它所属的列表。
- 首页、「需要你」「动态」「系统」「设置」这些标签页、加载失败的页面：直接离开网关页面，回到进入它的那一屏。切过多少个标签都只按一次。
- 顶栏右边的田字格按钮是去主界面，从任何一页都是一下。它离开网页的方式和返回键在最底层一样：下次进来从首页开始。这个按钮只在启动器里有，浏览器里没有主界面，也不显示。
- 点通知进来时 App 已经没有界面留在后台，网关页面自己就是最底下一屏：返回时打开首屏，不会退到手机桌面。首屏从此在任何地方都回得去。

### 帮助页

首屏底部的「帮助」是「常用操作」：点一行就把命令复制到剪贴板并跳到 Termux（没有装 Termux 时只复制）。命令分成三组——网关（状态、启动、重启、停止、日志）、维护（更新、重新配置）、系统（电池优化白名单、开机自启动、Termux:API）——每条命令只有一个来源（`HelpActivity`），行上显示的就是点下去复制的那一条。「开机自启动」那一行看情况：没装 Termux:Boot 时点一下装内置的那份，装了之后点一下复制启动命令。「Termux:API」不在本机引导里，只在这里装（2026-12-27 定的）。KaijiBot 的 shell 工具跑在 Termux 里，装了它之后能通过 `termux-*` 命令控制手机（通知、短信、定位、拍照、朗读等）。这些命令由 Termux 里的 `termux-api` 包提供，`kaijibot android-install` 会顺带装上。底部列出内置的第三方组件及其版本和许可证：Termux（GPL-3.0）、Termux:Boot（GPL-3.0）、Termux:API（GPL-3.0）、Tailscale（BSD-3-Clause）。四份安装包保持官方原样。

## 技术方案

- **内置包**：`app/src/main/res/raw/` 下的 `termux.apk`、`termux_boot.apk`、`termux_api.apk` 与 `tailscale.apk` 以不压缩的方式打包，清单和 SHA-256 固定在 [`bundles.lock.json`](bundles.lock.json)，构建前由 `scripts/launcher-bundles.sh fetch` 下载并校验（不入库）。Termux 一家三口都取自 Termux 官方的 GitHub Release（2026-12-27 定的：不再转存到本仓库的 Release 上），所以签名一致，能装在同一台手机上；F-Droid 的 Termux 是另一把签名，和内置的插件不能混装。`BundlesLockTest` 守着这几条：来源是官方地址、盘上的文件和清单的哈希一致。
- **设备身份**：一对 Ed25519 密钥，用 Android Keystore 的密钥加密后存在应用私有目录。原生客户端（配对、通知服务）和 App 内的 Control UI 共用这一对密钥，所以一次批准对应同一台设备。
- **远端配对**：`kaijibot qr --full-scopes` 的二维码里是一个短期 bootstrap 令牌。App 连接网关，出示设备公钥和签名，等远端用 `kaijibot devices approve` 批准，换回设备令牌（令牌只保存在应用私有目录，写进页面时只放在 URL 的 `#` 之后，不进日志）。
- **App 内 Control UI**：一个全屏 WebView。远端网关第一次打开前，App 先在网关自己的来源上打开一个空白占位页，把设备身份写进页面的 `localStorage`，再加载真正的页面。Control UI 的 Service Worker 会接管同源导航，所以占位页也登记在进程级的 Service Worker 客户端上。离开网关来源的链接交给系统浏览器。
- **返回键**：分三层，缺一层也能用。最上面一层问网页：`evaluateJavascript` 调 `window.kaijiBack()`，弹层、抽屉、菜单开着时网页自己关掉并答 `true`，返回到此为止（`PageBack.ASK_PAGE_SCRIPT`）。中间一层是原生，只看当前地址：会话页（`bot`）、房间列表和房间页（`room`）、带 `section` 的系统分区页（`system?section=`）是「盖在另一页上的页」，其地址与网关同源、且历史里紧挨着的前一页是用户见过的页面时后退一页，否则重新打开首页；其余地址一律离开（`core/PageBack.kt`，纯函数，有单元测试）。不再拿「WebView 能不能后退」当依据——页面每切一个标签都会多一条历史，按它走就要点多少次才出得去。最下面一层是页面自己写的历史：在 WebView 里（UA 带 `wv`）按层级写——切标签只替换地址，一个页面入栈一条并记下从哪一页打开的，同类页面互换只替换地址，回到打开它的那一页时弹出（`ui/src/app/router.ts` 的 `shell` 模式；浏览器里照旧逐条入栈）。
- **去主界面的按钮**：网页通过 `window.KaijiLauncher.showHome()` 请启动器离开页面（`GatewayActivity.configureWebView` 里的 `addJavascriptInterface`）。通道只有这一个方法，只做「离开网页」这一件事，脚本读不到也改不了任何东西；网页按通道存不存在决定显不显示按钮，装着旧启动器的手机上看不到它。
- **通知服务**：前台服务通过 WebSocket 连接网关；断开后按 3 秒到 60 秒退避重连，网络恢复后立即重连。按档案保存时间基线和已见消息，补报与实时消息走同一套规则。
- **界面与语言**：原生外壳用与 Control UI 相同的设计层（`ui/src/styles/design.css`）——同一套「墨玉」色板、六级字号、唯一一个带厚度的主按钮，其余一律是扁平的弱按钮。主题跟随系统深浅色（`values/` 浅色、`values-night/` 深色），WebView 里的 Control UI 默认也跟随系统，所以外壳和页面始终一致。字符串以英文为默认表（`values/strings.xml`），中文在 `values-zh/`，两张表键一一对应。
- **入口**：只有首屏 Activity 对外导出。其余页面都不导出，调试包可以用首屏的 `debugScreen` 路由直接进入（`am start --activity-clear-top -n com.kaiji.launcher/.MainActivity --es debugScreen local|remote|gateway`）。

## 构建

需要 JDK 17 和 Android SDK 34。四份内置包不入库，先下载：

```bash
bash scripts/launcher-bundles.sh fetch   # 下载缺失或过期的内置包并校验
cd android
gradle assembleRelease
# APK: app/build/outputs/apk/release/app-release.apk（上限 170 MB）
```

GitHub Actions 在 `android/**` 或 `scripts/launcher-bundles.sh` 推送到 main 时自动构建：先 `launcher-bundles.sh fetch`，再 `gradle assembleRelease`，产物上传到 `launcher` release tag（`.github/workflows/android-build.yml`）。

**签名**：release 用固定密钥签名，密钥不入库——CI 从 secrets `KAIJIBOT_LAUNCHER_KEYSTORE_BASE64` / `KAIJIBOT_LAUNCHER_STORE_PASSWORD` 取，操作员在构建机留有唯一备份。本地构建没有这两个环境变量时，release 自动退回 debug 签名（构建不中断，但那台机器的 debug 密钥装不了别的机器构建的版本）。密钥丢了就只能卸载重装，所以备份要保住。

## 冒烟测试

`scripts/launcher-smoke.sh`（Git Bash，需要 WSL 和 Android SDK）：有模拟器在运行就用那台，没有就自己启动一台（默认取第一台手机或平板镜像，跳过电视和手表镜像；用 `LAUNCHER_SMOKE_AVD` 可以指定别的；主机空闲内存不到 2500 MB 时不启动模拟器，`LAUNCHER_SMOKE_MIN_FREE_MB=0` 可以跳过这道检查），自己启动的那台在结束时关掉。镜像里不该装着 Termux / Tailscale，上一轮留下的会被卸载。脚本从当前代码构建 APK 并跑单元测试，在 WSL 里起一个一次性的隔离网关（18799 / 18798，空状态目录，不碰 `~/.kaijibot` 和 18789 / 18995；`gateway.controlUi.root` 指到 Control UI 的构建产物 `dist/control-ui`，缺了先 `corepack pnpm build`），在模拟器上把十二条用户路径各走一遍，最后输出每项的 `PASS` / `FAIL` 和 `real-home-new-files=<n>`。

测试语言固定为 zh-CN（spec §11）：脚本在每次 `pm clear` 之后用 `adb shell cmd locale set-app-locales com.kaiji.launcher --locales zh-CN` 把应用语言钉住，页面 i18n 跟随应用语言，断言里的「空闲 / 在干活 / 给 … 说句话…」都是 zh-CN 文案。模拟器的中文输入法会把键入的标点变成全角，所以 P12 的手动地址不靠键入，而是用调试参数 `--es debugAddress` 预先填好（只在调试包里生效）。

十二条路径：P1 首屏；P2 本机引导；P3 扫码配对；P4 重开已配对网关（「解除配对」先问一句，取消后网关还在；从页面返回一步回到远端页，不停在空白占位页上）；P5 前台不通知；P6 通知与深链；P7 重连补送；P8 安装提示；P9 已配对网关的首页（地址栏没有 `token=`，屏幕上有 bot 名字和状态词；系统切到深色时页面跟着变深、切回浅色时跟着变浅）；P10 带 `session=<key>` 的深链（落到 bot 页，地址里有 `bot` 和 `session=`，输入框占位可见）；P11 后台注入一条消息、点开通知（深链落到该会话，通知撤掉）；P12 连不上的网关（列出来并标着「连不上」，可以删掉；手动表单和三件事说明不被收走）。

模拟器经 `adb reverse` 的连接空闲约 11 秒就会被重置，而模拟器的宿主机别名又不是安全上下文（页面建不出设备身份），所以脚本在模拟器自己的回环地址上起一个小转发器（`scripts/launcher-smoke-relay.sh`）。WSL 侧的子命令在 `scripts/launcher-smoke-wsl.sh`。
