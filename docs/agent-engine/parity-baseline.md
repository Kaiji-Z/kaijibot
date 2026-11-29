# Agent Loop Parity Baseline

> Frozen behavior of the pi-based agent loop (`src/agents/pi-embedded-runner/`),
> recorded before the in-house loop replaces it, plus the findings the recording
> exposed. The acceptance criteria this baseline serves are in
> [ACCEPTANCE.md §8](../ACCEPTANCE.md#8-in-house-agent-loop-自研循环-agentsdefaultsnativeloop).
> The in-house loop itself is described in [README.md](README.md).
>
> Status: milestones M1, M2 and M3 complete (2026-11-29). The pi
> expectations were
> frozen in M0 (2026-11-28) and are unchanged since — the flag-off snapshot in
> `src/agent-engine/__snapshots__/engine-parity.test.ts.snap` is byte-identical
> to the M0 commit. The native loop (`agents.defaults.nativeLoop`) is asserted by
> the same suite: identical artifacts on 23 scenarios (S10 joined when its
> end-of-turn compaction was ported, S17 when the compaction safeguard was wired
> to it, S18 when the file tools were ported, S19 and its control when the
> settings reader was ported), its own expectations on the 7
> where it deliberately differs
> (`src/agent-engine/test-helpers/engine-differences.ts`).
> `src/agent-engine/engine-parity.test.ts` is the source of truth; this page
> explains it.

## How the parity harness works

`src/agent-engine/test-helpers/` drives real turns through the production entry
point `runEmbeddedPiAgent` and records everything observable:

- **Zero mocks.** Real session → pi-ai transport → a local fake
  OpenAI-completions server (`fake-model-server.ts`). Every request body is
  recorded; each scripted model reply is consumed in order, and unused scripts
  roll over to the next turn.
- **Artifacts per scenario** (`run-scenario.ts`): every request, the session
  JSONL as written, the gateway-facing event stream, the run result, and — when a
  scenario opts in with `captureLogs` — the runner's warn-level log lines.
- **Hermetic.** Temp home, empty bundled-plugin directory, one allowlisted skill
  (`weather`) so the system prompt does not embed the machine's `~/.agents/skills`.
  Every scenario gets a home whose path is as long as every other's
  (zero-padded case numbers, `test-helpers/parity-home.ts`): the system prompt
  embeds the workspace path and the run result reports its size, so a path one
  digit longer would read as a difference.
- **Same scenario, either engine.** A scenario never names the engine; the test
  runs it once per entry of `KAIJIBOT_PARITY_ENGINES` (default: both). The
  per-engine tests assert the pi expectations for both engines except where a
  scenario branches; the cross-engine block then runs the 20 scenarios that have
  no intentional difference on both and compares requests, replies, events, run
  results and session content (`test-helpers/cross-engine.ts`). Entry ids are
  generated per run, so each entry's `id` and `parentId` are left out and the
  entry a compaction keeps (`firstKeptEntryId`) is compared by its position. The
  completion events of parallel tool calls are compared per call, in start
  order: they arrive in file-system order, which differs between two runs of
  the same engine (`groupParallelCompletions`). Both are unit-tested in
  `cross-engine.test.ts`.

Commands:

```bash
pnpm test src/agent-engine                                 # both engines + the cross-engine comparison (~4 min)
KAIJIBOT_PARITY_ENGINES=pi pnpm test src/agent-engine      # the frozen pi baseline only
KAIJIBOT_PARITY_DUMP=/tmp/parity pnpm test src/agent-engine # write raw artifacts
KAIJIBOT_PARITY_LOG_LEVEL=info pnpm test src/agent-engine   # deeper captured logs
```

Pass an existing file or directory as the target: a bare substring such as
`src/agent-engine/engine-parity` matches nothing in the test router, which then
exits 0 with "No test files found".

Cost: the first scenario in a process pays a one-time ~40 s warm-up (the plugin
SDK alias is transpiled through jiti), every later scenario takes 0.3–1 s. The
warm-up runs in `beforeAll` so it is never attributed to a scenario. The whole
parity suite lives in one test file on purpose: vitest runs test files in
parallel workers, and two workers running real turns at once slowed every
scenario to about twenty seconds and paid the warm-up twice (measured
2026-11-29).

Adding a scenario: write a builder in `scenarios.ts` (returns `ScenarioSpec`),
add one `it` block that runs it and asserts the artifacts, and list it in
`STABLE_SCENARIOS` when the engines must not differ. Name it with the next free
`S` number; the numbers are stable and referenced here and in `ACCEPTANCE.md` §8.

## Scenario catalog

"Identical" in the last column means the cross-engine block compared every
recorded artifact of the scenario and found no difference.

| Scenario          | Exercises                                                                                              | Frozen pi expectation (summary)                                                                                                                                                                                                                                                                                                                                                                | Findings      | Native loop                                                                                                                                                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1                | plain text turn                                                                                        | one `POST /v1/chat/completions`; body keys `model, messages, stream, store:false, tools`; tools `read, bash, edit, write`; first message is the KaijiBot system prompt; reply block, lifecycle `start, end`; session = header, `model_change`, `thinking_level_change`, `model-snapshot`, user, assistant, `kaijibot:bootstrap-context:full`                                                   | F11           | identical, except the tools: `read` only                                                                                                                                                                                                                                                                          |
| S2                | single tool call                                                                                       | `read` runs, result fed back, final reply; tool-call ids are alphanumeric on the wire, original in the session file                                                                                                                                                                                                                                                                            | F4            | identical                                                                                                                                                                                                                                                                                                         |
| S3                | multi-step and parallel tool calls                                                                     | tool results appended in call order; the request prefix is unchanged turn to turn                                                                                                                                                                                                                                                                                                              | —             | identical                                                                                                                                                                                                                                                                                                         |
| S4                | mid-turn steer                                                                                         | `queueEmbeddedPiMessage` becomes a user message right after the pending tool results, inside the same turn                                                                                                                                                                                                                                                                                     | F12           | identical                                                                                                                                                                                                                                                                                                         |
| S5a               | abort by run `abortSignal` mid-stream                                                                  | timeout payload (`isError`), `aborted: true`, partial text streamed but never a reply; session keeps an `aborted` assistant with the partial text plus a `kaijibot:prompt-error` entry                                                                                                                                                                                                         | F6            | identical                                                                                                                                                                                                                                                                                                         |
| S5b               | abort by gateway mid-stream                                                                            | same session state; no payload at all                                                                                                                                                                                                                                                                                                                                                          | F6            | identical                                                                                                                                                                                                                                                                                                         |
| S5c               | abort by gateway during a tool call                                                                    | the running command is killed (`Command aborted by signal SIGTERM`), the turn ends `aborted` with `stopReason: "toolUse"`                                                                                                                                                                                                                                                                      | F6            | identical                                                                                                                                                                                                                                                                                                         |
| S6                | LLM idle timeout                                                                                       | idle-timeout payload after the 1 s idle timeout; the streamed partial reached the client, the persisted assistant content is empty                                                                                                                                                                                                                                                             | F7            | identical                                                                                                                                                                                                                                                                                                         |
| S7                | model HTTP 500                                                                                         | one attempt plus three retries about 2 s, 4 s, 8 s apart; every failed attempt persists an `error` assistant message; final payload is the provider error                                                                                                                                                                                                                                      | F5            | identical                                                                                                                                                                                                                                                                                                         |
| S8a–d             | implicit prompt handling                                                                               | `/help`, `/skill:…`, `{{template}}` all reach the model verbatim                                                                                                                                                                                                                                                                                                                               | F8            | identical                                                                                                                                                                                                                                                                                                         |
| S9                | unknown tool call                                                                                      | the call fails (`Tool no_such_tool not found`), but neither the call nor the error reaches the model: the next request is a clean `system, user` pair                                                                                                                                                                                                                                          | F3            | identical                                                                                                                                                                                                                                                                                                         |
| S10               | end-of-turn threshold compaction                                                                       | a turn whose reported context exceeds `contextWindow − 16384` is summarized when it ends; nothing is cut from a single exchange, so the summary describes an empty conversation and the full history stays; a `compaction` entry is written before the turn's bootstrap marker                                                                                                                 | F10, F13      | identical (the compaction is the engine's own since M2; the scenario sets no reserve and a floor of 0 so both engines run on 16384, F14)                                                                                                                                                                          |
| S10b              | window too small for the system prompt (16k)                                                           | every turn is refused before any model request with the overflow message; nothing is persisted beyond the session header                                                                                                                                                                                                                                                                       | F9, F14       | same refusals; the precheck runs on the configured 14000 (`promptBudgetBeforeReserve=2000`)                                                                                                                                                                                                                       |
| S10c              | preemptive (precheck) compaction                                                                       | the prompt is held back, the session compacted, the prompt retried; one summary request, `compactionCount: 1`; the run log shows `reserveTokens=16384` although the config asked for 24000                                                                                                                                                                                                     | F10, F14, F15 | the configured 24000 applies to the engine and to the precheck (budget 8000). The engine compacts when the first turn ends — the question is summarized as the turn's prefix, the long reply is kept — and the runner three more times without removing anything, then refuses the turn with the overflow message |
| S10d              | configured reserve ignored                                                                             | `reserveTokens: 30000` on a 32k window, 5100-token context: nothing is compacted                                                                                                                                                                                                                                                                                                               | F14           | the configured 30000 applies (budget 2000): both turns are refused before any request                                                                                                                                                                                                                             |
| S10e              | overflow refusal on a fresh session                                                                    | the oversized first prompt is refused; the next, normal prompt is answered by the model and then the run rejects with `EEXIST`, leaving the session file empty                                                                                                                                                                                                                                 | F2, F9        | the first prompt is refused the same way (reserve 20000); the next one is answered and persisted — no `EEXIST`                                                                                                                                                                                                    |
| S11a–c            | pre-existing session file without assistant message (header only, unanswered user message, empty file) | every turn: the model is called, the reply block is emitted, the run rejects with `EEXIST`, the file is left empty                                                                                                                                                                                                                                                                             | F2            | every turn is answered and persisted. S11a keeps the header it was given; S11b drops the unanswered prompt with the file reset; S11c gets a new header with a generated session id                                                                                                                                |
| S12               | transient run                                                                                          | no session file; `agentMeta.sessionId` is a random UUID                                                                                                                                                                                                                                                                                                                                        | —             | identical                                                                                                                                                                                                                                                                                                         |
| S13               | `sessions_yield`                                                                                       | one request, no payload, `stopReason: "end_turn"`; the session keeps the tool call, its result and a hidden `kaijibot.sessions_yield` message                                                                                                                                                                                                                                                  | —             | identical                                                                                                                                                                                                                                                                                                         |
| S14               | missing API key                                                                                        | `runEmbeddedPiAgent` throws `No API key found for provider …`                                                                                                                                                                                                                                                                                                                                  | —             | identical                                                                                                                                                                                                                                                                                                         |
| S15               | request prefix stability                                                                               | each request starts with the bytes of the previous one                                                                                                                                                                                                                                                                                                                                         | —             | identical                                                                                                                                                                                                                                                                                                         |
| S16               | pi's built-in `bash`                                                                                   | offered to the model although no KaijiBot config enables it; a call really executes; the command output never reaches the model and the call is not persisted                                                                                                                                                                                                                                  | F1, F3        | `bash` is not offered. The call fails with `Tool bash not found`, nothing is written, and the follow-up request is a clean `system, user` pair                                                                                                                                                                    |
| S17               | the compaction safeguard                                                                               | `compaction.mode: "safeguard"`: when the sixth reply's reported context crosses the threshold, the safeguard asks the model for two summaries — the oldest exchange of the history and the prefix of the split turn — and keeps the three latest exchanges verbatim; the `compaction` entry has `fromHook: true`; the next prompt starts from the summary, the long reply and what followed it | —             | identical                                                                                                                                                                                                                                                                                                         |
| S18               | the file tools: write, edit, read                                                                      | the model writes a file in a new directory, replaces one line of it and reads it back; KaijiBot's ported `write`, `edit` and `read` replace pi's built-ins of the same names, so only pi's `bash` is offered next to them; every tool answers with its own text and the file on disk holds the edited content                                                                                  | —             | identical: the same requests (tools, replayed calls and results), events, session content and file                                                                                                                                                                                                                |
| S19               | compaction thresholds from the settings file                                                           | `<agentDir>/settings.json` asks for a 20k reserve on a 32k window, so the 12.1k of context the first turn reports is over the line: the turn is summarized when it ends, as in S10, and the precheck does not run afterwards                                                                                                                                                                   | —             | identical. The control — the same turns without the file — is identical too: the first turn is not summarized (12.1k is under the 15.6k the default 16384 draws) and the overflow precheck summarizes before the second one, at `reserveTokens=16384`                                                             |
| cross-engine      | S1–S10, S12–S15, S17–S19 on both engines                                                               | requests (allowlisted tools only), replies, events, run results and session content are equal                                                                                                                                                                                                                                                                                                  | —             | the 23 comparisons above                                                                                                                                                                                                                                                                                          |
| flag-off baseline | S1, S2, S3, S15 with `nativeLoop` unset                                                                | request payloads byte-for-byte equal to the committed snapshot                                                                                                                                                                                                                                                                                                                                 | —             | not applicable (pi only)                                                                                                                                                                                                                                                                                          |

Scenario → acceptance criterion (ACCEPTANCE.md §8): P1 ← S1, S15. P3 ← S4,
S5a–c, S6, S7, S13. P4 ← S10, S10b–e, S17, S19. P5 ← S15. P6 ← the flag-off baseline
snapshot plus
`node scripts/regression-flag-diff.mjs src/agent-engine --flag agents.defaults.nativeLoop`.
P2 (multi-step task completion) and the latency half of P5 need the live A/B of
M5 and are not covered here. S18 runs three file tools in one turn, which is
loop mechanics, not a completion rate.

## Findings

Each finding is the current behavior of the pi loop. "Confirmed" means the
parity suite reproduces it from the production entry point; the suite is the
regression test. None of these is changed by the loop swap itself: a fix on the
pi path is a separate commit with its own characterization test, because it
changes what the flag-off engine sends.

| Finding                                                                       | pi      | Native loop                                                                                                                                         |
| ----------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 — pi's built-in `bash` bypasses the tool policy                            | present | absent (S16)                                                                                                                                        |
| F2 — a session file without an assistant message cannot be written            | present | absent (S10e, S11a–c)                                                                                                                               |
| F3 — tool calls outside KaijiBot's tool list run but are never replayed       | present | present (S9; the failed `bash` call in S16)                                                                                                         |
| F4 — replayed tool-call ids are sanitized                                     | present | present                                                                                                                                             |
| F5 — model errors are retried three times with backoff                        | present | present                                                                                                                                             |
| F6 — the abort outcome depends on the entry point                             | present | present                                                                                                                                             |
| F7 — idle-timeout partial text is streamed but not persisted                  | present | present                                                                                                                                             |
| F8 — the engine does not expand commands, skills or templates                 | present | present                                                                                                                                             |
| F9 — context overflow refuses the turn before any request                     | present | present (S10b, S10e)                                                                                                                                |
| F10 — preemptive compaction with nothing to cut still "compacts"              | present | present (S10; in S10c the engine's own compaction at the end of the first turn removes only the question, then the precheck's three remove nothing) |
| F11 — `tools.allow` governs only KaijiBot tools                               | present | absent (the tools are the allowlist)                                                                                                                |
| F12 — a steer becomes a user message after the pending tool results           | present | present                                                                                                                                             |
| F13 — the gateway never sees compaction events                                | present | present (the engine emits the same two events, to the same silence)                                                                                 |
| F14 — the configured compaction reserve never reaches the engine              | present | absent: both configured values reach the engine (S10b–e for the reserve)                                                                            |
| F15 — a turn with a model-less attempt counts the previous turn's usage again | present | present (shown by S10c before M2; since the engine compacts at the end of the first turn, S10c's refused turn reports no usage at all)              |

### F1 — pi's built-in `bash` tool bypasses the tool policy (S16, S1)

The runner hands pi an undefined built-in tool list, so pi activates its default
set `read, bash, edit, write`. KaijiBot's wrappers override `read`, `edit` and
`write` by name, but `bash` is pi's own: it is offered and executes regardless of
`tools.allow` / deny rules, which only govern KaijiBot tools (`exec`, …).
Confirmed. Fixing it changes the request `tools` array (criterion P6), so it
needs a deliberate snapshot update.

The same mechanism has a consequence the suite does not exercise: KaijiBot drops
its `edit` and `write` wrappers in sandbox mode, and pi's registry keeps a
built-in unless a same-name tool replaces it, so pi's own unsandboxed `edit` and
`write` should stay active there. Derived from the code, not reproduced.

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
the session header is the one the store wrote when it opened the file: a
generated session id instead of the requested one and the process cwd instead
of the workspace. Informational; the consequence is F2 (S10e).

### F10 — preemptive compaction with nothing to cut still "compacts" (S10, S10c)

When a compaction runs on a session that holds a single exchange — the
estimated prompt overflows the precheck's budget, or a reply's reported context
crosses the threshold when its turn ends (S10) — the summary request describes
an empty conversation (`<conversation>\n\n</conversation>`), the `compaction`
entry keeps everything, and the next request carries a summary of nothing ahead
of the full history. One wasted model call and a meaningless entry per
compaction. Confirmed.

S10c on the native loop shows the same limit from the engine's side: the
configured reserve makes it compact when the first turn ends, but the exchange
is one question and one long reply. The cut lands between them, so the question
is summarized as the prefix of a split turn and the reply — a single message —
is kept whole. The three precheck compactions that follow remove nothing.

### F11 — `tools.allow` governs only KaijiBot tools (S1)

The base tool set is pi's default; see F1.

### F12 — a steer becomes a user message after the pending tool results (S4)

Informational; the in-house loop reproduces it.

### F13 — the gateway never sees compaction events (S10, S10c)

pi 0.79.4 emits `compaction_start` / `compaction_end`; the runner subscribes to
`auto_compaction_start` / `auto_compaction_end`, which nothing emits. The
handlers, the `before_compaction` / `after_compaction` plugin hooks and the
compaction-count reconcile are dead code on this path. Confirmed (no
`compaction` stream event in any scenario). The in-house loop emits the same
two events, to the same silence.

### F14 — the configured compaction thresholds never reach the engine (S10b–e)

`agents.defaults.compaction.reserveTokens` and `keepRecentTokens` have no effect:
both pi's threshold check and the overflow precheck run on pi's defaults (16384
and 20000). Cause: `applyPiCompactionSettingsFromConfig` applies them with
`settingsManager.applyOverrides`, which only patches the merged view, and the
resource loader's `reload()` right after recomputes that view from the settings
files. Confirmed twice: S10c's run log prints `reserveTokens=16384` for a config
of 24000, and S10d shows a 5100-token context that is never compacted although
30000 tokens were reserved.

The native loop does not load pi resources, so the configured `reserveTokens`
(floored at `reserveTokensFloor`) reaches the precheck and both of the engine's
checks — the overflow check and the end-of-turn threshold: S10b–d are the same
scenarios with the configured values in the log. The configured
`keepRecentTokens` reaches its cut point too. S10c is the one scenario that sets
both where a compaction runs: on the native loop the first reply reports 12000
tokens against a budget of 8000, so the engine compacts when that turn ends and
the runner compacts on every attempt after it; on pi nothing of this happens,
because pi runs on 16384. A deployment that set the reserve has been running on
the default and will get the configured behavior once it switches engines. S10
therefore sets no reserve and a floor of 0, so that both engines run on 16384.

### F15 — a turn with a model-less attempt counts the previous turn's usage again (S10c)

When the precheck holds a prompt back, the first attempt makes no model call and
reports no usage; the run then falls back to the last assistant usage in the
history (`attempt.attemptUsage ?? lastAssistantUsage` in
`src/agents/pi-embedded-runner/run.ts`) and adds it to the turn's total. S10c
reports `usage.input` 11020 for a turn whose only model call used 20.
`lastCallUsage` and `promptTokens` are not affected.
Confirmed on both engines (the runner code is shared); informational until
`agentMeta.usage` feeds something that adds up. On the native loop S10c no
longer shows it since M2: the engine's own compaction at the end of the first
turn precedes the refused turn, which reports no `usage` at all.

## Observations that are not defects

- After a compaction the overflow precheck no longer trusts the usage of
  assistant messages from before the compaction boundary
  (`stripStaleAssistantUsageBeforeLatestCompaction`), so the prompt that
  follows is not compacted a second time.
- When pi's end-of-turn summary request itself fails, no `compaction` entry is
  written and the next prompt is compacted by the precheck instead. The
  in-house session also writes nothing when its summary request fails
  (`src/agent-engine/session-compaction.test.ts`).
- An engine's own compaction is not counted in `agentMeta.compactionCount`,
  on either engine (S10); only runner-initiated compactions are.
- A pre-existing **empty** session file has no header to adopt, and the runner
  only renames a session whose file did not exist, so the session keeps the
  generated id of the header the store created (S11c on the native loop; the
  same code runs on pi behind F2). The gateway addresses a session by its own
  id (the file name), but the header id and `agentMeta.sessionId` are not the
  requested one.
- The tool events of a call to an unknown or absent tool carry the name the
  gateway's alias table maps it to: `bash` is reported as `exec`
  (`TOOL_NAME_ALIASES` in `src/agents/tool-policy-shared.ts`, applied when the
  subscription receives a tool event, before any lookup). Seen in S16 on the
  native loop.
- The compaction safeguard (`agents.defaults.compaction.mode: "safeguard"`, a
  `session_before_compact` hook in `src/agents/pi-hooks/compaction-safeguard.ts`)
  runs on both engines wherever a compaction happens: pi's end-of-turn
  compaction through its own extension runner, the precheck's compactions on a
  pi session of their own (`src/agents/pi-embedded-runner/compact.ts`), and the
  in-house loop's end-of-turn compaction through the session's `beforeCompact`
  hook, which hands the hook the same preparation and applies results with
  pi's semantics. S17 sets `safeguard` mode and compares identical.
- Two parallel tool calls finish in file-system order, so the gateway events of
  their completions (`item` end, then `tool` result) can arrive beta-then-alpha
  in one run and alpha-then-beta in the next, on either engine; the session file
  and the wire keep the call order. Measured 2026-11-29: before the comparison
  grouped them per call, 1 of 7 runs of the cross-engine block differed (S3),
  and one flag-diff run reported it as a pass-off/fail-on regression. The
  flag-diff script deletes its own results, so read such a line after a few
  rounds of `pnpm test src/agent-engine/engine-parity.test.ts -t "cross-engine"`.
- The file tools are ports of pi's since M3 (`src/agent-engine/tools/`) and
  serve both engines: S18 compares identical, and
  `src/agent-engine/tools/pi-reference.test.ts` checks the port against the real
  pi tools while they are installed. One gap the swap leaves as it was:
  KaijiBot's tool adapter (`toToolDefinitions` in
  `src/agents/pi-tool-definition-adapter.ts`) builds `name, label, description,
parameters, execute` and drops `prepareArguments`, and the native loop takes
  its tools from the same adapter. The edit tool's repair of a JSON-string
  `edits` — or of the old `oldText` / `newText` shape — therefore never runs on
  either engine; a model that sends one of those shapes gets the schema
  validation error. Confirmed at the adapter with a scratch probe
  (2026-11-29); no scenario sends such arguments.
- The settings reader is a port of pi's since M3 (`src/agent-engine/settings.ts`).
  Both engines read the same settings files: S19 and its control compare
  identical, and `src/agent-engine/settings-reference.test.ts` checks the port
  against pi's class while pi is installed. On the pi path only one thing
  changed — who parses the files into the snapshot: pi's own manager is still
  built from the files (policy `trusted`, no plugin settings) or from the
  snapshot, by `src/agents/pi-embedded-runner/pi-settings-bridge.ts`.
- The auth storage and the model registry are ports of pi's since M3
  (`src/agent-engine/auth-storage.ts`, `model-registry.ts`). On the pi path
  nothing moved: pi's session gets pi's own instances, built by
  `src/agents/pi-embedded-runner/pi-model-access-bridge.ts`, because pi's code
  runs on them (the runtime auth controller and the session share one
  auth-storage object). The native loop gets the engine's, and model discovery
  outside a run builds the engine's on both engines. No scenario changed with
  it; `src/agent-engine/auth-storage-reference.test.ts` and
  `src/agent-engine/model-registry-reference.test.ts` check the two ports
  against pi's classes while pi is installed.
- Which session a run builds follows the loop the attempt runs and nothing
  else, since M3
  (`src/agents/pi-embedded-runner/run/attempt.engine-path.test.ts`). A run on
  the native loop calls the engine's `createEngineSession` once and never pi's
  `createAgentSession` or `DefaultResourceLoader`, with or without extension
  factories registered for pi; a run on pi's loop calls `createAgentSession`
  once and builds a resource loader only when the registry returns factories,
  which it then hands to the session. Checked 2026-11-29 by mutation: building
  the loader on the native loop, creating pi's session there and constructing
  a loader there each fail two of the four cases.
- `AgentMessage` as pi-agent-core defines it in this repo (2026-11-29, M4):
  pi-ai's three LLM messages plus the four session-level ones pi-coding-agent
  declares — bash executions, extension notes, compaction and branch
  summaries. KaijiBot's own augmentation of `compactionSummary`
  (`src/agents/pi-embedded-runner/pi-module-augmentations.d.ts`: a wider
  shape with `tokensAfter`, `firstKeptEntryId` and `details`) has no effect:
  pi's declaration is always bound first, the duplicate property is
  tolerated only because `skipLibCheck` is on, and a type probe read the
  effective shape as pi's (`timestamp: number`, no extras). The engine's
  `AgentMessage` (`CustomAgentMessages` in `src/agent-engine/types.ts`) is
  that same union; `type-compat.ts` fails when either side changes a member
  (checked with four mutations).
- The extension seam (2026-11-29, M4): the bundled hooks
  (`src/agents/pi-hooks/`) were written against pi-coding-agent's
  `ExtensionAPI` and `ExtensionContext` and use two events
  (`session_before_compact`, `context`) and three context members. They are
  written against the engine's narrow types now
  (`src/agent-engine/extensions.ts`); pi's `ExtensionAPI` satisfies them, so
  pi's session loads the hooks unchanged. Two findings on the way: (1) pi's
  `SessionBeforeCompactEvent` was not assignable to the engine's
  `BeforeCompactEvent` — the engine declared `customInstructions: string |
undefined` and `CompactionPreparation.previousSummary: string | undefined`
  where pi declares optional properties, and TypeScript does not treat an
  optional property as a required one that may be undefined; both are optional
  now, and reads are unchanged (`string | undefined`). (2) pi's root does not
  export `SessionBeforeCompactResult` or `ContextEventResult`; what a handler
  returns for pi's session is covered by the API-level proof instead. Also
  recorded: `pi-module-augmentations.d.ts` declares `Skill.source: string`
  ("returned by pi skill loaders"), but pi 0.79.4's own loaders never set it —
  they record the origin in `sourceInfo.source`. Only KaijiBot's loader
  (`src/agents/skills/local-loader.ts`) sets `source`, and no skill object of
  pi's reaches KaijiBot's `Skill`-typed code, so the engine's `Skill` keeps
  `source` required, as this repo's effective type had it.
- The loop vocabulary outside `src/` (2026-11-29, M4): 30 files of the bundled
  provider extensions took `StreamFn` and `AgentToolResult` from pi-agent-core,
  and two provider tests typed their fake registry as pi's `ModelRegistry`
  class. They are written against the engine's types now — the extensions
  through `kaijibot/plugin-sdk/agent-harness-runtime`, since an extension does
  not import `src/` — and the fakes are typed as the registry a provider
  plugin is handed
  (`ProviderResolveDynamicModelContext["modelRegistry"]` from
  `kaijibot/plugin-sdk/plugin-entry`), which pi's class satisfies. The emitted
  JavaScript did not change in 31 of the 32 changed TypeScript files. The one
  that differs is the OpenRouter live test, which builds the engine's
  `AuthStorage` and `ModelRegistry` instead of pi's; the registry is only
  passed through to the plugin's `resolveDynamicModel`, and the part of that
  test before the network call gives the same answers with either registry.
  The SDK API baseline did not move: it locks 25 entrypoints, and
  `agent-harness-runtime` is not one of them.
- Session files in the tests of shared code (2026-11-30, M4): the tests of the
  gateway's transcript injection, `/new` and `/export-session`, of the
  compaction checkpoints and of the sessions gateway built their session files
  with pi's `SessionManager` and had pi read back what the engine's store had
  written — M2's evidence that those call sites could move to the engine's
  store. They build and read with the engine's store now. The comparison with
  pi stays where it carries: on the store itself. `session-store.test.ts`
  reads files pi wrote and has pi read files the engine wrote; it takes pi's
  class from the pi path
  (`src/agents/pi-embedded-runner/pi-reference.test-support.ts`) rather than
  moving under `src/agents/`, where the unit lane would no longer collect it
  — neither would `pnpm test src/agent-engine`. The tool-result guards' tests
  use the engine's in-memory store for the same reason.
- pi's own classes reach the tests through one module (2026-11-30, M4): the
  tests that hold the engine's ports against pi — `session-store.test.ts`,
  `auth-storage-reference.test.ts`, `model-registry-reference.test.ts`,
  `settings-reference.test.ts`, `tools/pi-reference.test.ts` and
  `src/agents/skills/compact-format.test.ts` — import pi's classes from
  `src/agents/pi-embedded-runner/pi-reference.test-support.ts`. Nothing about
  what they compare changed: each import statement names the module on the pi
  path instead of the package, and the module re-exports the same classes. The
  tests therefore stay in the engine's suite — CI's unit shard,
  `pnpm test src/agent-engine` and the flag diff — until the packages go, and
  the usage gate's `importingFilesOutsidePiPath` is 0. The runner's
  end-to-end test moved into the runner directory for the same reason: it only
  exercises the pi runner. Its relative specifiers moved up one level, and its
  entry in `config/secrets.baseline` follows it.
- A starved machine fails the suite before it fails a comparison (2026-11-30):
  with the load average near 20 (an unrelated batch job on the same machine),
  the two per-engine suites' `beforeAll` warm-up — a real turn, about a minute
  normally — hit its 180 s timeout twice (`Failed Suites 2`; 60 scenarios
  skipped), and the cross-engine `s5a` comparison read `clientAborted`
  differently on the two engines in that contended process. The same tree
  passed 558 of 558 in 167 s once the machine was idle, and 48 further `s5a`
  runs — unstressed, under CPU stress and with deliberate 3.3 s stalls of the
  event loop before and after the abort — gave the same flag on both engines
  every time. `warmUpParityHarness()` is not memoized: each per-engine suite
  runs a whole warm-up scenario, and a starved first one makes the second
  overlap it.
- `clientAborted` can read false on a loaded machine — on either engine
  (2026-11-30, M4 round 5). Three engine-suite runs failed on that flag: the
  cross-engine `s5a` comparison (`pi` true, `native` false) in the run that
  also lost two warm-up hooks to a load average near 20 (previous bullet);
  `engine parity — native > S6: idle timeout` on an otherwise idle machine;
  and the cross-engine `s6` comparison (`pi` true, `native` false) under a
  load average of 13–16 with the proxy variables unset. Nothing was skipped
  in the last two, and the flag diff around the second ran 558 of 558 twice.
  Temporary probes (server and client side, deleted afterwards) traced it,
  and it is not the loop. The flag is set in the fake server's response
  `close` handler, which fires only after the server has processed the
  client's FIN and its own close — at least two event-loop polls after the
  engine aborted. A plain-node check shows the client socket destroyed inside
  the abort dispatch (0–2 ms, also under a 20–60 ms CPU spin), the server
  seeing the end 1–5 ms later, and the response `close` still pending at the
  next `setImmediate` in 15 of 15 rounds; and the harness's `close()`
  (`closeAllConnections()` then `server.close()`) resolves one tick before
  the `close` of the connection it destroys (4 of 4). So when the post-abort
  path and the scenario's teardown reach `closeAllConnections()` before the
  server got those polls — which a loaded machine makes likely — the server
  never sees the client's end, the harness destroys the connection itself,
  and the flag reads `false`. The transport teardown is the same code on both
  engines. Two things were measured on top of that. First, a proxy makes it
  likelier: `runEmbeddedAttempt` installs undici's `EnvHttpProxyAgent`
  whenever a proxy variable is set, and that agent honors a `NO_PROXY` entry
  only as `*`, an exact host or `*.suffix` — `127.*` does not match
  `127.0.0.1` — so on the development machine (`HTTP_PROXY` set,
  `NO_PROXY=…,127.*,localhost,…`) every parity request to the fake server
  connects to the local proxy (`127.0.0.1:7897`, verified per request), which
  relays the abort from another process; under six CPU hogs the probe then
  read `false` in 5 of 200 rounds (pi 1 of 100, native 4 of 100, the server
  never seeing the client's end before `closeAllConnections()` in each).
  Second, the proxy is not the only cause: with the proxy variables unset the
  probe connected straight to the fake server and read `true` in 120 of 120
  rounds under those hogs, yet the full suite run the same way under a load
  average of 13–16 lost the cross-engine `s6` comparison exactly as above.
  CI sets no proxy variable and is not loaded this way. The fix belongs to
  the harness — `close()` waiting for each connection's `close`, or asserting
  on the flag through a poll — and was not made in M4 (a harness change is
  the operator's call). Until then, on a machine with a proxy variable, run
  the suite with the proxy variables unset on a machine that is not otherwise
  loaded:
  `env -u HTTP_PROXY -u http_proxy -u HTTPS_PROXY -u https_proxy pnpm test src/agent-engine`.
