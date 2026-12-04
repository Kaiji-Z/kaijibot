/**
 * Context compaction for long sessions: which entries a compaction keeps, how
 * the rest is summarized, and what the summary adds to the next request. When
 * a compaction is due is `compaction-trigger.ts`; file lists and the plain-text
 * form of a conversation are `compaction-utils.ts`.
 *
 * Ported from pi-coding-agent 0.79.4 (`dist/core/compaction/compaction.js`,
 * MIT License, Copyright Mario Zechner, https://github.com/earendil-works/pi).
 * The prompts are byte-identical to pi's, so a session is summarized with the
 * request pi's loop sent. Branch summarization
 * (`compaction/branch-summarization.js`) is not ported.
 */

import type {
  Api,
  AssistantMessage,
  Model,
  SimpleStreamOptions,
  UserMessage,
} from "@earendil-works/pi-ai/compat";
import { estimateContextTokens, estimateTokens } from "./compaction-trigger.js";
import {
  SUMMARIZATION_SYSTEM_PROMPT,
  computeFileLists,
  createFileOps,
  extractFileOpsFromMessage,
  formatFileOperations,
  serializeConversation,
  type CompactionDetails,
  type CompactionFileOps,
} from "./compaction-utils.js";
import { buildSessionContext } from "./session-entries.js";
import {
  convertToLlm,
  createBranchSummaryMessage,
  createCompactionSummaryMessage,
  createCustomMessage,
} from "./session-messages.js";
import type {
  AgentMessage,
  CompactionResult,
  SessionEntry,
  StreamFn,
  ThinkingLevel,
} from "./types.js";

export type { CompactionDetails, CompactionFileOps } from "./compaction-utils.js";
export {
  DEFAULT_COMPACTION_SETTINGS,
  calculateContextTokens,
  estimateContextTokens,
  estimateTokens,
  resolveCompactionTrigger,
  shouldCompact,
  type CompactionSettings,
  type CompactionTrigger,
  type ContextTokenEstimate,
} from "./compaction-trigger.js";
import type { CompactionSettings } from "./compaction-trigger.js";

// ── Cut points ──────────────────────────────────────────────────────────────

/**
 * Indices a compaction may cut at: user, assistant, custom and bash-execution
 * messages, never tool results, which must follow their tool call.
 */
function findValidCutPoints(
  entries: SessionEntry[],
  startIndex: number,
  endIndex: number,
): number[] {
  const cutPoints: number[] = [];
  for (let index = startIndex; index < endIndex; index += 1) {
    const entry = entries[index];
    if (!entry) {
      continue;
    }
    if (entry.type === "message") {
      const role = entry.message.role;
      if (
        role === "bashExecution" ||
        role === "custom" ||
        role === "branchSummary" ||
        role === "compactionSummary" ||
        role === "user" ||
        role === "assistant"
      ) {
        cutPoints.push(index);
      }
    } else if (entry.type === "branch_summary" || entry.type === "custom_message") {
      cutPoints.push(index);
    }
  }
  return cutPoints;
}

/** The user (or bash-execution) message that starts the turn containing `entryIndex`. */
export function findTurnStartIndex(
  entries: SessionEntry[],
  entryIndex: number,
  startIndex: number,
): number {
  for (let index = entryIndex; index >= startIndex; index -= 1) {
    const entry = entries[index];
    if (!entry) {
      continue;
    }
    if (entry.type === "branch_summary" || entry.type === "custom_message") {
      return index;
    }
    if (
      entry.type === "message" &&
      (entry.message.role === "user" || entry.message.role === "bashExecution")
    ) {
      return index;
    }
  }
  return -1;
}

export interface CutPointResult {
  /** The entry index the context keeps everything from. */
  firstKeptEntryIndex: number;
  /** When the cut falls inside a turn, the user message that started it. */
  turnStartIndex: number;
  isSplitTurn: boolean;
}

/**
 * Walk back from the newest entry, adding estimated message sizes, and cut
 * once `keepRecentTokens` is reached, at the next valid cut point. Cutting at
 * an assistant message keeps its tool results.
 */
export function findCutPoint(
  entries: SessionEntry[],
  startIndex: number,
  endIndex: number,
  keepRecentTokens: number,
): CutPointResult {
  const cutPoints = findValidCutPoints(entries, startIndex, endIndex);
  const [firstCutPoint] = cutPoints;
  if (firstCutPoint === undefined) {
    return { firstKeptEntryIndex: startIndex, turnStartIndex: -1, isSplitTurn: false };
  }
  // Default: keep from first message (not header)
  let cutIndex = firstCutPoint;
  let accumulatedTokens = 0;
  for (let index = endIndex - 1; index >= startIndex; index -= 1) {
    const entry = entries[index];
    if (!entry || entry.type !== "message") {
      continue;
    }
    accumulatedTokens += estimateTokens(entry.message);
    if (accumulatedTokens >= keepRecentTokens) {
      // The closest valid cut point at or after this entry
      const closest = cutPoints.find((point) => point >= index);
      if (closest !== undefined) {
        cutIndex = closest;
      }
      break;
    }
  }
  // Entries that are not messages (settings changes and the like) move with
  // what follows them, up to the previous message or compaction.
  while (cutIndex > startIndex) {
    const previous = entries[cutIndex - 1];
    if (!previous || previous.type === "compaction" || previous.type === "message") {
      break;
    }
    cutIndex -= 1;
  }
  const cutEntry = entries[cutIndex];
  const isUserMessage = cutEntry?.type === "message" && cutEntry.message.role === "user";
  const turnStartIndex = isUserMessage ? -1 : findTurnStartIndex(entries, cutIndex, startIndex);
  return {
    firstKeptEntryIndex: cutIndex,
    turnStartIndex,
    isSplitTurn: !isUserMessage && turnStartIndex !== -1,
  };
}

// ── Summarization ───────────────────────────────────────────────────────────

export const SUMMARIZATION_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Hard constraints, forbidden actions, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions & Verified Facts
- **[Decision / Fact]**: [Brief rationale or measured evidence]

## Failed Attempts & Lessons
- [Approaches tried that failed, exact error messages, and why not to repeat them]
- [Or "(none)" if none]

## File & Data Pointers
- [Exact file paths read/modified, spilled tool-output \`savedTo\` paths, URLs, and key symbols]
- [Or "(none)" if not applicable]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any remaining data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

export const UPDATE_SUMMARIZATION_PROMPT = `The messages above are NEW conversation messages to incorporate into the existing summary provided in <previous-summary> tags.

Update the existing structured summary with new information. RULES:
- PRESERVE all existing information from the previous summary
- ADD new progress, decisions, failed attempts, and file/data pointers from the new messages
- UPDATE the Progress section: move items from "In Progress" to "Done" when completed
- UPDATE "Next Steps" based on what was accomplished
- PRESERVE exact file paths, spilled \`savedTo\` paths, function names, and error messages
- If something is no longer relevant, you may remove it

Use this EXACT format:

## Goal
[Preserve existing goals, add new ones if the task expanded]

## Constraints & Preferences
- [Preserve existing hard constraints, add new ones discovered]

## Progress
### Done
- [x] [Include previously done items AND newly completed items]

### In Progress
- [ ] [Current work - update based on progress]

### Blocked
- [Current blockers - remove if resolved]

## Key Decisions & Verified Facts
- **[Decision / Fact]**: [Brief rationale or measured evidence] (preserve all previous, add new)

## Failed Attempts & Lessons
- [Preserve unresolved lessons, add new failed attempts and errors to avoid repeating]

## File & Data Pointers
- [Preserve active file paths, spilled \`savedTo\` paths, URLs, and key symbols]

## Next Steps
1. [Update based on current state]

## Critical Context
- [Preserve important context, add new if needed]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

export const TURN_PREFIX_SUMMARIZATION_PROMPT = `This is the PREFIX of a turn that was too large to keep. The SUFFIX (recent work) is retained.

Summarize the prefix to provide context for the retained suffix:

## Original Request & Constraints
[What did the user ask for in this turn, and what hard constraints apply?]

## Early Progress & Key Decisions
- [Key decisions, verified facts, and work done in the prefix]

## Failed Attempts & Lessons
- [Failed tool calls, errors encountered, or approaches ruled out in the prefix]

## File & Data Pointers
- [Exact file paths, spilled \`savedTo\` paths, or URLs referenced in the prefix]

## Next Steps & Context for Suffix
- [What remains to finish and information needed to understand the retained recent work]

Be concise. Focus on what's needed to understand the kept suffix.`;

/** Everything a summary request needs besides the messages to summarize. */
export interface SummaryRequest {
  model: Model<Api>;
  /** The compaction reserve; it bounds the summary's length. */
  reserveTokens: number;
  /** Credentials, as the caller resolved them; the stream function may resolve its own. */
  apiKey?: string;
  headers?: Record<string, string>;
  signal: AbortSignal;
  thinkingLevel: ThinkingLevel;
  streamFn: StreamFn;
  /**
   * KaijiBot's own (`agents.defaults.loop.summaryTruncationGuard`): a summary
   * the model cut off at its output limit, or returned without text, is not
   * used. It is asked for again, without reasoning and with the whole reserve to
   * write in; cut off again, the compaction fails. Unset: pi 0.79.4's behavior,
   * the text is used as it came.
   */
  summaryTruncationGuard?: boolean;
}

const SUMMARY_INCOMPLETE_ERROR_NAME = "SummaryIncompleteError";

/**
 * A summary request that came back with nothing a compaction can keep: cut off
 * at the model's output limit, or without any text. pi 0.79.4 used such a
 * summary as it came, and the history it replaced was lost to that extent; pi
 * 1.8.0 fails the compaction instead.
 */
export class SummaryIncompleteError extends Error {
  /** What came back: the first part of a summary, or no text at all. */
  readonly outcome: "output-cap" | "empty";
  /** The output limit the last request was asked with. */
  readonly maxTokens: number;

  constructor(outcome: "output-cap" | "empty", label: string, maxTokens: number) {
    super(
      outcome === "output-cap"
        ? `${label} hit the output cap (${maxTokens} tokens); the summary would be cut short`
        : `${label} returned no text`,
    );
    this.name = SUMMARY_INCOMPLETE_ERROR_NAME;
    this.outcome = outcome;
    this.maxTokens = maxTokens;
  }
}

/** Whether an error says a summary came back incomplete. */
export function isSummaryIncompleteError(error: unknown): error is SummaryIncompleteError {
  return (
    error instanceof SummaryIncompleteError ||
    (error instanceof Error && error.name === SUMMARY_INCOMPLETE_ERROR_NAME)
  );
}

/** `fraction` of the reserve, capped at what the model can answer in. */
function summaryTokenBudget(request: SummaryRequest, fraction: number): number {
  return Math.min(
    Math.floor(fraction * request.reserveTokens),
    request.model.maxTokens > 0 ? request.model.maxTokens : Number.POSITIVE_INFINITY,
  );
}

function summarizationOptions(request: SummaryRequest, maxTokens: number): SimpleStreamOptions {
  const options: SimpleStreamOptions = {
    maxTokens,
    signal: request.signal,
    apiKey: request.apiKey,
    headers: request.headers,
  };
  if (request.model.reasoning && request.thinkingLevel && request.thinkingLevel !== "off") {
    options.reasoning = request.thinkingLevel;
  }
  return options;
}

/** One finished summary request, before anyone decides whether its text can be kept. */
interface SummaryOutcome {
  text: string;
  stopReason: AssistantMessage["stopReason"] | undefined;
  errorMessage: string | undefined;
  /** The output limit the request was asked with. */
  maxTokens: number;
}

async function requestSummary(
  request: SummaryRequest,
  promptText: string,
  maxTokens: number,
): Promise<SummaryOutcome> {
  const messages: UserMessage[] = [
    { role: "user", content: [{ type: "text", text: promptText }], timestamp: Date.now() },
  ];
  const stream = await request.streamFn(
    request.model,
    { systemPrompt: SUMMARIZATION_SYSTEM_PROMPT, messages },
    summarizationOptions(request, maxTokens),
  );
  const response = await stream.result();
  const texts: string[] = [];
  for (const block of response.content) {
    if (block.type === "text") {
      texts.push(block.text);
    }
  }
  return {
    text: texts.join("\n"),
    stopReason: response.stopReason,
    errorMessage: response.errorMessage,
    maxTokens,
  };
}

/** Whether a response carries a summary whole: not cut off, and with text in it. */
function isCompleteSummary(outcome: SummaryOutcome): boolean {
  return outcome.stopReason !== "length" && outcome.text.trim().length > 0;
}

/** The room a retry gets: the whole reserve, within what the model can answer in. */
function retrySummaryBudget(request: SummaryRequest): number {
  return Math.min(
    Math.floor(request.reserveTokens),
    request.model.maxTokens > 0 ? request.model.maxTokens : Number.POSITIVE_INFINITY,
  );
}

function incompleteOutcome(outcome: SummaryOutcome): "output-cap" | "empty" {
  return outcome.stopReason === "length" ? "output-cap" : "empty";
}

/**
 * pi's `generateSummary` request, and with the truncation guard on a second
 * chance for a summary that came back cut off: reasoning counts against the
 * output limit on some providers, so the summary is asked for again with none
 * of it and the whole reserve to write in.
 */
async function completeSummary(
  request: SummaryRequest,
  promptText: string,
  maxTokens: number,
  label: string,
): Promise<string> {
  const first = await requestSummary(request, promptText, maxTokens);
  if (first.stopReason === "error") {
    throw new Error(`${label} failed: ${first.errorMessage || "Unknown error"}`);
  }
  // An aborted request is the caller's to handle: nothing is appended, and
  // there is nothing to ask for again.
  if (
    request.summaryTruncationGuard !== true ||
    first.stopReason === "aborted" ||
    isCompleteSummary(first)
  ) {
    return first.text;
  }
  const retryTokens = retrySummaryBudget(request);
  // Asking again is worth a request only when it would differ from the first
  if (retryTokens > maxTokens || (request.model.reasoning && request.thinkingLevel !== "off")) {
    const retry = await requestSummary(
      { ...request, thinkingLevel: "off" },
      promptText,
      retryTokens,
    );
    if (retry.stopReason === "error") {
      throw new Error(`${label} failed: ${retry.errorMessage || "Unknown error"}`);
    }
    if (isCompleteSummary(retry)) {
      return retry.text;
    }
    throw new SummaryIncompleteError(incompleteOutcome(retry), label, retryTokens);
  }
  throw new SummaryIncompleteError(incompleteOutcome(first), label, maxTokens);
}

/**
 * One summary, or an update of `previousSummary` that keeps what it had. This is
 * pi's `generateSummary` with its request arguments as one object; the runner's
 * own compaction orchestrator calls it too, so it is exported.
 */
export async function generateSummary(
  currentMessages: AgentMessage[],
  request: SummaryRequest,
  customInstructions: string | undefined,
  previousSummary: string | undefined,
): Promise<string> {
  const maxTokens = summaryTokenBudget(request, 0.8);
  let basePrompt = previousSummary ? UPDATE_SUMMARIZATION_PROMPT : SUMMARIZATION_PROMPT;
  if (customInstructions) {
    basePrompt = `${basePrompt}\n\nAdditional focus: ${customInstructions}`;
  }
  // Serialize the conversation to text so the model does not continue it
  const conversationText = serializeConversation(convertToLlm(currentMessages));
  let promptText = `<conversation>\n${conversationText}\n</conversation>\n\n`;
  if (previousSummary) {
    promptText += `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n`;
  }
  promptText += basePrompt;
  return await completeSummary(request, promptText, maxTokens, "Summarization");
}

/** The part of a turn that was cut away, summarized for the part that stays. */
async function generateTurnPrefixSummary(
  messages: AgentMessage[],
  request: SummaryRequest,
  customInstructions?: string,
): Promise<string> {
  // Smaller budget for the turn prefix
  const maxTokens = summaryTokenBudget(request, 0.5);
  const conversationText = serializeConversation(convertToLlm(messages));
  let promptText = `<conversation>\n${conversationText}\n</conversation>\n\n${TURN_PREFIX_SUMMARIZATION_PROMPT}`;
  // pi leaves the prefix summary without a requested focus (it has none to
  // pass: automatic compactions carry no instructions); a compaction asked for
  // its own sections, the `checkpoint` tool's, needs them in both summaries
  if (customInstructions) {
    promptText += `\n\nAdditional focus: ${customInstructions}`;
  }
  return await completeSummary(request, promptText, maxTokens, "Turn prefix summarization");
}

// ── Preparation ─────────────────────────────────────────────────────────────

function getMessageFromEntry(entry: SessionEntry): AgentMessage | undefined {
  switch (entry.type) {
    case "message":
      return entry.message;
    case "custom_message":
      return createCustomMessage(
        entry.customType,
        entry.content,
        entry.display,
        entry.details,
        entry.timestamp,
      );
    case "branch_summary":
      return createBranchSummaryMessage(entry.summary, entry.fromId, entry.timestamp);
    case "compaction":
      return createCompactionSummaryMessage(entry.summary, entry.tokensBefore, entry.timestamp);
    default:
      return undefined;
  }
}

/** The previous summary is merged into the next one, never summarized again. */
function getMessageFromEntryForCompaction(entry: SessionEntry): AgentMessage | undefined {
  if (entry.type === "compaction") {
    return undefined;
  }
  return getMessageFromEntry(entry);
}

function extractFileOperations(
  messages: AgentMessage[],
  entries: SessionEntry[],
  previousCompactionIndex: number,
): CompactionFileOps {
  const fileOps = createFileOps();
  if (previousCompactionIndex >= 0) {
    const previous = entries[previousCompactionIndex];
    // `fromHook` is kept for session file compatibility
    if (previous?.type === "compaction" && !previous.fromHook && previous.details) {
      const details = previous.details as Partial<CompactionDetails>;
      const { readFiles, modifiedFiles } = details;
      if (Array.isArray(readFiles)) {
        for (const file of readFiles) {
          fileOps.read.add(file);
        }
      }
      if (Array.isArray(modifiedFiles)) {
        for (const file of modifiedFiles) {
          fileOps.edited.add(file);
        }
      }
    }
  }
  for (const message of messages) {
    extractFileOpsFromMessage(message, fileOps);
  }
  return fileOps;
}

export interface CompactionPreparation {
  firstKeptEntryId: string;
  /** The messages the summary replaces. */
  messagesToSummarize: AgentMessage[];
  /** When a turn is split, the part of it that is summarized instead of kept. */
  turnPrefixMessages: AgentMessage[];
  isSplitTurn: boolean;
  tokensBefore: number;
  /** The summary of the previous compaction, when there was one. */
  previousSummary?: string;
  fileOps: CompactionFileOps;
  settings: CompactionSettings;
}

/**
 * Decide what a compaction of the current branch would summarize and keep.
 * Returns undefined when there is nothing to compact: the branch ends with a
 * compaction, or its entries carry no ids (a session that needs migration).
 */
export function prepareCompaction(
  pathEntries: SessionEntry[],
  settings: CompactionSettings,
): CompactionPreparation | undefined {
  const lastEntry = pathEntries.at(-1);
  if (lastEntry && lastEntry.type === "compaction") {
    return undefined;
  }
  let previousCompactionIndex = -1;
  for (let index = pathEntries.length - 1; index >= 0; index -= 1) {
    if (pathEntries[index]?.type === "compaction") {
      previousCompactionIndex = index;
      break;
    }
  }
  let previousSummary: string | undefined;
  // Everything before this was summarized already
  let boundaryStart = 0;
  if (previousCompactionIndex >= 0) {
    const previous = pathEntries[previousCompactionIndex];
    if (previous?.type === "compaction") {
      previousSummary = previous.summary;
      const firstKeptEntryIndex = pathEntries.findIndex(
        (entry) => entry.id === previous.firstKeptEntryId,
      );
      boundaryStart = firstKeptEntryIndex >= 0 ? firstKeptEntryIndex : previousCompactionIndex + 1;
    }
  }
  const tokensBefore = estimateContextTokens(buildSessionContext(pathEntries).messages).tokens;
  const cutPoint = findCutPoint(
    pathEntries,
    boundaryStart,
    pathEntries.length,
    settings.keepRecentTokens,
  );
  const firstKeptEntry = pathEntries[cutPoint.firstKeptEntryIndex];
  if (!firstKeptEntry?.id) {
    return undefined; // Session needs migration
  }
  const historyEnd = cutPoint.isSplitTurn ? cutPoint.turnStartIndex : cutPoint.firstKeptEntryIndex;
  const messagesToSummarize: AgentMessage[] = [];
  for (let index = boundaryStart; index < historyEnd; index += 1) {
    const entry = pathEntries[index];
    const message = entry ? getMessageFromEntryForCompaction(entry) : undefined;
    if (message) {
      messagesToSummarize.push(message);
    }
  }
  const turnPrefixMessages: AgentMessage[] = [];
  if (cutPoint.isSplitTurn) {
    for (let index = cutPoint.turnStartIndex; index < cutPoint.firstKeptEntryIndex; index += 1) {
      const entry = pathEntries[index];
      const message = entry ? getMessageFromEntryForCompaction(entry) : undefined;
      if (message) {
        turnPrefixMessages.push(message);
      }
    }
  }
  const fileOps = extractFileOperations(messagesToSummarize, pathEntries, previousCompactionIndex);
  for (const message of turnPrefixMessages) {
    extractFileOpsFromMessage(message, fileOps);
  }
  return {
    firstKeptEntryId: firstKeptEntry.id,
    messagesToSummarize,
    turnPrefixMessages,
    isSplitTurn: cutPoint.isSplitTurn,
    tokensBefore,
    previousSummary,
    fileOps,
    settings,
  };
}

// ── Compaction ──────────────────────────────────────────────────────────────

/**
 * Summarize a prepared compaction: the history since the previous summary, and
 * the prefix of a split turn, merged into one summary with the file lists.
 */
export async function compact(
  preparation: CompactionPreparation,
  request: SummaryRequest,
  customInstructions?: string,
): Promise<CompactionResult<CompactionDetails>> {
  const { firstKeptEntryId, messagesToSummarize, turnPrefixMessages, tokensBefore } = preparation;
  let summary: string;
  if (preparation.isSplitTurn && turnPrefixMessages.length > 0) {
    // Both summaries at once, then merged into one
    const [historyResult, turnPrefixResult] = await Promise.all([
      messagesToSummarize.length > 0
        ? generateSummary(
            messagesToSummarize,
            request,
            customInstructions,
            preparation.previousSummary,
          )
        : Promise.resolve("No prior history."),
      generateTurnPrefixSummary(turnPrefixMessages, request, customInstructions),
    ]);
    summary = `${historyResult}\n\n---\n\n**Turn Context (split turn):**\n\n${turnPrefixResult}`;
  } else {
    summary = await generateSummary(
      messagesToSummarize,
      request,
      customInstructions,
      preparation.previousSummary,
    );
  }
  const details = computeFileLists(preparation.fileOps);
  summary += formatFileOperations(details.readFiles, details.modifiedFiles);
  if (!firstKeptEntryId) {
    throw new Error("First kept entry has no UUID - session may need migration");
  }
  return { summary, firstKeptEntryId, tokensBefore, details };
}
