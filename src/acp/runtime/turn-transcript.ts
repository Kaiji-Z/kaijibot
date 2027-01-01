import fs from "node:fs/promises";
import { SessionManager } from "../../agent-engine/session-store.js";
import type { AgentToolCall } from "../../agent-engine/types.js";
import { prepareSessionManagerForRun } from "../../agents/pi-embedded-runner/session-manager-init.js";
import { resolveDefaultSessionStorePath } from "../../config/sessions/paths.js";
import { loadSessionStore, normalizeStoreSessionKey } from "../../config/sessions/store.js";
import { resolveSessionTranscriptFile } from "../../config/sessions/transcript.js";
import type { SessionEntry } from "../../config/sessions/types.js";
import { emitSessionTranscriptUpdate } from "../../sessions/transcript-events.js";
import type { AcpRuntimeEvent, AcpTurnUsage } from "./types.js";

/**
 * What one ACP turn becomes in the session transcript.
 *
 * The session JSONL is the one record of a conversation, whichever backend
 * answered. A turn on a vendor's agent is written the way the embedded loop
 * writes its own: the user's words, the work (thought, tool calls and what the
 * tools answered), then the answer — with the backend as the provider and the
 * model the agent says it used, so the record reads true and a later switch
 * back to the embedded loop finds a history it understands.
 */

/** One tool call as the agent reported it. */
export type AcpTurnToolCallRecord = {
  id: string;
  name: string;
  /** What the agent passed the tool, when it reported that. */
  input?: unknown;
  /** What the tool answered, as text, when the agent reported that. */
  output?: string;
  /** The agent's own last word on the call (pending, in_progress, completed, failed…). */
  status?: string;
};

export type AcpTurnRecord = {
  thoughtText: string;
  outputText: string;
  toolCalls: AcpTurnToolCallRecord[];
  /** Context the agent said it had used at the end of the turn, and the window size. */
  used?: number;
  size?: number;
  stopReason?: string;
  error?: { code?: string; message: string };
  /** What the agent said the turn used, token by token, when it said so with its answer. */
  usage?: AcpTurnUsage;
  /** What was left of the account's quota when the turn ended, for the reply metadata. */
  quota?: unknown;
};

/** Collects a turn's events into one record; nothing here talks to a backend. */
export function createAcpTurnRecorder(): {
  onEvent(event: AcpRuntimeEvent): void;
  /** The quota as it stood when the turn ended; the caller asks the backend after the turn. */
  setQuota(value: unknown): void;
  record(): AcpTurnRecord;
} {
  let thoughtText = "";
  let outputText = "";
  const toolCalls = new Map<string, AcpTurnToolCallRecord>();
  let unnamedToolCalls = 0;
  let used: number | undefined;
  let size: number | undefined;
  let stopReason: string | undefined;
  let usage: AcpTurnUsage | undefined;
  let error: AcpTurnRecord["error"];
  let quota: unknown;

  return {
    /** The quota as it stood when the turn ended (the caller asks the backend after the turn). */
    setQuota(value: unknown) {
      quota = value;
    },
    onEvent(event) {
      switch (event.type) {
        case "text_delta": {
          // A chunk with no stream named is the answer, as the agent-command path reads it.
          if (event.stream === "thought") {
            thoughtText = `${thoughtText}${event.text}`;
          } else {
            outputText = `${outputText}${event.text}`;
          }
          return;
        }
        case "tool_call": {
          // A call that carries no id is a call of its own: the agent named none to update.
          const reportedId = event.toolCallId?.trim();
          const id = reportedId || `tool-${++unnamedToolCalls}`;
          const existing = reportedId ? toolCalls.get(id) : undefined;
          const title = (event.title ?? "").trim() || existing?.name || (event.text ?? "").trim();
          toolCalls.set(id, {
            id,
            name: title || "tool",
            input: event.input ?? existing?.input,
            output: event.output ?? existing?.output,
            status: event.status ?? existing?.status,
          });
          return;
        }
        case "status": {
          if (typeof event.used === "number" && typeof event.size === "number") {
            used = event.used;
            size = event.size;
          }
          return;
        }
        case "done": {
          stopReason = event.stopReason;
          usage = event.usage;
          return;
        }
        case "error": {
          error = { code: event.code, message: event.message };
          return;
        }
      }
    },
    record() {
      return {
        thoughtText,
        outputText,
        toolCalls: [...toolCalls.values()],
        ...(used !== undefined ? { used } : {}),
        ...(size !== undefined ? { size } : {}),
        ...(stopReason ? { stopReason } : {}),
        ...(usage ? { usage } : {}),
        ...(error ? { error } : {}),
        ...(quota !== undefined ? { quota } : {}),
      };
    },
  };
}

type TranscriptStopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

/** The agent's reason for ending a turn, as the transcript's own words for it. */

const STOP_REASON_BY_AGENT_REASON: Record<string, TranscriptStopReason> = {
  end_turn: "stop",
  stop: "stop",
  max_tokens: "length",
  cancelled: "aborted",
  canceled: "aborted",
  aborted: "aborted",
  tool_use: "toolUse",
};

function toTranscriptStopReason(agentReason: string | undefined): TranscriptStopReason {
  if (!agentReason) {
    return "stop";
  }
  return STOP_REASON_BY_AGENT_REASON[agentReason.trim().toLowerCase()] ?? "stop";
}

export async function persistAcpTurnTranscript(params: {
  /** The user's words as sent to the agent. */
  body: string;
  turn: AcpTurnRecord;
  /** The backend that answered, by id (it stands as the provider). */
  provider: string;
  /** The model the agent says it used; empty when it did not say. */
  model: string;
  sessionKey: string;
  /** Known transcript session id; left out when the store may already know it. */
  sessionId?: string;
  sessionEntry?: SessionEntry;
  sessionStore?: Record<string, SessionEntry>;
  storePath?: string;
  agentId: string;
  threadId?: string | number;
  cwd: string;
}): Promise<SessionEntry | undefined> {
  const { body, turn } = params;
  const hasWork = turn.toolCalls.length > 0;
  const hasAnswer = Boolean(turn.outputText) || Boolean(turn.error);
  const hasThought = Boolean(turn.thoughtText);
  if (!body && !hasWork && !hasAnswer && !hasThought) {
    return params.sessionEntry;
  }

  // Without a session id of its own, the store's entry for the key is the session; a key the
  // store has not seen starts one, as the embedded loop does for a new conversation.
  const storePath = params.storePath ?? resolveDefaultSessionStorePath(params.agentId);
  const sessionStore = params.sessionStore ?? loadSessionStore(storePath, { skipCache: true });
  const sessionId =
    params.sessionId ??
    (sessionStore[normalizeStoreSessionKey(params.sessionKey)] ?? sessionStore[params.sessionKey])
      ?.sessionId ??
    crypto.randomUUID();

  const { sessionFile, sessionEntry } = await resolveSessionTranscriptFile({
    sessionId,
    sessionKey: params.sessionKey,
    sessionEntry: params.sessionEntry,
    sessionStore,
    storePath,
    agentId: params.agentId,
    threadId: params.threadId,
  });
  const hadSessionFile = await fs
    .access(sessionFile)
    .then(() => true)
    .catch(() => false);
  const sessionManager = SessionManager.open(sessionFile);
  await prepareSessionManagerForRun({
    sessionManager,
    sessionFile,
    hadSessionFile,
    sessionId,
    cwd: params.cwd,
  });

  const model = params.model.trim() || "unknown";
  const base = {
    api: "acp",
    provider: params.provider,
    model,
    timestamp: Date.now(),
  };
  // What the agent said the turn used. With its own counts (agy states them with its answer)
  // they are written as they are; with only the context size it reported, that one number is
  // the turn's input. A subscription quota has no per-token cost.
  const stated = turn.usage;
  const turnUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    ...(turn.used !== undefined ? { input: turn.used, totalTokens: turn.used } : {}),
    ...(stated?.inputTokens !== undefined ? { input: stated.inputTokens } : {}),
    ...(stated?.outputTokens !== undefined ? { output: stated.outputTokens } : {}),
    ...(stated?.cacheReadTokens !== undefined ? { cacheRead: stated.cacheReadTokens } : {}),
    ...(stated?.cacheWriteTokens !== undefined ? { cacheWrite: stated.cacheWriteTokens } : {}),
    ...(stated?.totalTokens !== undefined ? { totalTokens: stated.totalTokens } : {}),
  };

  // Each row is announced as it is written, with its id — the gateway turns that into the
  // live `session.message` frame, so a page shows a vendor's reply with its provider and model
  // the moment the turn lands (C2). A turn that only named the file left it without them
  // until a reload.
  const announced: Array<{ message: unknown; messageId: string }> = [];
  const appendRow = (message: Parameters<SessionManager["appendMessage"]>[0]) => {
    const messageId = sessionManager.appendMessage(message);
    announced.push({ message, messageId });
  };

  if (body) {
    appendRow({ role: "user", content: body, timestamp: Date.now() });
  }

  if (hasWork) {
    appendRow({
      role: "assistant",
      content: [
        ...(hasThought ? [{ type: "thinking" as const, thinking: turn.thoughtText }] : []),
        ...turn.toolCalls.map((call) => {
          // The transcript keeps an object of arguments; a bare string is kept under `input`.
          const input = call.input;
          const argumentsBlock =
            input !== null && typeof input === "object" && !Array.isArray(input)
              ? input
              : typeof input === "string"
                ? { input }
                : {};
          return {
            type: "toolCall",
            id: call.id,
            name: call.name,
            arguments: argumentsBlock,
          } as AgentToolCall;
        }),
      ],
      ...base,
      usage: turnUsage,
      stopReason: "toolUse",
    });
    for (const call of turn.toolCalls) {
      const isError = call.status === "failed";
      const text =
        call.output?.trim() || `${call.name}: ${call.status?.trim() || "no result reported"}`;
      appendRow({
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: "text", text: isError ? `[failed] ${text}` : text }],
        isError,
        timestamp: Date.now(),
      });
    }
  }

  if (hasAnswer || (!hasWork && hasThought)) {
    appendRow({
      role: "assistant",
      content: [
        ...(hasThought && !hasWork
          ? [{ type: "thinking" as const, thinking: turn.thoughtText }]
          : []),
        ...(turn.outputText ? [{ type: "text" as const, text: turn.outputText }] : []),
      ],
      ...base,
      usage: turnUsage,
      stopReason: turn.error ? "error" : toTranscriptStopReason(turn.stopReason),
      ...(turn.error ? { errorMessage: turn.error.message } : {}),
      ...(turn.quota !== undefined ? { quota: turn.quota } : {}),
    });
  }

  for (const { message, messageId } of announced) {
    emitSessionTranscriptUpdate({
      sessionFile,
      sessionKey: params.sessionKey,
      message,
      messageId,
    });
  }
  emitSessionTranscriptUpdate(sessionFile);
  return sessionEntry;
}
