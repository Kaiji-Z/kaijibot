---
summary: "Run a conversation on a vendor's own agent — Google Antigravity (agy) — over ACP; sessions, controls and permissions"
read_when:
  - Moving a conversation to your Antigravity subscription through agy acp
  - Signing in, checking readiness (/acp doctor) and permissions
  - Operating /acp commands from chat and moving a conversation between backends
  - Troubleshooting ACP backend and plugin wiring
title: "ACP Agents"
---

# ACP agents

[Agent Client Protocol (ACP)](https://agentclientprotocol.com/) sessions let KaijiBot run an external agent through an ACP backend plugin. KaijiBot ships one backend: **Google Antigravity** — the vendor's own agent (`agy`), driven over `agy acp` on the user's own Google sign-in and Antigravity subscription quota, with no API key. This is the Orca route: the vendor's own login and the vendor's own agent, used as the vendor ships them.

KaijiBot never reads or copies agy's credential files, never calls an Antigravity internal endpoint, and never modifies agy. Everything goes through `agy acp`'s supported interface (see [Terms boundary](#terms-boundary)).

If you want an external MCP client to connect to existing KaijiBot conversations directly, use [`kaijibot mcp serve`](/cli/mcp) instead of ACP.

## Which page do I want?

| You want to...                                                                | Use this                   | Notes                                                                                      |
| ----------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------ |
| Run a bot on Google Antigravity's own agent, on your Antigravity subscription | This page: ACP agents      | The bot's own conversations on agy, `/acp doctor`, `/acp login`, `/acp model`, permissions |
| Bind a conversation to a session, spawn sessions, steer or cancel them        | This page: ACP agents      | `/acp spawn`, `sessions_spawn({ runtime: "acp" })`, controls                               |
| Expose a KaijiBot Gateway session _as_ an ACP server for an editor or client  | [`kaijibot acp`](/cli/acp) | Bridge mode. IDE/client talks ACP to KaijiBot over stdio/WebSocket                         |
| A bot on a model reached with an API key                                      | [Providers](/providers)    | The embedded loop. No vendor agent, no ACP controls                                        |

## Does this work out of the box?

Not quite — three steps, in this order:

1. **Install Antigravity** on the machine KaijiBot runs on, so its CLI `agy` is there (`agy --version`; verified with 1.6.7, the handshake wants ≥ 1.5.5).
2. **Sign in** — once, as yourself: `agy login` in a terminal, or `/acp login` from the chat (it sends you the sign-in link and takes the code back). The sign-in belongs to agy's home directory, see [Where agy looks for its sign-in](#where-agy-looks-for-its-sign-in).
3. **Check it** — `/acp doctor`. A bot then runs KaijiBot's own models as before; a conversation goes to the vendor from the chat with `/model antigravity/<model>`, or from the Control UI's model picker (智能体 → Antigravity → 模型).

The `antigravity` plugin is bundled and enabled by default; there is nothing to install into KaijiBot.

## Antigravity (Google)

### Move a conversation to the vendor's agent

A bot defaults to KaijiBot's own models — there is no bot-level setting. A conversation with one interlocutor (the main conversation, a DM, the Control UI's, the OpenAI-compatible API's, the CLI's) goes to the vendor's agent when it is switched to it, and comes back the same way:

```
/model antigravity/gemini-4-carbon-low      ← the session starts on the vendor, on that model
/model zai/glm-5.4                          ← the vendor's session is released; KaijiBot's model answers
```

- `acp.backend` names the backend once globally; `acp.enabled: false` turns the whole route off (a switched conversation then answers on KaijiBot's model, as any other).
- The Control UI's model picker does the same (智能体 → Antigravity → 模型; 先读后搬, nothing moves until a model is picked).
- Groups, scheduled jobs and spawned sessions are never a vendor's: they run on the bot's own model.
- The session runs in the bot's workspace.
- A switched conversation keeps its choice across a gateway restart: its next message, a `/model`, or the picker's reading of the vendor's cell starts the session again on the model it was switched to (review 2027-01-02: the picker's reading used to start it on the vendor's default model and keep it).
- Until 2027-01-02 a bot could be set on the vendor's agent by `agents.list[].runtime.type = "acp"`: every DM and the Control UI's conversation ran on the vendor from the first message, and so did their heartbeats — on an agent that has none of KaijiBot's tools (no `evaluate_skill_evolution`, no memory or Feishu tools) or conventions. The operator ended it the same day: a vendor's agent is a conversation's own choice, and a bot's heartbeats and jobs stay on KaijiBot's agent. The key keeps its older meaning — the defaults of a `bindings` entry of type acp ([Runtime defaults per agent](#runtime-defaults-per-agent)) — and is not read for a conversation.

### What such a conversation gets

- **Identity and memory, every session.** Each new agy session starts with who the assistant is — the identity line, the ranking of the prompt's layers, the constitution, and the project-context layers built from the workspace's files (SOUL.md, MEMORY.md and the rest) exactly as the embedded loop builds them. The files are read at every `session/new`, so an edited SOUL.md or MEMORY.md reaches the next session.
- **Each turn's context.** Every turn carries the per-turn cognitive context the embedded loop's turn carries: the corrections that matter for this message, the mode, the user's profile and standing guidance.
- **The transcript is the one record.** A turn is written to the session JSONL as the embedded loop writes its own — user, work (thought, tool calls and results), answer — with provider `antigravity`, the model agy says it used, and the turn's usage. Switching back to a model of KaijiBot's own, the embedded loop reads it.
- **`/new` resets both sides.** KaijiBot's session is reset the usual way (the transcript archived, the session memory summarized), the vendor's session is closed, and the conversation goes on in a new agy session with the identity — the model choice kept.
- **Heartbeats** run on the same conversation and are answered by agy too (an isolated heartbeat gets an agy session of its own).
- **The cognitive layer writes back** after every turn — profile, implicit feedback, fragments — from the same entry the embedded loop uses; only a person's turn is read.
- **KaijiBot's own commands are not prompts.** `/acp …` and `/model …` in such a conversation go to KaijiBot's command layer, never to agy as text.

### Models

- `/acp model` lists the account's models and which one the session runs; `/acp model <id>` switches the live session to another one (the session stays, the context stays). The account's ids name a family with a level (`gemini-4-carbon-low`).
- `/model antigravity/<id>` moves **any** conversation with one interlocutor to the vendor's agent — from a bot that runs the embedded loop too. What was said before travels inside the first turn there, once (a budgeted excerpt of the transcript, no model summary), and the user is told so; from then on the conversation is the vendor's.
- **From the chat page's model picker** (Control UI, 2027-01-02): the picker has three levels, 智能体 → 提供商 → 模型, with `Antigravity` an agent beside `KaijiBot`. Opening it reads the account's models for this conversation without moving it (`acp.backend.models`: the live session, a ten-minute reading, or a probe session that is closed again), and picking one sends `/model antigravity/<id>` in the conversation — the same command, with the same acknowledgement. A vendor that cannot be read says why, with the way on (`/acp login`, the install command, retry). On the vendor, a pick of KaijiBot's model or 「恢复默认」 sends `/model <provider>/<model>`, which releases the vendor's session.
- `/model <provider>/<model>` of a model of KaijiBot's own takes the conversation back: the vendor's session is closed, the embedded loop answers from the transcript (the fact from before is there). `/model default` is not a command — name the model.
- A bot configured for the vendor has no model of KaijiBot's own as its default: `/model zai/glm` on its conversation is a choice that stays, until `/model antigravity/<id>` or `/new`.

### Where agy looks for its sign-in

agy keeps its sign-in with its **home directory** (`~/.gemini` under `HOME`), not with its data folder. When KaijiBot runs under the same home you sign in from, nothing to set. When it runs under another home — a service account, a container, a separate install — set the plugin's `agyHome` to the home agy is signed in under:

```json5
{
  plugins: {
    entries: {
      antigravity: {
        enabled: true,
        config: {
          // Only agy's own processes are given this home; KaijiBot itself stays in its own.
          agyHome: "/Users/you",
          // Where agy keeps its settings and sessions, when that is not ~/.gemini.
          // geminiDir: "/Users/you/.gemini",
          // Where agy is, when it is neither on PATH nor in Antigravity's install folder.
          // command: "/usr/local/bin/agy",
        },
      },
    },
  },
}
```

KaijiBot does not read, copy or move any credential: it only starts agy under the home where agy finds its own sign-in. Signing in under a different home (`agy login` as that user, or `/acp login` from the chat) is the user's own step.

### Doctor

`/acp doctor` in the chat reports, for the session's backend: whether the backend is registered, where agy is and which version answered, whether agy is signed in (`agy login --status` — agy's own read-only command), the account's quota (`agy usage`), and the next step for anything missing. Run it after a deploy, after changing the plugin config, and whenever a turn ends with "not signed in".

### Permissions — two modes

ACP sessions run non-interactively: agy's tool requests (a shell command, a file write) arrive as permission requests over ACP, and somebody has to answer.

| Mode                                 | What happens                                                                                                                                                                                                                                                                                                         |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Ask (default)**                    | Every request goes to the operator through KaijiBot's approvals — the card in the Control UI, the needs-you list, `/approve` from the chat. An ordinary tool request that is allowed goes on; one that is declined is declined (agy is told so and does not retry it another way). A request nobody answers expires. |
| **Full access** (`fullAccess: true`) | agy is launched with its permission checks skipped and its ordinary tool requests are let through. Plans, questions and options that carry a warning are still put to the operator.                                                                                                                                  |

```bash
kaijibot config set plugins.entries.antigravity.config.fullAccess true
```

Restart the gateway after changing it. These permissions are agy's own and are separate from KaijiBot's exec approvals (which govern the embedded loop's tools). Full access is for a machine and a workspace you trust; with it on, a turn can run commands without asking.

### Terms boundary

Antigravity's terms forbid using the credentials Antigravity provides in third-party software outside the official runtime, modifying or circumventing the runtime (or turning its harness into a bare model proxy for an external agent loop), and sharing, pooling or reselling quota across users. KaijiBot's route stays inside them by construction:

- It drives the vendor's own agent through `agy acp`, the interface agy ships for clients — the same way a person uses agy.
- It does not read or copy agy's credential files, does not call Antigravity's internal endpoints, does not modify agy, and does not reuse a subscription's login state to call a model API.
- Each KaijiBot runs on the sign-in of the person who signed in on that machine.

The code is checked for this, at two scopes:

- **This route's own code must be clean.** `src/acp/terms-red-line.test.ts` runs the pattern `daily-cloudcode-pa|cloudcode-pa\.googleapis|antigravity-cli/.*(token|credential)|\.credentials\.json` over `src/acp` and `extensions/antigravity` on every test run and fails on any hit.
- **The whole tree is a ratchet.** `scripts/check-terms-red-line.mjs` (run by `pnpm check`) runs the same pattern over all of `src` and `extensions` and fails when the count rises. It counted 7 when it was written on 2027-01-02 — OpenClaw-era routes elsewhere in the tree, none on this one — and the operator authorized removing them; the google plugin's own OAuth client to Google's Code Assist endpoint is gone, and one hit remains (a Claude CLI credentials path in the external-CLI credential subsystem, awaiting the operator's decision).

### Channels

The binding sections below name upstream channels (Discord, Telegram, iMessage) because the control plane comes from there. KaijiBot ships Feishu and WeChat; which binding surface a channel offers is the channel's own. A conversation with one interlocutor needs no binding at all: it is the bot's conversation, and a bot set on the vendor's agent answers it from the first message.

## Bound sessions

### Current-conversation binds

Use `/acp spawn <harness> --bind here` when you want the current conversation to become a durable ACP workspace without creating a child thread.

Behavior:

- KaijiBot keeps owning the channel transport, auth, safety, and delivery.
- The current conversation is pinned to the spawned ACP session key.
- Follow-up messages in that conversation route to the same ACP session.
- `/new` and `/reset` reset the same bound ACP session in place.
- `/acp close` closes the session and removes the current-conversation binding.

What this means in practice:

- `--bind here` keeps the same chat surface. On Discord, the current channel stays the current channel.
- `--bind here` can still create a new ACP session if you are spawning fresh work. The bind attaches that session to the current conversation.
- `--bind here` does not create a child Discord thread or Telegram topic by itself.
- The ACP runtime can still have its own working directory (`cwd`) or backend-managed workspace on disk. That runtime workspace is separate from the chat surface and does not imply a new messaging thread.
- If you spawn to a different ACP agent and do not pass `--cwd`, KaijiBot inherits the **target agent's** workspace by default, not the requester's.
- If that inherited workspace path is missing (`ENOENT`/`ENOTDIR`), KaijiBot falls back to the backend default cwd instead of silently reusing the wrong tree.
- If the inherited workspace exists but cannot be accessed (for example `EACCES`), spawn returns the real access error instead of dropping `cwd`.

Mental model:

- chat surface: where people keep talking (`Discord channel`, `Telegram topic`, `iMessage chat`)
- ACP session: the durable Codex/Claude/Gemini runtime state KaijiBot routes to
- child thread/topic: an optional extra messaging surface created only by `--thread ...`
- runtime workspace: the filesystem location where the harness runs (`cwd`, repo checkout, backend workspace)

Examples:

- `/acp spawn codex --bind here`: keep this chat, spawn or attach a Codex ACP session, and route future messages here to it
- `/acp spawn codex --thread auto`: KaijiBot may create a child thread/topic and bind the ACP session there
- `/acp spawn codex --bind here --cwd /workspace/repo`: same chat binding as above, but Codex runs in `/workspace/repo`

Current-conversation binding support:

- Chat/message channels that advertise current-conversation binding support can use `--bind here` through the shared conversation-binding path.
- Channels with custom thread/topic semantics can still provide channel-specific canonicalization behind the same shared interface.
- `--bind here` always means "bind the current conversation in place".
- Generic current-conversation binds use the shared KaijiBot binding store and survive normal gateway restarts.

Notes:

- `--bind here` and `--thread ...` are mutually exclusive on `/acp spawn`.
- On Discord, `--bind here` binds the current channel or thread in place. `spawnAcpSessions` is only required when KaijiBot needs to create a child thread for `--thread auto|here`.
- If the active channel does not expose current-conversation ACP bindings, KaijiBot returns a clear unsupported message.
- `resume` and "new session" questions are ACP-session questions, not channel questions. You can reuse or replace runtime state without changing the current chat surface.

### Thread-bound sessions

When thread bindings are enabled for a channel adapter, ACP sessions can be bound to threads:

- KaijiBot binds a thread to a target ACP session.
- Follow-up messages in that thread route to the bound ACP session.
- ACP output is delivered back to the same thread.
- Unfocus/close/archive/idle-timeout or max-age expiry removes the binding.

Thread binding support is adapter-specific. If the active channel adapter does not support thread bindings, KaijiBot returns a clear unsupported/unavailable message.

Required feature flags for thread-bound ACP:

- `acp.enabled=true`
- `acp.dispatch.enabled` is on by default (set `false` to pause ACP dispatch)
- Channel-adapter ACP thread-spawn flag enabled (adapter-specific)
  - Discord: `channels.discord.threadBindings.spawnAcpSessions=true`
  - Telegram: `channels.telegram.threadBindings.spawnAcpSessions=true`

### Thread supporting channels

- Any channel adapter that exposes session/thread binding capability.
- Current built-in support:
  - Discord threads/channels
  - Telegram topics (forum topics in groups/supergroups and DM topics)
- Plugin channels can add support through the same binding interface.

## Channel specific settings

For non-ephemeral workflows, configure persistent ACP bindings in top-level `bindings[]` entries.

### Binding model

- `bindings[].type="acp"` marks a persistent ACP conversation binding.
- `bindings[].match` identifies the target conversation:
  - Discord channel or thread: `match.channel="discord"` + `match.peer.id="<channelOrThreadId>"`
  - Telegram forum topic: `match.channel="telegram"` + `match.peer.id="<chatId>:topic:<topicId>"`
  - BlueBubbles DM/group chat: `match.channel="bluebubbles"` + `match.peer.id="<handle|chat_id:*|chat_guid:*|chat_identifier:*>"`
    Prefer `chat_id:*` or `chat_identifier:*` for stable group bindings.
  - iMessage DM/group chat: `match.channel="imessage"` + `match.peer.id="<handle|chat_id:*|chat_guid:*|chat_identifier:*>"`
    Prefer `chat_id:*` for stable group bindings.
- `bindings[].agentId` is the owning KaijiBot agent id.
- Optional ACP overrides live under `bindings[].acp`:
  - `mode` (`persistent` or `oneshot`)
  - `label`
  - `cwd`
  - `backend`

### Runtime defaults per agent

Use `agents.list[].runtime` to define ACP defaults once per agent. These are the defaults of the `bindings` entries of type acp below; since 2027-01-02 they do not put the bot's own conversations on a vendor's agent (see [Move a conversation to the vendor's agent](#move-a-conversation-to-the-vendors-agent)):

- `agents.list[].runtime.type="acp"`
- `agents.list[].runtime.acp.backend` (the bundled one is `antigravity`)
- `agents.list[].runtime.acp.agent` (which of a plugin's agents to run; a single-agent backend such as Antigravity needs none)
- `agents.list[].runtime.acp.mode`
- `agents.list[].runtime.acp.cwd`

Override precedence for ACP bound sessions:

1. `bindings[].acp.*`
2. `agents.list[].runtime.acp.*`
3. global ACP defaults (for example `acp.backend`)

Example:

```json5
{
  agents: {
    list: [
      {
        id: "codex",
        runtime: {
          type: "acp",
          acp: {
            agent: "codex",
            backend: "acpx",
            mode: "persistent",
            cwd: "/workspace/kaijibot",
          },
        },
      },
      {
        id: "claude",
        runtime: {
          type: "acp",
          acp: { agent: "claude", backend: "acpx", mode: "persistent" },
        },
      },
    ],
  },
  bindings: [
    {
      type: "acp",
      agentId: "codex",
      match: {
        channel: "discord",
        accountId: "default",
        peer: { kind: "channel", id: "222222222222222222" },
      },
      acp: { label: "codex-main" },
    },
    {
      type: "acp",
      agentId: "claude",
      match: {
        channel: "telegram",
        accountId: "default",
        peer: { kind: "group", id: "-1001234567890:topic:42" },
      },
      acp: { cwd: "/workspace/repo-b" },
    },
    {
      type: "route",
      agentId: "main",
      match: { channel: "discord", accountId: "default" },
    },
    {
      type: "route",
      agentId: "main",
      match: { channel: "telegram", accountId: "default" },
    },
  ],
  channels: {
    discord: {
      guilds: {
        "111111111111111111": {
          channels: {
            "222222222222222222": { requireMention: false },
          },
        },
      },
    },
    telegram: {
      groups: {
        "-1001234567890": {
          topics: { "42": { requireMention: false } },
        },
      },
    },
  },
}
```

Behavior:

- KaijiBot ensures the configured ACP session exists before use.
- Messages in that channel or topic route to the configured ACP session.
- In bound conversations, `/new` and `/reset` reset the same ACP session key in place.
- Temporary runtime bindings (for example created by thread-focus flows) still apply where present.
- For cross-agent ACP spawns without an explicit `cwd`, KaijiBot inherits the target agent workspace from agent config.
- Missing inherited workspace paths fall back to the backend default cwd; non-missing access failures surface as spawn errors.

## Start ACP sessions (interfaces)

### From `sessions_spawn`

Use `runtime: "acp"` to start an ACP session from an agent turn or tool call.

```json
{
  "task": "Open the repo and summarize failing tests",
  "runtime": "acp",
  "agentId": "codex",
  "thread": true,
  "mode": "session"
}
```

Notes:

- `runtime` defaults to `subagent`, so set `runtime: "acp"` explicitly for ACP sessions.
- If `agentId` is omitted, KaijiBot uses `acp.defaultAgent` when configured.
- `mode: "session"` requires `thread: true` to keep a persistent bound conversation.

Interface details:

- `task` (required): initial prompt sent to the ACP session.
- `runtime` (required for ACP): must be `"acp"`.
- `agentId` (optional): ACP target harness id. Falls back to `acp.defaultAgent` if set.
- `thread` (optional, default `false`): request thread binding flow where supported.
- `mode` (optional): `run` (one-shot) or `session` (persistent).
  - default is `run`
  - if `thread: true` and mode omitted, KaijiBot may default to persistent behavior per runtime path
  - `mode: "session"` requires `thread: true`
- `cwd` (optional): requested runtime working directory (validated by backend/runtime policy). If omitted, ACP spawn inherits the target agent workspace when configured; missing inherited paths fall back to backend defaults, while real access errors are returned.
- `label` (optional): operator-facing label used in session/banner text.
- `resumeSessionId` (optional): resume an existing ACP session instead of creating a new one. The agent replays its conversation history via `session/load`. Requires `runtime: "acp"`.
- `streamTo` (optional): `"parent"` streams initial ACP run progress summaries back to the requester session as system events.
  - When available, accepted responses include `streamLogPath` pointing to a session-scoped JSONL log (`<sessionId>.acp-stream.jsonl`) you can tail for full relay history.

### Resume an existing session

Use `resumeSessionId` to continue a previous ACP session instead of starting fresh. The agent replays its conversation history via `session/load`, so it picks up with full context of what came before.

```json
{
  "task": "Continue where we left off — fix the remaining test failures",
  "runtime": "acp",
  "agentId": "codex",
  "resumeSessionId": "<previous-session-id>"
}
```

Common use cases:

- Hand off a Codex session from your laptop to your phone — tell your agent to pick up where you left off
- Continue a coding session you started interactively in the CLI, now headlessly through your agent
- Pick up work that was interrupted by a gateway restart or idle timeout

Notes:

- `resumeSessionId` requires `runtime: "acp"` — returns an error if used with the sub-agent runtime.
- `resumeSessionId` restores the upstream ACP conversation history; `thread` and `mode` still apply normally to the new KaijiBot session you are creating, so `mode: "session"` still requires `thread: true`.
- The target agent must support `session/load` (Codex and Claude Code do).
- If the session ID isn't found, the spawn fails with a clear error — no silent fallback to a new session.

### Operator smoke test

Use this after a gateway deploy when you want a quick live check that ACP spawn
is actually working end-to-end, not just passing unit tests.

Recommended gate:

1. Verify the deployed gateway version/commit on the target host.
2. Confirm the deployed source includes the ACP lineage acceptance in
   `src/gateway/sessions-patch.ts` (`subagent:* or acp:* sessions`).
3. Open a temporary ACPX bridge session to a live agent (for example
   `razor(main)` on `jpclawhq`).
4. Ask that agent to call `sessions_spawn` with:
   - `runtime: "acp"`
   - `agentId: "codex"`
   - `mode: "run"`
   - task: `Reply with exactly LIVE-ACP-SPAWN-OK`
5. Verify the agent reports:
   - `accepted=yes`
   - a real `childSessionKey`
   - no validator error
6. Clean up the temporary ACPX bridge session.

Example prompt to the live agent:

```text
Use the sessions_spawn tool now with runtime: "acp", agentId: "codex", and mode: "run".
Set the task to: "Reply with exactly LIVE-ACP-SPAWN-OK".
Then report only: accepted=<yes/no>; childSessionKey=<value or none>; error=<exact text or none>.
```

Notes:

- Keep this smoke test on `mode: "run"` unless you are intentionally testing
  thread-bound persistent ACP sessions.
- Do not require `streamTo: "parent"` for the basic gate. That path depends on
  requester/session capabilities and is a separate integration check.
- Treat thread-bound `mode: "session"` testing as a second, richer integration
  pass from a real Discord thread or Telegram topic.

## Sandbox compatibility

ACP sessions currently run on the host runtime, not inside the KaijiBot sandbox.

Current limitations:

- If the requester session is sandboxed, ACP spawns are blocked for both `sessions_spawn({ runtime: "acp" })` and `/acp spawn`.
  - Error: `Sandboxed sessions cannot spawn ACP sessions because runtime="acp" runs on the host. Use runtime="subagent" from sandboxed sessions.`
- `sessions_spawn` with `runtime: "acp"` does not support `sandbox: "require"`.
  - Error: `sessions_spawn sandbox="require" is unsupported for runtime="acp" because ACP sessions run outside the sandbox. Use runtime="subagent" or sandbox="inherit".`

Use `runtime: "subagent"` when you need sandbox-enforced execution.

### From `/acp` command

Use `/acp spawn` for explicit operator control from chat when needed.

```text
/acp spawn codex --mode persistent --thread auto
/acp spawn codex --mode oneshot --thread off
/acp spawn codex --bind here
/acp spawn codex --thread here
```

Key flags:

- `--mode persistent|oneshot`
- `--bind here|off`
- `--thread auto|here|off`
- `--cwd <absolute-path>`
- `--label <name>`

See [Slash Commands](/tools/slash-commands).

## Session target resolution

Most `/acp` actions accept an optional session target (`session-key`, `session-id`, or `session-label`).

Resolution order:

1. Explicit target argument (or `--session` for `/acp steer`)
   - tries key
   - then UUID-shaped session id
   - then label
2. Current thread binding (if this conversation/thread is bound to an ACP session)
3. Current requester session fallback

Current-conversation bindings and thread bindings both participate in step 2.

If no target resolves, KaijiBot returns a clear error (`Unable to resolve session target: ...`).

## Spawn bind modes

`/acp spawn` supports `--bind here|off`.

| Mode   | Behavior                                                               |
| ------ | ---------------------------------------------------------------------- |
| `here` | Bind the current active conversation in place; fail if none is active. |
| `off`  | Do not create a current-conversation binding.                          |

Notes:

- `--bind here` is the simplest operator path for "make this channel or chat Codex-backed."
- `--bind here` does not create a child thread.
- `--bind here` is only available on channels that expose current-conversation binding support.
- `--bind` and `--thread` cannot be combined in the same `/acp spawn` call.

## Spawn thread modes

`/acp spawn` supports `--thread auto|here|off`.

| Mode   | Behavior                                                                                            |
| ------ | --------------------------------------------------------------------------------------------------- |
| `auto` | In an active thread: bind that thread. Outside a thread: create/bind a child thread when supported. |
| `here` | Require current active thread; fail if not in one.                                                  |
| `off`  | No binding. Session starts unbound.                                                                 |

Notes:

- On non-thread binding surfaces, default behavior is effectively `off`.
- Thread-bound spawn requires channel policy support:
  - Discord: `channels.discord.threadBindings.spawnAcpSessions=true`
  - Telegram: `channels.telegram.threadBindings.spawnAcpSessions=true`
- Use `--bind here` when you want to pin the current conversation without creating a child thread.

## ACP controls

Available command family:

- `/acp spawn`
- `/acp cancel`
- `/acp steer`
- `/acp close`
- `/acp status`
- `/acp set-mode`
- `/acp set`
- `/acp cwd`
- `/acp permissions`
- `/acp timeout`
- `/acp model`
- `/acp reset-options`
- `/acp sessions`
- `/acp doctor`
- `/acp login`
- `/acp install`

`/acp status` shows the effective runtime options and, when available, both runtime-level and backend-level session identifiers.

Some controls depend on backend capabilities. If a backend does not support a control, KaijiBot returns a clear unsupported-control error.

## ACP command cookbook

| Command              | What it does                                              | Example                                                       |
| -------------------- | --------------------------------------------------------- | ------------------------------------------------------------- |
| `/acp spawn`         | Create ACP session; optional current bind or thread bind. | `/acp spawn codex --bind here --cwd /repo`                    |
| `/acp cancel`        | Cancel in-flight turn for target session.                 | `/acp cancel agent:codex:acp:<uuid>`                          |
| `/acp steer`         | Send steer instruction to running session.                | `/acp steer --session support inbox prioritize failing tests` |
| `/acp close`         | Close session and unbind thread targets.                  | `/acp close`                                                  |
| `/acp status`        | Show backend, mode, state, runtime options, capabilities. | `/acp status`                                                 |
| `/acp set-mode`      | Set runtime mode for target session.                      | `/acp set-mode plan`                                          |
| `/acp set`           | Generic runtime config option write.                      | `/acp set model openai/gpt-5.4`                               |
| `/acp cwd`           | Set runtime working directory override.                   | `/acp cwd /Users/user/Projects/repo`                          |
| `/acp permissions`   | Set approval policy profile.                              | `/acp permissions strict`                                     |
| `/acp timeout`       | Set runtime timeout (seconds).                            | `/acp timeout 120`                                            |
| `/acp model`         | List the account's models, or switch the live session's.  | `/acp model` · `/acp model gemini-4-carbon-low`               |
| `/acp reset-options` | Remove session runtime option overrides.                  | `/acp reset-options`                                          |
| `/acp sessions`      | List recent ACP sessions from store.                      | `/acp sessions`                                               |
| `/acp doctor`        | Backend health, capabilities, actionable fixes.           | `/acp doctor`                                                 |
| `/acp install`       | Print the backend's install and enable steps.             | `/acp install`                                                |
| `/acp login`         | Sign in to the vendor from the chat (link, then code).    | `/acp login` · `/acp login <code>`                            |

`/acp sessions` reads the store for the current bound or requester session. Commands that accept `session-key`, `session-id`, or `session-label` tokens resolve targets through gateway session discovery, including custom per-agent `session.store` roots.

## Runtime options mapping

`/acp` has convenience commands and a generic setter.

Equivalent operations:

- `/acp model <id>` maps to runtime config key `model`.
- `/acp permissions <profile>` maps to runtime config key `approval_policy`.
- `/acp timeout <seconds>` maps to runtime config key `timeout`.
- `/acp cwd <path>` updates runtime cwd override directly.
- `/acp set <key> <value>` is the generic path.
  - Special case: `key=cwd` uses the cwd override path.
- `/acp reset-options` clears all runtime overrides for target session.

## Backends

| Backend       | Bundled with KaijiBot | What it runs                                                                 |
| ------------- | --------------------- | ---------------------------------------------------------------------------- |
| `antigravity` | yes                   | Google Antigravity's own agent (`agy acp`) on the user's sign-in — this page |
| `acpx`        | no                    | Upstream OpenClaw's multi-harness plugin — reference only, see below         |

A backend plugin registers a runtime (start, resume, prompt, permissions, models) under its id and declares its capabilities; the control plane — sessions, the session store, commands, the transcript, the handover between backends — is the same for every backend. A second vendor's agent is a new plugin, not a change to the core.

### Required config

```json5
{
  acp: {
    enabled: true,
    // Optional. Default is true; set false to pause ACP dispatch while keeping /acp controls.
    dispatch: { enabled: true },
    // Optional. The backend a bot's runtime.acp.backend falls back to.
    backend: "antigravity",
    // Optional. ACP agent ids a session may be started with; empty: any.
    allowedAgents: [],
    maxConcurrentSessions: 8,
    stream: { coalesceIdleMs: 300, maxChunkChars: 1200 },
    runtime: { ttlMinutes: 120 },
  },
}
```

See [Configuration Reference](/gateway/configuration-reference).

## Permission configuration

The two modes of the bundled backend are above: [Permissions — two modes](#permissions--two-modes). A backend without a permission handler fails a permission-requiring turn with a clear error rather than approving it.

> **Upstream reference — not bundled with KaijiBot.** The sections that follow describe the `acpx`
> backend plugin of upstream OpenClaw (one process that fronts Codex, Claude Code, Gemini CLI and
> other harnesses). KaijiBot does not ship it and has not verified it; the generic control plane
> above applies to any backend that registers through the plugin SDK's `registerAcpRuntimeBackend`.
> Kept for reference.

## acpx harness support (current)

Current acpx built-in harness aliases:

- `claude`
- `codex`
- `copilot`
- `cursor` (Cursor CLI: `cursor-agent acp`)
- `droid`
- `gemini`
- `iflow`
- `kilocode`
- `kimi`
- `kiro`
- `kaijibot`
- `opencode`
- `pi`
- `qwen`

When KaijiBot uses the acpx backend, prefer these values for `agentId` unless your acpx config defines custom agent aliases.
If your local Cursor install still exposes ACP as `agent acp`, override the `cursor` agent command in your acpx config instead of changing the built-in default.

Direct acpx CLI usage can also target arbitrary adapters via `--agent <command>`, but that raw escape hatch is an acpx CLI feature (not the normal KaijiBot `agentId` path).

Thread binding config is channel-adapter specific. Example for Discord:

```json5
{
  session: {
    threadBindings: {
      enabled: true,
      idleHours: 24,
      maxAgeHours: 0,
    },
  },
  channels: {
    discord: {
      threadBindings: {
        enabled: true,
        spawnAcpSessions: true,
      },
    },
  },
}
```

If thread-bound ACP spawn does not work, verify the adapter feature flag first:

- Discord: `channels.discord.threadBindings.spawnAcpSessions=true`

Current-conversation binds do not require child-thread creation. They require an active conversation context and a channel adapter that exposes ACP conversation bindings.

See [Configuration Reference](/gateway/configuration-reference).

## Plugin setup for acpx backend

Upstream OpenClaw ships the `acpx` plugin enabled by default; KaijiBot does not
ship it, so nothing below applies until you install that plugin yourself.

Start with:

```text
/acp doctor
```

If you disabled `acpx`, denied it via `plugins.allow` / `plugins.deny`, or want
to switch to a local development checkout, use the explicit plugin path:

```bash
kaijibot plugins install acpx
kaijibot config set plugins.entries.acpx.enabled true
```

Local workspace install during development:

```bash
kaijibot plugins install ./path/to/local/acpx-plugin
```

Then verify backend health:

```text
/acp doctor
```

### acpx command and version configuration

By default, upstream's `acpx` backend plugin uses its plugin-local pinned binary:

1. Command defaults to the plugin-local `node_modules/.bin/acpx` inside the ACPX plugin package.
2. Expected version defaults to the extension pin.
3. Startup registers ACP backend immediately as not-ready.
4. A background ensure job verifies `acpx --version`.
5. If the plugin-local binary is missing or mismatched, it runs:
   `npm install --omit=dev --no-save acpx@<pinned>` and re-verifies.

You can override command/version in plugin config:

```json
{
  "plugins": {
    "entries": {
      "acpx": {
        "enabled": true,
        "config": {
          "command": "../acpx/dist/cli.js",
          "expectedVersion": "any"
        }
      }
    }
  }
}
```

Notes:

- `command` accepts an absolute path, relative path, or command name (`acpx`).
- Relative paths resolve from KaijiBot workspace directory.
- `expectedVersion: "any"` disables strict version matching.
- When `command` points to a custom binary/path, plugin-local auto-install is disabled.
- KaijiBot startup remains non-blocking while the backend health check runs.

See [Plugins](/tools/plugin).

### Automatic dependency install

When you build KaijiBot from source (`git clone` + `pnpm install` + `pnpm build`), the acpx
runtime dependencies (platform-specific binaries) are installed automatically
via a postinstall hook. If the automatic install fails, the gateway still starts
normally and reports the missing dependency through `kaijibot acp doctor`.

### Plugin tools MCP bridge

By default, ACPX sessions do **not** expose KaijiBot plugin-registered tools to
the ACP harness.

If you want ACP agents such as Codex or Claude Code to call installed
KaijiBot plugin tools such as memory recall/store, enable the dedicated bridge:

```bash
kaijibot config set plugins.entries.acpx.config.pluginToolsMcpBridge true
```

What this does:

- Injects a built-in MCP server named `kaijibot-plugin-tools` into ACPX session
  bootstrap.
- Exposes plugin tools already registered by installed and enabled KaijiBot
  plugins.
- Keeps the feature explicit and default-off.

Security and trust notes:

- This expands the ACP harness tool surface.
- ACP agents get access only to plugin tools already active in the gateway.
- Treat this as the same trust boundary as letting those plugins execute in
  KaijiBot itself.
- Review installed plugins before enabling it.

Custom `mcpServers` still work as before. The built-in plugin-tools bridge is an
additional opt-in convenience, not a replacement for generic MCP server config.

### Runtime timeout configuration

Upstream's `acpx` plugin defaults embedded runtime turns to a 120-second timeout. This gives slower harnesses such as Gemini CLI enough time to complete
ACP startup and initialization. Override it if your host needs a different
runtime limit:

```bash
kaijibot config set plugins.entries.acpx.config.timeoutSeconds 180
```

Restart the gateway after changing this value.

## acpx permission keys (reference)

ACP sessions run non-interactively — there is no TTY to approve or deny file-write and shell-exec permission prompts. The acpx plugin provides two config keys that control how permissions are handled:

These ACPX harness permissions are separate from KaijiBot exec approvals and separate from CLI-backend vendor bypass flags such as Claude CLI `--permission-mode bypassPermissions`. ACPX `approve-all` is the harness-level break-glass switch for ACP sessions.

### `permissionMode`

Controls which operations the harness agent can perform without prompting.

| Value           | Behavior                                                  |
| --------------- | --------------------------------------------------------- |
| `approve-all`   | Auto-approve all file writes and shell commands.          |
| `approve-reads` | Auto-approve reads only; writes and exec require prompts. |
| `deny-all`      | Deny all permission prompts.                              |

### `nonInteractivePermissions`

Controls what happens when a permission prompt would be shown but no interactive TTY is available (which is always the case for ACP sessions).

| Value  | Behavior                                                          |
| ------ | ----------------------------------------------------------------- |
| `fail` | Abort the session with `AcpRuntimeError`. **(default)**           |
| `deny` | Silently deny the permission and continue (graceful degradation). |

### Configuration

Set via plugin config:

```bash
kaijibot config set plugins.entries.acpx.config.permissionMode approve-all
kaijibot config set plugins.entries.acpx.config.nonInteractivePermissions fail
```

Restart the gateway after changing these values.

> **Important:** KaijiBot currently defaults to `permissionMode=approve-reads` and `nonInteractivePermissions=fail`. In non-interactive ACP sessions, any write or exec that triggers a permission prompt can fail with `AcpRuntimeError: Permission prompt unavailable in non-interactive mode`.
>
> If you need to restrict permissions, set `nonInteractivePermissions` to `deny` so sessions degrade gracefully instead of crashing.

## Troubleshooting

| Symptom                                                                      | Likely cause                                                                    | Fix                                                                                                                                                               |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ACP runtime backend is not configured`                                      | Backend plugin missing or disabled.                                             | Enable the `antigravity` plugin and name the backend (`acp.backend`), then run `/acp doctor`.                                                                     |
| `Antigravity is not signed in on this machine…`                              | agy has no sign-in under the home it runs in.                                   | `/acp login` from the chat, or `agy login` as the user agy runs as. Under another home, set `plugins.entries.antigravity.config.agyHome`.                         |
| `agy` is not found, or `Antigravity ACP Server` did not answer               | agy is not installed, not on PATH, or too old (the handshake wants ≥ 1.5.5).    | Install Antigravity on the machine KaijiBot runs on; name the binary with `plugins.entries.antigravity.config.command`; run `/acp doctor`.                        |
| A turn ended without an answer; the transcript shows a tool call and no text | agy waited for a permission nobody answered (ask mode).                         | Answer the card or `/approve`, or turn on `fullAccess` for a trusted machine. See [Permissions](#permissions--two-modes).                                         |
| After `/model <provider>/<model>` the conversation still goes to agy         | A build before the switch-back released the vendor's session (2027.1.2).        | Upgrade; `/acp status` says which backend the conversation is on.                                                                                                 |
| `ACP is disabled by policy (acp.enabled=false)`                              | ACP globally disabled.                                                          | Set `acp.enabled=true`.                                                                                                                                           |
| `ACP dispatch is disabled by policy (acp.dispatch.enabled=false)`            | Dispatch from normal thread messages disabled.                                  | Set `acp.dispatch.enabled=true`.                                                                                                                                  |
| `ACP agent "<id>" is not allowed by policy`                                  | Agent not in allowlist.                                                         | Use allowed `agentId` or update `acp.allowedAgents`.                                                                                                              |
| `Unable to resolve session target: ...`                                      | Bad key/id/label token.                                                         | Run `/acp sessions`, copy exact key/label, retry.                                                                                                                 |
| `--bind here requires running /acp spawn inside an active ... conversation`  | `--bind here` used without an active bindable conversation.                     | Move to the target chat/channel and retry, or use unbound spawn.                                                                                                  |
| `Conversation bindings are unavailable for <channel>.`                       | Adapter lacks current-conversation ACP binding capability.                      | Use `/acp spawn ... --thread ...` where supported, configure top-level `bindings[]`, or move to a supported channel.                                              |
| `--thread here requires running /acp spawn inside an active ... thread`      | `--thread here` used outside a thread context.                                  | Move to target thread or use `--thread auto`/`off`.                                                                                                               |
| `Only <user-id> can rebind this channel/conversation/thread.`                | Another user owns the active binding target.                                    | Rebind as owner or use a different conversation or thread.                                                                                                        |
| `Thread bindings are unavailable for <channel>.`                             | Adapter lacks thread binding capability.                                        | Use `--thread off` or move to supported adapter/channel.                                                                                                          |
| `Sandboxed sessions cannot spawn ACP sessions ...`                           | ACP runtime is host-side; requester session is sandboxed.                       | Use `runtime="subagent"` from sandboxed sessions, or run ACP spawn from a non-sandboxed session.                                                                  |
| `sessions_spawn sandbox="require" is unsupported for runtime="acp" ...`      | `sandbox="require"` requested for ACP runtime.                                  | Use `runtime="subagent"` for required sandboxing, or use ACP with `sandbox="inherit"` from a non-sandboxed session.                                               |
| Missing ACP metadata for bound session                                       | Stale/deleted ACP session metadata.                                             | Recreate with `/acp spawn`, then rebind/focus thread.                                                                                                             |
| `AcpRuntimeError: Permission prompt unavailable in non-interactive mode`     | `permissionMode` blocks writes/exec in non-interactive ACP session.             | Set `plugins.entries.acpx.config.permissionMode` to `approve-all` and restart gateway. See [Permission configuration](#permission-configuration).                 |
| ACP session fails early with little output                                   | Permission prompts are blocked by `permissionMode`/`nonInteractivePermissions`. | Check gateway logs for `AcpRuntimeError`. For full permissions, set `permissionMode=approve-all`; for graceful degradation, set `nonInteractivePermissions=deny`. |
| ACP session stalls indefinitely after completing work                        | Harness process finished but ACP session did not report completion.             | Monitor with `ps aux \| grep acpx`; kill stale processes manually.                                                                                                |
