import type { ScenarioArtifacts } from "./run-scenario.js";

/** Typed read-only views over scenario artifacts. */

export type RecordOf<T = unknown> = Record<string, T>;

export type WireToolCall = {
  id: string;
  type?: string;
  function: { name: string; arguments: string };
};

export type WireMessage = {
  role: string;
  content: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: WireToolCall[];
};

export type SessionMessage = {
  role: string;
  content: string;
  stopReason?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: RecordOf }>;
};

export type RunOutcome = {
  /** Reply payloads of the run, or undefined when the run produced none. */
  payloads: RecordOf[] | undefined;
  aborted: boolean | undefined;
  stopReason: unknown;
  agentMeta: RecordOf;
};

function contentText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((block) =>
      block && typeof block === "object" && block.type === "text" && typeof block.text === "string"
        ? block.text
        : "",
    )
    .join("");
}

export function asRecord(value: unknown): RecordOf {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordOf)
    : {};
}

export function wireMessages(body: RecordOf | undefined): WireMessage[] {
  const messages = body?.messages;
  if (!Array.isArray(messages)) {
    return [];
  }
  return messages.map((raw) => {
    const message = asRecord(raw);
    const toolCalls = Array.isArray(message.tool_calls)
      ? message.tool_calls.map((call) => {
          const record = asRecord(call);
          const fn = asRecord(record.function);
          return {
            id: String(record.id),
            ...(typeof record.type === "string" ? { type: record.type } : {}),
            function: { name: String(fn.name), arguments: String(fn.arguments) },
          };
        })
      : undefined;
    return {
      role: String(message.role),
      content: contentText(message.content),
      ...(typeof message.name === "string" ? { name: message.name } : {}),
      ...(typeof message.tool_call_id === "string" ? { tool_call_id: message.tool_call_id } : {}),
      ...(toolCalls ? { tool_calls: toolCalls } : {}),
    };
  });
}

export function toolNames(body: RecordOf | undefined): string[] {
  const tools = body?.tools;
  if (!Array.isArray(tools)) {
    return [];
  }
  return tools.map((tool) => String(asRecord(asRecord(tool).function).name));
}

/** Roles of the messages in a request body, e.g. `["system", "user", "tool"]`. */
export function wireRoles(body: RecordOf | undefined): string[] {
  return wireMessages(body).map((message) => message.role);
}

export function sessionMessages(artifacts: ScenarioArtifacts): SessionMessage[] {
  const out: SessionMessage[] = [];
  for (const entry of artifacts.sessionEntries) {
    if (entry.type !== "message") {
      continue;
    }
    const message = asRecord(entry.message);
    const content = message.content;
    const toolCalls = Array.isArray(content)
      ? content
          .map((block) => asRecord(block))
          .filter((block) => block.type === "toolCall")
          .map((call) => ({
            id: String(call.id),
            name: String(call.name),
            arguments: asRecord(call.arguments),
          }))
      : undefined;
    out.push({
      role: String(message.role),
      content: Array.isArray(content) ? contentText(content) : String(content ?? ""),
      ...(typeof message.stopReason === "string" ? { stopReason: message.stopReason } : {}),
      ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
    });
  }
  return out;
}

export function sessionEntryTypes(artifacts: ScenarioArtifacts): string[] {
  return artifacts.sessionEntries.map((entry) => String(entry.type));
}

/**
 * Session entries of one kind: the entry `type` (`"compaction"`), or the
 * `customType` of a custom entry (`"kaijibot:prompt-error"`).
 */
export function sessionEntries(artifacts: ScenarioArtifacts, kind: string): RecordOf[] {
  return artifacts.sessionEntries
    .filter((entry) => entry.type === kind || entry.customType === kind)
    .map((entry) => entry);
}

/** The only session entry of a kind; fails when there is none or several. */
export function sessionEntry(artifacts: ScenarioArtifacts, kind: string): RecordOf {
  const entries = sessionEntries(artifacts, kind);
  if (entries.length !== 1) {
    throw new Error(`expected exactly one "${kind}" session entry, got ${entries.length}`);
  }
  return entries[0] ?? {};
}

/** Data of every event a turn emitted on one gateway stream (e.g. `"tool"`). */
export function eventsOf(
  artifacts: ScenarioArtifacts,
  turnIndex: number,
  stream: string,
): RecordOf[] {
  return (artifacts.turns[turnIndex]?.events ?? [])
    .filter((event) => event.stream === stream)
    .map((event) => asRecord(event.data));
}

export function runOutcome(artifacts: ScenarioArtifacts, turnIndex = 0): RunOutcome {
  const result = asRecord(artifacts.turns[turnIndex]?.result);
  const meta = asRecord(result.meta);
  return {
    payloads: Array.isArray(result.payloads) ? result.payloads.map(asRecord) : undefined,
    aborted: typeof meta.aborted === "boolean" ? meta.aborted : undefined,
    stopReason: meta.stopReason,
    agentMeta: asRecord(meta.agentMeta),
  };
}

/** Texts of the block replies a turn produced (what a channel would receive). */
export function replyTexts(artifacts: ScenarioArtifacts, turnIndex = 0): string[] {
  return artifacts.turns[turnIndex]?.blockReplies ?? [];
}

/** The single reply text of a turn; fails when the turn produced none or several. */
export function replyText(artifacts: ScenarioArtifacts, turnIndex = 0): string {
  const texts = replyTexts(artifacts, turnIndex);
  if (texts.length !== 1) {
    throw new Error(
      `expected exactly one block reply, got ${texts.length}: ${JSON.stringify(texts)}`,
    );
  }
  return texts[0] ?? "";
}
