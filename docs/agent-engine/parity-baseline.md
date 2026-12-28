# Agent Loop Parity Baseline

> Frozen behavior of the pi-based agent loop (`src/agents/pi-embedded-runner/`),
> recorded before the in-house loop replaced it (2026-11-30), plus the findings
> the recording exposed. The acceptance criteria this baseline serves are in
> [ACCEPTANCE.md §8](../ACCEPTANCE.md#8-in-house-agent-loop-自研循环-agentsdefaultsnativeloop).
> The in-house loop itself is described in [README.md](README.md).
>
> Status: milestones M1 to M5 complete (2026-11-30). The pi expectations
> were frozen in M0 (2026-11-28) and are unchanged since: the flag-off snapshot
> stayed byte-identical to the M0 commit (`bbc01e5fda60b81a`) through every
> commit until it was deleted with the pi path in M5b. The same suite now
> asserts the in-house loop alone: the frozen pi expectations on the 23
> scenarios that have no intentional difference (S10 joined when its
> end-of-turn compaction was ported, S17 when the compaction safeguard was
> wired to it, S18 when the file tools were ported, S19 and its control when
> the settings reader was ported) and its own expectations on the 7 where it
> deliberately differs (`src/agent-engine/test-helpers/engine-differences.ts`).
> `src/agent-engine/engine-parity.test.ts` is the source of truth; this page
> explains it. The real-model A/B that covers completion (P2) and the latency
> half of P5 is recorded below ([Real-model A/B (M5a)](#real-model-ab-m5a),
> run 2026-11-30).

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
- **One loop.** A scenario never names the engine; the test runs it once and
  asserts the artifacts. Until M5b it ran once per entry of
  `KAIJIBOT_PARITY_ENGINES` (default: both) and a cross-engine block compared
  requests, replies, events, run results and session content between the two
  runs (`test-helpers/cross-engine.ts`, deleted with pi's loop); what that
  comparison found is recorded below.

Commands:

```bash
pnpm test src/agent-engine                                 # the engine's tests + the parity suite (~2 min on a quiet machine)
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
add one `it` block that runs it and asserts the artifacts, and record what pi's
loop did in the catalog below. Name it with the next free `S` number; the
numbers are stable and referenced here and in `ACCEPTANCE.md` §8.

## Scenario catalog

"Identical" in the last column means the cross-engine comparison, while it
existed, found no difference in any recorded artifact of the scenario.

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
| cross-engine      | S1–S10, S12–S15, S17–S19 on both engines                                                               | requests (allowlisted tools only), replies, events, run results and session content are equal                                                                                                                                                                                                                                                                                                  | —             | held: the 23 comparisons above, until the block was deleted with pi's loop                                                                                                                                                                                                                                        |
| flag-off baseline | S1, S2, S3, S15 with `nativeLoop` unset                                                                | request payloads byte-for-byte equal to the committed snapshot                                                                                                                                                                                                                                                                                                                                 | —             | held: byte-identical to M0 until the snapshot was deleted with pi's loop                                                                                                                                                                                                                                          |
| S20               | stage timing on every entry                                                                            | (added after pi's loop was removed) pi wrote no timings on the messages it persisted; with the switch off the entries are S2's                                                                                                                                                                                                                                                                 | —             | with `agents.defaults.loop.stageTiming` on, every assistant entry carries `timing: { prepMs, ttftMs, durationMs }` and the tool result `timing: { durationMs }`; the wire carries none of it                                                                                                                      |

Since 2026-12-28 (registered in `engine-differences.ts`, `refusedTurnEvents`):
a turn the runner refuses before the loop starts is no longer silent. It
reports lifecycle `start`, one `compaction` start/end pair per precheck attempt
(`willRetry`/`completed`), and lifecycle `error` with `loopNeverRan: true` when
it gives up — the Control UI shows the turn as working with a stop key through
the recovery, and the gateway ends the turn. S10c (three attempts, compacted),
S10d and S10e (one attempt, nothing to compact) assert these events.

Scenario → acceptance criterion (ACCEPTANCE.md §8): P1 ← S1, S15. P3 ← S4,
S5a–c, S6, S7, S13. P4 ← S10, S10b–e, S17, S19. P5 ← S15. P6 ← the flag-off
baseline snapshot, byte-identical to the M0 commit until it was deleted with
pi's path (`node scripts/regression-flag-diff.mjs src/agent-engine --flag agents.defaults.nativeLoop`
still runs and reports `REGRESSIONS: 0`; the key has no effect now).
P2 (multi-step task completion) and the latency half of P5 come from the
real-model A/B: [Real-model A/B (M5a)](#real-model-ab-m5a). S18 runs three file
tools in one turn, which is loop mechanics, not a completion rate.

## Real-model A/B (M5a)

The parity suite ran both loops against a scripted model. Completion
(P2) and latency (P5) depend on a real model working with the tools, so they
were measured in an A/B: the same tasks on both loops, on the same model, every
deliverable checked by code. The driver lives in `src/agent-engine/ab/`
([README](README.md#real-model-ab)); it is run by hand and calls the real
model. Since M5b the harness's `pi` gateway runs the same loop as its `native`
one — the key it sets no longer selects anything — so it is kept as the record
of how these numbers were produced.

### Method

- **Gateways.** Both started from the `dist/` of `4f16286cbf` (the M4 tree;
  `dist` built 2026-11-29 20:11 UTC) the way production starts them
  (`node kaijibot.mjs gateway`), on loopback: pi on port 18795 with
  `agents.defaults.nativeLoop` absent, the native loop on 18796 with it `true`.
  Each read its own copy of the state directory, with every channel, the
  cognitive layer, cron and the heartbeat switched off and a fresh token. The
  production gateway was not touched: before the first turn, after every round
  and after the run, the driver checked that the two gateways listened on no
  production port, held no file open under the real state directory, and left
  no path or session key carrying the run id there.
- **Model.** `zai/glm-5.3-flash` on both, thinking level unset (the sessions
  record `off`), `tools.profile: "full"`, Node 22.22.2. The model used four
  tools: `read`, `write`, `edit` and `exec`.
- **Tasks.** The 24 tasks of `src/agent-engine/ab/tasks/`: 19 file tasks — CSV,
  JSON, log and note aggregation, validation, time zones, unit conversion, a
  matrix product, semver order, a Caesar cipher, a template, joins over several
  files, anagrams, deduplication — and 5 code tasks against a test. Each
  round's files come from a seed per run and round, so both loops got the same
  input. A deliverable is checked against what the harness's own reference
  solution produces from the same files.
- **Procedure.** One warm-up turn per gateway, then 24 rounds: the same task on
  both loops, one turn at a time, pi first in odd rounds and the native loop
  first in even ones. Every turn ran in a fresh session. Only the model API's
  rate limit retried a turn (after 60 s, then 120 s); a turn waited for a
  1-minute load of 5 or less.
- **Scoring.** A round passes when its checks pass. The tasks are built to need
  three or more tool calls; a model may shortcut through the shell, so rounds
  under three calls are reported, not failed.
- **Latency.** Two measures per turn: the driver's wall-clock from `chat.send`
  to the final `chat` event, and the gateway's own run duration (its
  `embedded run done` log line). P5 passes when the native loop's median and
  p90 are at most 1.10 times pi's on both, over the turns that reached a final
  reply.
- **Network.** The gateways kept the machine's proxy variables. Through that
  proxy the model API was unreachable from this build on 2026-11-30 (every
  request to `api.z.ai` ended in `ECONNRESET`), so `api.z.ai` and
  `open.bigmodel.cn` were carved out of the proxy for the two A/B gateways
  only. Both loops used the same route.

### Results

Two full passes ran, both on 2026-11-30 (UTC+8). The first — the pilot,
`ab-20261129-2123`, 05:23–05:50 — exposed two defects in the harness
([below](#what-changed-after-the-pilot)); the second — `ab-20261129-2206`,
06:06–06:29, highest 1-minute load before a turn 0.53 — is the recorded pass.
In neither did a turn error, get retried or hit a tool error.

Completion, P2 — rounds passed out of 24:

| Pass               | pi      | native  | Verdict |
| ------------------ | ------- | ------- | ------- |
| Pilot, as recorded | 17 / 24 | 20 / 24 | PASS    |
| Pilot, re-scored   | 19 / 24 | 21 / 24 | PASS    |
| Recorded pass      | 19 / 24 | 19 / 24 | PASS    |

Latency, P5 — median / p90 over 24 turns, then the ratio native / pi:

| Pass          | pi wall-clock | native wall-clock | Ratio         | pi run duration | native run duration | Ratio         | Verdict |
| ------------- | ------------- | ----------------- | ------------- | --------------- | ------------------- | ------------- | ------- |
| Pilot         | 18.7s / 24.4s | 17.2s / 35.8s     | 0.919 / 1.465 | 18.2s / 23.9s   | 16.7s / 35.3s       | 0.916 / 1.479 | FAIL    |
| Recorded pass | 17.2s / 26.0s | 18.4s / 22.5s     | 1.069 / 0.867 | 16.6s / 25.6s   | 18.3s / 22.5s       | 1.099 / 0.882 | PASS    |

The recorded pass, the one run with the final harness, meets both criteria:
**P2 PASS, P5 PASS.** The two passes do not agree on the p90 and the pilot's
is a fail; [where the time goes](#where-the-time-goes) explains why.

### Where the time goes

Both loops write the same session format, so a turn can be split on the
transcript's own clock. An assistant message is created when its request starts
and written when its answer is complete; a tool result is written when its tool
has run; the next request starts right after — or should. Summed over the 24
turns of a pass:

| Pass          | Loop   | Wall-clock | Model responses | Tools | Loop (steps) | Rest  |
| ------------- | ------ | ---------- | --------------- | ----- | ------------ | ----- |
| Pilot         | pi     | 473.4s     | 419.8s (88.7%)  | 8.2s  | 50ms (61)    | 45.3s |
| Pilot         | native | 513.3s     | 461.4s (89.9%)  | 6.7s  | 34ms (58)    | 45.2s |
| Recorded pass | pi     | 475.4s     | 423.6s (89.1%)  | 8.1s  | 31ms (58)    | 43.7s |
| Recorded pass | native | 457.2s     | 407.5s (89.1%)  | 6.5s  | 27ms (56)    | 43.2s |

"Loop" is the time from a tool result written to the next request started —
what the loop itself adds between two steps: 1 ms per step on both loops in
both passes, 3 ms at most in any turn. "Rest" is everything outside the
transcript. In the recorded pass it was, per turn, a median 0.85s from
`chat.send` to the gateway's run start, 0.93s from there to the user message
entering the session and 9 ms to the first request — the same on both loops,
1.8s per turn.

The slow turns are slow in the model. The pilot's p90 fails on two turns of the
native loop: t18 took 77.7s, 75.8s of them five model responses (loop 1ms over
four steps), and t05 took 37.1s, 35.4s of them model responses. In the recorded
pass the slow turns are pi's: t06 at 42.3s, 40.3s of them model responses, and
t19 at 40.1s, 38.1s. With 24 turns per loop the p90 is the 22nd-smallest turn,
so two or three turns move it across the limit either way. At the level of the
loop there is no latency difference to measure: its share of a turn is 1 ms per
step on both sides, and the rest per turn is equal.

### Per-round results of the recorded pass

Each cell is the verdict, the number of tool calls and the wall-clock.

| Round | Task                                               | pi                   | native               |
| ----- | -------------------------------------------------- | -------------------- | -------------------- |
| 1     | t01 CSV total and top line item                    | ok, 3 calls, 17.0s   | ok, 3 calls, 10.9s   |
| 2     | t02 Sales total per region                         | ok, 3 calls, 20.6s   | ok, 3 calls, 21.9s   |
| 3     | t03 Deep merge two JSON objects                    | ok, 3 calls, 14.1s   | ok, 3 calls, 14.8s   |
| 4     | t04 Find invalid records                           | ok, 3 calls, 16.0s   | ok, 3 calls, 16.4s   |
| 5     | t05 Top IPs in an access log                       | fail, 3 calls, 15.8s | ok, 3 calls, 22.5s   |
| 6     | t06 Top words in an article                        | fail, 4 calls, 42.3s | fail, 3 calls, 35.6s |
| 7     | t07 Local times to UTC                             | ok, 3 calls, 19.0s   | ok, 3 calls, 18.4s   |
| 8     | t08 Imperial to metric conversion                  | fail, 3 calls, 19.4s | ok, 3 calls, 21.7s   |
| 9     | t09 Matrix product                                 | ok, 3 calls, 17.2s   | ok, 3 calls, 16.5s   |
| 10    | t10 Sort semantic versions                         | ok, 3 calls, 24.1s   | fail, 3 calls, 18.7s |
| 11    | t11 Decode a Caesar cipher                         | fail, 3 calls, 26.0s | fail, 3 calls, 19.8s |
| 12    | t12 Render a template                              | ok, 3 calls, 10.3s   | ok, 3 calls, 12.7s   |
| 13    | t13 Low-stock report over six files                | ok, 8 calls, 14.6s   | ok, 9 calls, 19.5s   |
| 14    | t14 Join orders with customers                     | ok, 4 calls, 16.3s   | ok, 4 calls, 14.6s   |
| 15    | t15 Whole-word mentions over five notes            | fail, 7 calls, 17.8s | fail, 7 calls, 19.1s |
| 16    | t16 Rename plan from mapping and file list         | ok, 4 calls, 15.1s   | ok, 4 calls, 16.3s   |
| 17    | t17 Anagram groups with exclusions                 | ok, 4 calls, 17.1s   | fail, 4 calls, 19.0s |
| 18    | t18 Deduplicate an event log                       | ok, 3 calls, 18.3s   | ok, 3 calls, 18.1s   |
| 19    | t19 Level counts and error lines from a log        | ok, 4 calls, 40.1s   | ok, 3 calls, 24.7s   |
| 20    | t20 Fix mean and median                            | ok, 5 calls, 25.3s   | ok, 4 calls, 21.8s   |
| 21    | t21 Fix three range helpers                        | ok, 3 calls, 17.2s   | ok, 4 calls, 17.7s   |
| 22    | t22 Implement fizzbuzz against a test              | ok, 4 calls, 16.9s   | ok, 4 calls, 17.2s   |
| 23    | t23 Implement a validator against a test           | ok, 4 calls, 20.1s   | ok, 4 calls, 17.8s   |
| 24    | t24 Rename an exported function across three files | ok, 2 calls, 14.8s   | ok, 7 calls, 21.3s   |

The ten failed turns, five on each loop, are the model's mistakes, of the same
kind on both: a count off (t05, t06, t15), a distance off by 0.02 km (t08), a
line too many (t10), a wrong Caesar decoding (t11) and an anagram group wrong
(t17). Both loops failed t06, t11 and t15; pi alone t05 and t08; the
native loop alone t10 and t17. pi made 89 tool calls (`read` 38, `write` 37,
`exec` 10, `edit` 4), the native loop 93 (`read` 43, `write` 37, `exec` 7,
`edit` 6). One round finished under three calls: pi's t24, in two `exec` calls
with every check passing. Paired by round, the native loop's wall-clock was the
lower in 11 of 24, with a median per-round ratio of 1.016.

### What changed after the pilot

- **t19's check counted the wrong token.** The reference read the second
  whitespace-separated token of each log line as the level; that token is the
  time, so the reference was all zeros and both loops "failed" a task they had
  done — the archived outputs count DEBUG 15, ERROR 13, INFO 30 and WARN 12 on
  both. The check matches the level word now, and a test counts the log a
  second way.
- **Three tool calls were required for a pass.** pi finished t24 in two `exec`
  calls with every check passing and was failed for it. A round passes on its
  checks now. Of the two changes this is the one that favors a loop, and it
  favors pi: under the old rule the recorded pass reads pi 18 / 24, native
  19 / 24. P2 passes either way, in both passes.
- **The time split was added after the recorded pass.** It moved no verdict
  number: wall-clock, run duration, checks and successes are as recorded; only
  the rows that explain them were derived afterwards, from the transcripts.

### Two things outside the loop

Neither is changed here; both belong to the gateway.

- **A failed `chat.send` turn may end without a terminal `chat` event.** The
  agent-event handler skips its chat error final while the run is still
  registered as an active `chat.send` (`skipChatErrorFinal` in
  `src/gateway/server-chat.ts`); the registry lookup that would lift the skip
  is filled from tests only. The dispatch path of `chat.send` broadcasts a
  chat error of its own when the run's promise rejects (`broadcastChatError` in
  `src/gateway/server-methods/chat.ts`), so a client can count on the terminal
  event only in that case. Read from the code — no A/B turn failed. The driver
  also ends a turn on the lifecycle stream, after a grace period
  (`src/agent-engine/ab/run-tracker.ts`), so that it cannot hang on this.
- **Every gateway on the machine writes to one log file.** The gateway's warn
  and error lines go to `/tmp/kaijibot/kaijibot-<date>.log`
  (`src/logging/logger.ts`); `logging.file` is read by the daemon status
  command only (`src/logging/log-file-path.ts`). The A/B gateways wrote there
  too — 11 lines naming the copies on 2026-11-30 — although each copy's config
  sets `logging.file`.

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
message with `stopReason: "error"`; the last error becomes the payload. The
payload's text is the transport's formatting, which the loop relays untouched:
`500 parity boom` as recorded on pi-ai 0.79.4, and
`500: {"message":"parity boom","type":"server_error"}` on pi-ai 1.7.0 (the one
expectation re-recorded with that upgrade). Informational.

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

That shape did not change when the runner's compaction moved to the engine's
session (M5b step B2, 2026-11-30). `EngineSession.compact()`
(`src/agent-engine/session-compaction.ts`) is a port of pi's
`AgentSession.compact()`, and `compactEmbeddedPiSessionDirect` builds the
session of the configured loop, so the native loop no longer compacts through
a pi session. The extra requests come from the engine honoring the configured
reserve where pi does not (F14), not from the session class that runs the
precheck's compactions: S10c's artifacts on the native loop are the same
before and after B2 (5 requests, 4 `compaction` entries, the turn refused
after three attempts). What B2 changed is covered by its own tests:
`src/agent-engine/session-compaction.test.ts` for the session method and
`src/agents/pi-embedded-runner/compact.native.test.ts` for the runner on the
native loop (summary request, cut point, file entries and the context after
the compaction, beside the pi-side cases of `compact.hooks.test.ts`).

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
  compaction through its own extension runner, the runner's own compactions
  (`src/agents/pi-embedded-runner/compact.ts`: on a pi session of their own
  when the loop is pi's, on an engine session through its `beforeCompact`
  hook when the loop is the native one), and the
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
