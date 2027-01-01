import type { AcpRuntimeEvent, AcpSessionEvent } from "kaijibot/plugin-sdk/acp-runtime";

/**
 * What one update from agy becomes for the control plane. An update agy
 * replays from its saved session is dropped: the conversation already holds
 * those words, and a reopened session must not say them twice.
 */

type KnownEvent = Extract<AcpSessionEvent, { kind: "known" }>;
type Update = KnownEvent["update"];

const textOf = (content: unknown): string => {
  const block = content as { type?: unknown; text?: unknown } | undefined;
  return block?.type === "text" && typeof block.text === "string" ? block.text : "";
};

export function mapSessionUpdateToRuntimeEvents(event: AcpSessionEvent): AcpRuntimeEvent[] {
  if (event.kind !== "known" || event.isReplay) {
    return [];
  }
  const update = event.update as Update & Record<string, unknown>;
  switch (update.sessionUpdate) {
    case "agent_message_chunk": {
      const text = textOf(update.content);
      return text
        ? [{ type: "text_delta", text, stream: "output", tag: "agent_message_chunk" }]
        : [];
    }
    case "agent_thought_chunk": {
      const text = textOf(update.content);
      return text
        ? [{ type: "text_delta", text, stream: "thought", tag: "agent_thought_chunk" }]
        : [];
    }
    case "tool_call": {
      const title = typeof update.title === "string" ? update.title : "";
      return [
        {
          type: "tool_call",
          text: title,
          title,
          toolCallId: typeof update.toolCallId === "string" ? update.toolCallId : undefined,
          status: typeof update.status === "string" ? update.status : undefined,
          tag: "tool_call",
        },
      ];
    }
    case "tool_call_update": {
      return [
        {
          type: "tool_call",
          text: typeof update.title === "string" ? update.title : "",
          toolCallId: typeof update.toolCallId === "string" ? update.toolCallId : undefined,
          status: typeof update.status === "string" ? update.status : undefined,
          tag: "tool_call_update",
        },
      ];
    }
    case "usage_update": {
      const used = typeof update.used === "number" ? update.used : undefined;
      const size = typeof update.size === "number" ? update.size : undefined;
      return [
        {
          type: "status",
          text: `usage ${used ?? "?"}/${size ?? "?"}`,
          tag: "usage_update",
          ...(used !== undefined ? { used } : {}),
          ...(size !== undefined ? { size } : {}),
        },
      ];
    }
    case "plan": {
      const entries = (Array.isArray(update.entries) ? update.entries : []) as Array<{
        content?: unknown;
        status?: unknown;
        priority?: unknown;
      }>;
      const plan = entries.flatMap((entry) =>
        typeof entry.content === "string" && typeof entry.status === "string"
          ? [
              {
                content: entry.content,
                status: entry.status,
                ...(typeof entry.priority === "string" ? { priority: entry.priority } : {}),
              },
            ]
          : [],
      );
      // ✓ done, ▸ under way, ○ still ahead, ✕ anything else.
      const mark = (status: string): string =>
        status === "completed"
          ? "✓"
          : status === "in_progress"
            ? "▸"
            : status === "pending"
              ? "○"
              : "✕";
      const text =
        plan.length > 0
          ? `Plan:\n${plan.map((entry) => `${mark(entry.status)} ${entry.content}`).join("\n")}`
          : "Plan: (empty)";
      return [{ type: "status", text, tag: "plan", plan }];
    }
    case "current_mode_update": {
      return [
        {
          type: "status",
          text: `mode ${typeof update.currentModeId === "string" ? update.currentModeId : "?"}`,
          tag: "current_mode_update",
        },
      ];
    }
    case "config_option_update":
    case "available_commands_update":
    case "session_info_update": {
      return [{ type: "status", text: "session info", tag: update.sessionUpdate }];
    }
    // agy echoing the words we sent it back is not news.
    case "user_message_chunk":
    default:
      return [];
  }
}
