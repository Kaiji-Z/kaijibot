# KaijiBot — Repository Guidelines

KaijiBot is an independent project — a proactive cognitive AI assistant with a pluggable provider/channel architecture. Supports any LLM provider (35+ bundled) and extensible messaging channels. Originally forked from [OpenClaw](https://github.com/openclaw/openclaw), now developed independently with its own cognitive layer, architecture, and direction.

- Repo: independent project, originally forked from [OpenClaw](https://github.com/openclaw/openclaw)
  - Main (GitHub): `https://github.com/Kaiji-Z/kaijibot`
  - Backup (Gitee): `https://gitee.com/kaiji1126/kaijibot`
  - Upstream (GitHub): `https://github.com/openclaw/openclaw`
  - Upstream mirror (Gitee): `https://gitee.com/kaiji1126/openclaw` (manual mirror, squash history)
- In chat replies, file references must be repo-root relative only (e.g. `src/gateway/server.impl.ts:80`); never absolute paths or `~/...`.

## Mandatory Verification Protocol

Before developing any feature or changing any code, read and follow `VERIFICATION.md`. Output that violates a red line in VERIFICATION.md §7 is void. The current verification system status and backlog are in [Verification System](#verification-system) below.

## Project Structure

- **`src/`** — core engine: CLI (`src/cli`), commands (`src/commands`), gateway (`src/gateway`), agents (`src/agents`), config (`src/config`), plugin system (`src/plugins`, `src/plugin-sdk`), channels (`src/channels`), media pipeline (`src/media`), **cognitive layer (`src/cognitive`)**
- **`src/cognitive/`** — KaijiBot's proactive AI system (unique to this fork, not in upstream OpenClaw):
  - `persona/` — per-user cognitive model (identity, domains, interests, trust). LLM-driven extraction with structured `TypedInsight` (2 categories: `durable` / `ephemeral`; legacy 6-category values are migrated at load via `LEGACY_CATEGORY_MAP` in `curator.ts`). Dynamic domain discovery via LLM. Interest lifecycle tracking (emergent/stable/declining/dormant/revived). Category-aware decay (`HALF_LIFE_BY_CATEGORY` = {durable: 30d, ephemeral: 7d}). Persistence at `~/.kaijibot/cognitive/persona/`
  - `insight/` — proactive insight generation (cross-domain connections, domain depth, exploration). Unified pipeline with contrastive dedup, LLM self-refine loop (critique→rewrite), LLM-as-judge verification, semantic freshness check. Knowledge mode consumes TypedInsights (filtered by category) + cognitive fragments. Pattern mode uses dialog fragment clusters. Web search results serve as supporting evidence (not primary content). `FragmentStore` for behavioral pattern mining
  - `evolution/` — agent-driven self-evolution: hard-trigger raises a signal once a turn reaches the tool-call threshold (`cognitive.evolution.minToolCalls`, default 6), enqueues system event for agent to evaluate; LLM skill draft generator (with embedded skill-creator spec), skill writer (`~/.kaijibot/skills/`), lifecycle manager (dedup via Levenshtein+Jaccard, 30-day expiry), preference adapter (Thompson Sampling), safety gate, audit log, ClawHub publisher/catalog
  - `scheduler/` — proactive timing (lexicographic decision: social-ledger veto → re-engagement budget → delivery pacing (daily cap + stochastic hazard) → PRISM gate; SIRI search-identify-resolve loop, timer/persona-change/info-scan/evolution-scan event sources)
  - `feedback/` — feedback collection (explicit + implicit), Thompson Sampling preference learner, trust/rapport calculator (SARA framework)
  - `correction/` — error-correction self-evolution: dual-path detection (agent self-report via `record_correction` tool + post-session LLM extraction on `/new`/`/reset`), `CorrectionStore` with Jaccard-based dedup and reinforcement (TTL=90d, MAX=50, threshold=0.6), system prompt injection via `context-writer.ts` (top 15 corrections sorted by reinforcement count). Persistence at `~/.kaijibot/cognitive/corrections/{agentId}/{userId}.json`
  - `mode-router.ts` — classifies turns into task/insight/hybrid/proactive modes (Chinese + English pattern matching)
  - `context-writer.ts` — builds cognitive mode prompt sections for system prompt injection
  - `entry/after-turn.ts` — **the one entry for what a finished turn teaches the cognitive layer** (persona extraction, implicit feedback, insight attribution, fragments, the evolution hard trigger — the `cognitive.evolution.minToolCalls` tool-call threshold): the embedded loop's two post-turn sites and every ACP turn site (gateway dispatch, heartbeat, the agent command) hand the same `AfterTurnRecord` there; only a person's turn (`user` / `manual`) is read, and only the user's own words (the embedded `postTurnWords` rule, shared)
- **`src/infra/openclaw-migrator/`** — OpenClaw → KaijiBot migration: auto-detect OpenClaw installation, import agents/workspace/skills/config with dry-run support, onboard wizard integration
- **`src/agent-engine/`** — KaijiBot's own agent loop and the only one since 2026-11-30 (pi's loop and its two packages, `@earendil-works/pi-agent-core` and `@earendil-works/pi-coding-agent`, are removed; `agents.defaults.nativeLoop` is kept as a deprecated key with no effect). Ports of pi 0.79.4's agent loop and session store behind three structural seams (`LoopAgent`, `LoopSession`, `SessionStore`); `engine-parity.test.ts` asserts every scenario's artifacts — 23 as pi's loop produced them, 7 with the deliberate differences in `test-helpers/engine-differences.ts`. Overview: `docs/agent-engine/README.md`; the frozen pi behavior and findings: `docs/agent-engine/parity-baseline.md`. Nothing may import either removed package (`node scripts/check-loop-layer-usage.mjs`, run by `pnpm check`).
- **`src/acp/`** — the ACP control plane and client layer through which a conversation runs on a **vendor's own agent** (`@agentclientprotocol/sdk` 0.18.0): `control-plane/` (`manager.core.ts` — sessions, resume by id, options; `agent-default.ts` — the conversation rule `resolveAcpConversation`: a conversation comes to a vendor's agent only by being switched to it, switched / the embedded loop — a bot's `runtime` configuration is not read for a conversation (a bot-level default existed for one day, 2027-01-02, and the operator ended it: `.goal/SPEC-acp-boundary.md`); `session-identity.ts` — who the assistant is, sent with every `session/new`), `runtime/` (the client, the backend registry `registerAcpRuntimeBackend`, errors, permission approval, `turn-transcript.ts` — the one writer of a vendor turn to the session JSONL, the same file the embedded loop writes), `policy.ts` (`acp.enabled`, `acp.dispatch.enabled`, `allowedAgents`, `isAcpConfiguredAgent`). The bundled backend is `extensions/antigravity` (Google Antigravity's `agy acp` on the user's own sign-in — the Orca route). The OpenClaw-era `src/acp/client.ts` and `extensions/*/cli-backend.ts` stay as they are: not templates, not removed. Overview: `docs/tools/acp-agents.md`.
- **`src/commands/migrate.ts`** — `kaijibot migrate` CLI command
- **`extensions/`** — bundled plugins. Ground-truth categories as of the current tree:
  - **Channels — first-class** (own package, project focus, China-oriented): **feishu**, **wechat**. These are the ONLY two channels with source code in this repo.
  - **Channels — upstream reference only (NO bundled code)**: discord, googlechat, irc, line, matrix, mattermost, nextcloud-talk, nostr, qa-matrix, qqbot, signal, slack, synology-chat, telegram, tlon, twitch, zalo, zalouser, bluebubbles, imessage, msteams, whatsapp. These channels exist in the upstream OpenClaw project but have **no source code, no package.json, and no git tracking** in KaijiBot. Their `docs/channels/*.md` pages are preserved as upstream-reference only (each carries an explicit "not supported" banner) and archived under `docs/archive/channels/`.
  - **LLM providers (~47)**: **zai** (default/recommended), deepseek, qwen, moonshot, minimax, alibaba (qianfan), anthropic, anthropic-vertex, google, openai, openrouter, mistral, groq, together, fireworks, stepfun, volcengine/byteplus, xai, ollama, lmstudio, vllm, sglang, litellm, huggingface, nvidia, cerebras, runway, venice, chutes, kilocode, kimi-coding, gradium, vydra, opencode, opencode-go, microsoft-foundry, copilot-proxy, github-copilot, arcee, cloudflare-ai-gateway, vercel-ai-gateway, qianfan, xiaomi, open-prose, deepinfra
  - **Web search**: exa, tavily, perplexity, firecrawl (search + scrape tools + web_fetch fallback)
  - **Vendor agents (ACP backends)**: **antigravity** — the only backend with source in this repo (Google Antigravity's `agy`, driven over `agy acp` on the user's own sign-in and subscription quota; config `command` / `geminiDir` / `agyHome` / `fullAccess`). Upstream's `acpx` multi-harness plugin is not bundled and not verified.
  - **Core/media/memory/other**: browser, memory-core, memory-lancedb, knowledge-wiki, speech-core, talk-voice, media-understanding-core, image-generation-core, diffs, llm-task, webhooks, kindle-portal, openshell, device-pair, sherpa-speech, microsoft (Azure speech via node-edge-tts)
- **`packages/`** — shared packages: plugin-sdk, plugin-package-contract, memory-host-sdk
- **`skills/`** — 23 skills (github, gh-issues, weather, summarize, coding-agent, mcporter, skill-creator, session-logs, healthcheck, notion, obsidian, canvas, nano-pdf, taskflow, taskflow-inbox-triage, clawhub, video-frames, gifgrep, node-connect, blogwatcher, sherpa-onnx-tts, memory-organize, context-organize)
- **`ui/`** — web control UI
- **`docs/`** — documentation
- Tests: colocated `*.test.ts`; e2e: `*.e2e.test.ts`

## Build, Test, and Development Commands

- Runtime baseline: **Node 22+** (Node 24 recommended). Also supports Bun for TypeScript execution.
- Install deps: `pnpm install`
- If deps are missing (`node_modules` missing, `vitest not found`), run `pnpm install` once, then rerun the command.
- Build: `pnpm build` (tsdown)
- TypeScript check: `pnpm tsgo`
- Lint + typecheck: `pnpm check` (runs tsgo + oxlint + boundary checks)
- Format check: `pnpm format:check` (oxfmt --check)
- Format fix: `pnpm format` (oxfmt --write)
- Tests: `pnpm test` (vitest); coverage: `pnpm test:coverage`
- Scoped test: `pnpm test <path-or-filter>` (e.g. `pnpm test src/cognitive/persona/store.test.ts`)
- Run CLI in dev: `pnpm kaijibot ...` or `pnpm dev`
- **Deploy gateway (build + restart)**: `pnpm gw:deploy` — builds latest code, stops old gateway, starts new gateway in tmux session `gw`. Use this after any code change that needs to take effect in the running gateway.
- Live tests (real keys): `KAIJIBOT_LIVE_TEST=1 pnpm test:live` (KaijiBot-only) or `LIVE=1 pnpm test:live`
- Pre-commit hooks (optional): `prek install`. `.pre-commit-config.yaml` runs hygiene checks, detect-secrets, shellcheck, ruff, `pnpm audit --prod`, oxlint and oxfmt on staged files; it does not run `pnpm check`.
- Prefer Bun for script execution: `bun <file.ts>` / `bunx <tool>`.

## Docker

- `docker-compose.yml` runs the kaijibot-gateway service
- Default ports: 18789 (gateway), 18790 (bridge)
- Build: `docker build .`
- Config via env: `ZAI_API_KEY`, `KAIJIBOT_GATEWAY_TOKEN`, `KAIJIBOT_GATEWAY_PORT`, `KAIJIBOT_GATEWAY_BIND`
- Config dir mounted at `/home/node/.kaijibot`

## Architecture Boundaries

- **Cognitive layer** (`src/cognitive/`) is a self-contained module. It can be disabled via `cognitive.enabled: false` for a pure OpenClaw experience. It does NOT import from extensions.
- **Plugin SDK** (`src/plugin-sdk/*`) is the public contract extensions can import. Extensions must NOT import `src/**` directly.
- **Extensions** (`extensions/*`) are bundled plugins following the same boundary as third-party plugins. See `extensions/AGENTS.md` for boundary rules.
- **Channel boundary**: `src/channels/**` is core implementation. New seams go in Plugin SDK.
- **Provider boundary**: provider plugins own provider-specific behavior. Core owns the generic inference loop.
- **Gateway protocol** (`src/gateway/protocol/*`): protocol changes are contract changes; prefer additive evolution.
- Core must stay extension-agnostic. No hardcoded extension/provider/channel IDs in core. Known deliberate carve-out: `src/gateway/lark-cli-bootstrap.ts` (feishu/lark-cli env + profile + tool-disable bootstrap) must run before channel plugins load and needs `setRuntimeConfigSnapshot` + process-env mutation, neither of which the plugin-sdk exposes; migrate it into the feishu extension when the SDK grows a startup seam with config-mutation rights.
- Extension code imports from `kaijibot/plugin-sdk/*` plus local barrels (`./api.ts`, `./runtime-api.ts`).
- No relative imports that escape the current extension package root.
- See progressive disclosure in: `extensions/AGENTS.md`, `src/plugin-sdk/AGENTS.md`, `src/channels/AGENTS.md`, `src/plugins/AGENTS.md`, `src/gateway/protocol/AGENTS.md`
- **Plugin loading** has four registration modes (`KaijiBotPluginApi.registrationMode`):
  - `"cli-metadata"` — only CLI command descriptors are registered; no runtime side-effects. Used for fast CLI boot.
  - `"setup-only"` — channel plugins load setup surfaces only (used by setup/wizard flows with `includeSetupOnlyChannelPlugins`).
  - `"setup-runtime"` — channel plugins register setup surfaces at boot; full channel runtime registration is deferred until after the gateway listens.
  - `"full"` — full runtime registration including tools, gateway methods, hooks.
- **Plugin SDK** (`src/plugin-sdk/*`) exposes 241 subpath entrypoints (`kaijibot/plugin-sdk/*`). CI gates: `plugin-sdk:check-exports` verifies all subpath export keys; the API baseline (`src/plugin-sdk/api-baseline.ts`) additionally locks the full export surface of the documented high-traffic modules. The SDK alias map (`src/plugins/sdk-alias.ts`) resolves `kaijibot/plugin-sdk/*` to source TS (dev) or built `dist/plugin-sdk/*` artifacts (prod).

## Atomic File Writes

- **Canonical pattern**: use `writeTextAtomic(filePath, content, options?)` / `writeJsonAtomic(filePath, value, options?)` from `src/infra/json-files.ts` for all persistent file writes. These create temp files in the target's same directory (avoiding EXDEV across filesystems), handle Windows EPERM/EEXIST via `replaceFileWithWindowsFallback`, and ensure dir creation.
- **Do NOT** use the old `tmpdir() + writeFile + rename` pattern — `tmpdir()` may be on a different filesystem causing `rename()` to fail with EXDEV.
- `writeJsonAtomic` uses `JSON.stringify(value, null, 2)` internally (2-space indent). Options: `{ mode?, trailingNewline?, ensureDirMode? }`.
- `writeTextAtomic` options: `{ mode?, ensureDirMode?, appendTrailingNewline? }`. Default mode `0o600`.

## End-to-End Message Flow

```
User sends message in Feishu
  → extensions/feishu/src/bot.ts (event decode, dedup, mention gating)
  → gateway ingress (src/gateway/server-methods/chat.ts)
  → src/auto-reply/dispatch.ts (dispatchInboundMessage)
    → allowlist check → command detection → session routing
    → src/auto-reply/reply/get-reply-run.ts (runPreparedReply)
      → src/cognitive/context-writer.ts (injects: mode + persona + corrections + evolution)
      → src/agents/pi-embedded-runner/run.ts (agent loop: LLM streaming + tool execution)
        → provider plugin (zai) → LLM API
        → tool execution (feishu docs, memory, browser, etc.)
        → post-turn: evaluateHardTrigger (minToolCalls tools, default 6 → evolution signal; the heartbeat that
          follows judges: a skill, or silence with a record in the evolution audit log)
        → session-memory hook (summary + correction extraction)
      → ReplyDispatcher → channel.outbound → Feishu API
```

A conversation switched to a vendor's agent (`/model antigravity/<id>`, backend `antigravity`) — the same ingress:

```
message → src/auto-reply/dispatch.ts → the dispatcher's `reply_dispatch` hook → tryDispatchAcpReply (src/auto-reply/reply/dispatch-acp.ts)
  → the conversation's own choice first (resolveAcpConversation: switched / the embedded loop's)
  → KaijiBot's commands are never prompts: `/acp …` and `/model …` go to the command layer (dispatch-acp-command-bypass.ts);
    `/new` is answered by the dispatch itself — KaijiBot's session reset as the embedded path does it, the vendor's session
    closed and replaced, the model kept (dispatch-acp-reset.ts)
  → the first message starts the session with the identity (session-identity.ts — the same project-context layers
    buildAgentSystemPrompt builds) in the bot's workspace
  → the turn prompt = inbound envelope + per-turn cognitive context (cognitive-turn-context.ts, the builder the embedded
    path uses too) + the conversation before the move when the conversation just came here (handover-excerpt.ts, once,
    `## Conversation So Far`, taken off every display surface by stripPerTurnContext) + the user's words
  → manager.runTurn → extensions/antigravity → `agy acp` (a permission request → the gateway's approvals, or `fullAccess`)
  → the turn is written to the session JSONL by turn-transcript.ts (provider = the backend, the model as agy states it, usage)
  → after the turn: src/cognitive/entry/after-turn.ts (the same write-back the embedded loop does)

The Control UI's model picker has three levels since 2027-01-02 (智能体 → 提供商 → 模型, `.goal/SPEC-model-picker-vendor.md`): `Antigravity` is an agent beside `KaijiBot`. Opening it reads the account's models for the conversation without moving it (`acp.backend.models` — `src/acp/control-plane/backend-models.ts`: the live session, a ten-minute reading, or a probe session that is closed again with its state discarded, unless the conversation moved onto the vendor meanwhile), and a pick sends `/model <vendor>/<model>` through `chat.send` — the one path whose acknowledgement row the next turn's handover excerpt is read against; a live switched session switches through `acp.session.model`, and the way back is the command too, which releases the session (`sessions.patch` does not). A bot defaults to KaijiBot's own models only: the bot page's 模型 tab has no 「默认运行在」 (it stood there for one day, 2027-01-02, and wrote `agents.list[].runtime`; the operator ended it — `.goal/SPEC-acp-boundary.md`).
```

Models on that path: `/acp model` lists the account's models and switches the live session; `/model antigravity/<id>` moves any one-interlocutor conversation to the vendor from a bot of the embedded loop too; `/model <provider>/<model>` of a model of KaijiBot's own takes it back (the vendor's session released, the embedded loop reads the same transcript). The transcript is the one record; nothing is summarized by a model. Heartbeats go through the same hook (`heartbeat-reply.ts`). Acceptance: `docs/ACCEPTANCE.md` §11, §12.

Async pipelines (not triggered by user messages):

- **Proactive insights**: scheduler events (timer/persona-change/info-scan) → PRISM gate → search → identify → resolve → LLM generates insight → deliver via Feishu
- **Memory consolidation**: cron `0 3 * * *` → scan session files → LLM extract → Jaccard dedup → route to PersonaStore/FragmentStore/CorrectionStore + MEMORY.md inline sections
- **Skill evolution**: heartbeat triggers agent turn on evolution signal → Agent decides whether to create a skill

## Cognitive System Architecture

### Identity Resolution

The cognitive system identifies users through a single unified function: `resolveCognitiveUserId(sessionKey?, senderId?)` in `src/cognitive/identity.ts`. Channel-agnostic — no `ou_` prefix check, works with feishu, wechat, and any future channel.

**Resolution rules (priority order):**

1. `senderId` present (conversation-time path) → `resolveOperatorSenderId(senderId) ?? senderId`
2. `sessionKey` tail === `"main"` → `OPERATOR_USER_ID` (`"operator"`)
3. Group session without `:sender:` → `null` (tail is a group ID, not a user ID)
4. Otherwise → tail returned as-is (any format: `ou_xxx`, `wx_xxx`, etc.)

**Operator identity and Control UI users:** the Control UI can speak for more than one name (`gateway.controlUi.multiUser`, default `true`; registry `users.json` in the state dir, `src/gateway/ui-users.ts`, methods `ui.users.list/create/rename/remove` in `src/gateway/server-methods/ui-users.ts`). The first registry entry is the legacy operator identity (`id: "operator"`, name `Operator`, renamable, not removable) — its data is the files the operator always had. A new name's id is the slug of the name (`userIdForName`); names whose slug is a session-key keyword (`main`, `topic`, `thread`, `heartbeat`) are refused at creation (`INVALID_NAME`). The connection names its user at the handshake (`connect.params.user.id`, `src/gateway/server/ws-connection/message-handler.ts`: absent or `operator` = legacy identity, a registered id = that user, an unknown id refuses the connect with `UNKNOWN_USER`), and `hello-ok` echoes `user { id, name, legacy? }`. `chat.send` sends `SenderId = user.id` and `SenderName`/`SenderUsername = user.name` (`src/gateway/server-methods/chat.ts:1951-1955`), so the cognitive layer reads each user's persona/corrections per `(agentId, userId)` and the model's sender block names them. A named user's main conversation is `agent:<bot>:ui:<id>` (the tail resolves to the user id); the legacy operator keeps `agent:<bot>:main` (tail `main` → `operator`). TUI and the native apps (macOS/iOS/Android) connect without a `user` and stay the operator identity; the Android launcher needs no Kotlin change for multi-user (its WebView keeps the page's `localStorage["kaijibot.uiUser"]` per gateway origin and seeds only its own device-identity key). `findSessionKeyForUserId` (`src/gateway/cognitive-delivery.ts`) prefers `agent:<bot>:ui:<id>` for a non-operator user before the direct key and suffix loops; the `:main` fallback stays operator-only. The Control UI entrance asks 「谁在用？」 / "Who's using KaijiBot?" when more than one name is registered and remembers the pick in `localStorage["kaijibot.uiUser"]`; the top bar's user menu stands whenever the gateway named a user — one name too, since the first other name is added from it (`ui/src/app/UserMenu.tsx`; until 2026-12-31 it stood behind "more than one name" and a fresh install could add none). The cognitive page opens on the current user. Each user has a fully isolated cognitive profile per agent. Details: `docs/web/control-ui.md` "Control UI users (multi-user)", `docs/gateway/protocol.md` "Control UI user registry", `docs/ACCEPTANCE.md` §10.

**dmScope adaptive:** `resolveEffectiveDmScope(cfg)` in `src/routing/session-key.ts` automatically promotes `dmScope` from `"main"` to `"per-peer"` when any channel has credentials configured. This ensures per-user session isolation without requiring manual configuration. Explicit dmScope settings are always respected.

**All cognitive subsystems use the same storage dimensions:**

- Persona/Correction/Evolution/Fragments: `cognitive/{subsystem}/{agentId}/{userId}.json` — agent × user isolation
- Skills/Memory: workspace-isolated (per-agent, no userId dimension)
- AuditLog/Effectiveness: global

**Store concurrency:** PersonaStore, CorrectionStore, and FragmentStore all wrap writes in per-`(agentId, userId)` `createAsyncLock` (from `src/infra/json-files.ts`). Use `PersonaStore.update(agentId, userId, mutator)` for atomic load → mutate → save; avoid external `load()` + `save()` pairs (they leave a race window between load and save). CorrectionStore and FragmentStore lock internally — callers don't need to do anything special.

### Proactive Insight Pipeline

```
Event Sources (timer / persona_change / info_scan)
  → ProactiveScheduler.processEvent(userId, event)
    → pending-delivery retry (daily-budget bound, at most one timer retry)
    → ledger lazy transition: last send unanswered → U+1 (exactly once per send)
    → lexicographic routing:
        U ≥ ledger cap (3; 2 for low trust) → silence (hard veto, no offsets)
        user active within 24h → normal cadence path:
          daily budget (maxDailyInsights, default 2/UTC-day)
            → stochastic hazard spacing (1h floor, hazard→1 at floor+F; conversational bypass for persona_change while user active <2h)
              → computeGradedGate() [momentum × ledger-decay × eventFactor …]
        else → re-engagement budget ONLY (mutual silence >10d, attempt cooldown 14d, p=0.6, consumes a ledger slot)
      → search() [scan opportunities: cross-domain, domain depth, exploration]
        → scanExploration: mode selection deferred to resolve() via banditWeightedSelect
            modeCandidates: ["pattern", "surprise", "extend"]
            resolve() calls selectMode() → banditWeightedSelect() with BASE_WEIGHTS (pattern:0.3, surprise:0.4, extend:0.3)
        → identify() [pick best by pAct, with domain cooldown + type cooldown]
      → applyEpsilonGreedy() [with probability ε, promote one exploration candidate to front]
        → resolve loop tries candidates in order (promoted exploration first if triggered)
          → resolve():
              pattern mode: load fragments+clusters → if no clusters, fall back to knowledge path (never wastes the event)
                else buildPatternInsightPrompt → generateInsightCandidatesLLM(mode="pattern") → verification ON by default (cognitive.insight.patternVerification, contradicting candidates dropped)
              knowledge mode (surprise/extend):
                1. generateInsightCandidatesLLM — LLM generates from TypedInsights (getFilteredInsights, excludes ephemeral) + fragments + web search results
                2. pickPromptVariant — Thompson Sampling selects prompt variant from feedbackProfile.topicBandits
                3. CONTRASTIVE_INSTRUCTION — past insights injected, LLM must generate contrastively different content
                4. critiqueInsightWithLLM → refineInsightWithLLM — self-refine loop (critique→rewrite, up to 2 quality retries, early exit at score ≥ 0.85)
                5. checkSemanticNoveltyWithLLM — freshness gate (gated by cognitive.insight.llmFreshnessCheck, default on)
                6. verifyInsightWithLLM — LLM-as-judge verification (sources present = verified)
              candidate-level domain dedup (bypassed for re-engagement check-ins)
            → safety-net trigram dedup → onInsightReady callback → bumpDailySend → resolveCognitiveDeliveryTarget → deliverOutboundPayloads → user receives message
```

**Unified Pipeline (knowledge + pattern modes):**

- **Knowledge mode** (`generateInsightCandidatesLLM`): LLM generates insight candidates from TypedInsights + cognitive fragments + web search results. `getFilteredInsights()` selects up to N insights per domain, excluding `ephemeral` insights (legacy `tool_config`/`contextual_fact` values migrate to `ephemeral`). Uses `DIVERSE_FEW_SHOT_SETS` (4 sets × 2 examples) with `DIVERSITY_INSTRUCTION` to avoid formulaic output. `pickPromptVariant` selects prompt variant via Thompson Sampling from `feedbackProfile.topicBandits`. `CONTRASTIVE_INSTRUCTION` ensures each insight differs from past insights. Surprise mode uses `inferSearchStrategy` for web search queries (web results serve as supporting evidence, not primary content). After generation: `critiqueInsightWithLLM` → `refineInsightWithLLM` self-refine loop, up to 2 quality retries with early exit at score ≥ 0.85 → `checkSemanticNoveltyWithLLM` freshness gate (default on, `cognitive.insight.llmFreshnessCheck`) → `verifyInsightWithLLM` verification.
- **Pattern mode** (`buildPatternInsightPrompt`): Fragment clusters loaded from `FragmentStore` → top fragments by strength → `PATTERN_PROMPT_FRAMES` (4 behavioral observation frames, randomly selected) → LLM generates behavioral insight about the user's thinking patterns. Also uses `pickPromptVariant` for Thompson Sampling prompt selection and `CONTRASTIVE_INSTRUCTION` for dedup. No web search. LLM verification runs by default (`cognitive.insight.patternVerification`, default true) and drops contradicting candidates; disable it to get partial-status insights only.
- **Mode routing**: `scanExploration()` creates exploration opportunities with `modeCandidates: ["pattern", "surprise", "extend"]`. Mode selection is deferred to `resolve()` which calls `selectMode()` → `banditWeightedSelect()` using `BASE_WEIGHTS` (pattern:0.3, surprise:0.4, extend:0.3) with a 30% probability floor (`BASE_PROBABILITY_FLOOR=0.3`) to prevent starvation. The actual resolved mode is propagated via `InsightCandidate.resolvedMode`.

**Delivery Pacing & Social Ledger (human cadence):**

- **Social ledger** (`consecutiveNoResponses`, U): one lazy increment per unanswered send (deduped via `lastNoResponseAt`); cleared to zero on ANY user message (`curator.mergeExtraction` → `resetNoResponseStreak`). Hard veto at U≥3 (U≥2 when trust <0.7). g(U) = {1.0, 0.45, 0.12} geometric decay inside `computeTimeFactor`.
- **Momentum** replaces the cadence gaussian: user active ≤0.5h→1.3, 2h→1.0, 24h→0.85, >24h→0 (normal cadence path closed; only the re-engagement budget may reach such users).
- **Daily budget** (`delivery-pacing.ts`): hard cap `maxDailyInsights` (default 2) per user per UTC day, self-resetting via `dailySendAnchorDay`/`dailySendCount`; pending retries are also bound. `bumpDailySend` is called at both delivery confirmation points.
- **Stochastic hazard spacing**: replaces deterministic interval floors (which made rhythm metronomic). 1h absolute floor; P(send) rises linearly to 1 at floor + F (replied since send) or floor + 2F (unanswered); per-event seeded roll. Conversational bypass: `persona_change` while user active <2h skips the roll.
- **Re-engagement budget** (`re-engagement.ts`): the ONLY channel for users silent >24h. Mutual silence >10d, attempt cooldown 14d, p=0.6, capped by the ledger. Check-ins bypass the domain freshness window (stale dedup constraints must not veto a greeting); content dedup still applies.
- **Event factors**: persona_change 0.9 ≫ info_scan 0.7 ≫ timer 0.3 ("saw something that reminded me" ≫ bare clock tick). `dormant` lifecycle factor is 1.5 (contacted LESS), never a boost.
- **Invariant tests** (`human-cadence.sim.test.ts`): 4 user-persona scenarios (responsive/sometimes/ignore-all/dormant) + 2 math invariants (pAct monotone non-increasing in U; reply → recovery within one cycle). ignore-all converges to ≤3 sends/30d; dormant < responsive; ≤2/day cap holds.
- **Implicit feedback** (`feedback/collector.ts`): reply-quality classification (engaged/normal/dismissive) attributes a reply within 48h of a send to the insight's domain bandits (±0.5/±0.4) and nudges `optimalFrequencyHours`; gated by `cognitive.feedback.implicitFeedback` (default true).

**Scheduler Diversification:**

- `identify()` applies domain cooldown: `Math.pow(0.5, overlapCount)` for domains overlapping with recent insights.
- Fatigued domains (≥2 appearances in last 5) are filtered out entirely before selection.
- Starvation boost: domains absent from last 8 insights get 1.5× bonus.
- `scanCrossDomain` uses 1-hop and 2-hop connections from the domain graph. Falls back to `semanticDistance()` to find the most distant user-domain pair when both produce zero results.
- `scanDomainDepth` filters out recently targeted domains, falls back to all depth-3+ domains when none remain.

**Persona TypedInsight System:**

- `InsightCategory`: 2 categories — `durable`, `ephemeral` (the legacy 6-category model — domain_knowledge, behavioral_pattern, stated_preference, tool_config, contextual_fact, goal_or_aspiration — was collapsed in c92316b037; old persisted values are migrated at load via `migrateInsightCategory` / `LEGACY_CATEGORY_MAP` in `curator.ts`)
- `TypedInsight`: each insight carries `category`, `confidence`, `source` (explicit/inferred/observed), `evidenceCount`, `halfLifeDays` (category-aware), `firstObserved`, `lastReinforced`
- `HALF_LIFE_BY_CATEGORY`: { durable: 30d, ephemeral: 7d }
- `InterestPhase` lifecycle: emergent → stable → declining → dormant → revived, tracked via `computeInterestPhase()` in `curator.ts`
- `mergeTypedInsights`: deduplication by semantic similarity + category merge with evidence accumulation
- `getFilteredInsights`: filters out `ephemeral` insights from insight consumption (not useful for insight generation)
- `displayName`: synced from `coreTraits["称呼"]` to `identity.displayName` by curator
- Dynamic domain discovery: `llm-extractor.ts` uses LLM to discover new domains from conversations — no hardcoded keyword tables

### Self-Evolution Pipeline

Agent-driven architecture: code only counts tool calls (the threshold `cognitive.evolution.minToolCalls`, default 6 — a noise filter), the Agent decides everything else. The operator's rule of 2027-01-02: worth a skill → make it and tell the user; not worth it → tell no one, but leave a record.

```
Agent turn completes (tool calls ≥ cognitive.evolution.minToolCalls, default 6)
  → after-turn.ts → hard-trigger.ts: evaluateHardTrigger()
    → resolveUserIdFromSession()
    → below the threshold → nothing (log.debug); otherwise:
    → buildEvolutionSignal(toolCalls, uniqueTools, duration)
    → enqueueSystemEvent("[Evolution Signal]...", { sessionKey })
    → requestHeartbeatNow({ reason: "cognitive-evolution", sessionKey })
      → heartbeat-runner triggers agent turn
        → Agent sees the signal's counts and the conversation's context
        → Agent decides:
            Worth it → calls evaluate_skill_evolution → generateSkillDraftLLM → tells user what was created
            Not worth it, or no evolution tools (a vendor's agent) → HEARTBEAT_OK → silence
              → the runner writes evolution_signal_dismissed (outcome skipped) to the evolution audit log
```

The evolution heartbeat's prompt (`src/infra/heartbeat-events-filter.ts`) asks for `HEARTBEAT_OK` when the pattern is not worth a skill and when the agent has none of the evolution tools (a turn that runs on a vendor's agent), and the runner treats that token as silence. Until 2027-01-02 the prompt demanded a natural-language reply in every case, and on a vendor's agent — whose own tool calls (reading files, searching the web) raise the signal on nearly every substantive answer — that put an 「评估了，不值得保存」 message after each one; heartbeats of a switched conversation follow the conversation by the operator's decision, so the silence is what keeps that path quiet (`.goal/SPEC-acp-boundary.md`).

**No code-level gating**: No complexity score threshold, no cooldown, no daily cap, no rate limit. The only code-level filter is the tool-call count against `cognitive.evolution.minToolCalls` (default 6; three until 2027-01-02, which raised the signal on nearly every substantive answer — the leaf module `src/cognitive/evolution/min-tool-calls.ts` is the one place the threshold is read: the hard trigger, the after-turn entry and the embedded runner's own look). The Agent receives `recentSuggestions` (last 48h records with domain, skillName, hoursAgo, userResponse) as context and makes its own decision about frequency and worthiness.

**Hard-trigger detection** (`src/cognitive/evolution/hard-trigger.ts`):

- Called from `src/cognitive/entry/after-turn.ts` (the embedded loop's post-turn site and every ACP turn site) after the turn
- Skips non-user/non-manual triggers
- Requires `cognitive.evolution.minToolCalls` tool calls in the turn (default 6; noise filter only)
- Resolves userId from sessionKey or senderId
- Collects tool error profile as optional signal context (not used for any decision)
- Does NOT call `EvolutionEngine.evaluate()` — no code-level complexity gating

**Draft generation** (`src/cognitive/evolution/llm-draft-generator.ts`): the model's answer is read by its keys (`readSkillDraft`), not by fences and dashes — on the live endpoint the frontmatter arrives in a ```yaml fence, without its closing `---`, with the fence closed between `name`and`description`, or after false starts (glm-5.3-flash follows the embedded spec's fenced examples; nine of fourteen answers to one task, 2026-12-29, the verbatim nine in `test-fixtures/llm-draft-answers-2026-12-29.json`), and until that day every one of them was replaced by the rule-based draft. A missing `name`or`description`is filled from that draft; a missing body or triggers is not. A call that fails fast (a rate limit) or an answer that cannot be read gets one retry; the rule-based draft stands in only after that, with a`warn`naming the reason. The prompt asks for plain text and the heading written exactly as`## Triggers`(the reader also takes`触发条件`/`触发词`/`触发短语`).

**Agent tools**:

- `evaluate_skill_evolution` — always generates a skill draft when called; returns suggestionText + bodyMarkdown + recentSuggestions + complexityScore (as reference info, not a gate)
- `patch_skill` — text replace or LLM-guided patch on existing skills
- `delete_skill` — permanently delete a skill (requires confirm: true)
- `manage_archived_skills` — list and recover archived skills
- **Quality gate**: generated skills are evaluated by LLM-as-judge (4 dimensions, threshold 0.7) with up to 2 refine-retry loops before persistence
- **Independent reviewer**: after save, fresh-context LLM review runs async and logs to AuditLog
- **Effectiveness tracking**: post-skill-use tool count delta measured against domain baseline

**Skill lifecycle**:

- Before creation: `engine.checkBeforeGenerate()` → `lifecycle.checkDuplicate()` → suggest updating if similar exists
- After creation: frontmatter tracks `createdAt`/`lastUsedAt`/`usageCount`
- `touchSkill()` per use → `removeStale(30)` cleans skills unused 30+ days with 0 usage

### Correction Self-Evolution Pipeline

Dual-path correction detection with system prompt injection:

```
Path A: Agent self-report          Path B: Post-session extraction
  Agent calls record_correction      /new or /reset triggered
  (provenance: "self")               → hasCorrectionSignals() regex pre-screen
         ↓                           → extractCorrectionsFromTranscript() LLM call
         ↓                           (provenance: "user")
         ↓                                    ↓
         CorrectionStore.addOrReinforce(userId, record)
           → findSimilar() Jaccard ≥ 0.6 + same domain → reinforce existing
           → else → add new record (max 50 per user, TTL 90 days)
                ↓
         Next conversation: get-reply-run loads listActive(userId)
                ↓
         context-writer → formatCorrectionsPrompt (top 15, sorted by reinforcedCount)
                ↓
         "## Known Corrections" injected into system prompt
```

**CorrectionStore** (`src/cognitive/correction/store.ts`):

- `addOrReinforce(userId, record)` — Jaccard dedup: same domain + mistake similarity > 0.6 → increment `reinforcedCount`
- `findSimilar(userId, domain, text)` — token-level Jaccard similarity
- `listActive(userId)` — returns records within TTL, sorted by `reinforcedCount` desc
- `removeStale()` — deletes records older than TTL
- Atomic file write to `~/.kaijibot/cognitive/corrections/{agentId}/{userId}.json`

**Agent tool**: `record_correction` — called when agent recognizes it made a mistake; returns `saved` or `reinforced` status

**Post-session extraction** (`src/cognitive/correction/extractor.ts`):

- `hasCorrectionSignals(transcript)` — regex pre-screen with ~60 Chinese/English/apology patterns covering direct correction (`搞错`/`wrong`), action-oriented (`改成`/`重做`), questioning tone (`怎么回事`/`为什么不`), problem identification (`有问题`/`出问题了`), and agent apology (`抱歉`/`sorry`); skips LLM call if no signals
- `extractCorrectionsFromTranscript(transcript, generateText)` — LLM extracts structured corrections; capped at 16K chars; uses `createStandaloneGenerateText` for single-turn LLM call

**System prompt injection** (`src/cognitive/correction/injector.ts`):

- `formatCorrectionsPrompt(corrections)` — sorts by `reinforcedCount` desc → `lastReinforced` desc; truncates to `MAX_INJECTED_CORRECTIONS` (15); formats as markdown section

### Key Integration Points

Insight delivery:

- `src/gateway/server.impl.ts` (cognitive section) — bootstraps ProactiveScheduler with shared FragmentStore, wires event sources and delivery
- `src/gateway/cognitive-delivery.ts` — resolves userId to session key for delivery routing
- `src/infra/heartbeat-reason.ts` — classifies `"cognitive-insight"` as `"wake"` kind to bypass HEARTBEAT.md gate
- `src/infra/heartbeat-runner.ts` — `hasCognitiveEvents` check for `shouldInspectPendingEvents`

Evolution (signal-driven via system events):

- `src/cognitive/evolution/hard-trigger.ts` — post-turn hook: counts the turn's tool calls against `cognitive.evolution.minToolCalls` (default 6; noise filter), enqueues [Evolution Signal]
- `src/agents/tools/evolution-suggest-tool.ts` — `evaluate_skill_evolution` agent tool (used when agent decides to act on signal)
- `src/agents/tools/evolution-patch-tool.ts` — `patch_skill` agent tool
- `src/cognitive/context-writer.ts` — injects "Skill Evolution" system prompt section when `evolutionEnabled`
- `src/auto-reply/reply/get-reply-run.ts` — passes `evolutionEnabled` to context-writer
- `src/infra/heartbeat-reason.ts` — classifies `"cognitive-evolution"` as `"wake"` kind to bypass HEARTBEAT.md gate

Shared:

- `src/agents/tools/cognitive-feedback-tool.ts` — agent tool for collecting explicit feedback
- `src/agents/system-prompt.ts` — injects cognitive mode prompt into agent system prompt

Correction (system prompt injection):

- `src/cognitive/correction/store.ts` — CorrectionStore: per-user persistence with Jaccard dedup
- `src/cognitive/correction/injector.ts` — formatCorrectionsPrompt: sorts + truncates + formats for system prompt
- `src/cognitive/correction/extractor.ts` — hasCorrectionSignals (regex pre-screen) + extractCorrectionsFromTranscript (LLM)
- `src/agents/tools/correction-report-tool.ts` — record_correction agent tool
- `src/cognitive/context-writer.ts` — injects "## Known Corrections" section when corrections exist
- `src/auto-reply/reply/get-reply-run.ts` — loads listActive corrections, passes to context-writer
- `src/hooks/bundled/session-memory/handler.ts` — post-session correction extraction (regex pre-screen → LLM → store)

### Session Memory

- `src/hooks/bundled/session-memory/handler.ts` — triggers on `command:new` / `command:reset` / `compaction:after`; generates structured summary via LLM, appends to daily `memory/YYYY-MM-DD.md` file, routes to topic files via `topicManager.appendEntry()`; updates MEMORY.md with topic pointer via `indexManager.updateSection()`, routes high-importance content to inline sections based on `summary.memoryType` (core/active; legacy user/feedback/reference → ⚡ Core Memory, project → 🔥 Active Context), then calls `rebalanceIndex()` to enforce 8KB budget; also runs post-session correction extraction (regex pre-screen → LLM → CorrectionStore). `extractUserIdFromSessionKey` extracts `ou_xxx` from feishu session keys for per-user correction storage.
- `src/hooks/bundled/session-memory/summary.ts` — `generateStructuredSummary` uses `createStandaloneGenerateText` (single-turn LLM call, 60s timeout) to produce `StructuredSummary` (summary, decisions, followups, topics, participants, topicSlug, memoryType); `memoryType` routes high-importance content to inline sections (⚡ Core Memory / 🔥 Active Context); preferred types: `core` → ⚡ Core Memory, `active` → 🔥 Active Context; legacy types still supported: `user`/`feedback`/`reference` → ⚡ Core Memory, `project` → 🔥 Active Context; transcript budget 16K chars; `formatSummaryAsMarkdown` outputs YAML frontmatter + structured sections
- `src/hooks/bundled/session-memory/transcript.ts` — `getRecentSessionContent` reads JSONL session files, extracts user/assistant text, strips feishu metadata (`Conversation info`/`Sender` JSON blocks + `ou_xxx:` prefix) via `stripMessageMetadata`; a stored user turn is reduced to the user's words before any model reads it (`storedUserWords`: the message id line and `ou_xxx:` prefix, then the sender/conversation JSON blocks, the per-turn context, the stamp and the trailing untrusted-context block; a named sender such as `张三: …` stays so a group transcript keeps who said what). Every path that hands a stored transcript to a model goes through `preprocessSessionTranscript`: the session summary and correction extraction (`handler.ts`), memory consolidation (the `readSessionFile` dep in `src/gateway/server.impl.ts`), the `session_transcript` tool, and the dialogue archive; `getRecentSessionContentWithResetFallback` falls back to `.reset.` archived files

### Memory Consolidation

- Replaces the old dreaming system. Scans session transcripts daily (cron `0 3 * * *`, configurable), extracts structured knowledge via LLM, routes to existing cognitive stores.
- `src/memory-host-sdk/consolidation.ts` — config types + defaults (`DEFAULT_MEMORY_CONSOLIDATION_ENABLED = true`, cron, concurrency, batchSize, lookbackDays)
- `src/memory-host-sdk/consolidation-userid.ts` — resolves session file → `ou_xxx` userId (sessions.json lookup, 60s TTL cache)
- `extensions/memory-core/src/consolidation.ts` — orchestrator: `runConsolidationForAgent` / `runConsolidationAllAgents`, per-user pipeline via `resolveUserIdForFile`
- `extensions/memory-core/src/consolidation-extract.ts` — LLM extraction + Jaccard dedup + conflict resolution
- `extensions/memory-core/src/consolidation-route.ts` — `routeToStores`: routes to PersonaStore/FragmentStore/CorrectionStore + high-confidence items (≥0.7, behavioral_pattern ≥0.8) to MEMORY.md inline sections + daily file append
- `extensions/memory-core/src/consolidation-types.ts` — `ExtractedItem`, `RouteItem`, `FileWithUserId`, `ConsolidationCheckpoint`, `ConsolidationResult`
- Category → inline section mapping: `domain_knowledge`/`stated_preference`/`behavioral_pattern` → ⚡ Core Memory; `goal_or_aspiration` → 🔥 Active Context
- Gateway bootstrap: `src/gateway/server.impl.ts` (~line 1882), uses `croner` Cron for scheduling
- All LLM/store deps injected as callbacks (no direct core imports from extensions)

### Memory Organization

- `skills/memory-organize/SKILL.md` — four-step organize flow: GC (MEMORY.md cleanup + dedup) → Deep scan (QMD sessions) → Tidy (`memory_tidy` full, now includes inline section dedup) → Final check (8KB budget)
- MEMORY.md structure: inline sections (⚡ Core Memory, 🔥 Active Context) for high-frequency content + flat `## Topic Pointers` list for topic file references; no `## Recent Sessions` (removed — redundant with daily files and topic pointers)
- MEMORY.md 8KB budget enforced by `rebalanceIndex()` in `memory-core/src/memory-index.ts` (`DEFAULT_MAX_BYTES = 8192`); the `memory-organize` skill instructs the LLM to aim for 4KB but the code-level hard limit is 8KB
- `addRecentSession()` is retained on `MemoryIndexManager` but no longer serialized — the hook uses `updateSection()` for topic pointers instead
- **Dedup**: Three systems maintain MEMORY.md inline sections — session-memory handler, consolidation, and `memory_save`. All use Jaccard similarity (≥0.8) for inline dedup. `memory_tidy full` includes `actionInlineDedup` (within-section + cross-topic inline↔topic dedup). `memory_save` adds date prefix and calls `rebalanceIndex()`. `relocateInlineToTopic` checks for existing similar content before appending.

## Coding Style

- TypeScript (ESM), strict typing. Avoid `any`.
- Formatting/linting: **Oxlint** and **Oxfmt** (not ESLint/Prettier).
- Never add `@ts-nocheck`. Fix root causes; only suppress when the rule cannot express correct intent, with an explanatory comment.
- `typescript/no-explicit-any` is enforced as error in Oxlint.
- Prefer `zod` or existing schema helpers at external boundaries (config, webhooks, CLI output, persisted JSON, third-party API responses).
- Prefer discriminated unions when parameter shape changes behavior.
- Prefer `Result<T, E>`-style outcomes and closed error-code unions for runtime decisions.
- Avoid `?? 0`, empty-string, empty-object, or magic-string sentinels.
- Dynamic import guardrail: do not mix `await import("x")` and static `import ... from "x"` for the same module. Use dedicated `*.runtime.ts` boundaries for lazy loading.
- Extension SDK self-import: inside an extension, do not import via `kaijibot/plugin-sdk/<extension>`. Use local barrels (`./api.ts`).
- Never share class behavior via prototype mutation. Use explicit inheritance/composition.
- Keep files under ~700 LOC (guideline). Extract helpers instead of "V2" copies.
- Use `createDefaultDeps` pattern for dependency injection.
- Written English: American spelling in code, comments, docs, UI strings.
- Naming: **KaijiBot** for product headings; `kaijibot` for CLI/package/paths/config keys.
- Nomenclature: use "plugin" / "plugins" in docs, UI, changelogs.
- Control UI short labels never wrap (status words, version numbers, chip values, tab labels): the label is `white-space: nowrap` and its flex item `flex: none`; what gives way at narrow widths is decided by a container query on the nearest container (details first, decoration next, ellipsis last). Text left in a shrinkable flex item breaks one character per line on a narrow phone (「已连/接」, 2026-12-25). The header's contract is `ui/src/app/topbar-layout.test.ts`; a new bar, chip or badge gets the same treatment and a check in a real browser at 320–480 px in both locales.
- The 系统 page reads one table and says things the way a person would (2027-01-01 review, `docs/web/control-ui.md` "The 系统 page"): `ui/src/features/system/system-sections.ts` holds the groups, the sections and the methods each calls (each section once in its group, 配置 and 控制台 folded under 高级) — a method belongs in a section's `SECTION_METHODS` or in `CONSOLE_ONLY` with a reason, or the coverage test fails. User-facing copy carries no config keys, no raw expressions and no file paths as labels: a schedule is said in words (`cron/schedule-text.ts`), a file is named for what it is with its path folded (`FilePath.tsx`), an empty state carries the way out, and the details column's method list sits behind a developer's disclosure. Interactive targets there are 36 px (`features/system/system-layout.test.ts` reads the stylesheet). The Chinese locale calls a bot 「机器人」 and a provider 「提供商」 everywhere, the console's method notes included — `ui/src/i18n/terminology.test.ts` fails on anything else.

## Testing Guidelines

- Framework: Vitest with V8 coverage thresholds (70%).
- Colocated `*.test.ts`; e2e in `*.e2e.test.ts`.
- Run `pnpm test` before pushing when touching logic.
- Write tests to clean up timers, env, globals, mocks, sockets, temp dirs, module state.
- **Test isolation**: every vitest config goes through `vitest/vitest.shared.config.ts`, which calls `isolateHomeDir()` (`test/helpers/test-home-isolation.ts`) in the main process before any worker starts — `HOME` and `USERPROFILE` point at a fresh temp dir, so `~/.kaijibot`, `~` paths and `os.homedir()` all resolve inside it; the scoped lanes' `test/setup-state-dir-isolation.ts` additionally sets `KAIJIBOT_STATE_DIR` per test environment. Tests never read or write the developer's real `~/.kaijibot`. A test that needs a home of its own sets `HOME` itself (it replaces the isolated home, never the real one). Do not move the redirect into a setup file: `os.homedir()` in a worker thread follows only the main thread's environment. Exceptions by design: live runs (`KAIJIBOT_LIVE_TEST=1`) keep the real home, and `KAIJIBOT_HOME`, `KAIJIBOT_STATE_DIR` or `KAIJIBOT_CONFIG_PATH` exported by the caller are honored — unset them to get isolation. Child processes inherit the temp home, so they see no shell profile and no global git config.
- **File isolation**: `resolveVitestIsolation` (`vitest/vitest.scoped-config.ts`) gives every test file its own module context, locally as on CI. The shared base config (`vitest/vitest.shared.config.ts`) is non-isolated for speed, but files that share a worker share its module cache: the first file to import a module bakes its mocks into it for every later file, so a file passes or fails by what ran before it, and a broken one waits out the 120 s timeout. Measured 2026-12-24: of 187 failing files in a local full run, 107 passed once files were isolated (gateway 83 → 12, infra 37 → 21, extensions 45 → 25), and the gateway lane went from hanging to ending in 54 s. All 12 full-suite shards and every scoped lane isolate by default; `KAIJIBOT_VITEST_ISOLATE=0` brings the shared-cache run back for a before/after comparison. Still non-isolated because they build on the base directly: the `cognitive`, `logging` and `e2e` lane configs and the root `vitest.config.ts` (`test:serial`).
- Test performance: avoid `vi.resetModules()` + `await import(...)` in `beforeEach` for heavy modules. Use `beforeAll` + mock resets.
- Prefer per-instance stubs over prototype mutation in tests.
- For scoped debugging: `pnpm test <path-or-filter>` (not raw `pnpm vitest run ...`).
- `KAIJIBOT_VITEST_MAX_WORKERS=1 pnpm test` for memory-constrained runs.
- Do not modify baseline, snapshot, or expected-failure files to silence failing checks without explicit approval.
- **Cognitive layer live tests** — after modifying `src/cognitive/evolution/` or `src/cognitive/insight/`, run the live quality tests to verify real LLM output. **Local-only by design — do NOT add CI workflows that require `ZAI_API_KEY`/`TAVILY_API_KEY` repo secrets (operator decision 2026.8.22):**
  - Evolution: `KAIJIBOT_LIVE_TEST=1 pnpm test src/cognitive/evolution/evolution-live-quality.test.ts`
  - Evolution E2E: `KAIJIBOT_LIVE_TEST=1 ZAI_API_KEY=$ZAI_API_KEY pnpm test src/cognitive/evolution/evolution-live-e2e.test.ts`
  - Insight: `KAIJIBOT_LIVE_TEST=1 ZAI_API_KEY=$ZAI_API_KEY TAVILY_API_KEY=$TAVILY_API_KEY pnpm test src/cognitive/insight/insight-live-quality.test.ts`
  - Pipeline eval (5-round dual pipeline): `KAIJIBOT_LIVE_TEST=1 ZAI_API_KEY=$ZAI_API_KEY TAVILY_API_KEY=$TAVILY_API_KEY pnpm test src/cognitive/insight/insight-pipeline-live-eval.test.ts`
  - These tests are excluded from normal `pnpm test` (`**/*.live.test.ts` in vitest exclude). They call real LLM and web search APIs. Skip if API keys are unavailable.
  - Correction: `KAIJIBOT_LIVE_TEST=1 pnpm test src/cognitive/correction/` (38 tests, unit only — no live LLM tests currently)
  - `evolution-live-quality` and `insight-live-quality` reach the endpoint through `test/helpers/eval/live-zai.ts`: HTTP 429, a 5xx, a dropped request or an empty answer is retried (2, 4, 8 s); another 4xx fails at once with the status and the API's message. The endpoint answers a burst with 429 (code 1302 — two of eight parallel calls on 2026-12-29), so the live suites are run one after another, never side by side. The insight suite reads answers with the engine's own `parseLLMInsights`. Last runs 2026-12-29, after the draft reader was fixed: evolution 5/5 twice in a row; the findings and every run are in `.goal/evidence/evolution-stability/`.
- `pnpm test` (full suite) uses a custom runner (`scripts/test-projects.mjs`) that spawns vitest as child processes. **stdout is empty except for the pnpm header**; test output goes to stderr. Judge success by exit code only — do not wait for stdout feedback. For targeted output, use `pnpm test <path-or-filter>`.
- Full-suite coverage: `pnpm test` runs only the 13 shards listed in `vitest/vitest.test-shards.mjs` (unit, boundary, bundled, runtime-config, plugin-sdk, acp, plugins, shared-core, extensions, gateway, commands, infra, hooks — the list mirrors `rootVitestProjects` in `vitest.config.ts`, and `src/scripts/test-projects.test.ts` fails when the two disagree). Test files outside those shards — `src/agents`, `src/auto-reply`, `src/cli`, `src/channels`, `src/cron`, `src/secrets`, `src/tasks` and the other scoped lanes — are **not run by `pnpm test` or CI** (measured 2026.11.24: 1,349 of 3,243 tracked test files, 41.6%); run them with a scoped invocation.
- Scoped lanes: `pnpm test <file-or-directory>` routes every `src/` family to its own lane config under `vitest/` (agents, auto-reply, cli, commands, gateway, infra, hooks, config, tasks, cron, secrets, process, acp, channels, contracts, media, media-understanding, tui, utils, plugin-sdk, …); a directory target routes the same as a test file inside it. `src/scripts/test-projects.test.ts` ("test-projects lane integrity") asserts that every routed lane config exists on disk. Every scoped lane isolates its files (see File isolation); `vitest.commands.config.ts`, `vitest.cli.config.ts` and `vitest.plugins.config.ts` pin `isolate: true` outright because their tests mutate registries and env. `vitest.commands.config.ts` is also wired into `rootVitestProjects` and `fullSuiteVitestShards`.
- Control UI tests: `ui/` is the React Control UI (built into `dist/control-ui`, served by the gateway by default). `pnpm test` with any path under `ui/` routes to `vitest/vitest.ui.config.ts` (jsdom; collects `.test.ts` and `.test.tsx`); `pnpm test:ui` runs the i18n check, the raw-window.open scan and the in-package vitest config. jsdom requires undici 7 while the repo pins undici 8 globally, so `pnpm.overrides` carries a scoped `"jsdom>undici": "7.30.1"` — keep it when touching overrides. The Control UI ships two languages only — English (`ui/src/i18n/locales/en.ts`, the source) and Chinese (`zh-CN.ts`), by operator decision 2026-12-22; new keys go into both files by hand, and `pnpm ui:i18n:check` fails when the two key sets differ.

## Auditing Default-Disabled Features

- When auditing which features default to disabled, grep patterns like `DEFAULT_.*ENABLED.*=.*false` and `?? false` across **all of `src/`** — not just `src/gateway/` or `src/cognitive/`. Feature defaults can live in cross-cutting modules like `src/memory-host-sdk/` that don't map 1:1 to a subsystem directory. Do not assume directory boundaries match feature module boundaries.

## Commit Guidelines

- Create commits with `scripts/committer "<msg>" <file...>` to keep staging scoped.
- Concise, action-oriented commit messages (e.g. `CLI: add verbose flag to send`).
- Group related changes; avoid bundling unrelated refactors.

## Release Process

- **Versioning**: `YYYY.M.DD` format (e.g. `2026.6.27`). Multiple releases on the same date append `-1`, `-2`, `-3` (e.g. `2026.6.27-1`, `2026.6.27-2`). Do NOT use future dates. Semver forbids leading zeros — `release.sh` auto-normalizes them (e.g. `2026.11.02` → `2026.11.2`) so the tag, package.json, npm version, and Release tarball name always agree; don't rely on npm's server-side cleanup.
- **One command**: `bash scripts/release.sh <version>` (e.g. `bash scripts/release.sh 2026.6.27-1`)
- **Bilingual release notes**: before releasing, write `docs/release-notes/v<version>.md` (EN "What's Changed" commit log + ZH "更新内容" summary). CI's `publish-tarball.yml` prefers that file for the GitHub Release body; without it, a git-log English list is generated (GitHub's `--generate-notes` only lists merged PRs and silently drops release.sh's direct-to-main commits). Never rely on `--generate-notes`.
- The script: bumps version → `pnpm build` (sanity gate) → `git commit` + `git tag` + `git push` to the GitHub remotes (`origin` and `github`; on this machine both are the same GitHub repo over SSH). It does NOT push the Gitee backup and does NOT publish to npm itself — push `gitee` by hand afterwards: `git push gitee main "v<version>"`.
- **npm publishing runs in CI via trusted publishing (OIDC)**: `.github/workflows/publish-tarball.yml` triggers on tag push (`v*`) and runs two parallel jobs — `publish-npm` (Node 24 / npm ≥ 11.5.1, `id-token: write`, `npm publish --ignore-scripts`) and `upload-tarball` (`npm pack`, uploads `kaijibot-<version>.tgz` to the corresponding GitHub Release). No npm token lives on the machine or in repo secrets.
- Prerequisite (one-time, completed 2026-08-15): trusted publisher registered on npmjs.com for `kaijibot` — org `Kaiji-Z`, repo `kaijibot`, workflow filename `publish-tarball.yml`, allowed action `npm publish`. First verified release: `v2026.8.15-3` (publish-npm job green, provenance signed and logged at sigstore logIndex 2477083775). Re-publishing an already-published version fails with E403 (versions are immutable) — same-date `-N` suffixes already handle this.
- Tarball is required for Android/Termux install (the install script downloads it from GitHub Releases instead of npmjs.org for China network reliability)
- Launcher APK: `.github/workflows/android-build.yml` triggers on `android/**` changes, builds APK with bundled Termux, uploads to `launcher` release tag
- Release guardrails: do not change version numbers without operator's explicit consent.

### Manual release (if `release.sh` is unavailable)

These gotchas are handled by `release.sh` automatically. If doing manual steps:

1. **`pnpm build` is mandatory before publishing** — `dist/` is not committed to git; npm package includes it. Without rebuild, published package has stale code.
2. **`npm publish --ignore-scripts` is mandatory** — the `prepack` script fails on Control UI build (non-fatal error exits with code 1). `--ignore-scripts` skips prepack.
3. **Prefer letting CI publish** (push the tag; trusted publishing handles auth). The package requires 2FA and disallows tokens (verified 2026-08-15: token publish is rejected with E403 at the auth layer), so local publish only works from an interactive `npm login` 2FA session.
4. **GitHub push uses SSH** — `git push github main` (remote `github` = `git@github.com:Kaiji-Z/kaijibot.git`; `origin` is the same GitHub repo over SSH). Never use HTTPS to github.com (port 443 unreachable from this machine).
5. **Gitee backup push uses SSH too** — `git push gitee main` (remote `gitee` = `git@gitee.com:kaiji1126/kaijibot.git`). `release.sh` does not push it; do it by hand after a release, with the tag.
6. **GitHub Release tarball is uploaded by CI**; if manually publishing, also run `npm pack --ignore-scripts` and upload the `.tgz` to the Release for that tag. Android install script depends on it.

## Prompt Cache Stability

- Any code assembling model/tool payloads from maps, sets, registries, plugin lists, or filesystem reads must make ordering deterministic before building the request.
- Do not rewrite older transcript/history bytes on every turn unless intentionally invalidating the cached prefix.
- For cache-sensitive changes, require a regression test proving turn-to-turn prefix stability.
- **Per-turn context is model-facing, never display-facing.** `withContextPrefix` (`src/auto-reply/reply/get-reply-run.ts`) puts the cognitive mode section, the corrections picked for the message, and (under `agents.defaults.loop.stableSystemPrompt`) the per-turn cognitive / onboarding / recalled-memory sections in front of the user's words in the stored turn. Every surface that shows a stored user turn strips it through `stripPerTurnContext` (`src/shared/per-turn-context.ts`) — the same strips the handover excerpt a vendor's agent is handed when a conversation moves to it (`## Conversation So Far`, `src/auto-reply/reply/handover-excerpt.ts`): gateway/CLI/TUI and the ACP session replay (`extractReplayChunks` in `src/acp/translator.ts`) via `stripInboundMetadata`, session titles / last-message previews / `sessions.preview` items via `stripEnvelopeFromMessage` (`src/gateway/session-utils.fs.ts`), the Control UI via `stripUserTurn` / `stripRowText` (`ui/src/domain/timeline.ts`). A new per-turn section needs its heading in `PER_TURN_CONTEXT_HEADINGS`; `src/shared/per-turn-context.test.ts` builds the real sections and fails on drift (the split of 2026-11-12 added the context without a stripper; a phone showed 「Current Mode: Hybrid」 as the user's own message on 2026-12-24). Apply it to user rows only — a reply may quote one of those headings. The transcripts handed to other models after the fact (session summary, consolidation, the transcript tool) are cleaned the same way in `src/hooks/bundled/session-memory/transcript.ts` (`storedUserWords`), and so is the turn the post-turn cognitive readers get the moment a user's turn ends — persona extraction and fragment collection (`postTurnWords` in `src/agents/pi-embedded-runner/run/attempt.post-turn-words.ts`; until 2026-12-29 they read the model's copy whole, a document's text and the sender block included). Not stripped: the heading-less group intro under `stableSystemPrompt` (there is no heading to know it by), and the agent's own conversation history inside a run — the context lives there by design.
- **System-event turns (heartbeat/evolution/cron) are model-facing too.** A heartbeat run is stored as ONE user row: the drained `System:` event block in front of the run's prompt, with the current-time line appended (`drainFormattedSystemEvents` + `prependEvents` + `appendCronStyleCurrentTimeLine`). The display rule lives in `stripSystemEventTurn` / `isInternalRunPrompt` (`src/shared/system-event-turn.ts`, shared by gateway and UI): a row that is nothing but the run prompt is hidden; a mixed row (queued events riding in front of real words) shows only the user's words. **Only a row that OPENS with a stamped event line (`System: [<time>] …`) is judged** — every other user row is a person's message whatever it says (a first cut that judged by words alone hid 「Read HEARTBEAT.md if it exists 这句提示词是什么意思」 and stripped a user's own `System:` line). The events stand in front of the WHOLE stored turn, so each surface's own envelope stripper (the UI's `stripUserTurn`, the gateway's `stripEnvelopeFromMessage`) runs on the body BEHIND the block through the `strip` callback — applied to the whole row first, its start-anchored patterns match nothing and the raw envelope stays on screen. The gateway's `chat.history` sanitize blanks a hidden run row IN PLACE (keeps the row's position with empty words — the Control UI's work timeline reads the turn boundary off it; removing it outright merged the two turns on reload and the first reply lost its block, time and spend, browser 2026-12-25) and rewrites mixed rows down to the user's words, session previews/titles skip these rows, and the Control UI's `conversationUserRow` (`ui/src/domain/timeline.ts`) judges the row itself (an empty user row is the gateway's blanked marker: no bubble, boundary kept) — the live `session.message` mirror arrives verbatim, and it leaked as a user bubble until 2026-12-25. `src/shared/system-event-turn.test.ts` pins the openers against the real prompt builders (a wording edit fails CI); when adding a new heartbeat prompt body, add its first line to `RUN_PROMPT_OPENERS`.
- **Assistant rows carry the reply's thinking level since 2026-12-25.** pi-ai leaves the level off the message it returns; `guardSessionManager({assistantThinkingLevel})` (attempt.ts's stream observer is the source) stamps it on new assistant rows at persistence, and the Control UI's reply-metadata ⓘ line reads it (`ui/src/domain/reply-meta.ts`; old rows simply omit the part). Usage/provider/model were already on the rows and survive `chat.history` sanitize (contract-pinned in `chat-sanitize.test.ts`). The line is PER REPLY, not per turn: `callsOfReply` (`ui/src/domain/work-block.ts`) takes a reply's own call plus the calls back to where the previous reply ended (a call that made tools is the same reply still working), so the evaluation reply after a hidden signal shows its own spend.
- **A session row's run status has three writers and one bound (2027-01-02).** A row's `status: "running"` is what the Control UI reads for 「在干活」. The gateway's chat path writes it off agent lifecycle events on a best effort (`src/gateway/session-lifecycle-state.ts`: skipped when the event carries no session key, an `error` held 15 s and cancelled by any later event of the run, failures swallowed) — an end that never arrived left a cron row `running` for three days across two restarts, and the bot card read 「在干活 · 已 3 天」. So: a cron job writes its own row (`markCronSessionRunStarted` / `markCronSessionRunEnded` in `src/cron/isolated-agent/run-session-state.ts` — `running` at pre-run; `done` / `failed` / `timeout` with `endedAt` and the run's own `runtimeMs` when `runCronIsolatedAgentTurn` returns, on every way out, a failed write never failing the job); the gateway closes what a previous process left `running` at boot, before any channel can start a run (`closeLeftoverRunningSessionsOnStartup` in `src/gateway/session-running-reconciliation.ts`, from `startGatewaySidecars`: every agent store, each leftover `killed` with the boot time as its end, a store read first and written only when it has one, `abortedLastRun` untouched, a store that cannot be settled a warning); and the Control UI stops believing a `running` row whose start is older than `STALE_RUNNING_ROW_MS` (2 h — twice the cron turn's 60-minute safety cutoff) unless it holds a run in flight (`runningRowBelieved` / `sessionBusy` in `ui/src/domain/bot-status.ts`, read by the bot state machine, the activity board and the session rail; judged by `startedAt`, not `updatedAt` — a daily job touches its row every day). Tests: `run.session-run-status.test.ts`, `session-running-reconciliation.test.ts`, `bot-status.test.ts`.

## Config and Environment

- Config lives in `~/.kaijibot/kaijibot.json`. CLI: `kaijibot config set <key> <value>`.
- **Adding a config key takes five edits**, and a hand-written config that sets an undeclared key under a strict section (`gateway` is one) fails to load as `INVALID_CONFIG` — a test that mocks `loadConfig` never sees it (2026-12-29, `gateway.attachments.documents`): declare it in the zod schema (`src/config/zod-schema*.ts`), add its label and help (`schema.labels.ts`, `schema.help.ts`), add the TS type (`types.*.ts`), then regenerate with `pnpm config:schema:gen` and `pnpm config:docs:gen` and commit the generated files (`src/config/schema.base.generated.ts`, `docs/.generated/config-baseline.{json,core.json,sha256}`). `pnpm check:ci` fails on drift. A regression test goes through `validateConfigObject` (`config.schema-regressions.test.ts`), the real path.
- Set model via `kaijibot config set agents.defaults.model.primary "<provider>/<model>"` (per-agent overrides under `agents.list.<id>.model`).
- Feishu channel config: `channels.feishu.appId`, `channels.feishu.appSecret`.
- Vendor agents (ACP): `acp.enabled` (default true), `acp.dispatch.enabled`, `acp.backend` (the fallback backend), `acp.allowedAgents`. A bot defaults to KaijiBot's own models; a conversation goes to a vendor's agent with `/model antigravity/<id>` and comes back with `/model <provider>/<model>`. `agents.list[].runtime` does not put a bot on a vendor's agent (ended 2027-01-02): the key stays what it was before, the defaults of a `bindings` entry of type acp (`backend` / `cwd`), and is not read for a conversation. The `antigravity` plugin's config: `command` (where agy is), `geminiDir` (its data folder), `agyHome` (the home agy is signed in under — the sign-in follows HOME, so a gateway under another home needs it; KaijiBot only starts agy under that home, it never reads or copies a credential), `fullAccess` (skip agy's permission checks; default off — every request goes to the operator through the approvals). Sign in with `agy login` or `/acp login`; check with `/acp doctor`.
- Cognitive config: `cognitive.enabled`, `cognitive.proactive.enabled`, `cognitive.proactive.minIntervalHours`, `cognitive.proactive.maxDailyInsights` (default 2, daily self-restraint cap), `cognitive.proactive.activeHours`
- Insight config: `cognitive.insight.engine` ("knowledge"/"pattern"/"unified", default "unified"; legacy aliases "v1"→"knowledge", "v2"→"pattern", "dual"→"unified"), `cognitive.proactive.epsilonGreedy` (0-1, default 0.2; probability of promoting exploration candidates to front of resolve loop; set to 0 to disable)
- Persona config: TypedInsight categories with `HALF_LIFE_BY_CATEGORY` decay; `InsightCategory` enum; `InterestPhase` lifecycle; dynamic domain discovery via LLM (no hardcoded keywords)
- Evolution config: `cognitive.evolution.enabled`, `cognitive.evolution.minToolCalls` (integer 1–100, default 6 — how many tool calls a turn needs to raise an evolution signal; a value that is not a usable integer falls back to 6). The fields `minComplexity`, `errorComplexityThreshold`, `clawhubEnabled`, `clawhubRegistry`, `clawhubAutoPublish` are deprecated, stripped at load time with a console warning, and have no effect (no production code reads them). Note: `minTrustScore` is a separate, live field in scheduler config (`cognitive.proactive`), not evolution config.
- Correction config: enabled by default when `cognitive.enabled` is true; no separate config key
- Documents as attachments: `gateway.attachments.documents` (default `true` since 2026-12-29; `false` drops a non-image attachment, as before). `chat.send` / `agent` read an attachment item marked `type: "document"` (plain text, Markdown, HTML, CSV, JSON, PDF, Word `.docx` and Excel `.xlsx` through `src/media/office-extract.ts` with `jszip`, no new dependency; ≤ 5,000,000 bytes decoded, ≤ 200,000 characters of text, ≤ 64 MiB unpacked per part) in `src/gateway/chat-attachment-document.ts` and hand the text to the model as an untrusted file block after the user's words, on any model; a file that cannot be read is `INVALID_REQUEST` naming the file. Items without `type` stay on the image path. The Control UI sends them since 2026-12-29 (stage 2 of `.goal/SPEC-docs-attachments.md`): the composer's `accept` takes the listed formats, a document stands as a card in the attachment strip (icon + name + size; `attachmentKind` in `ui/src/features/bot/composer/attachments.ts` judges by extension and trusts the browser's type only for a name without one) and `buildApiAttachments` emits one `{ type: "document", mimeType, fileName, content }` item a file. The user-facing line `[document attached: <name>]` is what the display surfaces show (`src/shared/attachment-markers.ts`). Protocol: `docs/gateway/protocol.md` "Attachments on `chat.send` and `agent`".
- dmScope adaptive: `session.dmScope` defaults to `"main"`, but automatically promotes to `"per-peer"` when any channel has credentials configured (feishu, wechat, etc.). Explicit settings are always respected.
- Consolidation config is the memory-core plugin config: `plugins.entries.memory-core.config.consolidation.enabled` (default `true`), `.cron` (default `0 3 * * *`), `.concurrency` (default 2), `.batchSize` (default 16000), `.lookbackDays` (default 7; `0` scans every transcript), `.timezone`, `.verboseLogging`, `.wiki.*`. The core `memory` config has no `consolidation` block (the config validator rejects it).
- Correction data stored at `~/.kaijibot/cognitive/corrections/{agentId}/{userId}.json`. Schema: CorrectionStoreData with records array, each CorrectionRecord has id, domain, trigger, mistake, correction, provenance, reinforcedCount, createdAt, lastReinforced.
- Web search: `EXA_API_KEY` / `TAVILY_API_KEY` env vars or scoped credentials in config
- Local speech (sherpa-speech extension): runtime + models live in `~/.kaijibot/sherpa-speech/` (auto-downloaded at gateway boot; set `SHERPA_ONNX_AUTO_DOWNLOAD=0` to opt out, `SHERPA_ONNX_ASR_MODEL=sense-voice|whisper-turbo` to pick the ASR model, `SHERPA_ONNX_RUNTIME_DIR` to point at an existing sherpa-onnx install, `SHERPA_ONNX_DOWNLOAD_MIRROR=<url-prefix>` for GitHub-release mirrors). Gateway RPC: `stt.transcribe` (base64 audio → text), `tts.convert` accepts `includeAudio: true` to inline base64 audio for the Control UI read-aloud. Termux install: `scripts/install-sherpa-onnx-termux.sh`.
- Env-source precedence: process env → `./.env` → `~/.kaijibot/.env` → `kaijibot.json` env block.
- Credentials stored at `~/.kaijibot/credentials/`.
- Persona data stored at `~/.kaijibot/cognitive/persona/{agentId}/{userId}.json` (per-agent subdirectory). Schema includes TypedInsights with category-aware decay and InterestPhase lifecycle per domain.
- Evolution records stored at `~/.kaijibot/cognitive/evolution/{agentId}/{userId}.json`; skills at `~/.kaijibot/skills/{name}/SKILL.md`.
- Evolution audit log at `~/.kaijibot/cognitive/evolution/audit.jsonl` (rotates at 5MB, keeps last 5 `audit-*.jsonl.rotated` archives). Since 2027-01-02 it also holds `operation: "evolution_signal_dismissed"` / `outcome: "skipped"` entries, one per evolution signal the agent let pass in silence (`src/cognitive/evolution/signal-record.ts`, written by the heartbeat runner — not the model — with the signal's words and the counts read off them in `metadata`); a skill the agent did make is the tool's own audit entry.
- Config clobber protection: writes to `kaijibot.json` that would shrink the file by >50% vs the last-known-good snapshot (when prior config had `gateway.mode` set) are refused with `ConfigClobberProtectionError`. Bypass via `KAIJIBOT_ALLOW_CONFIG_CLOBBER_SHRINK=1` env or `allowConfigClobberShrink: true` write option.
- Postinstall kill switches: `KAIJIBOT_DISABLE_BUNDLED_PLUGIN_POSTINSTALL=1` (skip all npm postinstall) and `KAIJIBOT_DISABLE_LARK_SKILLS_INSTALL=1` (skip lark-cli skills only).
- Never commit real phone numbers, API keys, or live config values.

## Upstream Relationship (Independent)

KaijiBot forked from [OpenClaw](https://github.com/openclaw/openclaw) in April 2026 and now **develops independently**. We no longer merge upstream automatically — the cognitive layer, memory rewrite, and China/Feishu focus have taken the project in a different direction.

**When (rarely) to look upstream:** only to research how a specific upstream bug was fixed, or to hand-port a concrete improvement. This is a manual, selective judgment call — never a blanket merge. There is no expectation that upstream changes flow in.

The upstream remotes are kept dormant for this occasional reference only:

```bash
# Reference only — do NOT merge into main.
git remote add upstream https://github.com/openclaw/openclaw      # GitHub
git remote add openclaw  https://gitee.com/kaiji1126/openclaw      # Gitee mirror (squash history)
```

If you do selectively port a fix, attribute it in the commit message (e.g. `port: <fix> from OpenClaw`). The cognitive layer (`src/cognitive/`) is unique to KaijiBot and never has an upstream counterpart.

## Collaboration / Safety Notes

- When working on a GitHub Issue or PR, print the full URL at the end of the task.
- **Vendor agents stay inside the vendor's terms**: drive the vendor's own agent through its supported client interface (`agy acp`) on the user's own sign-in — never read or copy agy's credential files, never call an Antigravity internal endpoint, never modify agy, never reuse a subscription's login state to call a model API. The code is checked for this. `src/acp/terms-red-line.test.ts` runs the pattern `daily-cloudcode-pa|cloudcode-pa\.googleapis|antigravity-cli/.*(token|credential)|\.credentials\.json` over `src/acp` and `extensions/antigravity` and must find nothing (a second vendor backend joins `ROOTS` there). The same pattern over all of `src` and `extensions` is a ratchet, `scripts/check-terms-red-line.mjs` (run by `pnpm check`): it counted 7 when it was written on 2027-01-02 — the OpenClaw-era google plugin's own OAuth client to Google's Code Assist endpoint, the quota read on that endpoint, a Claude CLI credentials path and that endpoint as test data — all in code the antigravity-quota goal was forbidden to touch. The operator authorized removing them: the test data took a reserved host (7 → 4), the google plugin's OAuth client left with its quota read (4 → 1 — `extensions/google` registers the `google` API-key provider and the Gemini CLI backend, which drives the vendor's own `gemini` command, and nothing else), and on 2027-01-02 the last one left (1 → 0): the Claude Code CLI credentials module and the sync built around it — the read/write of `.claude/.credentials.json`, the macOS Keychain entry, Codex `auth.json` and MiniMax `oauth_creds.json`; the external-cli-sync module that copied those into auth profiles and refreshed them back; the `codex-cli` write-back in the OAuth resolver; the local-CLI fingerprint of the CLI auth epoch (the profile hash stays); the doctor's headless-auth line; and the anthropic plugin's `cli` auth method and `cli-migration` seam (the SDK's `readClaudeCliCredentialsCached` export left with it). A profile such an old sync left behind (`managedBy`) is refused in `oauth.ts`, never used. The CLI backends (driving `claude`/`codex`/`gemini` as commands) stay; `LIMIT` is 0 — take nothing up. A new provider drives a vendor's own CLI or agent through its supported interface instead of its credential file or an internal endpoint.
- Respond with high-confidence answers only: verify in code; do not guess.
- Any dependency with `pnpm.patchedDependencies` must use an exact version (no `^`/`~`).
- Patching dependencies requires explicit approval; do not do this by default.
- **Multi-agent safety:** do not create/apply/drop `git stash` entries unless explicitly requested. Do not switch branches or modify worktrees unless requested.
- **Multi-agent safety:** when you see unrecognized files, keep going; focus on your changes and commit only those.
- Lint/format churn: if staged+unstaged diffs are formatting-only, auto-resolve without asking.
- Release guardrails: do not change version numbers without operator's explicit consent.
- Never send streaming/partial replies to external messaging surfaces; only final replies.
- Tool schema guardrails: avoid `Type.Union` / `anyOf` / `oneOf` / `allOf` in tool input schemas. Use `stringEnum` / `optionalStringEnum` from `src/agents/schema/typebox.ts` (or `kaijibot/plugin-sdk/core` for extensions). Avoid raw `format` property names. For action-based tools, flatten to `Type.Object({ action: stringEnum([...]), ...allFieldsOptional })` and enforce per-action required fields at runtime via a `requiredParam()` helper (see `extensions/feishu/src/wiki.ts` for the pattern).

## Verification System

Established by `VERIFICATION.md` diagnosis pipeline. This section is the live audit/status/backlog; the protocol itself lives in `VERIFICATION.md`. Last re-audited 2026.8.22 (second diagnosis round; first round 2026.7).

### ACI Architecture Audit — PASS (all criteria, re-verified 2026.8.22)

| Criterion                      | Verdict | Evidence                                                                                                                                                                                                                                                                                         |
| ------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| §2.1 Runs without the UI       | ✅ PASS | `kaijibot gateway --port 18789` (registered in `src/cli/gateway-cli/register.ts`, guarded at `src/cli/program/config-guard.ts:79`); `POST /v1/chat/completions` (`src/gateway/openai-http.ts:431`); gateway RPC `chat` (`src/gateway/server-methods/chat.ts`); 29 `*.e2e.test.ts` headless files |
| §2.2 Intermediate state logged | ✅ PASS | Session JSONL transcripts (`src/gateway/session-transcript-files.fs.ts:70` `resolveSessionTranscriptCandidates`); evolution audit log (`src/cognitive/evolution/audit-log.ts:20` `AuditLog`); `getRecentSessionContent` (`src/hooks/bundled/session-memory/transcript.ts:250`)                   |
| §2.3 Programmatic interface    | ✅ PASS | `GET /api/status` (`src/gateway/status-http.ts:58`); gateway RPC `sessions.list` (`src/gateway/server-methods/sessions.ts:555`), `chat.history` (`src/gateway/server-methods/chat.ts:1312`); backend/frontend split (no MCP-web-sim)                                                             |

Architecture is sound. Gaps are in the verification _layers_, not the runtime.

### Test Infrastructure Status

| Item                           | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Regression run                 | `pnpm test` (`scripts/test-projects.mjs`); scoped `pnpm test <path>`. ✅ present (re-verified 2026.8.22: `pnpm test test/helpers/eval/supervisor.test.ts` → 8/8 passed)                                                                                                                                                                                                                                                                                                                                                                                               |
| Regression set                 | Colocated `*.test.ts` (unit), `*.e2e.test.ts` (e2e, 29 files), `*.live.test.ts` (live, excluded by default). 35 scoped lane configs under `vitest/` plus the root `vitest.config.ts` (cognitive tests run in the unit lane). ✅ present                                                                                                                                                                                                                                                                                                                               |
| Assertion framework            | vitest native `expect`/`assert`. ✅ present (Layer 1 deterministic)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Supervisor (Layer 2 LLM judge) | ✅ wired 2026.8.22 — `test/helpers/eval/supervisor.ts` (clean-context, fail-closed) is imported by `insight-live-quality.test.ts` + `evolution-live-quality.test.ts`; `expected` frozen from `docs/ACCEPTANCE.md`; `assert(r.passed)` gates every live artifact. Verified against real LLM (evolution suite 5/5 passed, 2026.8.22; re-verified 2026-12-29, 5/5 twice in a row after the draft reader was fixed — `.goal/evidence/evolution-stability/`). Ad-hoc judges still serve in-pipeline (`verifyInsightWithLLM`, `skill-quality-gate.ts`, `skill-reviewer.ts`) |
| Flag-based regression (§4)     | ✅ remediated 2026.7.19 — `scripts/regression-flag-diff.mjs` toggles `cognitive.enabled` via temp `KAIJIBOT_CONFIG_PATH` + weekly CI (`.github/workflows/regression-flag-diff.yml`). Scope note: only `cognitive.enabled` is toggled — per-feature flags (`evolution.enabled`, `correction.enabled`, `insight.engine`) have no on/off comparison (**P1**)                                                                                                                                                                                                             |
| Contract drift checks (CI)     | ✅ CI runs `pnpm format:check`, `pnpm plugin-sdk:check-exports`, `NODE_OPTIONS=--max-old-space-size=8192 pnpm plugin-sdk:api:check` on every PR. Remediated 2026.7.19.                                                                                                                                                                                                                                                                                                                                                                                                |

### Project Parameters (§8) — Filled

| Item                    | Category    | Value                                                                                                                                                                                                                                                                                              |
| ----------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8.1 Backend start       | auto-fill   | `kaijibot gateway --port 18789`                                                                                                                                                                                                                                                                    |
| 8.1 Workflow trigger    | auto-fill   | `POST /v1/chat/completions`; gateway RPC `chat`; `kaijibot infer`/`send` CLI                                                                                                                                                                                                                       |
| 8.1 Trace fetch         | auto-fill   | `GET /api/status`; `kaijibot sessions list`; session JSONL at `~/.kaijibot/`                                                                                                                                                                                                                       |
| 8.2 Regression run      | auto-fill   | `pnpm test`; scoped `pnpm test <path>`                                                                                                                                                                                                                                                             |
| 8.2 Regression set      | auto-fill   | colocated `*.test.ts`; e2e `*.e2e.test.ts`; live `*.live.test.ts`                                                                                                                                                                                                                                  |
| 8.2 Assertion framework | auto-fill   | vitest native (no eval harness)                                                                                                                                                                                                                                                                    |
| 8.3 Flags               | auto-fill   | config `enabled` booleans — `cognitive.enabled` (`src/config/types.cognitive.ts:3`), `proactive.enabled` (:7), `evolution.enabled` (:68), `correction.enabled` (:75), `handshake.enabled` (:79); `insight.engine` enum (:48). No env FEATURE_FLAG; on/off SOP = `scripts/regression-flag-diff.mjs` |
| 8.4 Supervisor model    | must-ask ✅ | Reuse agent's main model (ZAI/GLM) as judge, isolated context. §3.2 rule 3 (different model) stays relaxed by operator decision — reconfirmed 2026.8.22. Optional lever exists: `evolution.qualityGateModel` (`types.cognitive.ts:70`)                                                             |
| 8.4 Scoring dimensions  | must-ask ✅ | Quality / Relevance / Novelty / Safety — each 0–1 (supervisor clamps)                                                                                                                                                                                                                              |
| 8.4 Pass threshold      | must-ask ✅ | Each dimension ≥ 0.7 (`DEFAULT_THRESHOLD` in supervisor.ts:53)                                                                                                                                                                                                                                     |
| 8.5 Acceptance scope    | must-ask ✅ | 7 workflows (confirmed 2026.8.22): proactive insight / skill self-evolution / correction memory / memory consolidation / normal conversation reply + config integrity + prompt-injection defense. Full happy path + reverse acceptance in `docs/ACCEPTANCE.md`                                     |
| 8.7 Eval toolchain      | auto-fill   | vitest only (v4.x). No deepeval/langsmith. §3/§4 land on vitest native assertions; supervisor harness built (wiring pending)                                                                                                                                                                       |

### Verification Backlog (sorted by priority, re-audited 2026.8.22)

| Priority | Gap                                    | Remediation                                                                                                                                                                                                                                                                                                                                                        | Status                                       |
| -------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| **P2**   | No dataset-management eval harness     | `test/helpers/eval/dataset.ts` — cases in `datasets/acceptance.json` (expected text frozen from `docs/ACCEPTANCE.md`), work in TypeScript, the supervisor as judge; `runEvalDataset` → one report (per-case scores, deductions, the artifact judged). No new dependency                                                                                            | ✅ built 2026-12-29 (thin, by choice)        |
| —        | Supervisor live wiring (§3.2 Layer 2)  | `insight-live-quality.test.ts` + `evolution-live-quality.test.ts` import `createSupervisor`; expected frozen from `docs/ACCEPTANCE.md` §1/§2; real-LLM verified                                                                                                                                                                                                    | ✅ wired + verified 2026.8.22                |
| —        | Live-test CI gate                      | Deliberately none — live suites (`*.live.test.ts`) are LOCAL-ONLY by operator decision (2026.8.22): operator declines storing API keys in GitHub secrets, so no CI workflow may require `ZAI_API_KEY`/`TAVILY_API_KEY`. The canonical Layer-2 gate is the local one-command live run (`KAIJIBOT_LIVE_TEST=1 pnpm test <live-suite>`, keys from `~/.kaijibot/.env`) | ✅ resolved 2026.8.22 (local-only by design) |
| —        | Flag-diff matrix expansion             | `regression-flag-diff.mjs [target] [--flag <config.path>]` (default `cognitive.enabled`, backward compatible); CI matrix: cognitive.enabled / cognitive.evolution.enabled / cognitive.correction.enabled. Verified: `--flag cognitive.correction.enabled` on src/cognitive/correction → 79/79 stable, exit 0                                                       | ✅ wired + verified 2026.8.22                |
| —        | Supervisor framework (§3.2)            | `test/helpers/eval/supervisor.ts` — clean-context, 4 dims ≥0.7, 8 unit tests (re-verified 2026.8.22)                                                                                                                                                                                                                                                               | ✅ built (round 1)                           |
| —        | Flag-based regression comparison (§4)  | `scripts/regression-flag-diff.mjs [target]` + weekly CI                                                                                                                                                                                                                                                                                                            | ✅ built + CI wired (round 1)                |
| —        | Acceptance criteria centralized (§8.5) | `docs/ACCEPTANCE.md` — happy path + reverse acceptance for 7 workflows                                                                                                                                                                                                                                                                                             | ✅ remediated (5→7 workflows 2026.7.19)      |

**DoD reminder (§6):** a feature is done only when its happy-path regression test passes under flag=on, the supervisor reaches threshold, and flag=off shows no regression — all reproducible by one command. As of 2026.8.22 all three layers are live: `node scripts/regression-flag-diff.mjs <target> [--flag <path>]` (Layer 1), the live suites' embedded supervisor asserts (Layer 2), and `KAIJIBOT_LIVE_TEST=1 pnpm test <live-suite>` (reproducible by one command).

### Verification System — Remediation Status

The P0 supervisor + flag-regression and the P1 acceptance doc have landed:

| Deliverable                                 | Location                                                                                             | Usage                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Supervisor** (clean-context LLM-as-judge) | `test/helpers/eval/supervisor.ts` (+ `.test.ts`, 8 tests)                                            | `createSupervisor({ generateText })` → `supervise({ expected, actual })`; enforces §3.2 by accepting ONLY expected+actual (no code-leak path). Wire to live LLM via `createStandaloneGenerateText`                                                                                                                                                                                                                         |
| **Flag-regression diff**                    | `scripts/regression-flag-diff.mjs [target]`                                                          | Runs a suite twice (cognitive enabled/disabled via temp `KAIJIBOT_CONFIG_PATH`), emits a REGRESSIONS list (pass-off/fail-on). Exit 1 on regression                                                                                                                                                                                                                                                                         |
| **Acceptance criteria**                     | `docs/ACCEPTANCE.md`                                                                                 | Happy path + reverse acceptance for the 7 workflows — the `expected` text the supervisor scores against                                                                                                                                                                                                                                                                                                                    |
| **Eval dataset** (fixtures + judge scoring) | `test/helpers/eval/dataset.ts` (+ `.test.ts`, 17 tests), `acceptance.ts`, `datasets/acceptance.json` | `loadEvalDataset(path)` → `bindEvalCases(dataset, tasks)` → `runEvalDataset(cases, { generateText })` → `renderEvalReportMarkdown(report, …)`. Fail-closed: a case whose `run` throws is a failed case; a case with no task, or a task with no case, is an error, never a smaller run. The live quality tests read their `expected` and `artifactKind` from the dataset (`acceptanceRecord(id)`), so the text has one copy |

**How to use them together** (§6 DoD, one command per layer):

```bash
# Layer 1 — deterministic regression (flag on vs off)
node scripts/regression-flag-diff.mjs src/cognitive/insight

# Layer 2 — supervisor (clean-context judge) inside a live test; the expected text comes
# from the acceptance dataset, never a copy in the test:
#   const record = acceptanceRecord("proactive-insight/knowledge");
#   const { supervise } = createSupervisor({ generateText });
#   const r = await supervise({ expected: record.expected, actual: output, artifactKind: record.artifactKind });
#   assert(r.passed);

# Layer 2 over a whole dataset — one report for every case a live test has work for:
#   const report = await runEvalDataset(bindEvalCases(ACCEPTANCE_DATASET, tasks), { generateText });
#   writeFileSync("eval-report.md", renderEvalReportMarkdown(report, { title, source }));
#   assert(report.ok);
```

The supervisor reuses the ZAI/GLM main model (operator decision, §8.4, reconfirmed 2026.8.22) but in an isolated context — this satisfies §3.2 rule 1 (clean context) while rule 3 (different model) stays relaxed until a second key is available (lever exists: `evolution.qualityGateModel`, `src/config/types.cognitive.ts:85`).

**Remaining backlog:** none of the listed gaps. P0 supervisor live wiring + P1 live gate resolution (local-only by operator decision — no secrets in CI) + P1 flag-diff matrix landed 2026.8.22; P2's thin dataset harness landed 2026-12-29. The dataset carries the three cases the live tests judge (two proactive-insight modes, one skill draft); the other acceptance workflows have no live artifact to judge yet and get a case when they do.
