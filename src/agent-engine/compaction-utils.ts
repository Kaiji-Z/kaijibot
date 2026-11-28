/**
 * Utilities a summary needs: which files the summarized tool calls touched,
 * and the conversation as the plain text the model summarizes.
 *
 * Ported from pi-coding-agent 0.79.4 (`dist/core/compaction/utils.js`, MIT
 * License, Copyright Mario Zechner, https://github.com/earendil-works/pi).
 * `SUMMARIZATION_SYSTEM_PROMPT` is byte-identical, so both engines summarize
 * with the same system prompt.
 */

import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { AgentMessage } from "./types.js";

// ── File operations ─────────────────────────────────────────────────────────

/** The files the summarized tool calls read, wrote and edited. */
export interface CompactionFileOps {
  read: Set<string>;
  written: Set<string>;
  edited: Set<string>;
}

/** Files a compaction found in the summarized tool calls; stored with the entry. */
export interface CompactionDetails {
  readFiles: string[];
  modifiedFiles: string[];
}

export function createFileOps(): CompactionFileOps {
  return { read: new Set(), written: new Set(), edited: new Set() };
}

/** Record the files an assistant message's `read`, `write` and `edit` calls name. */
export function extractFileOpsFromMessage(message: AgentMessage, fileOps: CompactionFileOps): void {
  if (message.role !== "assistant") {
    return;
  }
  for (const block of message.content) {
    if (block.type !== "toolCall") {
      continue;
    }
    const path: unknown = block.arguments.path;
    if (typeof path !== "string" || !path) {
      continue;
    }
    switch (block.name) {
      case "read":
        fileOps.read.add(path);
        break;
      case "write":
        fileOps.written.add(path);
        break;
      case "edit":
        fileOps.edited.add(path);
        break;
      default:
        break;
    }
  }
}

/** The default string comparison, spelled out: by UTF-16 code unit. */
function byCodeUnit(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** A file that was also modified is a modified file; both lists are sorted. */
export function computeFileLists(fileOps: CompactionFileOps): CompactionDetails {
  const modified = new Set([...fileOps.edited, ...fileOps.written]);
  const readFiles = [...fileOps.read].filter((file) => !modified.has(file));
  return {
    readFiles: readFiles.toSorted(byCodeUnit),
    modifiedFiles: [...modified].toSorted(byCodeUnit),
  };
}

/** The file lists as tags appended to a summary; empty when there are none. */
export function formatFileOperations(readFiles: string[], modifiedFiles: string[]): string {
  const sections: string[] = [];
  if (readFiles.length > 0) {
    sections.push(`<read-files>\n${readFiles.join("\n")}\n</read-files>`);
  }
  if (modifiedFiles.length > 0) {
    sections.push(`<modified-files>\n${modifiedFiles.join("\n")}\n</modified-files>`);
  }
  if (sections.length === 0) {
    return "";
  }
  return `\n\n${sections.join("\n\n")}`;
}

// ── Message serialization ───────────────────────────────────────────────────

/** Maximum characters of a tool result that goes into a summary request. */
const TOOL_RESULT_MAX_CHARS = 2000;

function truncateForSummary(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const truncatedChars = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n\n[... ${truncatedChars} more characters truncated]`;
}

function joinTextBlocks(content: string | (TextContent | ImageContent)[]): string {
  if (typeof content === "string") {
    return content;
  }
  const texts: string[] = [];
  for (const block of content) {
    if (block.type === "text") {
      texts.push(block.text);
    }
  }
  return texts.join("");
}

/**
 * The conversation as plain text, so the model summarizes it instead of
 * continuing it. Call `convertToLlm` first. Tool results are truncated.
 */
export function serializeConversation(messages: AgentMessage[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    switch (message.role) {
      case "user": {
        const content = joinTextBlocks(message.content);
        if (content) {
          parts.push(`[User]: ${content}`);
        }
        break;
      }
      case "assistant": {
        const textParts: string[] = [];
        const thinkingParts: string[] = [];
        const toolCalls: string[] = [];
        for (const block of message.content) {
          if (block.type === "text") {
            textParts.push(block.text);
          } else if (block.type === "thinking") {
            thinkingParts.push(block.thinking);
          } else if (block.type === "toolCall") {
            const args = Object.entries(block.arguments)
              .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
              .join(", ");
            toolCalls.push(`${block.name}(${args})`);
          }
        }
        if (thinkingParts.length > 0) {
          parts.push(`[Assistant thinking]: ${thinkingParts.join("\n")}`);
        }
        if (textParts.length > 0) {
          parts.push(`[Assistant]: ${textParts.join("\n")}`);
        }
        if (toolCalls.length > 0) {
          parts.push(`[Assistant tool calls]: ${toolCalls.join("; ")}`);
        }
        break;
      }
      case "toolResult": {
        const content = joinTextBlocks(message.content);
        if (content) {
          parts.push(`[Tool result]: ${truncateForSummary(content, TOOL_RESULT_MAX_CHARS)}`);
        }
        break;
      }
      default:
        break;
    }
  }
  return parts.join("\n\n");
}

// ── Summarization system prompt ─────────────────────────────────────────────

export const SUMMARIZATION_SYSTEM_PROMPT = `You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.`;
