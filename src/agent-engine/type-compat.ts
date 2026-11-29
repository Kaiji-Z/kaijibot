/**
 * Compile-time proof that the engine's types are the pi loop's types.
 *
 * The runner drives either engine through the seams in `types.ts`. That only
 * holds as long as (1) the engine's vocabulary is mutually assignable with
 * pi-agent-core's and (2) pi's runtime objects satisfy the seams. Both are
 * asserted here; `pnpm tsgo` fails the moment either breaks.
 *
 * The bundled hooks are covered the same way: pi's `ExtensionAPI` and
 * `ExtensionContext` have to satisfy the engine's (`extensions.ts`).
 *
 * Remove the pi-side assertions in M5b, when the two loop-layer packages go.
 */

import type {
  Agent as PiAgent,
  AgentContext as PiAgentContext,
  AgentEvent as PiAgentEvent,
  AgentLoopConfig as PiAgentLoopConfig,
  AgentLoopTurnUpdate as PiAgentLoopTurnUpdate,
  AgentMessage as PiAgentMessage,
  AgentState as PiAgentState,
  AgentTool as PiAgentTool,
  AgentToolCall as PiAgentToolCall,
  AgentToolResult as PiAgentToolResult,
  AfterToolCallContext as PiAfterToolCallContext,
  AfterToolCallResult as PiAfterToolCallResult,
  BeforeToolCallContext as PiBeforeToolCallContext,
  BeforeToolCallResult as PiBeforeToolCallResult,
  PrepareNextTurnContext as PiPrepareNextTurnContext,
  QueueMode as PiQueueMode,
  ShouldStopAfterTurnContext as PiShouldStopAfterTurnContext,
  StreamFn as PiStreamFn,
  ThinkingLevel as PiThinkingLevel,
  ToolExecutionMode as PiToolExecutionMode,
} from "@earendil-works/pi-agent-core";
import type {
  AgentSession as PiAgentSession,
  AgentSessionEvent as PiAgentSessionEvent,
} from "@earendil-works/pi-coding-agent";
import type {
  BranchSummaryEntry as PiBranchSummaryEntry,
  CompactionEntry as PiCompactionEntry,
  ContextEvent as PiContextEvent,
  CustomEntry as PiCustomEntry,
  CustomMessageEntry as PiCustomMessageEntry,
  ExtensionAPI as PiExtensionAPI,
  ExtensionContext as PiExtensionContext,
  FileEntry as PiFileEntry,
  FileOperations as PiFileOperations,
  ModelChangeEntry as PiModelChangeEntry,
  SessionBeforeCompactEvent as PiSessionBeforeCompactEvent,
  SessionContext as PiSessionContext,
  SessionEntry as PiSessionEntry,
  SessionHeader as PiSessionHeader,
  SessionInfoEntry as PiSessionInfoEntry,
  SessionManager as PiSessionManager,
  SessionMessageEntry as PiSessionMessageEntry,
  Skill as PiSkill,
  SourceInfo as PiSourceInfo,
  ThinkingLevelChangeEntry as PiThinkingLevelChangeEntry,
  ToolDefinition as PiToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { CompactionFileOps } from "./compaction-utils.js";
import type { ContextEvent, ExtensionAPI, ExtensionContext, ToolDefinition } from "./extensions.js";
import type { BeforeCompactEvent } from "./session-compaction.js";
import type { Skill, SourceInfo } from "./skills.js";
import type {
  AgentContext,
  AgentEvent,
  AgentLoopConfig,
  AgentLoopTurnUpdate,
  AgentMessage,
  AgentState,
  AgentTool,
  AgentToolCall,
  AgentToolResult,
  AfterToolCallContext,
  AfterToolCallResult,
  BeforeToolCallContext,
  BeforeToolCallResult,
  LoopAgent,
  LoopSession,
  LoopSessionEvent,
  PrepareNextTurnContext,
  QueueMode,
  SessionContext,
  SessionStore,
  ShouldStopAfterTurnContext,
  StreamFn,
  ThinkingLevel,
  ToolExecutionMode,
} from "./types.js";
import type {
  BranchSummaryEntry,
  CompactionEntry,
  CustomEntry,
  CustomMessageEntry,
  FileEntry,
  ModelChangeEntry,
  SessionEntry,
  SessionHeader,
  SessionInfoEntry,
  SessionMessageEntry,
  ThinkingLevelChangeEntry,
} from "./types.js";

type MutuallyAssignable<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false;

/** Satisfied only by `true`; a failed assertion is a compile error. */
type Assert<Check extends true> = Check;

// ── Loop vocabulary ─────────────────────────────────────────────────────────

/**
 * The transcript message is a union, and the engine now declares its
 * session-level members itself (`CustomAgentMessages` in `types.ts`): both
 * unions have to carry the same members, in either direction.
 */
export type AgentMessageMatchesPi = Assert<MutuallyAssignable<AgentMessage, PiAgentMessage>>;
export type StreamFnMatchesPi = Assert<MutuallyAssignable<StreamFn, PiStreamFn>>;
export type ToolExecutionModeMatchesPi = Assert<
  MutuallyAssignable<ToolExecutionMode, PiToolExecutionMode>
>;
export type QueueModeMatchesPi = Assert<MutuallyAssignable<QueueMode, PiQueueMode>>;
export type AgentToolCallMatchesPi = Assert<MutuallyAssignable<AgentToolCall, PiAgentToolCall>>;
export type ThinkingLevelMatchesPi = Assert<MutuallyAssignable<ThinkingLevel, PiThinkingLevel>>;
export type BeforeToolCallResultMatchesPi = Assert<
  MutuallyAssignable<BeforeToolCallResult, PiBeforeToolCallResult>
>;
export type AfterToolCallResultMatchesPi = Assert<
  MutuallyAssignable<AfterToolCallResult, PiAfterToolCallResult>
>;
export type AgentToolResultMatchesPi = Assert<
  MutuallyAssignable<AgentToolResult<unknown>, PiAgentToolResult<unknown>>
>;
export type AgentContextMatchesPi = Assert<MutuallyAssignable<AgentContext, PiAgentContext>>;
export type BeforeToolCallContextMatchesPi = Assert<
  MutuallyAssignable<BeforeToolCallContext, PiBeforeToolCallContext>
>;
export type AfterToolCallContextMatchesPi = Assert<
  MutuallyAssignable<AfterToolCallContext, PiAfterToolCallContext>
>;
export type ShouldStopAfterTurnContextMatchesPi = Assert<
  MutuallyAssignable<ShouldStopAfterTurnContext, PiShouldStopAfterTurnContext>
>;
export type AgentLoopTurnUpdateMatchesPi = Assert<
  MutuallyAssignable<AgentLoopTurnUpdate, PiAgentLoopTurnUpdate>
>;
export type PrepareNextTurnContextMatchesPi = Assert<
  MutuallyAssignable<PrepareNextTurnContext, PiPrepareNextTurnContext>
>;
export type AgentEventMatchesPi = Assert<MutuallyAssignable<AgentEvent, PiAgentEvent>>;
export type AgentStateMatchesPi = Assert<MutuallyAssignable<AgentState, PiAgentState>>;
export type AgentLoopConfigMatchesPi = Assert<
  MutuallyAssignable<AgentLoopConfig, PiAgentLoopConfig>
>;
/**
 * pi defaults the tool's details type to `any`; the engine uses `unknown`. A pi
 * tool must be usable as an engine tool, which is the direction the runner
 * relies on when it hands its tools to the engine.
 */
export type PiToolIsEngineTool = Assert<[PiAgentTool] extends [AgentTool] ? true : false>;

// ── Session store vocabulary ────────────────────────────────────────────────

export type SessionHeaderMatchesPi = Assert<MutuallyAssignable<SessionHeader, PiSessionHeader>>;
export type SessionMessageEntryMatchesPi = Assert<
  MutuallyAssignable<SessionMessageEntry, PiSessionMessageEntry>
>;
export type ThinkingLevelChangeEntryMatchesPi = Assert<
  MutuallyAssignable<ThinkingLevelChangeEntry, PiThinkingLevelChangeEntry>
>;
export type ModelChangeEntryMatchesPi = Assert<
  MutuallyAssignable<ModelChangeEntry, PiModelChangeEntry>
>;
export type CompactionEntryMatchesPi = Assert<
  MutuallyAssignable<CompactionEntry, PiCompactionEntry>
>;
export type BranchSummaryEntryMatchesPi = Assert<
  MutuallyAssignable<BranchSummaryEntry, PiBranchSummaryEntry>
>;
export type CustomEntryMatchesPi = Assert<MutuallyAssignable<CustomEntry, PiCustomEntry>>;
export type SessionInfoEntryMatchesPi = Assert<
  MutuallyAssignable<SessionInfoEntry, PiSessionInfoEntry>
>;
export type CustomMessageEntryMatchesPi = Assert<
  MutuallyAssignable<CustomMessageEntry, PiCustomMessageEntry>
>;
export type SessionEntryMatchesPi = Assert<MutuallyAssignable<SessionEntry, PiSessionEntry>>;
export type FileEntryMatchesPi = Assert<MutuallyAssignable<FileEntry, PiFileEntry>>;
export type SessionContextMatchesPi = Assert<MutuallyAssignable<SessionContext, PiSessionContext>>;
// pi keeps `LabelEntry` and `SessionTreeNode` unexported; both are covered
// through `SessionEntry` and `SessionStore.getTree` below.

// ── Seams ───────────────────────────────────────────────────────────────────

/**
 * A subscriber written against the seam must be callable by either engine, so
 * the seam's event union and pi's have to be the same set.
 */
export type LoopSessionEventMatchesPi = Assert<
  MutuallyAssignable<LoopSessionEvent, PiAgentSessionEvent>
>;
export type PiAgentSatisfiesLoopAgent = Assert<PiAgent extends LoopAgent ? true : false>;
export type PiAgentSessionSatisfiesLoopSession = Assert<
  PiAgentSession extends LoopSession ? true : false
>;
export type PiSessionManagerSatisfiesSessionStore = Assert<
  PiSessionManager extends SessionStore ? true : false
>;

// ── Extension seam ──────────────────────────────────────────────────────────

/**
 * The bundled hooks (`src/agents/pi-hooks/`) are written against the engine's
 * `ExtensionAPI` and `ExtensionContext`. pi's session loads them through its
 * own runner, so pi's side has to satisfy the engine's: pi hands a handler a
 * context that satisfies the engine's, pi's API answers every event the engine
 * declares, and what a handler returns for pi fits what its session reads. The
 * API proof covers all three; pi does not export its result types, so the
 * events are also compared on their own.
 */
export type PiExtensionContextSatisfiesExtensionContext = Assert<
  PiExtensionContext extends ExtensionContext ? true : false
>;
export type PiExtensionAPISatisfiesExtensionAPI = Assert<
  PiExtensionAPI extends ExtensionAPI ? true : false
>;
/** The two events have the same shape on both sides. */
export type BeforeCompactEventMatchesPi = Assert<
  MutuallyAssignable<BeforeCompactEvent, PiSessionBeforeCompactEvent>
>;
export type ContextEventMatchesPi = Assert<MutuallyAssignable<ContextEvent, PiContextEvent>>;
export type FileOperationsMatchesPi = Assert<
  MutuallyAssignable<CompactionFileOps, PiFileOperations>
>;
/** Tools the runner adapts go to pi's session and to the engine's. */
export type EngineToolDefinitionIsPiToolDefinition = Assert<
  ToolDefinition extends PiToolDefinition ? true : false
>;
export type SkillMatchesPi = Assert<MutuallyAssignable<Skill, PiSkill>>;
export type SourceInfoMatchesPi = Assert<MutuallyAssignable<SourceInfo, PiSourceInfo>>;
