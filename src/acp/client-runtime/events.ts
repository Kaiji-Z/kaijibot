import type { SessionNotification } from "@agentclientprotocol/sdk";
import { z } from "zod";

/**
 * Session updates as they arrive from an agent. The envelope is checked first;
 * an update whose kind we know is checked against that kind's shape and handed
 * over parsed; one we do not know, or whose shape does not match, is handed
 * over raw rather than dropped; an envelope that is not an envelope is refused.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), MIT License,
 * Copyright (c) 2026 Lovecast Inc. — src/main/acp/protocol/acp-session-events.ts
 */

export const KNOWN_SESSION_UPDATE_KINDS = [
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "available_commands_update",
  "current_mode_update",
  "config_option_update",
  "session_info_update",
  "usage_update",
] as const;

export type KnownSessionUpdateKind = (typeof KNOWN_SESSION_UPDATE_KINDS)[number];

export type AcpSessionEvent =
  | { kind: "known"; sessionId: string; isReplay: boolean; update: SessionNotification["update"] }
  | { kind: "unrecognized"; sessionId: string; isReplay: boolean; raw: Record<string, unknown> };

const loose = <const T extends z.ZodRawShape>(shape: T) => z.looseObject(shape);

const contentSchema = z.looseObject({ type: z.string() });

const chunkSchema = (kind: KnownSessionUpdateKind) =>
  loose({ sessionUpdate: z.literal(kind), content: contentSchema });

const toolCallStatus = z.enum(["pending", "in_progress", "completed", "failed"]);

/** What each known kind promises about itself; fields the protocol adds later pass through. */
const updateSchemas: Record<KnownSessionUpdateKind, z.ZodType> = {
  user_message_chunk: chunkSchema("user_message_chunk"),
  agent_message_chunk: chunkSchema("agent_message_chunk"),
  agent_thought_chunk: chunkSchema("agent_thought_chunk"),
  tool_call: loose({
    sessionUpdate: z.literal("tool_call"),
    toolCallId: z.string(),
    title: z.string().optional(),
    kind: z.string().nullish(),
    status: toolCallStatus.nullish(),
    content: z.unknown().nullish(),
  }),
  tool_call_update: loose({
    sessionUpdate: z.literal("tool_call_update"),
    toolCallId: z.string(),
    title: z.string().nullish(),
    kind: z.string().nullish(),
    status: toolCallStatus.nullish(),
    content: z.unknown().nullish(),
  }),
  plan: loose({
    sessionUpdate: z.literal("plan"),
    entries: z.array(
      loose({
        content: z.string(),
        priority: z.string(),
        status: z.enum(["pending", "in_progress", "completed"]),
      }),
    ),
  }),
  available_commands_update: loose({
    sessionUpdate: z.literal("available_commands_update"),
    availableCommands: z.array(loose({ name: z.string() })),
  }),
  current_mode_update: loose({
    sessionUpdate: z.literal("current_mode_update"),
    currentModeId: z.string(),
  }),
  config_option_update: loose({
    sessionUpdate: z.literal("config_option_update"),
    configOptions: z.array(loose({ id: z.string(), name: z.string() })),
  }),
  session_info_update: loose({ sessionUpdate: z.literal("session_info_update") }),
  usage_update: loose({
    sessionUpdate: z.literal("usage_update"),
    used: z.number(),
    size: z.number(),
  }),
};

const envelopeSchema = loose({
  sessionId: z.string(),
  update: loose({ sessionUpdate: z.string() }),
});
// `_meta` is the parties' own space: whatever else rides there, the envelope still stands.
const fullEnvelopeSchema = envelopeSchema.extend({ _meta: z.unknown().optional() });

const updateKindSchema = z.enum(KNOWN_SESSION_UPDATE_KINDS);

export function readAcpSessionEvent(params: unknown): AcpSessionEvent | null {
  const envelope = fullEnvelopeSchema.safeParse(params);
  if (!envelope.success) {
    return null;
  }
  const { sessionId, update, _meta } = envelope.data;
  const isReplay =
    typeof _meta === "object" && _meta !== null && "isReplay" in _meta && _meta.isReplay === true;
  const kind = updateKindSchema.safeParse(update.sessionUpdate);
  if (kind.success) {
    const parsed = updateSchemas[kind.data].safeParse(update);
    if (parsed.success) {
      return {
        kind: "known",
        sessionId,
        isReplay,
        update: parsed.data as SessionNotification["update"],
      };
    }
  }
  return { kind: "unrecognized", sessionId, isReplay, raw: update };
}
