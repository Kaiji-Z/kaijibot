import { AuditLog } from "./audit-log.js";

/**
 * The record of an evolution signal the agent dismissed.
 *
 * The operator's rule of 2027-01-02: a pattern worth a skill is made into one and the user is
 * told; one that is not is told to no one — but it stays on record. The record is the runner's
 * to write when the evolution heartbeat ends in silence (`HEARTBEAT_OK`): the agent's silence is
 * the outcome, so nothing depends on the model remembering to call a tool, and a turn that runs
 * without the evolution tools (a conversation on a vendor's agent) leaves the same record.
 *
 * Where: the evolution audit log (`cognitive/evolution/audit.jsonl` under the config dir, rotated
 * by `AuditLog`), one entry per dismissed signal —
 * `operation: "evolution_signal_dismissed"`, `outcome: "skipped"`, the conversation as `target`,
 * the signal's words and the numbers read off them in `metadata`. A skill the agent did make is
 * the tool's own audit entry, not a dismissal.
 */

export type EvolutionSignalFacts = {
  toolCalls?: number;
  uniqueTools?: number;
  durationSec?: number;
};

// The first line the hard trigger writes, in either of its locales
// (SIGNAL_BODY_TEMPLATE in hard-trigger.ts); a fact that is not there is left out, never guessed.
const FACT_PATTERNS = {
  toolCalls: /(\d+)\s*(?:次工具调用|tool calls)/i,
  uniqueTools: /[（(](\d+)\s*(?:种|unique)[)）]/i,
  durationSec: /(?:持续|lasting)\s+(\d+(?:\.\d+)?)\s*(?:秒|seconds?)/i,
} as const;

/** The counts a signal's words carry, as numbers; `{}` when the words are not a signal's. */
export function parseEvolutionSignalFacts(signalText: string): EvolutionSignalFacts {
  const facts: EvolutionSignalFacts = {};
  for (const key of Object.keys(FACT_PATTERNS) as Array<keyof typeof FACT_PATTERNS>) {
    const match = FACT_PATTERNS[key].exec(signalText);
    if (match?.[1] !== undefined) {
      facts[key] = Number(match[1]);
    }
  }
  return facts;
}

/**
 * Writes the record. Best-effort like the rest of the heartbeat's write-backs: a failure is
 * logged by the caller, and never reaches the user — there is no reply to hold.
 */
export async function recordEvolutionSignalDismissed(params: {
  configDir: string;
  agentId: string;
  sessionKey: string;
  signalText: string;
  /** The user behind the conversation, when it resolves to one. */
  userId?: string;
  /** The agent's own words with the token, when it added any (the runner drops them). */
  reply?: string;
}): Promise<void> {
  const signal = params.signalText.trim();
  if (!signal) {
    return;
  }
  await new AuditLog(params.configDir).append({
    operation: "evolution_signal_dismissed",
    actor: "heartbeat",
    target: params.sessionKey,
    outcome: "skipped",
    agentId: params.agentId,
    metadata: {
      signal,
      ...parseEvolutionSignalFacts(signal),
      ...(params.userId ? { userId: params.userId } : {}),
      ...(params.reply?.trim() ? { reply: params.reply.trim().slice(0, 500) } : {}),
    },
  });
}
