import { describe, expect, it } from "vitest";
import type { GatewayFrame } from "../gateway/frames.ts";
import { EMPTY_BOTS_STATE, type BotsState } from "../state/botsStore.ts";
import {
  STALE_RUNNING_ROW_MS,
  deriveBotStatus,
  formatDuration,
  formatWaited,
  runningRowBelieved,
  sessionBusy,
  sortBots,
} from "./bot-status.ts";
import { applyAgentEvent, newRun } from "./run-steps.ts";
import type { AttentionItem, Bot, RunView, SessionRow } from "./types.ts";

// §4.4, one case per row of the state machine, plus the ordering, the mid-join, the duration
// and the invariant that events of an ended runId change nothing.

const bot = (over: Partial<Bot> = {}): Bot => ({ id: "main", name: "main", ...over });
const row = (over: Partial<SessionRow> = {}): SessionRow => ({
  key: "agent:main:main",
  kind: "direct",
  updatedAt: 1000,
  ...over,
});
const item = (over: Partial<AttentionItem> = {}): AttentionItem => ({
  id: "a1",
  kind: "approval.exec",
  status: "open",
  createdAt: 900,
  updatedAt: 950,
  detail: {},
  ...over,
});
const agentEvent = (
  stream: string,
  data: Record<string, unknown>,
  over: { runId?: string; sessionKey?: string; ts?: number } = {},
): GatewayFrame => ({
  type: "event",
  event: "agent",
  payload: { runId: "r1", sessionKey: "agent:main:main", stream, data, ts: 500, ...over },
});

function fold(frames: GatewayFrame[], initial = EMPTY_BOTS_STATE.runs): BotsState {
  let runs = initial;
  for (const frame of frames) {
    runs = applyAgentEvent(runs, frame.payload as never);
  }
  return { ...EMPTY_BOTS_STATE, runs };
}

const NOW = 120_000;

describe("deriveBotStatus", () => {
  it("waiting: an open approval or question item beats everything", () => {
    const status = deriveBotStatus({ bot: bot(), rows: [], runs: [], attention: [item()] }, NOW);
    expect(status.state).toBe("waiting");
    expect(status.since).toBe(900);
    expect(status.updatedAt).toBe(950);
    // An acknowledged item does not wait anyone.
    const acked = deriveBotStatus(
      { bot: bot(), rows: [], runs: [], attention: [item({ status: "acknowledged" })] },
      NOW,
    );
    expect(acked.state).toBe("idle");
  });

  it("working, mid-join: only a running session row, no events → 在处理 (step.generic)", () => {
    const status = deriveBotStatus(
      {
        bot: bot(),
        rows: [row({ status: "running", startedAt: 60_000 })],
        runs: [],
        attention: [],
      },
      NOW,
    );
    expect(status.state).toBe("working");
    expect(status.stepText).toEqual({ type: "i18n", key: "step.generic" });
    expect(status.since).toBe(60_000);
    expect(status.sessionKey).toBe("agent:main:main");
  });

  it("working with events: the step line comes from the run's last event; thinking wins", () => {
    let state = fold([
      agentEvent("lifecycle", { phase: "start" }, { ts: 1000 }),
      agentEvent("item", {
        phase: "start",
        itemId: "tool:c1",
        kind: "tool",
        name: "read",
        meta: "src/gateway/x.ts",
        startedAt: 2000,
        status: "running",
      }),
    ]);
    const running = Object.values(state.runs)[0]!;
    const withSteps = deriveBotStatus(
      { bot: bot(), rows: [], runs: [running], attention: [] },
      NOW,
    );
    expect(withSteps.state).toBe("working");
    // The item carries no title, so the tool mapping applies: 在读 x.ts.
    expect(withSteps.stepText).toEqual({ type: "i18n", key: "step.tool.read", target: "x.ts" });
    // A thinking event after the tool switches the line to 在想 (appendix B order).
    const thinkingState = fold([
      agentEvent("lifecycle", { phase: "start" }, { ts: 1000 }),
      agentEvent("item", {
        phase: "start",
        itemId: "tool:c1",
        kind: "tool",
        name: "read",
        meta: "src/a.ts",
        startedAt: 2000,
        status: "running",
      }),
      agentEvent("thinking", { delta: "…" }, { ts: 3000 }),
    ]);
    const thinkingRun = Object.values(thinkingState.runs)[0]!;
    expect(thinkingRun.thinkingMs).toBe(0); // one sample, no elapsed span yet
    const thinking = deriveBotStatus(
      { bot: bot(), rows: [], runs: [thinkingRun], attention: [] },
      NOW,
    );
    expect(thinking.stepText).toEqual({ type: "i18n", key: "step.thinking" });
  });

  it("working: a run without steps shows the generic line and uses the row when no run started at", () => {
    const run: RunView = newRun("r9", "agent:main:subagent:1", 5_000);
    const status = deriveBotStatus({ bot: bot(), rows: [], runs: [run], attention: [] }, NOW);
    expect(status.state).toBe("working");
    expect(status.stepText).toEqual({ type: "i18n", key: "step.generic" });
    expect(status.since).toBe(5_000);
  });

  it("error: the newest failed run counts only while nothing newer started", () => {
    const failed: RunView = {
      ...newRun("r1", "agent:main:main", 1_000),
      state: "failed",
      endedAt: 4_000,
      errorText: "boom",
    };
    const errored = deriveBotStatus({ bot: bot(), rows: [], runs: [failed], attention: [] }, NOW);
    expect(errored.state).toBe("error");
    expect(errored.errorText).toBe("boom");
    expect(errored.since).toBe(4_000);
    // A newer run started after the failure → the bot is working again, not in error.
    const newer: RunView = newRun("r2", "agent:main:main", 5_000);
    const working = deriveBotStatus(
      { bot: bot(), rows: [], runs: [failed, newer], attention: [] },
      NOW,
    );
    expect(working.state).toBe("working");
    // A run that finished cleanly after the failure → idle.
    const done: RunView = { ...newer, state: "done", endedAt: 6_000 };
    const idle = deriveBotStatus(
      { bot: bot(), rows: [], runs: [failed, done], attention: [] },
      NOW,
    );
    expect(idle.state).toBe("idle");
  });

  it("idle: no activity shows the last preview; the injected-failure final makes an error run", () => {
    const idle = deriveBotStatus(
      { bot: bot(), rows: [row({ lastMessagePreview: "上次说到一半" })], runs: [], attention: [] },
      NOW,
    );
    expect(idle.state).toBe("idle");
    expect(idle.lastPreview).toBe("上次说到一半");
    expect(idle.stepText).toBeNull();
  });

  it("the same runId's events after its end change nothing (steps, stream, thinking)", () => {
    let state = fold([
      agentEvent("lifecycle", { phase: "start" }, { ts: 1000 }),
      agentEvent("item", {
        phase: "start",
        itemId: "tool:c1",
        kind: "tool",
        name: "exec",
        meta: "echo hi",
        startedAt: 2000,
        status: "running",
      }),
      agentEvent("lifecycle", { phase: "end" }, { ts: 3000 }),
    ]);
    const frozen = JSON.stringify(state.runs);
    state = fold(
      [
        agentEvent("item", {
          phase: "start",
          itemId: "tool:c2",
          kind: "tool",
          name: "read",
          meta: "x.ts",
          startedAt: 4000,
          status: "running",
        }),
        agentEvent("thinking", { delta: "…" }, { ts: 5000 }),
      ],
      state.runs,
    );
    expect(JSON.stringify(state.runs)).toBe(frozen);
    const run = Object.values(state.runs)[0]!;
    expect(run.state).toBe("done");
    expect(run.steps).toHaveLength(1);
    expect(run.currentStream).toBe("item");
  });
});

// Recorded 2026-12-22 03:33 (evidence R37): a run stopped from the block. `chat.abort` answered
// `aborted: true` and the transcript got an `aborted` row, but no lifecycle end followed and the
// session row stayed `running` — `sessions.list` still said so four minutes later.
describe("a session row the gateway left running after a stop", () => {
  const stoppedRow = row({ status: "running", startedAt: 1000, updatedAt: 7100 });
  const stopped: RunView = {
    runId: "r-stop",
    sessionKey: "agent:main:main",
    startedAt: 1000,
    endedAt: 7100,
    state: "aborted",
    steps: [],
    children: [],
  };

  it("is not believed once the run the page saw on it has ended: the bot is idle, not working", () => {
    const status = deriveBotStatus(
      { bot: bot(), rows: [stoppedRow], runs: [stopped], attention: [] },
      NOW,
    );
    expect(status.state).toBe("idle");
    expect(sessionBusy(stoppedRow, [stopped], NOW)).toBe(false);
  });

  it("is believed while nothing the page saw says otherwise — a run joined mid-flight", () => {
    expect(sessionBusy(stoppedRow, [], NOW)).toBe(true);
    expect(
      deriveBotStatus({ bot: bot(), rows: [stoppedRow], runs: [], attention: [] }, NOW).state,
    ).toBe("working");
  });

  it("a newer run in flight makes it busy again; a stopped run settles its own session's row only", () => {
    const again = newRun("r-again", "agent:main:main", 9000);
    expect(sessionBusy(stoppedRow, [stopped, again], NOW)).toBe(true);
    const status = deriveBotStatus(
      { bot: bot(), rows: [stoppedRow], runs: [stopped, again], attention: [] },
      NOW,
    );
    expect(status.state).toBe("working");
    expect(status.runId).toBe("r-again");
    const subagentRow = row({ key: "agent:main:subagent:x", status: "running", startedAt: 1000 });
    expect(sessionBusy(subagentRow, [stopped], NOW)).toBe(true);
  });
});

// Recorded 2027-01-02 (production, three days): a cron job's row said `running` from one
// morning's run through two gateway restarts. The job's end never reached the gateway's writer
// and the page never saw a run on that session to contradict it, so the bot card read
// 「在干活 · 已 3 天」. No run lasts that long by the gateway's own rules (a cron turn is cut off
// at an hour), so past a bound a `running` row is a leftover and is not believed. The gateway
// now closes leftovers at boot and the cron job settles its own row; this is the last line for
// a row neither reaches.
describe("a running row older than any run can last", () => {
  const HOUR = 60 * 60_000;
  const leftoverRow = row({
    key: "agent:main:cron:9a34",
    status: "running",
    startedAt: NOW - 3 * 24 * HOUR,
    // Each day's run touched the row: the update time is fresh, the start is not.
    updatedAt: NOW - 10 * 60_000,
  });

  it("is not believed: the bot is idle, not working for three days", () => {
    const status = deriveBotStatus(
      { bot: bot(), rows: [leftoverRow], runs: [], attention: [] },
      NOW,
    );
    expect(status.state).toBe("idle");
    expect(sessionBusy(leftoverRow, [], NOW)).toBe(false);
    expect(runningRowBelieved(leftoverRow, NOW)).toBe(false);
  });

  it("the bound is two hours — twice what a cron turn may take; inside it the row is believed", () => {
    expect(STALE_RUNNING_ROW_MS).toBe(2 * HOUR);
    expect(runningRowBelieved(row({ status: "running", startedAt: NOW - 2 * HOUR + 1 }), NOW)).toBe(
      true,
    );
    expect(runningRowBelieved(row({ status: "running", startedAt: NOW - 2 * HOUR - 1 }), NOW)).toBe(
      false,
    );
  });

  it("a run the page holds open is believed whatever the row's start says", () => {
    const live = newRun("r-live", "agent:main:cron:9a34", NOW - 5 * 60_000);
    expect(sessionBusy(leftoverRow, [live], NOW)).toBe(true);
    expect(
      deriveBotStatus({ bot: bot(), rows: [leftoverRow], runs: [live], attention: [] }, NOW).state,
    ).toBe("working");
  });

  it("a row without a start is judged by its update time; one with neither is given the benefit", () => {
    expect(runningRowBelieved(row({ status: "running", updatedAt: NOW - 60_000 }), NOW)).toBe(true);
    expect(runningRowBelieved(row({ status: "running", updatedAt: NOW - 3 * HOUR }), NOW)).toBe(
      false,
    );
    expect(runningRowBelieved(row({ status: "running", updatedAt: undefined }), NOW)).toBe(true);
  });

  it("a row that is not running is never running, whatever its times", () => {
    expect(runningRowBelieved(row({ status: "done", startedAt: NOW - 1000 }), NOW)).toBe(false);
    expect(runningRowBelieved(undefined, NOW)).toBe(false);
  });

  it("the idle card's last activity is the row's update, not its stale start", () => {
    const status = deriveBotStatus(
      { bot: bot(), rows: [leftoverRow], runs: [], attention: [] },
      NOW,
    );
    expect(status.lastAt).toBe(NOW - 10 * 60_000);
  });
});

describe("sortBots", () => {
  const statusOf = (state: "waiting" | "working" | "error" | "idle", updatedAt: number) =>
    deriveBotStatus(
      {
        bot: bot(),
        rows: state === "idle" ? [row({ updatedAt })] : [],
        runs:
          state === "working"
            ? [newRun(`r-${updatedAt}`, "agent:main:main", updatedAt)]
            : state === "error"
              ? [
                  {
                    ...newRun(`r-${updatedAt}`, "agent:main:main", updatedAt - 1),
                    state: "failed",
                    endedAt: updatedAt,
                  },
                ]
              : [],
        attention: state === "waiting" ? [item({ createdAt: updatedAt - 1, updatedAt })] : [],
      },
      NOW,
    );

  it("waiting > working > error > idle; within a state the default bot leads, then newest", () => {
    const entries = [
      { bot: bot({ id: "writer" }), status: statusOf("idle", 100) },
      { bot: bot({ id: "research" }), status: statusOf("working", 50) },
      { bot: bot({ id: "main", isDefault: true }), status: statusOf("idle", 10) },
      { bot: bot({ id: "fixer" }), status: statusOf("error", 20) },
      { bot: bot({ id: "asker" }), status: statusOf("waiting", 5) },
      { bot: bot({ id: "newest" }), status: statusOf("idle", 500) },
    ];
    expect(sortBots(entries).map((entry) => entry.bot.id)).toEqual([
      "asker",
      "research",
      "fixer",
      "main",
      "newest",
      "writer",
    ]);
  });
});

describe("formatDuration", () => {
  const zh = (key: string, vars?: Record<string, string>) => {
    const table: Record<string, string> = {
      "duration.s": `${vars?.n} 秒`,
      "duration.m": `${vars?.n} 分`,
      "duration.h": `${vars?.n} 小时`,
      "duration.d": `${vars?.n} 天`,
    };
    return table[key] ?? key;
  };
  it("seconds, minutes with leftover seconds, hours with leftover minutes", () => {
    expect(formatDuration(40_000, zh)).toBe("40 秒");
    expect(formatDuration(130_000, zh)).toBe("2 分 10 秒");
    expect(formatDuration(3_780_000, zh)).toBe("1 小时 3 分");
    expect(formatDuration(0, zh)).toBe("1 秒");
  });
  // N2: a wait longer than a day reads in days, not in dozens of hours.
  it("a day and more reads in days, with the leftover hours", () => {
    expect(formatDuration(93_600_000, zh)).toBe("1 天 2 小时");
    expect(formatDuration(172_800_000, zh)).toBe("2 天");
    // Just under a day is still hours.
    expect(formatDuration(86_100_000, zh)).toBe("23 小时 55 分");
  });
  // N2: a card's 「已等」 counts whole minutes — it re-reads the clock once a minute, so a
  // leftover second count would stand still between ticks.
  it("a wait reads in whole minutes, then hours, then days", () => {
    expect(formatWaited(70_000, zh)).toBe("1 分");
    expect(formatWaited(130_000, zh)).toBe("2 分");
    expect(formatWaited(3_780_000, zh)).toBe("1 小时 3 分");
    expect(formatWaited(93_600_000 + 40_000, zh)).toBe("1 天 2 小时");
    expect(formatWaited(40_000, zh)).toBe("40 秒");
  });
});
