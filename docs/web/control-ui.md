---
summary: "Browser-based Control UI for the Gateway — chat, coordination, needs-you, activity, system config"
read_when:
  - You want to operate the Gateway from a browser
  - You want Tailnet access without SSH tunnels
  - You want to pair a phone through the Launcher
title: "Control UI"
---

# Control UI (browser)

The Control UI is a **Vite + React + Tailwind** single-page app served by the Gateway from `dist/control-ui` (built from `ui/`):

- default: `http://<host>:18789/`
- optional prefix: set `gateway.controlUi.basePath` (e.g. `/kaijibot`)

It speaks **directly to the Gateway WebSocket** on the same port. Auth is supplied during the WebSocket handshake via:

- `connect.params.auth.token`
- `connect.params.auth.password`
- Tailscale Serve identity headers when `gateway.auth.allowTailscale: true`
- trusted-proxy identity headers when `gateway.auth.mode: "trusted-proxy"`

## The pages

The shell is three columns on wide screens — tabs and the open tab's choices on the left, the work in the middle, details about what is open on the right. On phones (<600px) and narrow windows (600–959px) the right column becomes a drawer. Five tabs hold seven pages:

| Page                   | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **对话** (bot list)    | The landing page of the 对话 tab: every agent's conversation is one row, with live run state and last message. Past eight bots a search box appears.                                                                                                                                                                                                                                                                                                                                                                                                            |
| **bot conversation**   | One agent's chat. A turn's work is a single block read straight off the session transcript's rows — the same view while the run streams and after a reload. Drafts, scroll position and kept rows are saved per session. The conversation reads at a capped reading width in the middle column, like most chat apps. The composer's thinking and model chips show the session's own settings and change them in place — the model chip opens the gateway's model allowlist — and `/reset` asks before it clears the context.                                    |
| **room (群房)**        | A room where several bots work with you: one merged timeline with broadcast dedup, members, and dissolve.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **需要你** (needs-you) | The attention inbox — the single broadcast source for things that need a human decision. Items are grouped by what they need from you; a badge shows the count; launcher notifications deep-link into items.                                                                                                                                                                                                                                                                                                                                                    |
| **动态** (activity)    | A diary — the default since 2026-12-30 — with one card per thing that happened, plus a board with one card per conversation in the column of where it stands, an event wall and a swim-lane timeline of runs. What happened before the page connected is read back from the recent conversations. View and filters live in the address bar, so a filtered view survives reloads and sharing.                                                                                                                                                                    |
| **系统** (system)      | Operational sections in six groups (日常, 自动化, 安装与维护, 接入与安全, 诊断, 高级), with 配置 and 控制台 folded under 高级: overview, bots, models, usage, tasks, skills, cognition, users, scheduled jobs, session history with compaction points, dialogue logs, channels/voice/security/plugins/heartbeat/nodes/secrets/coordination/devices, updates, the setup wizard, logs — and a masked console with per-method notes. **系统›模型** is the model configuration page (see below); the page's own layout and wording rules are under "The 系统 page". |
| **设置** (settings)    | Language (English and Chinese), gateway connection (URL + token), theme, browser notifications. Follows its own scroll.                                                                                                                                                                                                                                                                                                                                                                                                                                         |

The selected locale is saved in browser storage; missing keys fall back to English; the Chinese translation is lazy-loaded.

## Navigation

One rule on every width (operator decisions, 2026-12-27). Before it the phone had three kinds of back — the top bar's 「‹ 对话」 on a conversation, a bare arrow in a room's own header, and a 「全部分区」 button on a system section that read as a filter — and the Android back key did something else again.

- **Three levels.** A tab is the front (对话, 需要你, 动态, 系统, 设置) and shows its list; one item of a list — a conversation, the room list, a room, a section of 系统 — opens over it as a page.
- **One back button.** The top bar's 「‹ name」 is the only way back; no page draws one of its own. It returns to the screen the page opened from and names that screen's tab (「‹ 房间」 for the room list): a conversation opened from 需要你 goes back there, a section the composer's model picker opens goes back to that conversation. A page landed on directly (a notification, a reload) goes to its own list. On the phone and the narrow layout every page has the button; from 960 px a tab's lists stand beside its pages, so there only a page opened from another tab's screen keeps it.
- **Another page of the same kind takes the page's place** — another conversation, another section, another room — so going back never retraces the ones visited. A page of another kind opens over it: back from that section returns to the room it was opened from.
- **Tapping a tab shows its list; tapping the open tab again while inside a page returns to the list.**
- **What covers the page is not a page.** Sheets, the details side page and a header menu close with their own ✕, with Esc, and — inside the launcher — with the back key first: it closes the open one and only a second press goes up a page.
- **Inside the Android launcher** the back key is the top bar's button (up one level; it leaves the page only from a tab's front), and the launcher's own front screen is one press away from every page: the grid button at the right of the top bar. It exists only there — a browser has no such screen.

Where it lives: `ui/src/app/router.ts` (which routes are pages, what a page's history entry remembers — `kaijiPage`, `kaijiFrom`, `kaijiSteps` — and `back()`), `ui/src/app/AppShell.tsx` (the button, on every layout), `ui/src/app/host-back.ts` (`window.kaijiBack`, what the launcher asks first), `ui/src/app/launcher-bridge.ts` (`KaijiLauncher.showHome`), and `android/app/src/main/java/com/kaiji/launcher/core/PageBack.kt` (the key's rule, by the page's address).

## Control UI users (multi-user)

`gateway.controlUi.multiUser` (default `true`) gives the Control UI more than one name. The registry lives in the gateway's state directory (`users.json`; the methods and replies are in `docs/gateway/protocol.md`, "Control UI user registry"): the first entry is the legacy operator identity (renamable, not removable), the rest are names added from the UI.

- **The entrance.** When the registry holds more than one name and this browser has not remembered one for the connection's user, the first screen asks 「谁在用？」 / "Who's using KaijiBot?" — every name as a row (the one the connection resolved to marked 「当前」 / "Current"), with 「添加用户名」 / "Add a name" under them. The pick is remembered in localStorage (`kaijibot.uiUser`) and the connection is made as that user (`connect.user`, U2); a name the registry no longer knows is forgotten on the next connect and the entrance asks again. With one name — or `gateway.controlUi.multiUser: false` — there is no entrance screen and the app opens as before.
- **Switching, and the first second name.** Whenever the gateway runs multi-user the top bar carries the current user (the name's first letter; its name where the bar has room) — with one registered name too, because the menu is where the first other name is added. The menu lists the names (the current one ticked) and 「添加用户名」 / "Add a name"; a pick reconnects as that user, and a name added there is chosen at once, so from the next visit on the entrance asks. (Until 2026-12-31 the menu stood behind "more than one name", like the entrance — and a fresh install, which has the legacy name alone, had no way to add a second one from the UI.) With `gateway.controlUi.multiUser: false` the bar carries no user control.
- **Whose conversation.** A named user's own conversation with a bot is `agent:<bot>:ui:<id>`; the legacy operator keeps `agent:<bot>:main`. The bot page, the details pane, the board's visit target and the info rail's session list all follow the current user, and the user's own conversation stands first in that list. The tail of the key resolves to the user id, so the cognitive layer keeps one profile per (bot, user).
- **Whose profile.** Each user's turn is spoken as that user: `chat.send` sends the user's id as `SenderId` and their name as `SenderName`/`SenderUsername`, the model's sender block reads `name (id)`, and the cognitive layer loads and writes only that user's persona and corrections — one user's turn never reads or writes another's. The cognitive page (系统›认知) opens on the current Control UI user: persona, insights, evolution and corrections prefer them, stay on them while they have no profile yet (showing the empty state, with their registry name in the picker), and fall back to the first user only when no current user is known.
- **Where the pick lives.** The remembered name is `localStorage["kaijibot.uiUser"]`, which browsers keep per origin — so one browser can hold a different name for each gateway. The Android launcher needs no change for this: its WebView keeps DOM storage, the seed page writes only the device-identity key (`kaijibot-device-identity-v1`), and its native connection stays a device (no `user` in the connect frame). A name whose id is a session-key keyword (`main`, `topic`, `thread`, `heartbeat`) is refused when added (`INVALID_NAME`).
- **The 用户 page (系统›用户).** The two acts the entrance and the top bar menu leave out live here: 改名 in place (the id stays; the registry follows, and the name in use updates the one the rest of the app reads) and 删除 behind an inline confirm that says what stays behind (the name's profile files and conversations stay on disk). Each row marks the name in use and the default (the default is never offered a removal); a name not in use can be switched to from here. The page says what is each name's own and what everyone shares; with multi-user off it says so instead of a list.

## The 系统 page

Reviewed on 2027-01-01 on a lab gateway at 320/390/480 px and 1280 px, both languages (`.goal/evidence/system-page/`); the operator picked the scope. The structure is read from one table, `ui/src/features/system/system-sections.ts` (groups, sections, the methods each calls); the page, the selector column and the details column all read it.

- **No 常用 row.** From 2027-01-01 the list opened with a row of five sections (概览、机器人、模型、认知、安全) above the six full groups (日常, 自动化, 安装与维护, 接入与安全, 诊断, 高级); the operator found it a repeat of the groups under it and it is gone (2027-01-02) — each section stands once, in its group (`system-sections.test.ts` asserts the row is not there).
- **高级 is folded.** 配置 and 控制台 stand under a disclosure at the end of the list, closed until asked for — opening either page shows the fold open. The placeholder line 「其余分区随后续卡片到来。」 is gone.
- **A page says things the way a person would.** A job's schedule reads 「每天 09:00」 / "Daily at 09:00", 「每周一、三、五 07:30」, 「每 2 小时」, 「一次：2027年1月5日 17:00」 — `features/system/cron/schedule-text.ts` reads the three kinds the gateway stores and leaves what it cannot read as written (`*/20 9-21 * * *`), with the expression one tap away in the card's detail. The overview's memory row names what is actually missing and carries the way to it: with no embedding model it reads 「语义检索未启用：没有配置 Embedding 模型。记忆照常记下，检索只按关键词。」 / "Semantic search is off: no embedding model is configured. Memory is still written down; search goes by keyword only." with 「配置 Embedding 模型」 — the embedding provider is what the row is about (the chat model being configured says nothing about it, and memory without embeddings is not down: it is written down and searched by keyword). Until 2027-01-02 it said 「记忆还没起来：还没有配置模型。」 and sent a person to 模型, where nothing can be configured for it. The button opens 配置 searched for `embedding` — the provider, the remote key and URL and the model come first among the matches — and the form brings the first field into view. A real failure keeps its reason, first line only, without paths, with the same button (`overview/memory-state.ts`). The channel rows are worded from what the health map carries for each channel — `configured` / `running` / `probe` / `lastError` (`rpc/health.ts`): 运行中, 未配置, or 未运行 with the reason after a dash under the name; an empty list says what it is — 「网关现在没有报出任何渠道实例。」 with a way to 渠道 — never 「没有配置渠道」, a claim about the config the page cannot make. An empty state carries the way out: 用量 with nothing spent is one sentence (a provider's quota windows still show), 渠道 offers 「去配置渠道」, 历史 with no sessions opens no second pane. The copy names no side — a preview may stand under its list on a phone — and 历史 stacks its two panes under 960 px, the way 模型 does.
- **No developer words on the way.** The coordination switches, the plugins list, the heartbeat switch, the scheduler note and the update note say what happens when they are flipped, not which config key is written; a file is named for what it is with its whole path folded under the name (`features/system/FilePath.tsx`: 安全's permissions file, 语音's settings file, 更新's config file). In the details column the methods a page calls sit behind 「给开发者：网关方法」 / "Developer: gateway methods", closed until asked for.
- **The config form is folded by group.** Each top-level property of the schema is a header; its fields render when it opens, and a search opens the groups it finds — only those stand while it is on, and the quick-field strip waits until it is cleared — and returns to what was opened by hand when cleared. (Until 2027-01-02 every head stood over the matches: a search landed 6,700 px above its first field on a phone.) The real form used to render about 11,000 nodes and 1,600 inputs at once (1.6 s of main thread on a Mac); it is now about 2,000 nodes and 0.11 s until the headers stand.
- **What a finger can hit is 36 px** on 定时任务 (the filter pills, the switch around a job, every button), 机器人 (the detail tabs) and 认知 (the tabs). On a job card the words stop short of the switch. A bot card's second line is its model, or 「未设置模型」 — the workspace stays in the detail. In 技能 the skills that can run come first in a group, a paragraph-long description is three lines until 「展开」, and a held-back skill says what it needs: 「缺 curl、WEATHER_KEY：补上之前它用不了。」
- **Words.** The Chinese locale calls a bot 「机器人」 and a provider 「提供商」 everywhere — the method notes the console shows included; `ui/src/i18n/terminology.test.ts` fails on a 「bot」, 「供应商」 or 「提供方」 that comes back.

## Model configuration (系统›模型)

A searchable provider list (runtime plugins ∪ manifest entries) with per-provider detail:

- **Built-in providers**: enter the API key (stored via `auth.storeApiKey` into the credential store, never echoed back) and pick the model — selecting a model writes `agents.defaults.model` immediately (fallbacks preserved), with the Gateway reloading config in place (no restart; the UI reconnects itself). Storing a key leaves an empty model allowlist empty, so every model stays selectable; once favorites exist, the provider's default model joins them.
- **Custom providers**: name / protocol (9 APIs incl. openai-completions, anthropic-messages, google-generative-ai) / Base URL / model ID / context window / API key — written to config `models.providers.<id>`; supports adding models, rotating the key, and delete with inline confirmation.
- **Favorite models (收藏模型)**: the model allowlist `agents.defaults.models`, which had no page of its own. The chat's model picker lists exactly these models; with none saved, it lists every model of the providers that hold a key. A model is starred in the catalog below, and an entry leaves the list by its ✕ — including one written by hand that the catalog does not know (it is listed as it is written). Stars are unsaved changes until 保存: one `config.patch` carries them all, because the Gateway lets that call through three times a minute, and it reloads the allowlist in place. Leaving the page drops what was not saved.
- **Model catalog (模型目录)**: every model the Gateway knows, grouped by provider — by default the providers that hold a key, the rest behind 「显示全部目录」 — with a search over provider, name and id, and a star on each row. The catalog always asks for the whole catalog: without one, `models.list` answers with the allowlist alone, and nothing could be starred again.
- The bots page's model tab consumes the same model-selection syntax, and sets the bot's model only: a bot defaults to KaijiBot's own models. A **默认运行在** field stood above the model for one day (2027-01-02; it wrote `agents.list[].runtime` to put the bot's own conversations on a vendor's agent) and the operator removed it the same day — a vendor's agent is a conversation's own choice, made from the chat page's model picker (智能体 → Antigravity → 模型) or with `/model`. A `runtime` key an older config still carries is left as it is and drawn nowhere.

All writes go through `config.patch` (RFC 7386 merge semantics — deleting a key requires an explicit `null`).

## Command permission (系统›安全)

Two modes at the top of the security page (2026-12-31), each a preset over the exec-approval policy file's existing keys — no new config value:

- **完全访问 (Full access)** — the default: `ask: off`. Commands run without asking; nothing stops to wait for you. Neither mode touches the security level, and this one leaves the no-answer fallback as it is — with no question it is never consulted.
- **请求批准 (Ask first)**: `ask: always`, `askFallback: deny`. Every command asks first; with no answer in 30 minutes (the gateway's approval timeout) it does not run.
- **Picking a card asks right away.** The confirm strip comes up on the pick — on a phone a card that only waits for 保存 reads as done when it is not — and 确认 writes through the same `exec.approvals.set {file, baseHash}`. 取消 closes the strip and leaves the change in the form as unsaved; 保存 is the way back.
- **高级** holds the four settings that used to be the page (security, ask, fallback, auto-allow skills). A configuration that matches neither mode reads as 自定义 and is left alone until a mode is picked; 完全访问 also needs security `full`, since an allowlist or deny level blocks commands without asking.
- **A stricter kaijibot.json is explained under the cards.** What applies is the stricter of the policy file and the config's `tools.exec` on each axis. When that lands on another mode the note names it; when it lands on none — a file that never asks with a config that always asks leaves the fallback at its permissive default: it asks every time, but runs a command unanswered after the timeout — the note lists the three effective values instead of claiming a mode.
- **Under 请求批准 a permission card offers no 总是允许.** The gateway rejects that decision there, so the card asks `exec.approval.get` what the request allows (`allowedDecisions`) and draws only those buttons; until it answers, or when the lookup fails, the three buttons stay.

Where it lives: `ui/src/features/system/security/SecuritySection.tsx` and `permission-mode.ts` (the presets and the stricter-of rule, the same one `resolveExecPolicyScopeSnapshot` applies in `src/infra/exec-approvals-effective.ts`), `ui/src/rpc/approvals.ts` (`fetchExecApprovalInfo`), `ui/src/features/inbox/attention-actions.ts` (`execApprovalActions`).

## Sessions under a bot

A bot's page is one continuous conversation, but the gateway holds sessions under the bot, and the page's info rail (the third column on a desktop, the 「详情」 drawer on a phone) has a **会话** tab for them (operator decision 2026-12-22):

- The tab lists the bot's own conversation (`agent:<id>:main`, always first) and the sessions opened from this page (`agent:<id>:dashboard:<uuid>`), freshest first. A room member's session, a spawned child and system sessions (heartbeat, cron) are not listed. A row shows the name the user gave, else the gateway's derived title, else the first line of the last message.
- **搜索** (2026-12-28) finds a conversation by its name or by what was said last in it (the row's `lastMessagePreview`, marks and the gateway's wrapper taken off), either way the case falls; a blank box lists them all, and a box nothing matches gets a line that says so.
- **置顶** (2026-12-28): the first of a session's keys keeps it on top of the list (`sessions.patch {key, pinned}`; the gateway keeps the mark on the session, so it is still there after a reload, and a pin does not change when the conversation was last held). The bot's own conversation is always first and has no pin.
- The list stands under day headings (2026-12-28) — 置顶, 今天, 昨天, 更早 — by when each conversation was last held; an empty heading is left out, and a bot not yet talked to counts as today's.
- **新开会话** calls `sessions.create {agentId}` and opens the new session. A row opens it; the header then names the open session under the bot's name.
- A session other than the bot's own can be renamed in place (`sessions.patch {label}`; an empty name clears it) and deleted after an inline confirm (`sessions.delete`; the gateway archives the transcript). Deleting the open session returns to the bot's own conversation.
- The common commands are buttons on the open session: 新话题 (`sessions.reset {reason: "new"}`), 清空上下文 (asks first, then `sessions.reset {reason: "reset"}` and the page pulls the empty conversation again), 压缩上下文 (`sessions.compact`, with the gateway's reason when it did not compact) and 停止 (only while a run is in flight).
- The list reads the session rows the page already holds; `sessions.changed` frames from the sessions methods arrive with the row's fields flat beside `sessionKey` (no `key`, nothing nested), so the store merges that shape too and a session created, renamed or deleted in another tab shows up by itself.

## Activity (动态)

Four views over what the bots did. Since 2026-12-30 (operator decision, `.goal/SPEC-needs-you-activity.md` D1) the diary is the default on every screen size and the board is one view among three; that decision supersedes the one of 2026-12-22, which made the board the default (a kanban first).

- **日记 — the diary, the default.** One card per thing that happened, newest first, read from the same rolling buffer as the other views. Over the cards the **now line** (2026-12-31): one row of pills — 在做, 等你, 出错了, 做完 — that scrolls sideways; a tap narrows the stream to that kind (the address says which, `?stamp=`), and a run still working is a card there alone, saying what it is on. Back after more than half an hour away, one line says what was done since — 「你离开了 9 小时：做完了 2 件，出错了 1 件。只含最近 24 小时、最近 12 段对话，不含定时与心跳」 (turns the gateway started itself — a heartbeat, a cron — are marked when they are read back from a transcript and are not counted). On the phone and the narrow layout the page names itself, 动态 with the date; 「从 hh:mm 连接起」 is the footer's small print, and a lost gateway says so there. Each empty has its own words: a quiet day (「今天它没做什么。」), records that could not be read (「没读到今天的记录」 with a retry), a lost gateway. The 动态 tab carries no number and no dot — a failed run is pointed at in 需要你. A card is one run (since 2026-12-31): a stamp over it — 替你做了 (it replied), 在等你 (an open question or approval), 出错了 (the run failed) — then three lines: the result (the reply's first line), why (the user's words, one line, when the buffer has them: a turn read back from the transcript does, a turn seen live does not yet; a turn the gateway started says its reason instead) and what it touched with the time. A tap opens the details — the result, why, the steps (folded until asked for; a tool step's arguments fold inside its row) and the run's parameters last — in the details column, a sheet, or the phone's drawer; the address says which card (`?item=`). A waiting card also links to 需要你, where it is answered.
- **看板 — the board.** One card per conversation that did something in the last day, in the column of where it stands: 进行中 (a run in flight — the same verdict as the bot list, so a row the gateway left `running` after a stop is not believed), 等你 (an open question or approval on it), 出错了 (its last run failed), 已完成 (everything else). A card opens its conversation; the details column counts the columns.
- **A `running` row is believed for two hours (2027-01-02).** The bot list, the board and the session rail read a session row's `running` against the clock: a row whose run started more than two hours ago (`STALE_RUNNING_ROW_MS` — twice what a cron turn may take) is a leftover, and the bot is not 「在干活」 because of it, unless the page holds a run in flight for it. Recorded in production that day: a cron job's row said `running` for three days across two gateway restarts, and the card read 「在干活 · 已 3 天」. The gateway now closes leftovers at boot and a cron job settles its own row (`AGENTS.md`: a session row's run status); the bound is the page's last line for a row neither reaches.
- **事件墙 — the event wall.** One row per edge (time, bot, verb, object, duration, outcome) with the kind filters; the details column shows a picked row's arguments and text.
- **时间线 — the timeline.** One bar per run on a lane per bot, subagent runs nested inside their parent's bar.
- **History before the connection.** The buffer starts at the page's first hello. On the first visit of the 动态 tab the page reads the tails (60 rows each, at most 12 conversations) of the conversations touched in the last day and rebuilds them into the same frames, cut at the connection — a turn still open at the cut opens no run, since the page saw that one live. The footer then says 「含连接前的记录」. Since 2026-12-31 (`.goal/SPEC-needs-you-activity.md` D4) a later reconnect is read back too: when the new hello moves the clock, the page reads only the turns that began since the buffer's last moment and ended before the connection came back (a turn the page saw open live is adopted under its own run id instead, its words now on its start frame, and the reply that landed meanwhile closes it); a turn read back has a stable id — its session and the moment it began — so reading it twice is one thing, and a read merges into the buffer by edge (the transcript's copy of a tool call replaces the live one, which carries no words). If every conversation refuses that read, a banner names the gap — 「hh:mm–hh:mm 的记录没读到」 with a 重试 button, from the buffer's last moment to the hello. The gap since the buffer's last moment is also read when the tab comes back into view after more than a moment (two seconds) hidden, and a hello that arrives while the first read is still out is read once it lands. On the timeline, scrolling the wall up from its bottom freezes the clock with the auto-scroll and the ⏸ state survives leaving the page and coming back (kept in `localStorage`, `kaijibot.activity.paused`).
- The view, the kind and the bot filters live in the address (`?view=wall&cat=tool&bot=writer`); a link that names a row but no view lands on the wall. From 960 px the selector column carries them; below that the page header does.

## Coordination

Bots work together through **rooms** only (operator decision 2026-12-22):

- Create a room, pick its member bots, and talk to all of them in one merged timeline; `@`-mention a member to address it.
- Outside a room a bot works on its own or spawns subagents (系统›协调 holds the two cross-bot switches).
- There is no bot-to-bot handoff from a conversation any more. The gateway still serves `bots.handoff` for other clients, and a 【转交】 brief already in a transcript still renders as a read-only card that names the bot it came from.
- `ask_user` renders a question card in the conversation and waits for your answer — the loop polls and stops on its own.

## Chat behavior

- `chat.send` is **non-blocking**: it acks with `{ runId, status: "started" }` and the response streams via `chat` events.
- A message lands on the list the moment it is sent; while a reply streams, the longest text wins so partial chunks do not flicker.
- **Stop**: click Stop (calls `chat.abort`), or type `/stop` (standalone abort phrases like `stop`, `please stop` also work). `chat.abort` accepts `{ sessionKey }` to abort all active runs for that session.
- The composer's thinking and model chips show what the open session runs on and change it through `sessions.patch` — persistent session overrides, not one-turn send options. The model chip opens a picker over `models.list` (the model allowlist; without one, the whole catalog cut to the providers that hold a key and the ones in use), one provider at a time behind a row of provider chips — it opens on the provider the session runs on, and the row is left out when there is only one — and offers the bot's default again once the session has a model of its own. With no favorite saved the picker says so and links to 系统›模型.
- **The picker has three levels** (2027-01-02, `.goal/SPEC-model-picker-vendor.md`): 智能体 → 提供商 → 模型. Above the providers stands a row of agents — `KaijiBot`, and one per registered vendor backend (`Antigravity`; `acp.backends`) — drawn as soon as there is a vendor to name, opening on the agent the conversation runs on. A vendor is one provider, itself, so its models stand directly under it. **先读后搬**: opening a vendor's agent asks `acp.backend.models` for this conversation — read off its live session, a ten-minute reading, or a probe session that is closed again with its state discarded — and moves nothing; nothing is asked of the vendor until the agent is opened, since the reading may start a vendor process. Picking one sends `/model <vendor>/<model>` in the conversation (`chat.send`), the same command with the same acknowledgement row, which the next turn's handover excerpt is read against; a conversation already on the vendor with a live session switches it through `acp.session.model`, as before. A vendor that cannot be read says why, with the way on — 去登录 (`/acp login`), 安装 (the doctor's install command), 再试一次. On a vendor's agent a pick of KaijiBot's model, or 「恢复默认」, sends `/model <provider>/<model>`, which releases the vendor's session (a `sessions.patch` would leave it running; `/model default` is no release). Without a vendor the picker is the one it was.
- `/reset` asks on the card before it clears the context (清空 / 取消); `/new` starts a new topic at once.
- A run that was stopped, failed, or retried says so on its block.
- **重新生成** (2026-12-28) on the last reply asks its turn again by the road a failed turn's 重试 takes; the reply that was stays on the page. **编辑** on the last message the user sent puts its words back in the composer, the caret after them; what leaves the box is a new turn and the old message stays — nothing stored is rewritten (a true rewind would be a separate decision). Neither is offered while a run is on.
- Words typed and not sent are a draft of that one conversation, kept in the browser's `localStorage` (2026-12-28): a reload or a closed tab finds them in the box again, and another conversation's box never shows them. A full or blocked storage keeps them for that page load only.
- **Attachments** (2026-12-28; documents 2026-12-29): a file goes out through `chat.send` up to 5,000,000 bytes each — the gateway's own limit — and a kind the gateway does not read is refused in words before it is read, by file name. Images are the pick they were; a document — plain text, Markdown, HTML, CSV, JSON, PDF, Word `.docx`, Excel `.xlsx` — is read by the gateway (`gateway.attachments.documents`, on by default) and its text reaches the model, whatever the model. In the strip a document is a block with its name and size, never a picture. Each file within the limit can still be too much together: the gateway's socket takes one frame of up to the `policy.maxPayload` bytes it announced at hello, so a send over it is held back with the total and the limit, and the words and the files stay in the box. Documents go only with a new message, as images do.
- **Screen readers** (2026-12-28): the reply as it streams is a polite live region (`role="log"`, `aria-live="polite"`) — the streaming bubble and nothing else; the typing dots keep their `status`, and the stored row that takes the bubble's place is plain. Measured with the accessibility tree forced on, the two attributes cost the page nothing.
- `chat.history` is size-bounded: oversized entries are truncated or replaced with a placeholder, display-only directive tags are stripped, and entries that are only `NO_REPLY` are omitted.

## How to use it on the phone

The Android Launcher is the unified phone entry:

1. Install the Launcher APK (GitHub Releases, `launcher` tag; it bundles Termux).
2. On the gateway host run `kaijibot qr --full-scopes` and scan the QR with the Launcher — pairing writes the gateway URL + token to the phone.
3. The Launcher hosts the Gateway in Termux and opens the Control UI in-app. The identity seed page survives the UI's service worker, and the loopback token hand-off keeps deep-link hash parameters.
4. Attention notifications deep-link into the 需要你 page; narrow layout shows details as drawers.

A regular mobile browser works too: open `https://<gateway>/`, pair once (the pairing prompt appears on first connection from a new device), and the same layout adapts.

## Device pairing (first connection)

When you connect from a new browser or device, the Gateway asks you to confirm the pairing on the host:

```bash
# List pending requests
kaijibot devices list

# Approve by request ID
kaijibot devices approve <requestId>
```

## Access and transport

### Tailscale Serve (preferred)

Keep the Gateway on loopback and let Tailscale Serve proxy it with HTTPS:

```bash
kaijibot gateway --tailscale serve
```

Open `https://<magicdns>/` (or your configured `gateway.controlUi.basePath`). Serve requests can authenticate via Tailscale identity headers when `gateway.auth.allowTailscale: true` — the identity is verified with `tailscale whois` against the `x-forwarded-for` address, and only accepted on loopback with Tailscale's `x-forwarded-*` headers. Tokenless Serve auth assumes the gateway host is trusted; if untrusted local code may run there, require token/password auth instead.

### Bind to tailnet + token

```bash
kaijibot gateway --bind tailnet --token "$(openssl rand -hex 32)"
```

Paste the matching secret into 设置 → connection (sent as `connect.params.auth.token` or `connect.params.auth.password`).

### Insecure HTTP

Plain HTTP (`http://<lan-ip>`) is a non-secure context: WebCrypto is blocked and KaijiBot **blocks** Control UI connections without device identity. Documented exceptions:

- localhost-only compatibility with `gateway.controlUi.allowInsecureAuth: true` (does not bypass pairing or relax remote requirements)
- operator sessions through `gateway.auth.mode: "trusted-proxy"` (does not extend to node-role sessions)
- break-glass `gateway.controlUi.dangerouslyDisableDeviceAuth: true` (severe security downgrade — revert quickly)

Recommended: use HTTPS via Tailscale Serve, or open `http://127.0.0.1:18789/` on the gateway host. Remote access setup details: [Remote access](/gateway/remote).

## Building and developing

The Gateway serves static files from `dist/control-ui`, built from `ui/`:

```bash
pnpm ui:build      # builds the Control UI into dist/control-ui; auto-installs deps on first run
pnpm ui:dev        # dev server on http://127.0.0.1:5174
```

Optional absolute base (fixed asset URLs): `KAIJIBOT_CONTROL_UI_BASE_PATH=/kaijibot/ pnpm ui:build`.

The dev server proxies `/api`, `/avatar`, `/__kaijibot` and the WebSocket to the Gateway at `http://127.0.0.1:18796`; set `KAIJIBOT_CONTROL_UI_DEV_GATEWAY` to point it elsewhere.

Debugging against a remote Gateway with the local dev server:

1. `pnpm ui:dev`
2. Open `http://localhost:5174/?gatewayUrl=ws://<gateway-host>:18789`, passing the token via the fragment when needed: `…#token=<gateway-token>`.

Notes:

- `gatewayUrl` is stored in localStorage and removed from the URL; the fragment (`#token=…`) is preferred — it never reaches the server. Legacy `?token=` query params are imported once and stripped.
- When `gatewayUrl` is set, the UI does not fall back to config or environment credentials; missing explicit credentials is an error.
- Non-loopback deployments must set `gateway.controlUi.allowedOrigins` explicitly (full origins). `["*"]` is only for tightly controlled local testing.

## Rolling back to an older build

To roll the Gateway back to an older build of the Control UI, point `gateway.controlUi.root` at a directory containing one — no rebuild needed:

```json5
{
  gateway: {
    controlUi: { root: "/path/to/old-dist/control-ui" },
  },
}
```

Remove `root` to go back to the default (`dist/control-ui`). Pairing, the `#token=` hand-off and the WebSocket protocol are unchanged between builds.

## Related

- [Dashboard](/web/dashboard) — gateway dashboard
- [WebChat](/web/webchat) — browser-based chat interface
- [TUI](/web/tui) — terminal user interface
