import type { AgentId } from "./ids.ts";

// The client's object model (spec 4.3). Field names follow what the gateway actually sends
// (fixtures in test-fixtures/frames, captured from the isolated gateway on 2026-12-19); fields
// the gateway does not send yet stay optional instead of invented.

/** A bot: one gateway agent (spec 0.4). `agents.list` returns these. */
export interface Bot {
  id: AgentId;
  /** `identity.name` when the gateway has one, else the id (spec 4.3). */
  name: string;
  emoji?: string;
  avatarUrl?: string;
  workspace?: string;
  model?: { primary?: string; fallbacks?: string[] };
  isDefault?: boolean;
  isCoordinator?: boolean;
}

export type BotState = "idle" | "working" | "waiting" | "error";

/**
 * One step line: either the raw text of an item title (appendix B: an item with a title shows
 * it directly) or an i18n key whose verb is followed by an optional object (`运行 {target}`).
 */
export type StepText =
  | { type: "raw"; text: string }
  | { type: "i18n"; key: string; target?: string };

export interface BotStatus {
  state: BotState;
  /** The current step line; null when there is nothing specific to show. */
  stepText: StepText | null;
  since: number;
  updatedAt: number;
  runId?: string;
  sessionKey?: string;
  errorText?: string;
  lastPreview?: string;
  lastAt?: number;
}

export type RunState = "running" | "done" | "failed" | "aborted";

export interface RunView {
  runId: string;
  sessionKey: string;
  botId?: AgentId;
  startedAt?: number;
  endedAt?: number;
  state: RunState;
  steps: StepView[];
  children: string[];
  /** The stream of the last `agent` event seen while the run was running (spec 4.4 step line). */
  currentStream?: string;
  /** Thinking time accumulated from `thinking`-stream events (last ts − first ts). */
  thinkingMs?: number;
  thinkingFirstAt?: number;
  /** The error text of a failed run (from `chat` `state:"error"` or the injected failure). */
  errorText?: string;
  /**
   * How many times the gateway restarted this run after a failed attempt — a refused model
   * call is retried under the same runId (recorded 2026-12-22: four attempts on one turn).
   * Set while the run is in flight again; `errorText` then still says what the last attempt
   * met.
   */
  retries?: number;
  /** Tool args that arrived before their step view (the `tool` stream leads the `item` one). */
  pendingArgs?: Record<string, string>;
  usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number };
}

export type StepKind = "tool" | "thinking" | "text" | "patch" | "command" | "compaction" | "plan";

export interface StepView {
  id: string;
  kind: StepKind;
  toolName?: string;
  title?: string;
  target?: string;
  startedAt: number;
  endedAt?: number;
  status: "running" | "done" | "error";
  isError?: boolean;
  /** The tool call's input, one `key=value` per arg (from the targeted `tool` stream). */
  argsSummary?: string;
}

/** Where a tool call stands: running, finished, failed, or parked until the user approves it. */
export type WorkPartToolStatus = "running" | "done" | "error" | "waiting";

/**
 * One thing the bot did inside a turn, in the order it happened (spec §14.5). A turn's parts are
 * read off its transcript rows — the same while it runs and after a reload — with the run's own
 * events laid over them for what is still in progress.
 */
export type WorkPart =
  | {
      kind: "thinking";
      /** The model's reasoning when the transcript kept it; empty when only the time is known. */
      text: string;
      startedAt?: number;
      endedAt?: number;
      /** Still going: the seconds tick and text may still arrive. */
      live: boolean;
    }
  | {
      /** Something the bot said between two tool calls — not the reply. */
      kind: "text";
      text: string;
      live: boolean;
    }
  | {
      kind: "tool";
      callId: string;
      name: string;
      /** The call's arguments as the row carries them: the line's verb and object come from them. */
      args: Record<string, unknown> | null;
      /** One `key=value` per argument — what the step's detail shows. */
      argsText: string;
      /** The gateway's own title for the item, when its events were seen. */
      title?: string;
      /** The item's kind when it is not a tool call proper (a patch, a compaction). */
      stepKind?: StepKind;
      target?: string;
      startedAt?: number;
      endedAt?: number;
      status: WorkPartToolStatus;
      /** What the tool returned (its `toolResult` row's text). */
      result?: string;
      isError?: boolean;
      /** Set when the result reads 「Approval required (id …)」. */
      approvalId?: string;
    };

export type ToolPart = Extract<WorkPart, { kind: "tool" }>;
export type ThinkingPart = Extract<WorkPart, { kind: "thinking" }>;

/** What one turn's work adds up to (spec §14.5): drawn open while it runs, one line after. */
export interface WorkBlock {
  state: RunState;
  /** Sent, and the gateway has not started the run yet. */
  queued: boolean;
  startedAt?: number;
  endedAt?: number;
  parts: WorkPart[];
  /** The time the model spent before its output, where the rows say (ms). */
  thinkingMs: number;
}

/** A message the user just sent, shown at once — before the gateway echoes it (spec §14.5). */
export interface PendingTurn {
  /** This send's own id: the request may still be in flight. */
  localId: string;
  text: string;
  at: number;
  /** The run the gateway started for it (`chat.send`'s runId), once it answered. */
  runId: string | null;
  /** The gateway's own row of the message has landed. */
  echoed: boolean;
  /** A steer joins the turn in progress: its words show at once, but no turn is queued for them. */
  steer: boolean;
}

/** One entry of “Needs you” (spec 8.2 owns the kinds and the detail payloads). */
export type AttentionKind =
  | "approval.exec"
  | "approval.plugin"
  | "pairing"
  | "question"
  | "run.error"
  | "run.done"
  | "handoff.done";

export type AttentionItemStatus = "open" | "acknowledged" | "resolved";

export interface AttentionItem {
  id: string;
  kind: AttentionKind;
  status: AttentionItemStatus;
  createdAt: number;
  updatedAt: number;
  agentId?: AgentId;
  sessionKey?: string;
  runId?: string;
  /** The detail payload is owned by spec 8.2; the store carries it opaquely until T3. */
  detail: Record<string, unknown>;
}

export interface Room {
  id: string;
  name: string;
  memberAgentIds: AgentId[];
  defaultAgentId: AgentId;
  /** One session per member (spec §8.3), keyed by agent id. */
  sessionKeys: Record<AgentId, string>;
  createdAtMs: number;
  updatedAtMs: number;
}

/** One row of `sessions.list` / `sessions.changed` (live capture 2026-12-19; absent when idle). */
export interface SessionRow {
  key: string;
  kind: string;
  /** The name the user gave the session (`sessions.create {label}` / `sessions.patch {label}`). */
  label?: string;
  /** The user keeps the session on top of its list (`sessions.patch {pinned}`, chat-parity C4). */
  pinned?: boolean;
  /** The title the gateway derives from the conversation until one is named. */
  derivedTitle?: string;
  /** The thinking level in force for the session (`/think`, `sessions.patch {thinkingLevel}`). */
  thinkingLevel?: string;
  /** Set on a spawned child — the session that spawned it. */
  parentSessionKey?: string;
  spawnedBy?: string;
  displayName?: string;
  chatType?: string;
  origin?: { label?: string; provider?: string; surface?: string; chatType?: string };
  updatedAt: number;
  sessionId?: string;
  systemSent?: boolean;
  abortedLastRun?: boolean;
  autoRouteTier?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  totalTokensFresh?: boolean;
  estimatedCostUsd?: number;
  /** `running` while a run is in flight, `done` after one, absent on an idle session. */
  status?: string;
  startedAt?: number;
  endedAt?: number;
  runtimeMs?: number;
  modelProvider?: string;
  model?: string;
  contextTokens?: number;
  deliveryContext?: { channel?: string };
  lastChannel?: string;
  lastMessagePreview?: string;
}

/** The final assistant message of a run, as `chat` `state:"final"` delivered it. */
export interface FinalMessage {
  sessionKey: string;
  runId: string | null;
  text: string;
  at: number;
  /** The gateway-injected failure shape (spec erratum R2): a run that never started. */
  failed: boolean;
}
