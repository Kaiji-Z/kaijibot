---
summary: "Directive syntax for /think, /fast, /verbose, and reasoning visibility"
read_when:
  - Adjusting thinking, fast-mode, or verbose directive parsing or defaults
title: "Thinking Levels"
---

# Thinking Levels (/think directives)

## What it does

- Inline directive in any inbound body: `/t <level>`, `/think:<level>`, or `/thinking <level>`.
- Levels (aliases): `off | minimal | low | medium | high | xhigh | adaptive`
  - minimal → “think”
  - low → “think hard”
  - medium → “think harder”
  - high → “ultrathink” (max budget)
  - xhigh → “ultrathink+” (GPT-5.2 + Codex models, and Z.AI GLM-5.3 models)
  - adaptive → provider-managed adaptive reasoning budget (supported for Anthropic Claude 4.6 model family)
  - auto → the deterministic per-turn tier router — see [Auto thinking levels](#auto-thinking-levels)
  - `x-high`, `x_high`, `extra-high`, `extra high`, and `extra_high` map to `xhigh`.
  - `highest`, `max` map to `high`.
- Provider notes:
  - Anthropic Claude 4.6 models default to `adaptive` when they are the explicitly configured model and no thinking level is set.
  - With nothing set, every other model runs at `auto` — see [Auto thinking levels](#auto-thinking-levels).
  - MiniMax (`minimax/*`) on the Anthropic-compatible streaming path defaults to `thinking: { type: "disabled" }` unless you explicitly set thinking in model params or request params. This avoids leaked `reasoning_content` deltas from MiniMax's non-native Anthropic stream format.
  - Z.AI (`zai/*`) GLM-5.3 models (`glm-5.3`, `glm-5.3-flash`, `glm-5.3-flashx`) always think, so the level chooses how hard: `off`, `minimal` and `low` run them at Z.AI's lowest `reasoning_effort`, `medium` at its `high` effort, and `xhigh` at `max`. `high` and `adaptive` send no effort, and Z.AI picks.
  - Other Z.AI (`zai/*`) models only support binary thinking (`on`/`off`). Any non-`off` level is treated as `on` (mapped to `low`).
  - Moonshot (`moonshot/*`) maps `/think off` to `thinking: { type: "disabled" }` and any non-`off` level to `thinking: { type: "enabled" }`. When thinking is enabled, Moonshot only accepts `tool_choice` `auto|none`; KaijiBot normalizes incompatible values to `auto`.

## Resolution order

1. Inline directive on the message (applies only to that message).
2. Session override (set by sending a directive-only message).
3. Per-agent default (`agents.list[].thinkingDefault` in config).
4. Per-model config (`agents.defaults.models["<provider>/<model>"].params.thinking`).
5. Global default (`agents.defaults.thinkingDefault` in config).
6. `adaptive` for an explicitly configured Anthropic Claude 4.6 model.
7. `auto` — the per-turn tier router. **This is the default for every model when nothing above is set** (see [Auto thinking levels](#auto-thinking-levels)).

An explicit `/think <level>` always wins: it sets the session level and the router never touches that turn.

Turns that are not user turns (heartbeats, proactive deliveries, cron jobs, sub-agents, session compaction) have no user text to route. They use the configured level (steps 3–5) and otherwise the per-model default the router replaced: `adaptive` for an explicitly configured Anthropic Claude 4.6 model, `high` for Z.AI GLM-5.3 models, `low` for other reasoning-capable models, `off` otherwise. That is also what a user turn gets when the router is switched off.

## Setting a session default

- Send a message that is **only** the directive (whitespace allowed), e.g. `/think:medium` or `/t high`.
- That sticks for the current session (per-sender by default); cleared by `/think:off` or session idle reset.
- Confirmation reply is sent (`Thinking level set to high.` / `Thinking disabled.`). If the level is invalid (e.g. `/thinking big`), the command is rejected with a hint and the session state is left unchanged.
- Send `/think` (or `/think:`) with no argument to see the current thinking level.

## Application by agent

- **Embedded Pi**: the resolved level is passed to the in-process Pi agent runtime.

## Fast mode (/fast)

- Levels: `on|off`.
- Directive-only message toggles a session fast-mode override and replies `Fast mode enabled.` / `Fast mode disabled.`.
- Send `/fast` (or `/fast status`) with no mode to see the current effective fast-mode state.
- KaijiBot resolves fast mode in this order:
  1. Inline/directive-only `/fast on|off`
  2. Session override
  3. Per-agent default (`agents.list[].fastModeDefault`)
  4. Per-model config: `agents.defaults.models["<provider>/<model>"].params.fastMode`
  5. Fallback: `off`
- For `openai/*`, fast mode maps to OpenAI priority processing by sending `service_tier=priority` on supported Responses requests.
- For `openai-codex/*`, fast mode sends the same `service_tier=priority` flag on Codex Responses. KaijiBot keeps one shared `/fast` toggle across both auth paths.
- For direct public `anthropic/*` requests, including OAuth-authenticated traffic sent to `api.anthropic.com`, fast mode maps to Anthropic service tiers: `/fast on` sets `service_tier=auto`, `/fast off` sets `service_tier=standard_only`.
- For `minimax/*` on the Anthropic-compatible path, `/fast on` (or `params.fastMode: true`) rewrites `MiniMax-M2.7` to `MiniMax-M2.7-highspeed`.
- Explicit Anthropic `serviceTier` / `service_tier` model params override the fast-mode default when both are set. KaijiBot still skips Anthropic service-tier injection for non-Anthropic proxy base URLs.

## Verbose directives (/verbose or /v)

- Levels: `on` (minimal) | `full` | `off` (default).
- Directive-only message toggles session verbose and replies `Verbose logging enabled.` / `Verbose logging disabled.`; invalid levels return a hint without changing state.
- `/verbose off` stores an explicit session override; clear it via the Sessions UI by choosing `inherit`.
- Inline directive affects only that message; session/global defaults apply otherwise.
- Send `/verbose` (or `/verbose:`) with no argument to see the current verbose level.
- When verbose is on, agents that emit structured tool results (Pi, other JSON agents) send each tool call back as its own metadata-only message, prefixed with `<emoji> <tool-name>: <arg>` when available (path/command). These tool summaries are sent as soon as each tool starts (separate bubbles), not as streaming deltas.
- Tool failure summaries remain visible in normal mode, but raw error detail suffixes are hidden unless verbose is `on` or `full`.
- When verbose is `full`, tool outputs are also forwarded after completion (separate bubble, truncated to a safe length). If you toggle `/verbose on|full|off` while a run is in-flight, subsequent tool bubbles honor the new setting.

## Reasoning visibility (/reasoning)

- Levels: `on|off|stream`.
- Directive-only message toggles whether thinking blocks are shown in replies.
- When enabled, reasoning is sent as a **separate message** prefixed with `Reasoning:`.
- `stream` (Telegram only): streams reasoning into the Telegram draft bubble while the reply is generating, then sends the final answer without reasoning.
- `stream` (Control UI, since 2026-12-23): a session on the gateway's internal `webchat` channel — the Control UI, the webchat bridge, the OpenAI-compatible HTTP endpoint — that has no level from a directive, the session or the agent resolves to `stream`. The page shows the thinking while the turn runs and the final text carries no reasoning block. Set `KAIJIBOT_CONTROL_UI_REASONING_LEGACY=1` to give those sessions the model default again.
- Alias: `/reason`.
- Send `/reasoning` (or `/reasoning:`) with no argument to see the current reasoning level.
- Resolution order: inline directive, then session override, then per-agent default (`agents.list[].reasoningDefault`), then fallback (`off`; `stream` for an unset Control UI session).

## Related

- Elevated mode docs live in [Elevated mode](/tools/elevated).

## Heartbeats

- Heartbeat probe body is the configured heartbeat prompt (default: `Read HEARTBEAT.md if it exists (workspace context). Follow it strictly. Do not infer or repeat old tasks from prior chats. If nothing needs attention, reply HEARTBEAT_OK.`). Inline directives in a heartbeat message apply as usual (but avoid changing session defaults from heartbeats).
- Heartbeat delivery defaults to the final payload only. To also send the separate `Reasoning:` message (when available), set `agents.defaults.heartbeat.includeReasoning: true` or per-agent `agents.list[].heartbeat.includeReasoning: true`.

## Web chat UI

- The web chat thinking selector mirrors the session's stored level from the inbound session store/config when the page loads.
- Picking another level writes the session override immediately via `sessions.patch`; it does not wait for the next send and it is not a one-shot `thinkingOnce` override.
- The first option is always `Default (<level>)`: `Default (auto)` for every model, `Default (adaptive)` for Claude 4.6 on Anthropic/Bedrock. The label describes an unconfigured setup — a default set in `agents.defaults.thinkingDefault` is not reflected here, and `/think` reports the level the gateway actually uses.
- The picker stays provider-aware:
  - most providers show `auto | off | minimal | low | medium | high | adaptive`
  - Z.AI GLM-5.3 models show `auto | off | minimal | low | medium | high | xhigh`
  - other Z.AI models show `auto | off | on`
  - `auto` is localized (`Auto` / `自动`) and sorts first.

## Auto thinking levels

- `auto` is the default. A user turn with no `/think` directive, no session level and no configured
  default runs at `auto` on every model — nothing has to be set. Setting the session level or
  `agents.defaults.thinkingDefault` to `"auto"` says the same thing explicitly.
- `auto` classifies each user turn into a canonical tier — `low` (pure conversation: facts, chat,
  mechanical text work, confirmations), `medium` (anything that needs a tool call or content from
  outside the message — lookups, file and log reads, small scripts, comparisons, drafts — plus
  substantive single-file work and deep behavior questions), `high` (multi-module engineering,
  debugging campaigns, proofs, algorithms, security review) — with a deterministic, zero-LLM
  router (`src/agent-engine/thinking-levels/router.ts`). A turn that needs a tool never starts
  below `medium`. Continuation turns ("继续", "就这么办") inherit the previous turn's tier. The full
  task definitions live in [docs/auto-thinking-levels.md](/auto-thinking-levels) §3.6.
- The tier maps onto what the model accepts through its capability layer: runtime-learned 400
  rejections (TTL) > the model's declared thinking map (zai GLM-5.3 family: tier low → `low`,
  medium → `high`, high → `max` wire effort) > a conservative pass-through. A rejected level is
  recorded with a 24h TTL and hidden until re-verified; retries snap to the nearest supported level.
  A model known not to reason stays at `off` on every tier.
- The router only picks the **starting** tier. Two consecutive failing tool steps escalate the tier
  for the next step — only up, at most twice per run, capped at the model's top level, and only for
  turns the router classified.
- Switched by `agents.defaults.thinkingAuto.enabled` (default `true`). Switched off, an unset level
  resolves to the per-model default `auto` replaced (see the resolution order above), an explicitly
  configured `"auto"` keeps its legacy `adaptive` meaning, and nothing is routed or escalated.
  Knobs: `escalationConsecutiveToolFailures` (2), `maxEscalationsPerRun` (2),
  `rejectionTtlHours` (24), `decisionLogging` (true).
- Visibility: `/status` shows `Think: auto → <last routed tier>`; the per-turn decision (tier,
  level, signals, reason) lands in the session entry (`autoRouteTier` / `autoRoute` optional
  fields) and the gateway verbose log (`[thinking-auto] ...`).
- Probe the model's accepted levels with
  `kaijibot thinking-levels refresh [--json] [--provider zai] [--model glm-5.3-flash] [--dry]`
  — it records accepted vs proven-effective levels (a level counts as proven when the reply carries
  reasoning tokens) and writes the override table atomically.
- `/think:<level>` still works and updates the same stored session level, so chat directives and the picker stay in sync.
