import fs from "node:fs/promises";
import { resolveSessionTranscriptFile } from "../../config/sessions/transcript.js";
import type { SessionEntry } from "../../config/sessions/types.js";
import { logVerbose } from "../../globals.js";
import { storedUserWords } from "../../hooks/bundled/session-memory/transcript.js";
import { formatErrorMessage } from "../../infra/errors.js";
import { hasInterSessionUserProvenance } from "../../sessions/input-provenance.js";
import { stripPerTurnContext } from "../../shared/per-turn-context.js";
import { isInternalRunPrompt, stripSystemEventTurn } from "../../shared/system-event-turn.js";

/**
 * What a conversation hands the vendor's agent it moves to, inside the first turn it runs there:
 * what was said before, from the session transcript — the one record of the conversation,
 * whichever backend answered (dispatch-acp.ts). The vendor's agent has not seen those turns; the
 * embedded loop, moving the other way, reads the transcript itself and needs nothing handed.
 *
 * The budget and what is kept are Orca's (`agent-session-handoff-context.ts`): 36,000 characters
 * in all, 8,000 per message and 8,000 of tool evidence, a tool input of 1,000 and a tool output
 * of 2,000, nothing under 256; the first message and the latest exchange whole, then the newest
 * first; of a turn's tools the last pair before the next message, and the newest of all; whatever
 * does not fit is left out by its middle, with a marker that says so. No summary by a model, no
 * replay per turn (operator decision, SPEC §1.2 #4).
 *
 * The text is for the model. It rides in the stored turn in front of the user's words under its
 * heading, and the surfaces that show a stored turn take it off (`stripPerTurnContext`). For that
 * it is one block: no blank line inside it, so the block ends where the next paragraph begins.
 */

export const HANDOVER_HEADING = "## Conversation So Far";

export const HANDOVER_BUDGET = {
  total: 36_000,
  tool: 8_000,
  message: 8_000,
  toolInput: 1_000,
  toolOutput: 2_000,
  minEntry: 256,
} as const;

export const HANDOVER_MARKERS = {
  messagesOmitted: "[KaijiBot: some earlier messages were shortened or left out]",
  toolsOmitted: "[KaijiBot: some tool details were shortened or left out]",
  middleOmitted: " [KaijiBot: middle omitted] ",
} as const;

/**
 * The second sentence of the `/model <vendor>/<model>` reply when the switch opened a new session
 * on the vendor's agent (dispatch-acp-switch.ts). The reply is stored in the transcript, and that
 * sentence is how a later turn knows the session it addresses has answered nothing yet — the
 * turn after the bare command, when the session is simply there.
 */
export const HANDOVER_ACK_SENTENCE =
  "The conversation goes on there, on the vendor's own agent; what was said before goes with the next message.";

const HANDOVER_INTRO =
  "This conversation was answered elsewhere before it came here. What was said so far, as the transcript keeps it:";

export type HandoverRow =
  | { role: "user"; text: string }
  | {
      role: "assistant";
      /** The answer's text; empty for a row that only calls tools. */
      text: string;
      toolCalls: Array<{ callId: string; name: string; input: string }>;
    }
  | {
      role: "toolResult";
      callId: string;
      toolName: string;
      output: string;
      isError: boolean;
    };

type TranscriptMessage = {
  role?: unknown;
  content?: unknown;
  provider?: unknown;
  stopReason?: unknown;
  toolCallId?: unknown;
  toolName?: unknown;
  isError?: unknown;
  provenance?: unknown;
};

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readTextBlocks(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((block) =>
      block && typeof block === "object" && (block as { type?: unknown }).type === "text"
        ? readString((block as { text?: unknown }).text)
        : "",
    )
    .filter(Boolean)
    .join("\n");
}

/** One line: the blank lines and the rule lines a block is cut at do not survive the excerpt. */
function oneLine(text: string): string {
  return text
    .split("\n")
    .map((line) => (/^\s*-{3,}\s*$/.test(line) ? "— — —" : line))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function isVendorAnswer(message: TranscriptMessage, backend: string): boolean {
  return (
    message.role === "assistant" &&
    readString(message.provider).trim().toLowerCase() === backend &&
    message.stopReason !== "error"
  );
}

/**
 * Whether the vendor's session has answered since it opened. The reply that says a switch opened
 * a session is in the transcript (`HANDOVER_ACK_SENTENCE`); an answer of the vendor after it is
 * the session's own, and it has seen the conversation up to there. No answer after it — or no
 * answer of the vendor at all — and the session has seen nothing.
 */
function sessionAnsweredSinceItOpened(messages: TranscriptMessage[], backend: string): boolean {
  let lastAnswer = -1;
  let lastOpening = -1;
  for (const [index, message] of messages.entries()) {
    if (message.role !== "assistant") {
      continue;
    }
    if (isVendorAnswer(message, backend)) {
      lastAnswer = index;
    } else if (
      readString(message.provider).trim().toLowerCase() === "kaijibot" &&
      readTextBlocks(message.content).includes(HANDOVER_ACK_SENTENCE)
    ) {
      lastOpening = index;
    }
  }
  return lastAnswer > lastOpening;
}

/**
 * The rows of a transcript the vendor's agent has not seen: those after its last turn that was
 * accepted (a turn of its own that failed does not count — the message it left unanswered travels
 * again). The user's words are read as they typed them; thinking, KaijiBot's own command replies,
 * a failed answer and a run no person started stay out.
 *
 * A session that started with this turn has seen nothing of the conversation: every row is
 * handed over, what a session of the same vendor answered before included (a switch off the
 * vendor closes its session, and the switch back opens a new one — lab, 2027-01-02).
 */
export function readHandoverRows(params: {
  transcript: string;
  backend: string;
  /** The vendor's session started with the turn this excerpt is read for. */
  sessionStartedWithThisTurn?: boolean;
}): HandoverRow[] {
  const backend = params.backend.trim().toLowerCase();
  const messages: TranscriptMessage[] = [];
  for (const line of params.transcript.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const type = (entry as { type?: unknown }).type;
    const message = (entry as { message?: unknown }).message;
    if (type !== "message" || !message || typeof message !== "object") {
      continue;
    }
    messages.push(message as TranscriptMessage);
  }

  // What the agent has seen: its own turns — and the results of the tools it called in them,
  // which it read as it worked. A session that started with this turn has seen none of it; so has
  // one a switch opened that has answered nothing since (the turn after the bare command).
  let lastSeen = -1;
  if (!params.sessionStartedWithThisTurn && sessionAnsweredSinceItOpened(messages, backend)) {
    let vendorAnsweredSinceLastUser = false;
    for (const [index, message] of messages.entries()) {
      if (message.role === "user") {
        vendorAnsweredSinceLastUser = false;
        continue;
      }
      if (isVendorAnswer(message, backend)) {
        lastSeen = index;
        vendorAnsweredSinceLastUser = true;
        continue;
      }
      if (message.role === "toolResult" && vendorAnsweredSinceLastUser) {
        lastSeen = index;
      }
    }
  }

  const rows: HandoverRow[] = [];
  // The answer to a prompt the gateway wrote (a bare reset's, a heartbeat's) is not the user's
  // conversation either: it stays out with the prompt, until the person speaks again.
  let afterGatewayPrompt = false;
  for (const message of messages.slice(lastSeen + 1)) {
    if (message.role === "user") {
      afterGatewayPrompt = false;
      if (hasInterSessionUserProvenance(message)) {
        continue;
      }
      // The embedded loop keeps a user's words as one text block, the ACP writer as a string.
      const raw = readTextBlocks(message.content);
      // The display read of a stored turn: a run the gateway wrote shows nothing; a person's
      // words come out without the envelope and the per-turn context.
      const display = stripSystemEventTurn(raw, storedUserWords);
      const shown = stripPerTurnContext(display === raw ? storedUserWords(raw) : display).trim();
      if (!shown || shown.startsWith("/")) {
        continue;
      }
      if (isInternalRunPrompt(shown)) {
        afterGatewayPrompt = true;
        continue;
      }
      rows.push({ role: "user", text: shown });
      continue;
    }
    if (afterGatewayPrompt) {
      continue;
    }
    if (message.role === "assistant") {
      if (message.stopReason === "error" || readString(message.provider) === "kaijibot") {
        continue;
      }
      const toolCalls: Array<{ callId: string; name: string; input: string }> = [];
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          if (
            !block ||
            typeof block !== "object" ||
            (block as { type?: unknown }).type !== "toolCall"
          ) {
            continue;
          }
          const call = block as { id?: unknown; name?: unknown; arguments?: unknown };
          const input = call.arguments;
          toolCalls.push({
            callId: readString(call.id),
            name: readString(call.name),
            input:
              typeof input === "string"
                ? input
                : input && typeof input === "object"
                  ? JSON.stringify(input)
                  : "",
          });
        }
      }
      const text = readTextBlocks(message.content).trim();
      if (!text && toolCalls.length === 0) {
        continue;
      }
      rows.push({ role: "assistant", text, toolCalls });
      continue;
    }
    if (message.role === "toolResult") {
      rows.push({
        role: "toolResult",
        callId: readString(message.toolCallId),
        toolName: readString(message.toolName),
        output: readTextBlocks(message.content).trim(),
        isError: message.isError === true,
      });
    }
  }
  return rows;
}

type PositionedEntry = { at: number; order: number; text: string };

/** Head and tail of a text too long for `maxChars`, a marker where the middle was. */
function excerpt(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  const marker = HANDOVER_MARKERS.middleOmitted;
  if (maxChars <= marker.length) {
    return value.slice(0, Math.max(0, maxChars));
  }
  const available = maxChars - marker.length;
  const head = Math.ceil(available / 2);
  const tail = Math.floor(available / 2);
  return value.slice(0, head) + marker + value.slice(value.length - tail);
}

function entryChars(entries: readonly { text: string }[]): number {
  return entries.reduce((chars, entry) => chars + entry.text.length + 1, 0);
}

type ToolPair = {
  turn: number;
  call?: { callId: string; name: string; input: string; at: number; order: number };
  result?: { row: HandoverRow & { role: "toolResult" }; at: number };
};

/**
 * The tool evidence to the tool budget: the newest pair, and the last completed pair before each
 * of the user's messages, first; then the rest, newest first.
 */
function selectToolEvidence(rows: readonly HandoverRow[]): {
  entries: PositionedEntry[];
  omitted: boolean;
} {
  const pairs = new Map<string, ToolPair>();
  let turn = 0;
  rows.forEach((row, at) => {
    if (row.role === "user") {
      turn += 1;
    }
    if (row.role === "assistant") {
      row.toolCalls.forEach((call, index) => {
        const pair = pairs.get(call.callId) ?? { turn };
        pair.call = { ...call, at, order: index };
        pairs.set(call.callId, pair);
      });
    }
    if (row.role === "toolResult") {
      const pair = pairs.get(row.callId) ?? { turn };
      pair.result = { row, at };
      pairs.set(row.callId, pair);
    }
  });

  const all = [...pairs.values()];
  const preferred: ToolPair[] = [];
  const other: ToolPair[] = [];
  let boundary = turn;
  for (let index = all.length - 1; index >= 0; index -= 1) {
    const pair = all[index];
    if (!pair) {
      continue;
    }
    if (pair.turn < boundary && pair.call && pair.result) {
      preferred.push(pair);
      boundary = pair.turn;
    } else if (preferred.length === 0) {
      preferred.push(pair);
    } else {
      other.push(pair);
    }
  }

  const entries: PositionedEntry[] = [];
  let remaining = HANDOVER_BUDGET.tool;
  let omitted = false;
  for (const pair of [...preferred, ...other]) {
    if (remaining < HANDOVER_BUDGET.minEntry) {
      return { entries, omitted: true };
    }
    const parts: PositionedEntry[] = [];
    if (pair.call) {
      parts.push({
        at: pair.call.at,
        order: pair.call.order,
        text: `[tool ${oneLine(pair.call.name) || "unknown"} input] call=${oneLine(pair.call.callId)} `,
      });
    }
    if (pair.result) {
      parts.push({
        at: pair.result.at,
        order: 0,
        text: `[tool ${oneLine(pair.result.row.toolName) || "unknown"} result${pair.result.row.isError ? " error" : ""}] call=${oneLine(pair.result.row.callId)} `,
      });
    }
    let left = remaining - entryChars(parts);
    if (left < 0) {
      omitted = true;
      continue;
    }
    let shortened = false;
    for (const part of parts) {
      const isInput = Boolean(pair.call) && part === parts[0];
      const value = oneLine(isInput ? (pair.call?.input ?? "") : (pair.result?.row.output ?? ""));
      const limit = isInput
        ? Math.min(HANDOVER_BUDGET.toolInput, pair.result ? Math.floor(left / 2) : left)
        : Math.min(HANDOVER_BUDGET.toolOutput, left);
      const preview = excerpt(value, limit);
      part.text += preview;
      left -= preview.length;
      shortened ||= preview !== value;
    }
    entries.push(...parts);
    remaining -= entryChars(parts);
    omitted ||= shortened;
  }
  return { entries, omitted };
}

/** A message to the message budget: whole, or head and tail with the middle left out. */
function excerptMessage(
  entries: PositionedEntry[],
  maxChars: number,
): { entries: PositionedEntry[]; shortened: boolean } {
  const text = entries.map((entry) => entry.text).join(" ");
  if (text.length <= maxChars) {
    return { entries, shortened: false };
  }
  const shortened = excerpt(text, maxChars);
  return {
    entries: [{ ...entries[0]!, text: shortened }],
    shortened: true,
  };
}

/**
 * The excerpt: its heading, the markers of what was left out, then the rows in the order they
 * were said. Empty when there is nothing to hand over.
 */
export function buildHandoverExcerpt(rows: readonly HandoverRow[]): string {
  if (rows.length === 0) {
    return "";
  }
  const tools = selectToolEvidence(rows);
  let entries: PositionedEntry[] = [...tools.entries];

  // The conversation: each user's message, each answer's text.
  const messages: Array<{ at: number; entries: PositionedEntry[]; role: "user" | "assistant" }> =
    [];
  rows.forEach((row, at) => {
    if (row.role === "user") {
      messages.push({
        at,
        role: "user",
        entries: [{ at, order: -1, text: `[user] ${oneLine(row.text)}` }],
      });
    } else if (row.role === "assistant" && row.text) {
      messages.push({
        at,
        role: "assistant",
        entries: [{ at, order: -1, text: `[assistant] ${oneLine(row.text)}` }],
      });
    }
  });
  const delivered = messages;
  const firstUser = delivered.find((message) => message.role === "user");
  const latestUser = delivered.findLast((message) => message.role === "user");
  const latestAssistant = delivered.findLast((message) => message.role === "assistant");
  // Every message the user sent, and the answer that came right before each of them (Orca reads a
  // proposal as the assistant's message before a user's).
  const exchanges = new Set<(typeof delivered)[number]>();
  for (const [index, candidate] of delivered.entries()) {
    if (candidate.role === "user") {
      exchanges.add(candidate);
      const proposal = delivered[index - 1];
      if (proposal?.role === "assistant") {
        exchanges.add(proposal);
      }
    }
  }
  const priority = (candidate: (typeof delivered)[number]): number => {
    if (candidate === latestUser || candidate === latestAssistant || candidate === firstUser) {
      return 0;
    }
    return exchanges.has(candidate) ? 1 : 2;
  };
  const prioritized = delivered.toSorted(
    (left, right) => priority(left) - priority(right) || right.at - left.at,
  );

  let remaining =
    HANDOVER_BUDGET.total -
    HANDOVER_HEADING.length -
    1 -
    HANDOVER_INTRO.length -
    1 -
    entryChars(entries) -
    HANDOVER_MARKERS.messagesOmitted.length -
    1 -
    (tools.omitted ? HANDOVER_MARKERS.toolsOmitted.length + 1 : 0);
  let messagesOmitted = false;
  for (const candidate of prioritized) {
    if (remaining < HANDOVER_BUDGET.minEntry) {
      messagesOmitted = true;
      break;
    }
    const selected = excerptMessage(
      candidate.entries,
      Math.min(HANDOVER_BUDGET.message, remaining),
    );
    entries.push(...selected.entries);
    remaining -= entryChars(selected.entries);
    messagesOmitted ||= selected.shortened;
  }

  entries = entries.toSorted((left, right) => left.at - right.at || left.order - right.order);
  return [
    HANDOVER_HEADING,
    HANDOVER_INTRO,
    ...(messagesOmitted ? [HANDOVER_MARKERS.messagesOmitted] : []),
    ...(tools.omitted ? [HANDOVER_MARKERS.toolsOmitted] : []),
    ...entries.map((entry) => entry.text),
  ].join("\n");
}

/**
 * The excerpt a turn on the vendor's agent carries: the conversation's transcript read from its
 * file (the store names it), down to what the backend has not seen. Nothing to read, nothing to
 * hand over, or a file that cannot be read: empty, and the turn goes on without it.
 */
export async function resolveHandoverExcerpt(params: {
  agentId: string;
  sessionKey: string;
  backend: string;
  /** The conversation's entry in the session store; without one there is no transcript to find. */
  sessionEntry?: SessionEntry;
  /** The transcript as read already; the file is read when left out. */
  transcript?: string;
  /** The vendor's session started with this turn and has seen nothing of the conversation. */
  sessionStartedWithThisTurn?: boolean;
}): Promise<string> {
  try {
    let transcript = params.transcript;
    if (transcript === undefined) {
      const sessionId = params.sessionEntry?.sessionId?.trim() ?? "";
      if (!sessionId) {
        return "";
      }
      const { sessionFile } = await resolveSessionTranscriptFile({
        sessionId,
        sessionKey: params.sessionKey,
        sessionEntry: params.sessionEntry,
        agentId: params.agentId,
      });
      transcript = await fs.readFile(sessionFile, "utf-8");
    }
    return buildHandoverExcerpt(
      readHandoverRows({
        transcript,
        backend: params.backend,
        ...(params.sessionStartedWithThisTurn ? { sessionStartedWithThisTurn: true } : {}),
      }),
    );
  } catch (error) {
    logVerbose(
      `dispatch-acp: the conversation so far could not be read for ${params.sessionKey}: ${formatErrorMessage(error)}`,
    );
    return "";
  }
}
