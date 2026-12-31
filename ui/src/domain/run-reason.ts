import {
  isInternalRunPrompt,
  splitDrainedSystemEvents,
} from "../../../src/shared/system-event-turn.js";

// Why a run exists when nobody asked (D2, D3; .goal/SPEC-needs-you-activity.md §3). The gateway
// starts turns itself — a heartbeat, a cron, an insight to deliver, an evolution signal, the
// completion of an async command — and stores each as ONE user row whose text opens with the
// drained `System:` block and goes on with the prompt it wrote for the model. The diary says
// that reason where a user's turn says the user's words, and the away summary leaves these turns
// out (不含定时与心跳). The judging is the shared module's (a row that opens with a stamped event
// line alone is judged); the openers are listed here with their label, and a test keeps the two
// lists the same length.

export type RunReason = "evolution" | "insight" | "exec" | "cron" | "heartbeat";

const REASON_OPENERS: ReadonlyArray<readonly [string, RunReason]> = [
  ["你收到了一个技能进化信号", "evolution"],
  ["You received a skill evolution signal", "evolution"],
  ["A skill evolution signal has been received", "evolution"],
  ["一条主动洞察已生成", "insight"],
  ["A proactive insight has been generated", "insight"],
  ["An async command you ran earlier has completed.", "exec"],
  ["A scheduled cron event was triggered", "cron"],
  ["A scheduled reminder has been triggered", "cron"],
  ["Read HEARTBEAT.md if it exists", "heartbeat"],
  ["Run the following periodic tasks", "heartbeat"],
];

/** The i18n key of a reason's name. */
export const REASON_LABEL_KEY: Record<RunReason, string> = {
  evolution: "activity.reasonEvolution",
  insight: "activity.reasonInsight",
  exec: "activity.reasonExec",
  cron: "activity.reasonCron",
  heartbeat: "activity.reasonHeartbeat",
};

export function isRunReason(value: unknown): value is RunReason {
  return typeof value === "string" && value in REASON_LABEL_KEY;
}

/**
 * Whether a stored user row is a turn the gateway started, and why — null for a person's turn,
 * words or no words (a person's message that rode behind queued events is still the person's).
 * A heartbeat prompt a config overrode matches no opener: the appended time line is what names
 * it (`isInternalRunPrompt`), and it reads as a heartbeat. Events alone carry no reason.
 */
export function systemTurnOf(text: string): { reason: RunReason | null } | null {
  const { eventsBlock, body } = splitDrainedSystemEvents(text);
  if (!eventsBlock || !isInternalRunPrompt(body)) {
    return null;
  }
  const first = body.trimStart();
  for (const [opener, reason] of REASON_OPENERS) {
    if (first.startsWith(opener)) {
      return { reason };
    }
  }
  return { reason: body.trim() ? "heartbeat" : null };
}
