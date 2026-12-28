# Agent Engine (`src/agent-engine/`)

> KaijiBot's own agent loop: the part that turns a prompt into model requests,
> tool calls, a final reply and a persisted session. It is the only agent loop
> since 2026-11-30 (M5b): pi's loop is gone together with its two packages,
> `@earendil-works/pi-agent-core` and `@earendil-works/pi-coding-agent`.
> `agents.defaults.nativeLoop` is kept as a deprecated key with no effect, so
> that existing configs keep validating; `@earendil-works/pi-ai` stays as the
> transport.
>
> Status: milestones M1 to M5 complete (2026-11-30). The engine is wired into
> the runner, compaction is ported, and every session reader and writer goes
> through the engine's store. 30 parity scenarios assert the artifacts of a
> run: 23 produce what pi's loop produced and the other 7 assert deliberate
> differences from it. The file tools (`read`, `write`, `edit`) are ported and
> are the ones KaijiBot offers (see [File tools](#file-tools)); the engine
> reads pi's settings files with its own manager (see [Settings](#settings))
> and finds its models and keys with its own auth storage and model registry
> (see [Model access](#model-access)). A run builds its session through the
> engine and so does a compaction of the runner's (`/compact` and the overflow
> precheck). The real-model A/B against pi's loop ran on 2026-11-30
> ([results](parity-baseline.md#real-model-ab-m5a)) and the operator accepted
> it the same day. What is still pi's or still open is listed under
> [Not in this milestone](#not-in-this-milestone).
>
> Acceptance criteria: [ACCEPTANCE.md §8](../ACCEPTANCE.md#8-in-house-agent-loop-自研循环-agentsdefaultsnativeloop).
> Frozen pi behavior and the findings the recording exposed:
> [parity-baseline.md](parity-baseline.md).

## What stays pi and what does not

| Layer                 | Package                           | Status (2026-11-30)                                                                                                                                                                                                                                     |
| --------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transport (model I/O) | `@earendil-works/pi-ai`           | stays. Message types, `streamSimple`, providers, retry, thinking levels                                                                                                                                                                                 |
| Agent loop            | `@earendil-works/pi-agent-core`   | replaced by `src/agent-engine/`; no longer a dependency (M5b)                                                                                                                                                                                           |
| Session / SDK         | `@earendil-works/pi-coding-agent` | replaced: session store, tool adapter, settings, compaction, auth storage and model registry are ported, the file tools are ported too, and the compaction safeguard runs through a hook; other extensions are not ported. No longer a dependency (M5b) |
| Terminal UI           | `@earendil-works/pi-tui`          | stays (not part of the loop)                                                                                                                                                                                                                            |

**Where to import the loop's types from.** `src/` takes `AgentMessage`, `StreamFn`, `AgentTool`, `AgentToolResult`, `AgentToolUpdateCallback` and `AgentEvent` from `src/agent-engine/types.ts`. Extensions take the same names from `kaijibot/plugin-sdk/agent-harness-runtime`, which re-exports them; an extension does not import `src/` directly. The engine's `AgentMessage` is the union pi-agent-core had — pi-ai's LLM messages plus the four session-level messages pi-coding-agent added: bash executions, extension notes, compaction and branch summaries. `node scripts/check-loop-layer-usage.mjs --list` reports the two gates of `scripts/lib/loop-layer-usage.mjs`, `importingFiles` and `mockingTestFiles`, both 0: no file imports or mocks either loop-layer package, and `pnpm check` fails when one does.

**The bundled hooks and the skills have engine types of their own.** The hooks
in `src/agents/pi-hooks/` take `ExtensionAPI`, `ExtensionContext`,
`ContextEvent` and `ToolDefinition` from `src/agent-engine/extensions.ts`,
and the skill modules take `Skill` and `SourceInfo` from
`src/agent-engine/skills.ts`. They are narrow on purpose: `ExtensionContext`
names the three members the hooks read (`sessionManager`, `modelRegistry`,
`model`) and `ExtensionAPI` the two events they register on
(`session_before_compact`, `context`). They carry the names and the shapes the
hooks were written against, and the loop's adapter builds exactly these — it
does not go through `as unknown as`.

## Layout

| File                                                                                                                                             | Responsibility                                                                                                                                                                                                                                     | Ported from (pi 0.79.4, MIT)                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `loop.ts`                                                                                                                                        | the turn loop: model turn → tool calls → next turn; steering and follow-up queues drain here                                                                                                                                                       | pi-agent-core `agent-loop.js`                                                                                      |
| `tool-runtime.ts`                                                                                                                                | tool call validation, before/after hooks, parallel or serial execution, tool-result messages                                                                                                                                                       | pi-agent-core `agent-loop.js`                                                                                      |
| `agent.ts`                                                                                                                                       | `EngineAgent`: transcript state, queues, lifecycle events, run failure                                                                                                                                                                             | pi-agent-core `agent.js`                                                                                           |
| `session.ts`                                                                                                                                     | `EngineSession`: prompt / steer / followUp / abort, persistence as it happens, automatic retry, compaction, events                                                                                                                                 | pi-coding-agent `agent-session.js`, `sdk.js`                                                                       |
| `session-retry.ts`                                                                                                                               | which model failures are retried, how often and how long the session waits                                                                                                                                                                         | pi-coding-agent `agent-session.js`                                                                                 |
| `session-compaction.ts`                                                                                                                          | the automatic compaction, and the engine's one extension seam: a `beforeCompact` hook may cancel it or provide its result                                                                                                                          | pi-coding-agent `agent-session.js`, `extensions/runner.js`                                                         |
| `session-store.ts`                                                                                                                               | JSONL v3 session tree: append, branch, leaf, context rebuild, file writes                                                                                                                                                                          | pi-coding-agent `session-manager.js`                                                                               |
| `session-entries.ts`, `session-messages.ts`                                                                                                      | entry parsing and migration; bash-execution, custom, compaction and branch-summary messages                                                                                                                                                        | pi-coding-agent `session-manager.js`, `messages.js`                                                                |
| `compaction-trigger.ts`                                                                                                                          | when a context is too large: token estimation, the overflow and threshold decisions                                                                                                                                                                | pi-coding-agent `compaction/compaction.js`, `agent-session.js`                                                     |
| `compaction.ts`                                                                                                                                  | cut points, the summary prompts and requests, the compaction that is then stored                                                                                                                                                                   | pi-coding-agent `compaction/compaction.js`                                                                         |
| `compaction-utils.ts`                                                                                                                            | files the summarized tool calls touched; the conversation as text; the summarization system prompt                                                                                                                                                 | pi-coding-agent `compaction/utils.js`                                                                              |
| `settings-types.ts`, `settings-storage.ts`, `settings.ts`                                                                                        | the embedded agent's settings: pi's two settings files and an in-memory snapshot, merged with pi's defaults, the legacy migrations and the compaction write                                                                                        | pi-coding-agent `core/settings-manager.js`                                                                         |
| `auth-storage.ts`                                                                                                                                | pi's `auth.json`: a key or OAuth record per provider, the runtime key, the fallback resolver, and a token refresh that concurrent processes run once under a file lock                                                                             | pi-coding-agent `core/auth-storage.js`                                                                             |
| `model-registry.ts`, `model-registry-schema.ts`                                                                                                  | pi-ai's model catalog plus `models.json`: the schema and its validation errors, custom providers and models, overrides, providers registered at runtime; the key, headers and base URL a request needs                                             | pi-coding-agent `core/model-registry.js`, `utils/json.js`                                                          |
| `resolve-config-value.ts`                                                                                                                        | `!command` and `${ENV}` config values and headers, with the command cache                                                                                                                                                                          | pi-coding-agent `core/resolve-config-value.js`, `utils/shell.js`                                                   |
| `file-lock.ts`, `atomic-file.ts`                                                                                                                 | the `<file>.lock` directory lock and the one-step file replace the settings and auth stores write with                                                                                                                                             | proper-lockfile 4.1.2 `lib/lockfile.js`, `lib/mtime-precision.js` (MIT, as pi calls it)                            |
| `paths.ts`, `uuid.ts`                                                                                                                            | path resolution of the session store, the file tools and the agent directory, UUIDv7 session ids                                                                                                                                                   | pi `paths.js`, `uuid.js`, `config.js`                                                                              |
| `tools/read.ts`, `tools/write.ts`, `tools/edit.ts`                                                                                               | the file tools KaijiBot offers: schemas, truncation and continuation notices, image handling, exact-text replacement with the diff and patch it reports                                                                                            | pi-coding-agent `core/tools/read.js`, `write.js`, `edit.js`                                                        |
| `tools/truncate.ts`, `tools/path-utils.ts`, `tools/file-mutation-queue.ts`, `tools/edit-diff.ts`, `tools/image-mime.ts`, `tools/image-resize.ts` | the pieces the three tools are built from                                                                                                                                                                                                          | `truncate.js`, `path-utils.js`, `file-mutation-queue.js`, `edit-diff.js`, `utils/mime.js`, `utils/image-resize.js` |
| `tools/line-diff.ts`                                                                                                                             | the line diff and unified patch behind the edit tool's `details` (pi used the `diff` package, a dependency KaijiBot never declared)                                                                                                                | — (jsdiff's algorithm and tie-breaking, reimplemented)                                                             |
| `transport.ts`                                                                                                                                   | `ModelTransport` (the narrow seam) and the pi-ai adapter over `streamSimple`                                                                                                                                                                       | —                                                                                                                  |
| `types.ts`                                                                                                                                       | the loop's vocabulary, the transcript message `AgentMessage` with its session-level members, and the seams `LoopAgent`, `LoopSession`, `SessionStore`                                                                                              | structurally identical to pi-agent-core's types; the session-level messages: pi-coding-agent `core/messages.js`    |
| `extensions.ts`                                                                                                                                  | the slice of an extension API and context that the bundled hooks are written against: `ExtensionAPI` with its two events, `ExtensionContext`, `ExtensionFactory`, `ContextEvent`, and `ToolDefinition`, the tool shape the runner's adapter builds | the part of pi-coding-agent `core/extensions/types.d.ts` the hooks and the tool adapter use                        |
| `skills.ts`                                                                                                                                      | `Skill` and `SourceInfo`: a skill as the prompt lists it                                                                                                                                                                                           | pi-coding-agent `core/skills.d.ts`, `core/source-info.d.ts`                                                        |
| `ab/`                                                                                                                                            | the real-model A/B of M5a: 24 checked tasks, two isolated gateways on copies of the state directory, the driver and the statistics (see [Real-model A/B](#real-model-ab))                                                                          | —                                                                                                                  |

The runner side of the bridge is `src/agents/pi-embedded-runner/run/native-session.ts`:
the default stream function (auth, timeouts, retry settings, provider attribution
headers), the tool adapter and the block-images conversion that pi's
`createAgentSession` used to provide. They are ports too, so a run builds the
same requests from the same settings that pi's loop built. Next to it,
`run/native-compaction-hook.ts` runs the compaction safeguard — an extension
written against the engine's `ExtensionAPI` — as the loop's `beforeCompact`
hook, with pi's extension-runner semantics, and `run/native-context-pruning.ts`
runs cache-TTL context pruning, another such extension, as the session's
`transformContext`. The settings a run reads are
prepared outside the runner by `src/agents/pi-project-settings.ts`, with the
engine's settings manager (see [Settings](#settings)); model access is built
the same way (see [Model access](#model-access)). The `ab/` harness compared
this loop with pi's while pi's loop was in the repo
([Real-model A/B](#real-model-ab)).

## Seams

The runner drives a loop through three structural interfaces in `types.ts`:

- **`LoopAgent`** — what the loop is: state, `prompt` / `steer` / `followUp` /
  `abort`, the stream function and its hooks.
- **`LoopSession`** — what a session is for the runner: the agent, the store,
  `prompt` / `steer` / `abort`, `messages`, `sessionId`, `sessionFile`,
  `isStreaming`, `isCompacting`, `subscribe`.
- **`SessionStore`** — the public API of a session store (append, branch,
  `buildSessionContext`, …).

The engine's `EngineAgent`, `EngineSession` and `SessionManager` satisfy them,
and the runner names only these. The loop is created in one place, where the
session is (`src/agents/pi-embedded-runner/run/attempt.ts`); everything
downstream of that point — system prompt, history sanitizing, the overflow
precheck, tool results guards, the gateway subscription, transcript rewrites —
is the runner's own code, written against the seams.

Two things the seams do not cover, on purpose:

- Members the runner reads off the store although the seam does not name them
  (`sessionId`, `flushed`, `fileEntries`, `byId`). `prepareSessionManagerForRun`
  (`src/agents/pi-embedded-runner/session-manager-init.ts`) takes the store as
  `unknown` and narrows it to exactly those members; the engine's store keeps
  the runtime field names pi's had, which is why that code is unchanged.
  S11a–c of the parity suite exercise them.
- The tool-result guards the runner adds (`flushPendingToolResults`,
  `clearPendingToolResults`). They are optional members the runner installs on
  whichever store it gets (`guardSessionManager`).

## How a turn runs

```
gateway → runEmbeddedPiAgent → run.ts (outer loop: retries, compaction, failover)
  → attempt.ts: open the store, resolve tools, settings, system prompt
  → createEngineSession({ model, thinkingLevel, tools, sessionManager, streamFn, … })
  → EngineSession.prompt(text)
      → EngineAgent.prompt → runAgentLoop
          → streamFn (pi-ai streamSimple) → assistant message events
          → tool calls → tool-runtime.ts → toolResult messages
          → repeat until the model ends the turn without tool calls
      → every message is appended to the session store as it completes
  → subscribeEmbeddedPiSession → gateway events (lifecycle, assistant, tool, item)
```

Nothing is mocked: the real `runEmbeddedPiAgent`, the real pi-ai transport and
a local fake model server.

## File tools

`read`, `write` and `edit` are ports of pi's coding tools and live in
`tools/`. KaijiBot builds its tool list from them
(`src/agents/pi-tools.ts`, `src/agents/pi-tools.read.ts`); the sandbox and
host wrappers, the workspace guards and the image sanitation around them are
unchanged, so the tools reach the model with the same schemas, descriptions
and answers pi's tools put on the wire.

While pi was installed, `tools/pi-reference.test.ts` compared the port with the
real pi tools: identical name, label, description and schema; the same answer
and the same files left behind for the same call on identical directories
(text, truncation and offset cases, the four image types, CRLF, BOM, fuzzy
matching, every error, 150 random multi-edit rounds); the truncation helpers
against pi's exported ones. It retired with the packages on 2026-11-30.
`tools/file-tools.test.ts` and `tools/file-tools-units.test.ts` pin the
behavior without pi and stay.

Known differences from pi's tools:

1. **Resized images have different bytes.** pi decodes and encodes with Photon
   (WASM), a dependency KaijiBot never declared. The port keeps pi's limits
   and candidate order but encodes with KaijiBot's own image pipeline
   (`src/media/image-ops.ts`): the same type at the same size (asserted for
   one oversized image while the reference test existed), other bytes. An
   image inside the limits is passed through byte for byte.
2. **Very large images are omitted.** Above the image pipeline's input limit of
   25 million pixels an image is reported as not resizable; pi resized it.
3. **A very large edit gets a coarser patch.** The line diff stops after
   `MAX_SEARCH_STEPS` (3 million, about 0.4 s per search; an edit searches
   once for the diff and once for the patch) and reports one replacement for
   the span between the common head and the common tail. Below the budget the
   diff and the patch were byte-equal to jsdiff's (fixed, 3000 random and
   large cases, compared while the reference test existed).

## Settings

The settings an agent run reads are pi's: the global `<agentDir>/settings.json`
merged with the project `<cwd>/.pi/settings.json`, with pi's defaults where a
value is missing (`settings-types.ts`, `settings-storage.ts`, `settings.ts`,
ported from pi-coding-agent's `core/settings-manager.js`). The engine reads the
files pi's loop read, so a settings file keeps applying:

- `src/agents/pi-project-settings.ts` decides what the run reads — pi's own
  files, or a snapshot built from them with the plugin settings merged in and
  the project settings sanitized or dropped — and hands the engine's manager to
  the runner. KaijiBot's compaction precheck uses it too.

The engine's manager differs from pi's only in how it writes a file: the file
is replaced in one step (pi rewrote it in place, which let a concurrent reader
see half of it), and its lock (`file-lock.ts`, shared with the auth storage)
is taken without `proper-lockfile`, a dependency KaijiBot never declared — as a
`<file>.lock` directory with pi's 10 s stale threshold, so a lock pi's loop
left behind is still recognized. Reads, the legacy migrations, the defaults,
overrides and `reload()` dropping them (F14) and the compaction write were
compared with pi's class in `settings-reference.test.ts` until that retired
with the packages; `settings.test.ts` pins them now. S19 runs a compaction
whose thresholds come from the settings file.

## Model access

Which models exist, which key a request uses and which headers and base URL it
carries come from two pi classes, both ported. The auth storage
(`auth-storage.ts`) is pi's `auth.json`: a key or OAuth record per provider, the
runtime key, a fallback resolver, and a token refresh that concurrent processes
run once under a file lock. The model registry (`model-registry.ts`, its typebox
schema in `model-registry-schema.ts`) is pi-ai's model catalog plus
`models.json` — validation, custom providers and models, overrides, providers
registered at runtime — resolved to the key, headers and base URL a request
needs. Config values (`!command`, `${ENV}`) resolve as in pi
(`resolve-config-value.ts`).

One rule: **the engine's classes serve a run and discovery alike.**

- `src/agents/pi-model-discovery.ts` — model discovery for the commands, the
  gateway and the provider catalog — builds the engine's classes.
- `src/agents/pi-embedded-runner/model.ts` builds the same classes for a run
  (`resolveModel` and `resolveModelAsync`): the runtime auth controller and the
  session share one auth-storage object, and the compaction precheck, which
  runs through an engine session, gets them from the same place.
- Both are held through the structural contracts `AuthStorageLike` and
  `ModelRegistryLike` (`auth-storage.ts`, `model-registry.ts`) — the same idea
  as `LoopAgent` and `LoopSession`: a consumer names the surface it calls.

The ports differ from pi's classes in how a file is written, as the settings
manager does ([Settings](#settings)): `auth.json` is replaced in one step, and
the lock is the engine's own port of `proper-lockfile` (`file-lock.ts`) — a
`<file>.lock` directory with the stale threshold and retry options pi passes, so
a lock pi's loop left behind is still recognized. Everything else is pi's logic
as it stood; it was compared with pi's own classes in
`auth-storage-reference.test.ts` (13 cases) and
`model-registry-reference.test.ts` (32 cases: 22 `models.json` layouts and the
runtime registrations) until those retired with the packages. `file-lock.test.ts`,
`atomic-file.test.ts`, `resolve-config-value.test.ts`, `auth-storage.test.ts`
and `model-registry.test.ts` pin the behavior without pi.

The provider attribution headers a request carries (`HTTP-Referer`,
`X-OpenRouter-Title`) are not the registry's: they come from the runner's
default stream function (`run/native-session.ts`) and are still pi's. Whose
identity KaijiBot's loop should report is an open decision.

## Intentional differences from pi

The parity suite asserts these
(`test-helpers/engine-differences.ts`); everything else equals the artifacts
recorded from pi's loop, which the same test asserts explicitly.

1. **Tools.** pi activates its own default built-ins next to whatever the runner
   passes, which is how `bash`, `edit` and `write` are offered even when
   `tools.allow` names only `read`, and how pi's `bash` runs outside KaijiBot's
   tool policy (F1). KaijiBot's loop runs exactly the tools it is given. A
   model that calls `bash` anyway gets `Tool bash not found`.
2. **The configured compaction reserve takes effect.** On pi's loop
   `resourceLoader.reload()` ran right after KaijiBot applied
   `agents.defaults.compaction` to the settings, and recomputed them from the
   settings files, so both of pi's checks always ran on pi's default 16384
   (F14). KaijiBot's loop loads no pi resources; the configured `reserveTokens`
   (floored at KaijiBot's `reserveTokensFloor`, default 20000) reaches the
   overflow precheck and the engine's own end-of-turn check alike, and the
   configured `keepRecentTokens` feeds the cut point.
   **A deployment that sets `agents.defaults.compaction.reserveTokens` runs on
   pi's default until it moves to KaijiBot's loop — the only loop in the repo
   since 2026-11-30; from then on the configured value applies.**
3. **A session file without an assistant message can be written.** The runner
   empties such a file and asks the engine to rewrite it on the first reply; pi
   recreated it exclusively and failed with `EEXIST`, which made the session
   unusable (F2). The engine's store replaces the empty file.
4. **Optional stage timing.** pi's loop recorded no timings on the messages it
   wrote. With `agents.defaults.loop.stageTiming: true` KaijiBot's loop adds
   `timing: { prepMs, ttftMs, durationMs }` to every final assistant message
   and `timing: { durationMs }` to every tool result; the session store keeps
   both, and neither reaches the provider. Off (the default), the messages are
   the objects the stream produced, as before (S20).
5. **A refused turn reports its recovery (2026-12-28).** A turn the runner
   refuses before the loop starts (precheck overflow) left no event at all on
   pi's loop, so clients showed it as idle while the runner retried compaction
   (up to 51 s in the lab), with no stop key, and a run that never reached the
   loop had no end. The runner now reports lifecycle `start` before the first
   recovery attempt, one `compaction` start/end pair per attempt
   (`willRetry`/`completed`), and lifecycle `error` with `loopNeverRan: true`
   when it gives up; the reply itself stays the overflow payload. S10c, S10d
   and S10e assert these events (`refusedTurnEvents`).

What these differences look like per scenario is in the
[native column of the scenario catalog](parity-baseline.md#scenario-catalog).

## Running

```bash
pnpm test src/agent-engine            # the engine's tests + the parity suite (~2 min on a quiet machine)
pnpm test src/agent-engine/engine-parity.test.ts -t=S20   # one scenario (the router forwards vitest's flags)
KAIJIBOT_PARITY_DUMP=/tmp/parity pnpm test src/agent-engine       # write every scenario's raw artifacts
node scripts/regression-flag-diff.mjs src/agent-engine --flag agents.defaults.loop.stageTiming
node scripts/check-loop-layer-usage.mjs --list   # the two gates, both 0
bun src/agent-engine/ab/run.ts all    # the real-model A/B harness of M5a (see Real-model A/B)
```

The first real turn in a process pays a ~40 s warm-up (the plugin SDK alias is
transpiled through jiti); it runs in `beforeAll`. Run the suite on a machine
that is not otherwise loaded: while pi's loop was still in the repo and the
suite ran once per engine, the two warm-up hooks under a load average near 20
once hit their 180 s timeout (`Failed Suites 2` in the log, 60 scenarios
skipped) and a comparison diverged in the contended process, while the same
tree passed in under three minutes once the machine was free. Read
`Failed Suites` and `Hook timed out` before a diff.

A red whose only failure is `clientAborted` (`expected false to be true`) is
the fake server observing an abort late, not a loop difference: the flag needs
two event-loop polls after the engine aborted, and the harness's `close()`
resolves before the `close` of the connection it destroys. A loaded machine
makes it likely, and a proxy variable makes it likelier — the runner's global
`EnvHttpProxyAgent` sends the loopback requests to the proxy unless
`NO_PROXY` names `127.0.0.1` exactly (it honors `*`, exact hosts and
`*.suffix`, not `127.*`). Run the suite on a machine that is not otherwise
loaded and, where a proxy variable is set, with the proxy variables unset:
`env -u HTTP_PROXY -u http_proxy -u HTTPS_PROXY -u https_proxy pnpm test src/agent-engine`.
The evidence is in `parity-baseline.md`.

`scripts/check-loop-layer-usage.mjs` also runs at the end of `pnpm check`. It
counts the files that import `@earendil-works/pi-agent-core` or
`@earendil-works/pi-coding-agent` and the tests that mock either; both limits
are 0 since M5b and no file is exempt. The flag diff
(`node scripts/regression-flag-diff.mjs src/agent-engine --flag agents.defaults.nativeLoop`)
still runs and reports `REGRESSIONS: 0`, but it compares the loop with itself:
the key has no effect since pi's loop was removed.

## Real-model A/B

`src/agent-engine/ab/` measures what the parity suite cannot: whether the
native loop completes multi-step tool tasks as often as pi's, and how long a
turn takes on each (criteria P2 and the latency half of P5). It is a driver
around two real gateways, not a test — it calls the real model, so it is run by
hand and never by `pnpm test`. The pass recorded for the acceptance is in
[parity-baseline.md](parity-baseline.md#real-model-ab-m5a).

The harness compared KaijiBot's loop with pi's while pi's loop was in the repo
(M5a, 2026-11-30). Its `pi` gateway now runs this same loop — the key it sets
in that copy's config no longer selects anything — so a new run would compare
the loop with itself. It is kept as the record of how the acceptance numbers
were produced.

**Two copies of the state directory, two gateways.** `run.ts all` copies
`~/.kaijibot` to `/tmp/kb-ab/state-pi` and `/tmp/kb-ab/state-native` and
rewrites each copy's config: every channel is off (a second gateway with the
same app identity would answer real users twice), cognitive, proactive
delivery, tasks and cron are off, the heartbeat is off, the gateway binds to
loopback on port 18795 (pi) or 18796 (native) with a fresh token, and every
path is moved into the copy. Only the native copy sets
`agents.defaults.nativeLoop: true`. The gateway's home, state directory and
config path are pinned by environment as well, because much of the code builds
`~/.kaijibot/...` from the home directory. Both gateways are started from the
working tree's `dist/` the way production starts (`node kaijibot.mjs
gateway`), so run `pnpm build` first. `src/agent-engine/ab/isolation.ts`
asserts before the first turn, after every round and after the run that no
gateway listens on a production port (18789, 18790, 18791, the CDP range from 18800) and that neither holds a file open under the real state directory; the
run id must not appear in a path or a session key there.

**The tasks (`ab/tasks/`).** 24 tasks: 19 file tasks — CSV and log
aggregates, JSON merges, validation, time zones, units, semver order, a Caesar
cipher, templates, stock across nested directories, a join of two CSVs with an
orphan row, mentions across notes with decoys, anagrams, deduplication — and
5 code tasks on CommonJS fixtures (fix `stats.cjs`, fix `range.cjs`, implement
`fizzbuzz.cjs`, implement `validate.cjs`, rename a function across three
files). Each is built from a per-round seed, has a reference solution, and is
checked by code, never by a model: `ab.test.ts` proves for every task and
three seeds that the check fails on the untouched fixture, passes after the
reference solution, and that no output of the reference solution is empty (a
reference that counts nothing passes its own check — that is how the first
pass caught a token offset in the log-counting task), and for that task it
counts the log a second way and checks the result against the check. A round
passes when its checks pass; no deliverable exists unless a tool wrote it, so
a passing round always ran the loop. The tasks are built to need three or more
tool calls when the files are read and written one by one; a model may
shortcut through the shell and need fewer, and those rounds are counted and
reported, not failed.

**What is measured.** One turn per engine per round, the same task, the same
prompt text, the same model and thinking level; the order alternates (pi first
in odd rounds, native first in even ones) and only one turn runs at a time.
Two latencies per turn: the wall-clock from the driver's `chat.send` to the
final `chat` event, and the gateway's own `embedded run done` duration. The
population is every turn that reached a final reply; turns that errored or
timed out count as failures for P2 and are left out of P5. Quantiles are
nearest-rank; P5 passes when the native median and p90 of both latencies are
at most 1.10 times pi's. A turn that hits the model API's rate limit is
retried after 60 s and 120 s in a fresh session; each turn waits for a 1-min
load of 5 or less (up to 10 minutes) and records the load it ran under.

A turn's time is the model's, mostly, so the summary also says where it went.
Both engines write the same session format, and its timestamps split a turn: an
assistant message is created when its request starts and written when its
answer is complete, a tool result when its tool has run. From that come the
model's response time per request, the tools' time and the loop's own time per
step (a tool result written to the next request started); from the gateway's
`embedded run` log lines, the time before the run and before the first request;
and, paired by round — the same task on both engines — how often native's
wall-clock was the lower one and the median of the per-round ratios. These are
informational; the verdict rests on the criteria above.

One thing the copies cannot pin: every gateway on the machine writes its file
log to `/tmp/kaijibot/kaijibot-<date>.log` (`logging.file` is read by the
daemon status command only), so an A/B gateway's warn and error lines land in
the file production's gateway writes too.

**Run end.** A run normally ends with the gateway's `chat` event carrying
`state: "final"` or `"error"`. `ab/run-tracker.ts` also reads the agent
lifecycle stream: when the gateway reports a lifecycle `error` and neither a
retry nor a final event follows within 30 s, the turn ends as an error there
instead of waiting for the 600 s turn timeout. The case it guards against was
read from the gateway's code, not observed: its agent-event handler skips the
chat error final for a `chat.send` run that is still active, and the dispatch
path emits one only when the run's promise rejects (see
[the A/B notes in parity-baseline.md](parity-baseline.md#real-model-ab-m5a)).

**Commands** (from the repo root; `AB_GATEWAY_TOKEN` holds the token the
copies are made with, the API key is whatever the copied state already has):

```bash
AB_GATEWAY_TOKEN="$(openssl rand -hex 24)" bun src/agent-engine/ab/run.ts setup    # make the two copies
AB_GATEWAY_TOKEN="$(openssl rand -hex 24)" bun src/agent-engine/ab/run.ts all      # copies, gateways, probes, all rounds
bun src/agent-engine/ab/run.ts all --rounds 1 --fresh     # a smoke pass: probe + one round, fresh run
bun src/agent-engine/ab/run.ts report                     # rebuild summary.md from rounds.jsonl
bun src/agent-engine/ab/run.ts clean                      # remove the copies and the token, keep the results
```

`all` resumes a run: rounds already in `<root>/rounds.jsonl` are skipped. The
results are `<root>/rounds.jsonl` (one row per turn), `<root>/summary.md`
(the tables) and `<root>/run.json` (code revision, dist build time, model, the
loop flag each gateway reported, network). A resumed run needs the same token
as the copies were made with. The copies hold real credentials, so `clean`
them when the run is over.

**The proxy.** The gateways inherit the shell's proxy variables.
`AB_DIRECT_MODEL_HOSTS=api.z.ai,…` appends those hosts to `NO_PROXY` for the
gateways alone: on 2026-11-30 Node's connections through this machine's proxy
to `api.z.ai` were reset (`ECONNRESET`, with either ALPN), while a direct
connection answered, so the A/B sends model traffic to those hosts directly.
Both engines use the same path; the first run recorded it in its results.

**Unit tests.** `pnpm test src/agent-engine/ab.test.ts` covers the task set
(count, determinism, every check, informative reference solutions), the config
sanitization, the run tracker, the environment rewrite, the transcript
accounting and the statistics.

## Not in this milestone

What each milestone left, and what is still open:

- **M2 — the compaction safeguard and transcript surgery.** The engine's
  end-of-turn compaction is ported (S10 produces pi's artifacts) and runs the
  compaction safeguard when `agents.defaults.compaction.mode` is
  `"safeguard"` (S17 does too); the runner's own compactions — `/compact`,
  the overflow precheck and the other callers of `compactEmbeddedPiSession` —
  run on an engine session: `EngineSession.compact()` in
  `src/agent-engine/session-compaction.ts`, a port of pi's
  `AgentSession.compact()`, with the engine's settings and model registry and
  the safeguard as the session's `beforeCompact` hook (`compact.native.test.ts`).
  Every session read and write that goes through a session store uses the
  engine's (`session-store.ts`): the gateway's checkpoints, abort and `/new`
  paths and chat.send's media-path rewrite, `/export-session`, `/btw`, the
  ACP transcript, and the runner's transcript rewrite, tool-result truncation
  and post-compaction truncation. chat.history and memory consolidation never
  used a session store: they read the files as JSONL text, whose format is
  unchanged.
- **M3 — the rest of the pi surface.** The settings reader (see
  [Settings](#settings)), the read / write / edit tools with the file-mutation
  queue and the truncation helpers (see [File tools](#file-tools)), and the
  auth storage and model registry (see [Model access](#model-access)) are
  ported. The requests the loop sends still carry **pi's provider attribution
  headers** (OpenRouter, NVIDIA NIM, Cloudflare, opencode) exactly as pi's
  did; whose identity KaijiBot's loop should report is an open decision.
- **M4 — types and tests off the packages; M5 — removal (complete
  2026-11-30).** The loop vocabulary comes from the engine (`types.ts`) —
  through `kaijibot/plugin-sdk/agent-harness-runtime` for extensions — and so
  do the bundled hooks' extension types and the tool definition
  (`extensions.ts`) and the skill type (`skills.ts`). The tests that build or
  read session files go through the engine's store. The tests that held the
  engine's ports against pi's own classes — the session store, the auth
  storage, the model registry, the settings manager, the file tools and the
  skills formatter — retired with the packages; the suites beside them pin the
  behavior without pi, and `node scripts/check-loop-layer-usage.mjs` keeps
  the repo at zero imports of either package. The real-model A/B of M5a ran
  on 2026-11-30 ([results](parity-baseline.md#real-model-ab-m5a)) and the
  operator accepted it the same day.
- **Context pruning (ported 2026-12-01).** Cache-TTL context pruning is in
  effect again. `agents.defaults.contextPruning.mode: "cache-ttl"` was an
  extension pi's session loaded (`src/agents/pi-hooks/context-pruning/`), and
  the removal had left the setting doing nothing. The engine session now takes
  a `transformContext` (`session.ts`), and the runner builds the pruner as that
  hook (`src/agents/pi-embedded-runner/run/native-context-pruning.ts`) with pi's
  `emitContext` semantics: a copy of the messages, the handlers one after
  another, a handler that throws logged and skipped. The setting is off by
  default; the config loader turns it on for Anthropic models
  (`applyContextPruningDefaults` in `src/config/defaults.ts`), and a provider
  plugin may declare its models eligible (`isCacheTtlEligible`).
- **Still open.**
  - **`agents.defaults.nativeLoop`** is a deprecated key with no effect, kept
    so that existing configs keep validating.
  - **The A/B harness** (`ab/`) compares the loop with itself since pi's loop
    left (see [Real-model A/B](#real-model-ab)).

## Provenance

The engine is a port of the agent loop and session layer of
[pi](https://github.com/earendil-works/pi) 0.79.4, reorganized around three
seams and with the differences listed above. Every file names the module it
was ported from. One source is not pi's: the file lock (`file-lock.ts`) is a
port of `proper-lockfile` 4.1.2, which pi's loop called and KaijiBot never
declared. Message and provider types come from `@earendil-works/pi-ai`, which
stays the transport.

Both ports are used under the MIT License. The notices below are the license
texts of the versions that were ported: pi's `LICENSE` at the commit the
0.79.4 npm package was built from, and `proper-lockfile`'s at 4.1.2.

```text
MIT License

Copyright (c) 2025 Mario Zechner

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

```text
The MIT License (MIT)

Copyright (c) 2018 Made With MOXY Lda <hello@moxy.studio>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```
