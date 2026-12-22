# KaijiBot Android Launcher

手机上连接 KaijiBot 的统一入口。每次打开先问一句「KaijiBot 安装在哪里？」：装在本机，就走 Termux 引导；装在远端，就连上已经部署好的远端网关。Termux 和 Tailscale 两份安装包都内置在 APK 里，不联网也能装好；Control UI 直接在 App 内使用；退到后台后新消息变成系统通知，点一下回到那段会话。

**下载**：[GitHub Release `launcher` tag](https://github.com/Kaiji-Z/kaijibot/releases/tag/launcher) — `kaijibot-launcher.apk`（内置 Termux 与 Tailscale，约 150 MB）

## 使用

### 首屏

打开 App 只有一个问题和两个固定答案：**本机 · 这台手机**、**远端 · 电脑或服务器**。两个答案下面各有一行当前状态（「未安装 Termux」「已连接：<网关>」等）。首屏底部的「~ /帮助」列出内置的第三方组件。

### 本机 · 这台手机

| 状态                                   | 主按钮                | 做了什么                                                 |
| -------------------------------------- | --------------------- | -------------------------------------------------------- |
| 没有装 Termux（`com.termux`）          | 安装 Termux           | 从 APK 内部解压 `termux.apk`，交给系统安装器，不需要联网 |
| 装了 Termux，网关没有应答              | 复制命令并打开 Termux | 把安装命令复制到剪贴板并打开 Termux，长按粘贴、回车      |
| 网关在运行（`http://127.0.0.1:18789`） | 打开 KaijiBot         | 进入 App 内的 Control UI                                 |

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

批准后网关出现在「远端」列表里，点一下进入 App 内的 Control UI。列表每一行有一个「通知」开关和「解除配对」；「手动输入地址」可以添加 `https://机器名.tailnet.ts.net` 或 `wss://…` 的网关，这样的网关要先在页面里完成配对才会有通知。

远端电脑连不上时，页面会提示先打开 Tailscale，连上后自动继续。

### 通知

打开任意一个网关页面后，App 启动一个前台服务（常驻通知「KaijiBot 正在监听」）跟着最近打开的那个网关：

- App 停在该网关页面（前台）：新消息不弹通知，页面自己显示。
- 退到后台：每条助手消息弹一条系统通知，标题「KaijiBot · <网关地址>」，正文是消息的前 300 个字符。点通知回到该网关的那段会话，这条通知随即被取消。
- 断线期间错过的消息，在重连后补报一次（只补最新的几条）；第一次连接只记下时间基线，不补报。
- Android 13 及以上，第一次打开网关页面时申请通知权限。不想收通知，关掉网关列表里的开关即可。

### 帮助页

「~ /帮助」的「常用操作」之外，底部列出内置的第三方组件及其版本和许可证：Termux（GPL-3.0）、Tailscale（BSD-3-Clause）。两份安装包保持官方原样。

## 技术方案

- **内置包**：`app/src/main/res/raw/termux.apk` 与 `tailscale.apk` 以不压缩的方式打包，清单和 SHA-256 固定在 [`bundles.lock.json`](bundles.lock.json)，构建前由 `scripts/launcher-bundles.sh fetch` 下载并校验（不入库）。
- **设备身份**：一对 Ed25519 密钥，用 Android Keystore 的密钥加密后存在应用私有目录。原生客户端（配对、通知服务）和 App 内的 Control UI 共用这一对密钥，所以一次批准对应同一台设备。
- **远端配对**：`kaijibot qr --full-scopes` 的二维码里是一个短期 bootstrap 令牌。App 连接网关，出示设备公钥和签名，等远端用 `kaijibot devices approve` 批准，换回设备令牌（令牌只保存在应用私有目录，写进页面时只放在 URL 的 `#` 之后，不进日志）。
- **App 内 Control UI**：一个全屏 WebView。远端网关第一次打开前，App 先在网关自己的来源上打开一个空白占位页，把设备身份写进页面的 `localStorage`，再加载真正的页面。Control UI 的 Service Worker 会接管同源导航，所以占位页也登记在进程级的 Service Worker 客户端上。离开网关来源的链接交给系统浏览器。
- **通知服务**：前台服务通过 WebSocket 连接网关；断开后按 3 秒到 60 秒退避重连，网络恢复后立即重连。按档案保存时间基线和已见消息，补报与实时消息走同一套规则。
- **入口**：只有首屏 Activity 对外导出。其余页面都不导出，调试包可以用首屏的 `debugScreen` 路由直接进入（`am start --activity-clear-top -n com.kaiji.launcher/.MainActivity --es debugScreen local|remote|gateway`）。

## 构建

需要 JDK 17 和 Android SDK 34。两份内置包不入库，先下载：

```bash
bash scripts/launcher-bundles.sh fetch   # 下载缺失或过期的内置包并校验
cd android
gradle assembleDebug
# APK: app/build/outputs/apk/debug/app-debug.apk（上限 170 MB）
```

GitHub Actions 在 `android/**` 或 `scripts/launcher-bundles.sh` 推送到 main 时自动构建：先 `launcher-bundles.sh fetch`，再 `gradle assembleDebug`，产物上传到 `launcher` release tag（`.github/workflows/android-build.yml`）。

## 冒烟测试

`scripts/launcher-smoke.sh`（Git Bash，需要 WSL 和 Android SDK）：有模拟器在运行就用那台，没有就自己启动一台（默认取第一台手机或平板镜像，跳过电视和手表镜像；用 `LAUNCHER_SMOKE_AVD` 可以指定别的；主机空闲内存不到 2500 MB 时不启动模拟器，`LAUNCHER_SMOKE_MIN_FREE_MB=0` 可以跳过这道检查），自己启动的那台在结束时关掉。镜像里不该装着 Termux / Tailscale，上一轮留下的会被卸载。脚本从当前代码构建 APK 并跑单元测试，在 WSL 里起一个一次性的隔离网关（18799 / 18798，空状态目录，不碰 `~/.kaijibot` 和 18789 / 18995；`gateway.controlUi.root` 指到 Control UI 的构建产物 `dist/control-ui`，缺了先 `corepack pnpm build`），在模拟器上把十一条用户路径各走一遍，最后输出每项的 `PASS` / `FAIL` 和 `real-home-new-files=<n>`。

测试语言固定为 zh-CN（spec §11）：脚本在每次 `pm clear` 之后用 `adb shell cmd locale set-app-locales com.kaiji.launcher --locales zh-CN` 把应用语言钉住，页面 i18n 跟随应用语言，断言里的「空闲 / 在干活 / 给 … 说句话…」都是 zh-CN 文案。

十一条路径：P1 首屏；P2 本机引导；P3 扫码配对；P4 重开已配对网关；P5 前台不通知；P6 通知与深链；P7 重连补送；P8 安装提示；P9 已配对网关的首页（地址栏没有 `token=`，屏幕上有 bot 名字和状态词）；P10 带 `session=<key>` 的深链（落到 bot 页，地址里有 `bot` 和 `session=`，输入框占位可见）；P11 后台注入一条消息、点开通知（深链落到该会话，通知撤掉）。

模拟器经 `adb reverse` 的连接空闲约 11 秒就会被重置，而模拟器的宿主机别名又不是安全上下文（页面建不出设备身份），所以脚本在模拟器自己的回环地址上起一个小转发器（`scripts/launcher-smoke-relay.sh`）。WSL 侧的子命令在 `scripts/launcher-smoke-wsl.sh`。
