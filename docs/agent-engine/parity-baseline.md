# Agent Loop Parity Baseline

> Frozen behavior of the pi-based agent loop (`src/agents/pi-embedded-runner/`),
> recorded before the in-house loop replaces it, plus the findings the recording
> exposed. The acceptance criteria this baseline serves are in
> [ACCEPTANCE.md §8](../ACCEPTANCE.md#8-in-house-agent-loop-自研循环-agentsdefaultsnativeloop).
>
> Status: milestone M0 (2026-11-28), pi engine only. Every expectation below is
> asserted by `src/agent-engine/engine-parity.test.ts`; that file is the source
> of truth, this page explains it.

## How the parity harness works

`src/agent-engine/test-helpers/` drives real turns through the production entry
point `runEmbeddedPiAgent` and records everything observable:

- **Zero mocks.** Real pi session → pi-ai transport → a local fake
  OpenAI-completions server (`fake-model-server.ts`). Every request body is
  recorded; each scripted model reply is consumed in order, and unused scripts
  roll over to the next turn.
- **Artifacts per scenario** (`run-scenario.ts`): every request, the session
  JSONL as written, the gateway-facing event stream, the run result, and — when a
  scenario opts in with `captureLogs` — the runner's warn-level log lines.
- **Hermetic.** Temp home, empty bundled-plugin directory, one allowlisted skill
  (`weather`) so the system prompt does not embed the machine's `~/.agents/skills`.
- **Same scenario, either engine.** A scenario never names the engine; the test
  runs it once per entry of `KAIJIBOT_PARITY_ENGINES` (default `pi`).

Commands:

```bash
pnpm test src/agent-engine                                   # pi engine only (M0)
KAIJIBOT_PARITY_ENGINES=pi,native pnpm test src/agent-engine # both engines (M1)
KAIJIBOT_PARITY_DUMP=/tmp/parity pnpm test src/agent-engine  # write raw artifacts
KAIJIBOT_PARITY_LOG_LEVEL=info pnpm test src/agent-engine    # deeper captured logs
```

Cost: the first scenario in a process pays a one-time ~40 s warm-up (the plugin
SDK alias is transpiled through jiti), every later scenario takes 0.3–1 s. The
warm-up runs in `beforeAll` so it is never attributed to a scenario.

Adding a scenario: write a builder in `scenarios.ts` (returns `ScenarioSpec`),
add one `it` block that runs it and asserts the artifacts. Name it with the next
free `S` number; the numbers are stable and referenced here and in
`ACCEPTANCE.md` §8.

## Scenario catalog

| Scenario          | Exercises                                                                                              | Frozen expectation (summary)                                                                                                                                                                                                                                                                                                                 | Findings |
| ----------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| S1                | plain text turn                                                                                        | one `POST /v1/chat/completions`; body keys `model, messages, stream, store:false, tools`; tools `read, bash, edit, write`; first message is the KaijiBot system prompt; reply block, lifecycle `start, end`; session = header, `model_change`, `thinking_level_change`, `model-snapshot`, user, assistant, `kaijibot:bootstrap-context:full` | F11      |
| S2                | single tool call                                                                                       | `read` runs, result fed back, final reply; tool-call ids are alphanumeric on the wire, original in the session file                                                                                                                                                                                                                          | F4       |
| S3                | multi-step and parallel tool calls                                                                     | tool results appended in call order; the request prefix is unchanged turn to turn                                                                                                                                                                                                                                                            | —        |
| S4                | mid-turn steer                                                                                         | `queueEmbeddedPiMessage` becomes a user message right after the pending tool results, inside the same turn                                                                                                                                                                                                                                   | F12      |
| S5a               | abort by run `abortSignal` mid-stream                                                                  | timeout payload (`isError`), `aborted: true`, partial text streamed but never a reply; session keeps an `aborted` assistant with the partial text plus a `kaijibot:prompt-error` entry                                                                                                                                                       | F6       |
| S5b               | abort by gateway mid-stream                                                                            | same session state; no payload at all                                                                                                                                                                                                                                                                                                        | F6       |
| S5c               | abort by gateway during a tool call                                                                    | the running command is killed (`Command aborted by signal SIGTERM`), the turn ends `aborted` with `stopReason: "toolUse"`                                                                                                                                                                                                                    | F6       |
| S6                | LLM idle timeout                                                                                       | idle-timeout payload after the 1 s idle timeout; the streamed partial reached the client, the persisted assistant content is empty                                                                                                                                                                                                           | F7       |
| S7                | model HTTP 500                                                                                         | one attempt plus three retries about 2 s, 4 s, 8 s apart; every failed attempt persists an `error` assistant message; final payload is the provider error                                                                                                                                                                                    | F5       |
| S8a–d             | implicit prompt handling                                                                               | `/help`, `/skill:…`, `{{template}}` all reach the model verbatim                                                                                                                                                                                                                                                                             | F8       |
| S9                | unknown tool call                                                                                      | the call fails (`Tool no_such_tool not found`), but neither the call nor the error reaches the model: the next request is a clean `system, user` pair                                                                                                                                                                                        | F3       |
| S10               | pi's end-of-turn threshold compaction                                                                  | a turn whose reported context exceeds `contextWindow − 16384` is summarized when it ends; nothing is cut from a single exchange, so the summary describes an empty conversation and the full history stays; a `compaction` entry is written before the turn's bootstrap marker                                                               | F10, F13 |
| S10b              | window too small for the system prompt (16k)                                                           | every turn is refused before any model request with the overflow message; nothing is persisted beyond the session header                                                                                                                                                                                                                     | F9, F14  |
| S10c              | preemptive (precheck) compaction                                                                       | the prompt is held back, the session compacted, the prompt retried; one summary request, `compactionCount: 1`; the run log shows `reserveTokens=16384` although the config asked for 24000                                                                                                                                                   | F10, F14 |
| S10d              | configured reserve ignored                                                                             | `reserveTokens: 30000` on a 32k window, 5100-token context: nothing is compacted                                                                                                                                                                                                                                                             | F14      |
| S10e              | overflow refusal on a fresh session                                                                    | the oversized first prompt is refused; the next, normal prompt is answered by the model and then the run rejects with `EEXIST`, leaving the session file empty                                                                                                                                                                               | F2, F9   |
| S11a–c            | pre-existing session file without assistant message (header only, unanswered user message, empty file) | every turn: the model is called, the reply block is emitted, the run rejects with `EEXIST`, the file is left empty                                                                                                                                                                                                                           | F2       |
| S12               | transient run                                                                                          | no session file; `agentMeta.sessionId` is a random UUID                                                                                                                                                                                                                                                                                      | —        |
| S13               | `sessions_yield`                                                                                       | one request, no payload, `stopReason: "end_turn"`; the session keeps the tool call, its result and a hidden `kaijibot.sessions_yield` message                                                                                                                                                                                                | —        |
| S14               | missing API key                                                                                        | `runEmbeddedPiAgent` throws `No API key found for provider …`                                                                                                                                                                                                                                                                                | —        |
| S15               | request prefix stability                                                                               | each request starts with the bytes of the previous one                                                                                                                                                                                                                                                                                       | —        |
| S16               | pi's built-in `bash`                                                                                   | offered to the model although no KaijiBot config enables it; a call really executes; the command output never reaches the model and the call is not persisted                                                                                                                                                                                | F1, F3   |
| flag-off baseline | S1, S2, S3, S15 with `nativeLoop` unset                                                                | request payloads byte-for-byte equal to the committed snapshot                                                                                                                                                                                                                                                                               | —        |

Scenario → acceptance criterion (ACCEPTANCE.md §8): P1 ← S1, S15. P3 ← S4,
S5a–c, S6, S7, S13. P4 ← S10, S10b–e. P5 ← S15. P6 ← the flag-off baseline
snapshot (`src/agent-engine/__snapshots__/engine-parity.test.ts.snap`) plus
`node scripts/regression-flag-diff.mjs src/agent-engine --flag agents.defaults.nativeLoop`.
P2 (multi-step task completion) and the latency half of P5 need the live A/B of
M5 and are not covered here.

## Findings

Each finding is the current behavior of the pi loop. "Confirmed" means the
parity suite reproduces it from the production entry point; the suite is the
regression test. None of these is changed by the loop swap itself: a fix is a
separate commit with its own characterization test, because it changes what the
flag-off engine sends.

### F1 — pi's built-in `bash` tool bypasses the tool policy (S16, S1)

The runner hands pi an undefined built-in tool list, so pi activates its default
set `read, bash, edit, write`. KaijiBot's wrappers override `read`, `edit` and
`write` by name, but `bash` is pi's own: it is offered and executes regardless of
`tools.allow` / deny rules, which only govern KaijiBot tools (`exec`, …).
Confirmed. Fixing it changes the request `tools` array (criterion P6), so it
needs a deliberate snapshot update.

### F2 — a session file without an assistant message cannot be written (S11a–c, S10e)

`prepareSessionManagerForRun` truncates such a file to zero bytes and asks pi to
flush header + user + assistant on the first reply. pi creates the file
exclusively (`wx`), which fails because the empty file still exists. Result: the
model is called and its reply is emitted, then the run rejects with `EEXIST`;
the file stays empty and every later turn repeats this. Triggers: a pre-created
header-only file (what `/new` writes), and a first turn refused for context
overflow (S10e). Confirmed in the harness. **Production reachability of the
`/new` path is not confirmed**: production transcripts are healthy and the
session born after a `/new` carries an engine-written header. A faithful
end-to-end `/new` reproduction is the first step of the fix.

### F3 — tool calls outside KaijiBot's tool list are executed but never replayed (S9, S16)

A call to a tool the runner does not know (an unknown name, pi's `bash`) runs,
but the follow-up request is a clean `system, user` pair: the model never sees
the call or its result, and the session keeps only the `toolResult`. For `bash`
that means a command's side effects happen and its output is lost. Confirmed.

### F4 — replayed tool-call ids are sanitized (S2, S3)

History ids are reduced to alphanumerics on the wire (`call_alpha` →
`callalpha`, `src/agents/tool-call-id.ts`); the session file and the events keep
the original. Informational.

### F5 — model errors are retried three times with exponential backoff (S7)

About 2 s, 4 s, 8 s between attempts; each failed attempt persists an assistant
message with `stopReason: "error"`; the last error becomes the payload.
Informational.

### F6 — the abort outcome depends on the entry point (S5a–c)

The run-level `abortSignal` reports a timeout payload (`isError`), a gateway
abort reports no payload; both persist an `aborted` assistant with the partial
text. An abort during a tool call kills the command instead of waiting for it.
Informational for parity; the in-house loop must reproduce both shapes.

### F7 — idle-timeout partial text is streamed but not persisted (S6)

The client received the partial as a partial update; the persisted assistant
content is empty. Informational.

### F8 — the engine does not expand commands, skills or templates (S8)

`/help`, `/skill:…` and `{{template}}` reach the model verbatim; command
handling happens upstream of the engine. Informational.

### F9 — context overflow refuses the turn before any request (S10b, S10e)

The precheck refuses a prompt that cannot fit, with nothing to compact, and the
prompt is not persisted. On a 16k window every turn is refused the same way, and
the session header is pi's own: a generated session id instead of the requested
one and the process cwd instead of the workspace.
Informational; the consequence is F2 (S10e).

### F10 — preemptive compaction with nothing to cut still "compacts" (S10, S10c)

When the estimated prompt overflows the budget but the session holds a single
exchange, the summary request describes an empty conversation
(`<conversation>\n\n</conversation>`), the `compaction` entry keeps everything,
and the retried request carries a summary of nothing ahead of the full history.
One wasted model call and a meaningless entry per overflow. Confirmed.

### F11 — `tools.allow` governs only KaijiBot tools (S1)

The base tool set is pi's default; see F1.

### F12 — a steer becomes a user message after the pending tool results (S4)

Informational; the in-house loop must reproduce it.

### F13 — the gateway never sees compaction events (S10, S10c)

pi 0.79.4 emits `compaction_start` / `compaction_end`; the runner subscribes to
`auto_compaction_start` / `auto_compaction_end`, which nothing emits. The
handlers, the `before_compaction` / `after_compaction` plugin hooks and the
compaction-count reconcile are dead code on this path. Confirmed (no
`compaction` stream event in any scenario).

### F14 — the configured compaction thresholds never reach the engine (S10b–e)

`agents.defaults.compaction.reserveTokens` and `keepRecentTokens` have no effect:
both pi's threshold check and the overflow precheck run on pi's defaults (16384
and 20000). Cause: `applyPiCompactionSettingsFromConfig` applies them with
`settingsManager.applyOverrides`, which only patches the merged view, and the
resource loader's `reload()` right after recomputes that view from the settings
files. Confirmed twice: S10c's run log prints `reserveTokens=16384` for a config
of 24000, and S10d shows a 5100-token context that is never compacted although
30000 tokens were reserved.

## Observations that are not defects

- After a compaction the overflow precheck no longer trusts the usage of
  assistant messages from before the compaction boundary, so the prompt that
  follows is not compacted a second time.
- When pi's end-of-turn summary request itself fails, no `compaction` entry is
  written and the next prompt is compacted by the precheck instead.
- pi's own compaction is not counted in `agentMeta.compactionCount`; only
  runner-initiated compactions are.
