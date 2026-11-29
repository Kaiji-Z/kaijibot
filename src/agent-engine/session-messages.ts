/**
 * Session-level messages that are not LLM messages (custom notes, compaction
 * and branch summaries) and their conversion to what a model accepts.
 *
 * Ported from pi-coding-agent 0.79.4 (`dist/core/messages.js`, MIT License,
 * Copyright Mario Zechner, https://github.com/earendil-works/pi) so a session
 * written by either engine is replayed to the model the same way.
 */

import type { ImageContent, Message, TextContent, UserMessage } from "@earendil-works/pi-ai";
import type { AgentMessage } from "./types.js";

export const COMPACTION_SUMMARY_PREFIX =
  "The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
export const COMPACTION_SUMMARY_SUFFIX = "\n</summary>";
export const BRANCH_SUMMARY_PREFIX =
  "The following is a summary of a branch that this conversation came back from:\n\n<summary>\n";
export const BRANCH_SUMMARY_SUFFIX = "</summary>";

export interface CustomMessage {
  role: "custom";
  customType: string;
  content: string | (TextContent | ImageContent)[];
  display: boolean;
  details?: unknown;
  timestamp: number;
}

export interface BranchSummaryMessage {
  role: "branchSummary";
  summary: string;
  fromId: string;
  timestamp: number;
}

export interface CompactionSummaryMessage {
  role: "compactionSummary";
  summary: string;
  tokensBefore: number;
  timestamp: number;
}

/** A `!` command's execution, kept in the transcript. */
export interface BashExecutionMessage {
  role: "bashExecution";
  command: string;
  output: string;
  exitCode: number | undefined;
  cancelled: boolean;
  truncated: boolean;
  fullOutputPath?: string;
  timestamp: number;
  /** If true, this message is excluded from LLM context (!! prefix) */
  excludeFromContext?: boolean;
}

/** A user message made from prompt text. */
export function createUserMessage(text: string): UserMessage {
  return { role: "user", content: text, timestamp: Date.now() };
}

function toTimestampMs(value: number | string): number {
  return typeof value === "number" ? value : new Date(value).getTime();
}

/** Convert a BashExecutionMessage to user message text for LLM context. */
export function bashExecutionToText(message: BashExecutionMessage): string {
  let text = `Ran \`${message.command}\`\n`;
  if (message.output) {
    text += `\`\`\`\n${message.output}\n\`\`\``;
  } else {
    text += "(no output)";
  }
  if (message.cancelled) {
    text += "\n\n(command cancelled)";
  } else if (
    message.exitCode !== null &&
    message.exitCode !== undefined &&
    message.exitCode !== 0
  ) {
    text += `\n\nCommand exited with code ${message.exitCode}`;
  }
  if (message.truncated && message.fullOutputPath) {
    text += `\n\n[Output truncated. Full output: ${message.fullOutputPath}]`;
  }
  return text;
}

export function createBranchSummaryMessage(
  summary: string,
  fromId: string,
  timestamp: string,
): BranchSummaryMessage {
  return {
    role: "branchSummary",
    summary,
    fromId,
    timestamp: new Date(timestamp).getTime(),
  };
}

export function createCompactionSummaryMessage(
  summary: string,
  tokensBefore: number,
  timestamp: string,
): CompactionSummaryMessage {
  return {
    role: "compactionSummary",
    summary,
    tokensBefore,
    timestamp: new Date(timestamp).getTime(),
  };
}

/** Convert a CustomMessageEntry to the in-memory message form. */
export function createCustomMessage(
  customType: string,
  content: string | (TextContent | ImageContent)[],
  display: boolean,
  details: unknown,
  timestamp: string,
): CustomMessage {
  return {
    role: "custom",
    customType,
    content,
    display,
    details,
    timestamp: new Date(timestamp).getTime(),
  };
}

/**
 * Transform AgentMessages (including custom types) to LLM-compatible Messages.
 * Used before every model request and when summarizing a conversation.
 */
export function convertToLlm(messages: AgentMessage[]): Message[] {
  const converted: Message[] = [];
  for (const message of messages) {
    switch (message.role) {
      case "bashExecution":
        // Skip messages excluded from context (!! prefix)
        if (!message.excludeFromContext) {
          converted.push({
            role: "user",
            content: [{ type: "text", text: bashExecutionToText(message) }],
            timestamp: message.timestamp,
          });
        }
        break;
      case "custom":
        converted.push({
          role: "user",
          content:
            typeof message.content === "string"
              ? [{ type: "text", text: message.content }]
              : message.content,
          timestamp: message.timestamp,
        });
        break;
      case "branchSummary":
        converted.push({
          role: "user",
          content: [
            { type: "text", text: BRANCH_SUMMARY_PREFIX + message.summary + BRANCH_SUMMARY_SUFFIX },
          ],
          timestamp: message.timestamp,
        });
        break;
      case "compactionSummary":
        converted.push({
          role: "user",
          content: [
            {
              type: "text",
              text: COMPACTION_SUMMARY_PREFIX + message.summary + COMPACTION_SUMMARY_SUFFIX,
            },
          ],
          timestamp: toTimestampMs(message.timestamp),
        });
        break;
      case "user":
      case "assistant":
      case "toolResult":
        converted.push(message);
        break;
      default:
        break;
    }
  }
  return converted;
}
