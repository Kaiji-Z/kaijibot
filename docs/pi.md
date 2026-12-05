---
title: "Pi Integration Architecture"
summary: "Architecture of KaijiBot's embedded Pi agent integration and session lifecycle"
read_when:
  - Understanding Pi SDK integration design in KaijiBot
  - Modifying agent session lifecycle, tooling, or provider wiring for Pi
---

# Pi Integration Architecture

> **Status (2026-12-01):** the agent loop is KaijiBot's own. `@earendil-works/pi-agent-core` and `@earendil-works/pi-coding-agent` are no longer dependencies: the loop, the session store, the settings manager and the model registry live in `src/agent-engine/`, ported from pi 0.79.4. What stays pi is `pi-ai` (the model transport) and `pi-tui` (the local TUI). The `pi-` file names under `src/agents/` are kept. The engine itself is documented in [docs/agent-engine/README.md](agent-engine/README.md); this page follows the runner that drives it.

This document describes how KaijiBot runs its agent on the session architecture [pi](https://github.com/earendil-works/pi) laid out, with `pi-ai` as the transport, and what the runner adds around it.

## Overview

KaijiBot embeds an AI coding agent into its messaging gateway architecture. Instead of spawning pi as a subprocess or using RPC mode, KaijiBot runs its own port of pi's `AgentSession` in-process (`createEngineSession()` in `src/agent-engine/session.ts`). This embedded approach provides:

- Full control over session lifecycle and event handling
- Custom tool injection (messaging, sandbox, channel-specific actions)
- System prompt customization per channel/context
- Session persistence with branching/compaction support
- Multi-account auth profile rotation with failover
- Provider-agnostic model switching

## Package Dependencies

```json
{
  "@earendil-works/pi-ai": "1.7.0",
  "@earendil-works/pi-tui": "1.7.0"
}
```

| Component           | Purpose                                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pi-ai`             | Core LLM abstractions: `Model`, `streamSimple`, message types, provider APIs (a dependency, imported through its `compat` entry)                                              |
| `pi-tui`            | Terminal UI components (used in KaijiBot's local TUI mode; a dependency)                                                                                                      |
| `src/agent-engine/` | The agent loop, the session store (`SessionManager`), `SettingsManager`, the model registry and auth storage: KaijiBot's port of `pi-agent-core` and `pi-coding-agent` 0.79.4 |

### The Compat Entry (pi-ai 1.7.0)

`pi-ai` was upgraded from 0.79.4 to 1.7.0 on 2026-12-05. 1.7.0 keeps the 0.x global API behind `@earendil-works/pi-ai/compat` — `streamSimple`, `completeSimple`, `complete`, env API key injection, the api registry — as a documented transition surface. The repo imports all of it from there; the functions are the same. Three of its behaviors reach KaijiBot's own code and are handled at the boundary:

- **Dispatch receives a folded context.** compat folds `systemPrompt` and `tools` into the transcript before dispatch, so a function registered through `registerApiProvider` — KaijiBot's own transports in `src/agents/custom-api-registry.ts`, a plugin's `streamSimple` registered by `src/agent-engine/model-registry.ts` — receives a `TranscriptContext`. It is assignable to `Context`, so a transport reading `context.systemPrompt` compiles and sends neither. `toProviderContext` (`src/agent-engine/provider-context.ts`) hands each of them the plain `Context` it was written for. The main loop is not affected: it runs on pi's own `streamSimple`, which consumes the folded context.
- **The catalog decides what a thinking level sends.** A level map that lists `off` means "off is supported natively" to pi-ai 1.7, so `/think off` went out as `thinking: { type: "disabled" }` on GLM-5.3 (the API rejects it) and with a stray `reasoning_effort: "none"` on GLM-5.2. `reconcileThinkingLevelMap` (`extensions/zai/index.ts`) settles the map of each zai model in the provider's `normalizeResolvedModel` hook, which every resolution path in `src/agents/pi-embedded-runner/model.ts` runs.
- **The output cap is sent.** pi-ai 1.7 sends the model's `maxTokens` on every request; 0.79.4 sent none, so a definition's value was metadata. Two places depend on that. `forBackgroundCompletion` (`src/agents/simple-completion-runtime.ts`) pins the cap field to `max_completion_tokens`, because pi 1.7 moved zai and deepseek to `max_tokens`, which counts reasoning on the Z.AI coding endpoint. The same zai hook clamps the cap to the API's limit (131072), which five manifest entries exceed with 131100.

OAuth: pi-ai 1.7 replaced the `/oauth` helpers with its own auth model. The engine registry seeds the three login flows 0.79.4 had (anthropic, github-copilot, openai-codex) from `src/agent-engine/oauth-providers.ts`, so provider display names are unchanged. The login callbacks pi 1.7 asks for (`onSelect`, `onDeviceCode`) are optional in the registry, which takes the flow's default option when the client cannot ask.

## File Structure

```
src/agents/
├── pi-embedded-runner.ts          # Re-exports from pi-embedded-runner/
├── pi-embedded-runner/
│   ├── run.ts                     # Main entry: runEmbeddedPiAgent()
│   ├── run/
│   │   ├── attempt.ts             # Single attempt logic with session setup
│   │   ├── native-session.ts       # The engine session: stream function, tools, conversion
│   │   ├── native-compaction-hook.ts # The compaction safeguard on the engine
│   │   ├── native-context-pruning.ts # Cache-TTL context pruning on the engine
│   │   ├── params.ts              # RunEmbeddedPiAgentParams type
│   │   ├── payloads.ts            # Build response payloads from run results
│   │   ├── images.ts              # Vision model image injection
│   │   └── types.ts               # EmbeddedRunAttemptResult
│   ├── abort.ts                   # Abort error detection
│   ├── cache-ttl.ts               # Cache TTL tracking for context pruning
│   ├── compact.ts                 # Manual/auto compaction logic
│   ├── extensions.ts              # Builds the compaction safeguard and context pruning for embedded runs
│   ├── extra-params.ts            # Provider-specific stream params
│   ├── history.ts                 # History limiting (DM vs group)
│   ├── lanes.ts                   # Session/global command lanes
│   ├── logger.ts                  # Subsystem logger
│   ├── model.ts                   # Model resolution via ModelRegistry
│   ├── runs.ts                    # Active run tracking, abort, queue
│   ├── sandbox-info.ts            # Sandbox info for system prompt
│   ├── session-manager-cache.ts   # SessionManager instance caching
│   ├── session-manager-init.ts    # Session file initialization
│   ├── system-prompt.ts           # System prompt builder
│   ├── tool-split.ts              # Split tools into builtIn vs custom
│   ├── types.ts                   # EmbeddedPiAgentMeta, EmbeddedPiRunResult
│   └── utils.ts                   # ThinkLevel mapping, error description
├── pi-embedded-subscribe.ts       # Session event subscription/dispatch
├── pi-embedded-subscribe.types.ts # SubscribeEmbeddedPiSessionParams
├── pi-embedded-subscribe.handlers.ts # Event handler factory
├── pi-embedded-subscribe.handlers.lifecycle.ts
├── pi-embedded-subscribe.handlers.types.ts
├── pi-embedded-block-chunker.ts   # Streaming block reply chunking
├── pi-embedded-messaging.ts       # Messaging tool sent tracking
├── pi-embedded-helpers.ts         # Error classification, turn validation
├── pi-embedded-helpers/           # Helper modules
├── pi-embedded-utils.ts           # Formatting utilities
├── pi-tools.ts                    # createKaijiBotCodingTools()
├── pi-tools.abort.ts              # AbortSignal wrapping for tools
├── pi-tools.policy.ts             # Tool allowlist/denylist policy
├── pi-tools.read.ts               # Read tool customizations
├── pi-tools.schema.ts             # Tool schema normalization
├── pi-tools.types.ts              # AnyAgentTool type alias
├── pi-tool-definition-adapter.ts  # AgentTool -> ToolDefinition adapter
├── pi-settings.ts                 # Settings overrides
├── pi-hooks/                      # Custom pi hooks
│   ├── compaction-safeguard.ts    # Safeguard extension
│   ├── compaction-safeguard-runtime.ts
│   ├── context-pruning.ts         # Cache-TTL context pruning extension
│   └── context-pruning/
├── model-auth.ts                  # Auth profile resolution
├── auth-profiles.ts               # Profile store, cooldown, failover
├── model-selection.ts             # Default model resolution
├── models-config.ts               # models.json generation
├── model-catalog.ts               # Model catalog cache
├── context-window-guard.ts        # Context window validation
├── failover-error.ts              # FailoverError class
├── defaults.ts                    # DEFAULT_PROVIDER, DEFAULT_MODEL
├── system-prompt.ts               # buildAgentSystemPrompt()
├── system-prompt-params.ts        # System prompt parameter resolution
├── system-prompt-report.ts        # Debug report generation
├── tool-policy.ts                 # Tool policy resolution
├── transcript-policy.ts           # Transcript validation policy
├── skills.ts                      # Skill snapshot/prompt building
├── skills/                        # Skill subsystem
├── sandbox.ts                     # Sandbox context resolution
├── sandbox/                       # Sandbox subsystem
├── channel-tools.ts               # Channel-specific tool injection
├── kaijibot-tools.ts              # KaijiBot-specific tools
├── bash-tools.ts                  # exec/process tools
├── apply-patch.ts                 # apply_patch tool (OpenAI)
├── tools/                         # Individual tool implementations
│   ├── browser-tool.ts
│   ├── canvas-tool.ts
│   ├── cron-tool.ts
│   ├── gateway-tool.ts
│   ├── image-tool.ts
│   ├── message-tool.ts
│   ├── nodes-tool.ts
│   ├── session*.ts
│   ├── web-*.ts
│   └── ...
└── ...
```

Channel-specific message action runtimes now live in the plugin-owned extension
directories instead of under `src/agents/tools`, for example:

- the Discord plugin action runtime files
- the Slack plugin action runtime file
- the Telegram plugin action runtime file
- the WhatsApp plugin action runtime file

## Core Integration Flow

### 1. Running an Embedded Agent

The main entry point is `runEmbeddedPiAgent()` in `pi-embedded-runner/run.ts`:

```typescript
import { runEmbeddedPiAgent } from "./agents/pi-embedded-runner.js";

const result = await runEmbeddedPiAgent({
  sessionId: "user-123",
  sessionKey: "main:whatsapp:+1234567890",
  sessionFile: "/path/to/session.jsonl",
  workspaceDir: "/path/to/workspace",
  config: kaijibotConfig,
  prompt: "Hello, how are you?",
  provider: "anthropic",
  model: "claude-sonnet-4-6",
  timeoutMs: 120_000,
  runId: "run-abc",
  onBlockReply: async (payload) => {
    await sendToChannel(payload.text, payload.mediaUrls);
  },
});
```

### 2. Session Creation

Inside `runEmbeddedAttempt()` (called by `runEmbeddedPiAgent()`), the runner builds the session on KaijiBot's own engine (`src/agent-engine/session.ts`). What pi's `createAgentSession()` did with its inputs is reproduced by the runner's `native-*` modules:

```typescript
import { createEngineSession } from "../../agent-engine/session.js";
import { createNativeCompactionHook } from "./native-compaction-hook.js";
import { createNativeContextPruning } from "./native-context-pruning.js";
import {
  createNativeCompactionAuth,
  createNativeConvertToLlm,
  createNativeSessionStreamFn,
  resolveNativeSessionTools,
} from "./native-session.js";

const createdSession = createEngineSession({
  model: params.model,
  thinkingLevel: mapThinkingLevel(params.thinkLevel),
  // Every tool goes through the definition adapter; pi's own tools are not added.
  tools: resolveNativeSessionTools(allCustomTools),
  sessionManager,
  // Registry auth, then pi-ai's streamSimple with the settings' timeouts and retries.
  streamFn: createNativeSessionStreamFn({ modelRegistry: params.modelRegistry, settingsManager }),
  compactionSettings: () => settingsManager.getCompactionSettings(),
  compactionAuth: createNativeCompactionAuth(params.modelRegistry),
  // The compaction safeguard, when compaction.mode is "safeguard".
  beforeCompact: createNativeCompactionHook({
    cfg: params.config,
    sessionManager,
    provider: params.provider,
    modelId: params.modelId,
    model: params.model,
    modelRegistry: params.modelRegistry,
  }),
  // Cache-TTL context pruning, when contextPruning.mode is "cache-ttl".
  transformContext: createNativeContextPruning({
    cfg: params.config,
    sessionManager,
    provider: params.provider,
    modelId: params.modelId,
    model: params.model,
    modelRegistry: params.modelRegistry,
  }),
  convertToLlm: createNativeConvertToLlm(settingsManager),
  steeringMode: settingsManager.getSteeringMode(),
  followUpMode: settingsManager.getFollowUpMode(),
  transport: settingsManager.getTransport(),
});

applySystemPromptOverrideToSession(createdSession, systemPromptOverride);
```

### 3. Event Subscription

`subscribeEmbeddedPiSession()` subscribes to the session's events (the event set of pi's `AgentSession`):

```typescript
const subscription = subscribeEmbeddedPiSession({
  session: activeSession,
  runId: params.runId,
  verboseLevel: params.verboseLevel,
  reasoningMode: params.reasoningLevel,
  toolResultFormat: params.toolResultFormat,
  onToolResult: params.onToolResult,
  onReasoningStream: params.onReasoningStream,
  onBlockReply: params.onBlockReply,
  onPartialReply: params.onPartialReply,
  onAgentEvent: params.onAgentEvent,
});
```

Events handled include:

- `message_start` / `message_end` / `message_update` (streaming text/thinking)
- `tool_execution_start` / `tool_execution_update` / `tool_execution_end`
- `turn_start` / `turn_end`
- `agent_start` / `agent_end`
- `auto_compaction_start` / `auto_compaction_end`

### 4. Prompting

After setup, the session is prompted:

```typescript
await session.prompt(effectivePrompt, { images: imageResult.images });
```

The engine runs the full agent loop: sending to LLM, executing tool calls, streaming responses.

Image injection is prompt-local: KaijiBot loads image refs from the current prompt and
passes them via `images` for that turn only. It does not re-scan older history turns
to re-inject image payloads.

## Tool Architecture

### Tool Pipeline

1. **Base Tools**: the engine's port of pi's `read`, `edit` and `write` (`src/agent-engine/tools/`); pi's `bash` is not ported
2. **Custom Replacements**: KaijiBot supplies `exec`/`process` instead of bash, and customizes read/edit/write for sandbox
3. **KaijiBot Tools**: messaging, browser, canvas, sessions, cron, gateway, etc.
4. **Channel Tools**: Discord/Telegram/Slack/WhatsApp-specific action tools
5. **Policy Filtering**: Tools filtered by profile, provider, agent, group, sandbox policies
6. **Schema Normalization**: Schemas cleaned for Gemini/OpenAI quirks
7. **AbortSignal Wrapping**: Tools wrapped to respect abort signals

### Tool Definition Adapter

The engine's `AgentTool` (the loop's tool) has a different `execute` signature than the session's `ToolDefinition`, which also receives the session context — the same difference pi's two packages had. The adapter in `pi-tool-definition-adapter.ts` bridges this:

```typescript
export function toToolDefinitions(tools: AnyAgentTool[]): ToolDefinition[] {
  return tools.map((tool) => ({
    name: tool.name,
    label: tool.label ?? name,
    description: tool.description ?? "",
    parameters: tool.parameters,
    execute: async (toolCallId, params, onUpdate, _ctx, signal) => {
      // The definition's signature differs from the loop's
      return await tool.execute(toolCallId, params, signal, onUpdate);
    },
  }));
}
```

### Tool Split Strategy

`splitSdkTools()` passes all tools via `customTools`:

```typescript
export function splitSdkTools(options: { tools: AnyAgentTool[]; sandboxEnabled: boolean }) {
  return {
    builtInTools: [], // Empty. We override everything
    customTools: toToolDefinitions(options.tools),
  };
}
```

This ensures KaijiBot's policy filtering, sandbox integration, and extended toolset remain consistent across providers.

## System Prompt Construction

The system prompt is built in `buildAgentSystemPrompt()` (`system-prompt.ts`). It assembles a full prompt with sections including Tooling, Tool Call Style, Safety guardrails, KaijiBot CLI reference, Skills, Docs, Workspace, Sandbox, Messaging, Reply Tags, Voice, Silent Replies, Heartbeats, Runtime metadata, plus Memory and Reactions when enabled, and optional context files and extra system prompt content. Sections are trimmed for minimal prompt mode used by subagents.

The prompt is applied after session creation via `applySystemPromptOverrideToSession()`:

```typescript
const systemPromptOverride = createSystemPromptOverride(appendPrompt);
applySystemPromptOverrideToSession(session, systemPromptOverride);
```

## Session Management

### Session Files

Sessions are JSONL files with tree structure (id/parentId linking). `SessionManager` handles persistence (`src/agent-engine/session-store.ts`, the port of pi-coding-agent 0.79.4's; the file format is unchanged):

```typescript
const sessionManager = SessionManager.open(params.sessionFile);
```

KaijiBot wraps this with `guardSessionManager()` for tool result safety.

### Session Caching

`session-manager-cache.ts` caches SessionManager instances to avoid repeated file parsing:

```typescript
await prewarmSessionFile(params.sessionFile);
sessionManager = SessionManager.open(params.sessionFile);
trackSessionManagerAccess(params.sessionFile);
```

### History Limiting

`limitHistoryTurns()` trims conversation history based on channel type (DM vs group).

### Compaction

Auto-compaction triggers on context overflow. Common overflow signatures
include `request_too_large`, `context length exceeded`, `input exceeds the
maximum number of tokens`, `input token count exceeds the maximum number of
input tokens`, `input is too long for the model`, and `ollama error: context
length exceeded`. `compactEmbeddedPiSessionDirect()` handles manual
compaction:

```typescript
const compactResult = await compactEmbeddedPiSessionDirect({
  sessionId, sessionFile, provider, model, ...
});
```

## Authentication & Model Resolution

### Auth Profiles

KaijiBot maintains an auth profile store with multiple API keys per provider:

```typescript
const authStore = ensureAuthProfileStore(agentDir, { allowKeychainPrompt: false });
const profileOrder = resolveAuthProfileOrder({ cfg, store: authStore, provider, preferredProfile });
```

Profiles rotate on failures with cooldown tracking:

```typescript
await markAuthProfileFailure({ store, profileId, reason, cfg, agentDir });
const rotated = await advanceAuthProfile();
```

### Model Resolution

```typescript
import { resolveModel } from "./pi-embedded-runner/model.js";

const { model, error, authStorage, modelRegistry } = resolveModel(
  provider,
  modelId,
  agentDir,
  config,
);

// Uses the engine's ModelRegistry and AuthStorage (ports of pi's)
authStorage.setRuntimeApiKey(model.provider, apiKeyInfo.apiKey);
```

### The models.json Plan

A run resolves its model from `models.json` in the agent directory, and `ensureKaijiBotModelsJson` (`src/agents/models-config.ts`) makes sure a plan is on disk first. A plan costs provider discovery, so every call compares the plan with what it was made from:

- **Serving state moved** (configuration, credentials, `models.json` itself): the call waits for a new plan.
- **Only a discovery cache moved** (the models.dev refresh after a boot, a provider's model list): the plan on disk serves at once and a new one is made behind it. The call gets `stale: true` with `refreshed`; `resolveWithModelCatalog` resolves again on it only when the plan on disk did not have the model.

One plan is made at a time. A call that needs a plan waits for one already under way and then asks again, and a call served a stale plan joins the replan in flight, so a turn is never queued behind a replan it does not need. A replan that fails keeps the plan on disk, logs a warning and is not tried again for 30 seconds.

A plan is recorded as made from the state it left behind, so neither its own write of `models.json` nor a discovery cache that moved while it ran makes the next turn plan again.

`KAIJIBOT_MODELS_PLAN_BLOCKING=1` makes every call wait for the plan on a discovery cache change, as all calls did before.

### The Plan in the Model Registry

The model registry reads the same file: `discoverModels` (`src/agents/pi-model-discovery.ts`) builds it from `models.json` first, so a model the plan defines is served as the plan defines it, and only a model the plan does not name goes to a provider plugin's own list. An entry may name `document` among its `input` kinds; the model planner writes it for a model that reads PDFs natively. The transports ask a model for `image` only, and the document capability is read from the catalog, never from the `Model`.

A plan the registry cannot read is not served at all: the registry keeps the built-in catalog, logs the reason once (`models.json is not read by the model registry`, subsystem `models-json`) and says nothing more until the reason changes or a later read succeeds.

### Failover

`FailoverError` triggers model fallback when configured:

```typescript
if (fallbackConfigured && isFailoverErrorMessage(errorText)) {
  throw new FailoverError(errorText, {
    reason: promptFailoverReason ?? "unknown",
    provider,
    model: modelId,
    profileId,
    status: resolveFailoverStatus(promptFailoverReason),
  });
}
```

## Pi Extensions

The hooks below were pi extensions. They are now written against the engine's small extension seam (`src/agent-engine/extensions.ts`: a `session_before_compact` event and a `context` event). The engine has no extension runner; the runner runs each hook where pi's session ran it.

### Compaction Safeguard

`src/agents/pi-hooks/compaction-safeguard.ts` adds guardrails to compaction, including adaptive token budgeting plus tool failure and file operation summaries. `createNativeCompactionHook()` (`run/native-compaction-hook.ts`) builds it as the session's `beforeCompact` hook. It is absent unless `compaction.mode` is `safeguard` or a compaction provider is configured:

```typescript
const beforeCompact = createNativeCompactionHook({
  cfg,
  sessionManager,
  provider,
  modelId,
  model,
  modelRegistry,
});
```

### Context Pruning

`src/agents/pi-hooks/context-pruning.ts` implements cache-TTL based context pruning: once the prompt cache has gone cold (the last touch an attempt recorded, the `kaijibot.cache-ttl` entry in the session file, is older than `ttl`), old tool results are trimmed or cleared before the model sees them, and the stored transcript is left as it was. `createNativeContextPruning()` (`run/native-context-pruning.ts`) builds it as the session's `transformContext`. It is absent unless `contextPruning.mode` is `cache-ttl` and the model's provider keeps a prompt cache:

```typescript
const transformContext = createNativeContextPruning({
  cfg,
  sessionManager,
  provider,
  modelId,
  model,
  modelRegistry,
});
```

## Streaming & Block Replies

### Block Chunking

`EmbeddedBlockChunker` manages streaming text into discrete reply blocks:

```typescript
const blockChunker = blockChunking ? new EmbeddedBlockChunker(blockChunking) : null;
```

### Thinking/Final Tag Stripping

Streaming output is processed to strip `<think>`/`<thinking>` blocks and extract `<final>` content:

```typescript
const stripBlockTags = (text: string, state: { thinking: boolean; final: boolean }) => {
  // Strip <think>...</think> content
  // If enforceFinalTag, only return <final>...</final> content
};
```

### Reply Directives

Reply directives like `[[media:url]]`, `[[voice]]`, `[[reply:id]]` are parsed and extracted:

```typescript
const { text: cleanedText, mediaUrls, audioAsVoice, replyToId } = consumeReplyDirectives(chunk);
```

## Error Handling

### Error Classification

`pi-embedded-helpers.ts` classifies errors for appropriate handling:

```typescript
isContextOverflowError(errorText)     // Context too large
isCompactionFailureError(errorText)   // Compaction failed
isAuthAssistantError(lastAssistant)   // Auth failure
isRateLimitAssistantError(...)        // Rate limited
isFailoverAssistantError(...)         // Should failover
classifyFailoverReason(errorText)     // "auth" | "rate_limit" | "quota" | "timeout" | ...
```

### Thinking Level Fallback

If a thinking level is unsupported, it falls back:

```typescript
const fallbackThinking = pickFallbackThinkingLevel({
  message: errorText,
  attempted: attemptedThinking,
});
if (fallbackThinking) {
  thinkLevel = fallbackThinking;
  continue;
}
```

## Sandbox Integration

When sandbox mode is enabled, tools and paths are constrained:

```typescript
const sandbox = await resolveSandboxContext({
  config: params.config,
  sessionKey: sandboxSessionKey,
  workspaceDir: resolvedWorkspace,
});

if (sandboxRoot) {
  // Use sandboxed read/edit/write tools
  // Exec runs in container
  // Browser uses bridge URL
}
```

## Provider-Specific Handling

### Anthropic

- Refusal magic string scrubbing
- Turn validation for consecutive roles
- Strict upstream Pi tool parameter validation

### Google/Gemini

- Plugin-owned tool schema sanitization

### OpenAI

- `apply_patch` tool for Codex models
- Thinking level downgrade handling

## TUI Integration

KaijiBot also has a local TUI mode that uses pi-tui components directly:

```typescript
// src/tui/tui.ts
import { ... } from "@earendil-works/pi-tui";
```

This provides the interactive terminal experience similar to pi's native mode.

## Key Differences from Pi CLI

| Aspect          | Pi CLI                  | KaijiBot Embedded                                                                              |
| --------------- | ----------------------- | ---------------------------------------------------------------------------------------------- |
| Invocation      | `pi` command / RPC      | The engine's session via `createEngineSession()`                                               |
| Tools           | Default coding tools    | Custom KaijiBot tool suite                                                                     |
| System prompt   | AGENTS.md + prompts     | Dynamic per-channel/context                                                                    |
| Session storage | `~/.pi/agent/sessions/` | `~/.kaijibot/agents/<agentId>/sessions/` (or `$KAIJIBOT_STATE_DIR/agents/<agentId>/sessions/`) |
| Auth            | Single credential       | Multi-profile with rotation                                                                    |
| Extensions      | Loaded from disk        | Programmatic + disk paths                                                                      |
| Event handling  | TUI rendering           | Callback-based (onBlockReply, etc.)                                                            |

## Future Considerations

Areas for potential rework:

1. **Session manager wrapping**: `guardSessionManager` adds safety but increases complexity
2. **Extension seam**: the engine's `ExtensionAPI` has two events, enough for the hooks above; a third hook needs the seam to grow first
3. **Streaming handler complexity**: `subscribeEmbeddedPiSession` has grown large
4. **Provider quirks**: Many provider-specific codepaths that `pi-ai` could potentially handle

## Tests

Pi integration coverage spans these suites:

- `src/agents/pi-*.test.ts`
- `src/agents/pi-auth-json.test.ts`
- `src/agents/pi-embedded-*.test.ts`
- `src/agents/pi-embedded-helpers*.test.ts`
- `src/agents/pi-embedded-runner*.test.ts`
- `src/agents/pi-embedded-runner/**/*.test.ts`
- `src/agents/pi-embedded-subscribe*.test.ts`
- `src/agents/pi-tools*.test.ts`
- `src/agents/pi-tool-definition-adapter*.test.ts`
- `src/agents/pi-settings.test.ts`
- `src/agents/pi-hooks/**/*.test.ts`

Live/opt-in:

- `src/agents/pi-embedded-runner-extraparams.live.test.ts` (enable `KAIJIBOT_LIVE_TEST=1`)

For current run commands, see [Pi Development Workflow](/pi-dev).
