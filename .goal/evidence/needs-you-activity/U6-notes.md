# U6 启动器：入口前置要不要改 Kotlin（2026-12-31）

结论先行：**不需要改 Kotlin。** 入口选择在网页里做完（U3：`ui/src/features/ui-user/…` 的「谁在用？」屏 + `localStorage["kaijibot.uiUser"]`），手机上「入口前置」要的两件事——记住用户名、档案与用户名的对应——启动器现在就已经满足：

- **记住用户名**：启动器用 WebView 打开控制界面，`domStorageEnabled = true`（`android/app/src/main/java/com/kaiji/launcher/GatewayActivity.kt:334`），网页写的 `localStorage["kaijibot.uiUser"]`（`ui/src/domain/ui-user.ts:16`）落在 WebView 的本地存储里；`android/app/src/main/` 里没有任何地方清 WebView 数据（没有 `deleteAllData` / `clearData` / `WebStorage` / `clearHistory` / `clearCache` / `removeAllCookies`，grep 为零）。下次打开同一个网关，网页读到同一个用户名，直接进他的对话。
- **档案与用户名的对应**：WebView 的 localStorage 按**网关来源（origin）**分开存。启动器的档案（`GatewayProfile`，`android/app/src/main/java/com/kaiji/launcher/core/Profiles.kt:13-25`）只存网关地址、设备令牌、权限等，**没有用户名字段**——每个网关档案对应一个 origin，各记各的「谁在用」。手机本机网关（`LOCAL_PROFILE_ID`，`isLocal` → 直接 `loadPage()`，不注入设备身份）是 `http://127.0.0.1:18789` 这个 origin，远端的 `https://box.ts.net` 是另一个 origin，互不串。用户名字段不需要也不应该进档案：它是网页侧的概念，档案侧（U1 登记表、U2 握手）只在网页连接时按名字解析。
- **注入设备身份不碰用户名**：远端档案加载前先跑一个空白种子页（`GatewayActivity.kt:252-262`、`SeedPage.arm/response`），`seedIdentity` 只写 `localStorage["kaijibot-device-identity-v1"]`（`GatewayActivity.kt:287`，常量 `GatewayLinks.IDENTITY_STORAGE_KEY`，`GatewayLinks.kt:16`），写完 `loadPage()`；它不读、不写、不清 `kaijibot.uiUser`，两个键互不相干。
- **深链编码对具名用户一样**：`GatewayLinks.pageFor(profile, sessionKey, attentionId)`（`GatewayLinks.kt:32-45`）把 `session=` 做 URL 编码放进 fragment，`agent:main:ui:kaiji` → `agent%3Amain%3Aui%3Akaiji`，与旧身份的 `agent:main:main` 同一条路；`logSafe` 只留 `#` 之前的部分。通知点开落在具名用户的对话，不需要启动器改代码。
- **原生连接是「设备」不是「控制界面用户」**：`GatewayFrames.buildConnectFrame`（`GatewayFrames.kt:62`）不带 `user` 参数；U2 的网关对「没有 `user` 的握手」按旧身份处理（`gateway.controlUi.multiUser` 开着时如此）。`hello-ok` 新增的可选 `user` 字段 `parseConnectResponse`（`GatewayFrames.kt:137-153`）只读 `auth` 与 `features.methods`，多出的字段直接忽略——启动器的原生连接（通知、需要你）对多用户网关原样可用。

## 本轮做了什么

只加了一个 Kotlin 单测文件（不改生产代码）：`android/app/src/test/java/com/kaiji/launcher/core/MultiUserLinksTest.kt`，4 条锁行为：

1. 具名用户的会话键（`agent:main:ui:kaiji`）在深链 fragment 里按同一规则编码，`logSafe` 不泄露令牌。
2. 设备身份的存储键（`kaijibot-device-identity-v1`）不是控制界面记住的用户键（`kaijibot.uiUser`）；种子页地址在网关自己的 origin 下。
3. 原生握手帧不带 `user`。
4. 带 `user: { id, name }` 的 `hello-ok` 照常解析出 `deviceToken` / `scopes` / `helloMethods`。

**为什么没有红**：U6 的结论就是「不需要改 Kotlin」，没有生产改动就没有「先红后绿」的改动点；4 条锁行为测试在未改的启动器上直接绿。红文件 `U6-red.txt` 如实记录这一点并附上运行输出。

## 备选（放弃）

- **把用户名存进启动器档案（Kotlin 侧选用户）**：与网页的「谁在用？」重复，且两处状态会漂移；网页侧 localStorage 已经是每 origin 一份，换网关、换用户都不需要启动器知道。
- **在 WebView 里加 JS 注入去读写 `kaijibot.uiUser`**：没有必要；启动器只注入自己的设备身份键，其余全归网页。
- **给原生连接加 `user`（让通知按用户归属）**：通知是设备级的（谁装了这个 App 谁收），不是控制界面用户级的；超出 U6，不动。

## 证据

- 定向：`MultiUserLinksTest` 4/4 通过（`U6-red.txt` 附输出）。
- 全套：`:app:testDebugUnitTest` 21 个测试类 126/126 通过（`U6-green.txt`）。
- 命令（在 `android/` 下）：`ANDROID_HOME=/Users/kaiji/Library/Android/sdk ./gradlew --offline :app:testDebugUnitTest`。
