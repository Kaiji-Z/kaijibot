export type AcpRuntimePromptMode = "prompt" | "steer";

export type AcpRuntimeSessionMode = "persistent" | "oneshot";

export type AcpSessionUpdateTag =
  | "agent_message_chunk"
  | "agent_thought_chunk"
  | "tool_call"
  | "tool_call_update"
  | "usage_update"
  | "available_commands_update"
  | "current_mode_update"
  | "config_option_update"
  | "session_info_update"
  | "plan"
  | (string & {});

export type AcpRuntimeControl = "session/set_mode" | "session/set_config_option" | "session/status";

export type AcpRuntimeHandle = {
  sessionKey: string;
  backend: string;
  runtimeSessionName: string;
  /** Effective runtime working directory for this ACP session, if exposed by adapter/runtime. */
  cwd?: string;
  /** Backend-local record identifier, when the backend keeps one beside its session id (the field name is the first backend's). */
  acpxRecordId?: string;
  /** Backend-level ACP session identifier, if exposed by adapter/runtime. */
  backendSessionId?: string;
  /** Upstream harness session identifier, if exposed by adapter/runtime. */
  agentSessionId?: string;
};

/** An HTTP MCP server the bot's tools ride on, as ACP carries it. */
export type AcpRuntimeMcpServer = {
  type?: "http";
  name: string;
  url: string;
  headers?: Array<{ name: string; value: string }>;
};

export type AcpRuntimeEnsureInput = {
  sessionKey: string;
  agent: string;
  mode: AcpRuntimeSessionMode;
  resumeSessionId?: string;
  cwd?: string;
  env?: Record<string, string>;
  /** Appended to the vendor agent's system prompt: the bot's identity and standing instructions. */
  systemPromptAppend?: string;
  /** MCP servers the vendor agent should connect to for the session. */
  mcpServers?: AcpRuntimeMcpServer[];
};

export type AcpRuntimeTurnAttachment = {
  mediaType: string;
  data: string;
};

export type AcpRuntimeTurnInput = {
  handle: AcpRuntimeHandle;
  text: string;
  attachments?: AcpRuntimeTurnAttachment[];
  mode: AcpRuntimePromptMode;
  requestId: string;
  signal?: AbortSignal;
};

export type AcpRuntimeCapabilities = {
  controls: AcpRuntimeControl[];
  /**
   * Optional backend-advertised option keys for session/set_config_option.
   * Empty/undefined means "backend accepts keys, but did not advertise a strict list".
   */
  configOptionKeys?: string[];
};

/**
 * The models the account may run a session on, as the agent states them, and which one it
 * runs now. An ACP agent states them when it opens a session (`models.availableModels`).
 */
export type AcpRuntimeModelList = {
  /** The model the session runs; empty when the agent did not say. */
  current: string;
  models: Array<{ id: string; name?: string }>;
};

export type AcpRuntimeStatus = {
  summary?: string;
  /** Backend-local record identifier, if exposed by adapter/runtime. */
  acpxRecordId?: string;
  /** Backend-level ACP session identifier, if known at status time. */
  backendSessionId?: string;
  /** Upstream harness session identifier, if known at status time. */
  agentSessionId?: string;
  details?: Record<string, unknown>;
};

/** One step of a backend's own sign-in, run from the chat. */
export type AcpRuntimeSignInStep =
  | { kind: "url"; url: string; message: string }
  | { kind: "done"; message: string }
  | { kind: "failed"; message: string };

export type AcpRuntimeDoctorReport = {
  ok: boolean;
  code?: string;
  message: string;
  installCommand?: string;
  details?: string[];
};

/**
 * What a turn used, as the agent states it in its answer to the prompt (the protocol's
 * `usage` object). Every count is the agent's own; a subscription quota has no cost.
 */
export type AcpTurnUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Tokens spent thinking, when the agent counts them apart (agy does). */
  thoughtTokens?: number;
  totalTokens?: number;
};

/** One step of the plan an agent lays out, and where it stands. */
export type AcpRuntimePlanEntry = {
  content: string;
  status: string;
  priority?: string;
};

export type AcpRuntimeEvent =
  | {
      type: "text_delta";
      text: string;
      stream?: "output" | "thought";
      tag?: AcpSessionUpdateTag;
    }
  | {
      type: "status";
      text: string;
      tag?: AcpSessionUpdateTag;
      used?: number;
      size?: number;
      /** The plan as the agent sent it, on a status tagged `plan`. */
      plan?: AcpRuntimePlanEntry[];
    }
  | {
      type: "tool_call";
      text: string;
      tag?: AcpSessionUpdateTag;
      toolCallId?: string;
      status?: string;
      title?: string;
      /** What the agent passed the tool, when it reported that. */
      input?: unknown;
      /** What the tool answered, as text, when the agent reported that. */
      output?: string;
    }
  | {
      type: "done";
      stopReason?: string;
      /** What the turn used, when the agent stated it with its answer. */
      usage?: AcpTurnUsage;
    }
  | {
      type: "error";
      message: string;
      code?: string;
      retryable?: boolean;
    };

export interface AcpRuntime {
  ensureSession(input: AcpRuntimeEnsureInput): Promise<AcpRuntimeHandle>;

  runTurn(input: AcpRuntimeTurnInput): AsyncIterable<AcpRuntimeEvent>;

  getCapabilities?(input: {
    handle?: AcpRuntimeHandle;
  }): Promise<AcpRuntimeCapabilities> | AcpRuntimeCapabilities;

  getStatus?(input: { handle: AcpRuntimeHandle; signal?: AbortSignal }): Promise<AcpRuntimeStatus>;

  setMode?(input: { handle: AcpRuntimeHandle; mode: string }): Promise<void>;

  setConfigOption?(input: { handle: AcpRuntimeHandle; key: string; value: string }): Promise<void>;

  /**
   * The models the account may run this session on, and which one it runs now. A backend
   * that cannot say leaves it out; the control plane then reports the list as unsupported.
   */
  listModels?(input: { handle: AcpRuntimeHandle }): Promise<AcpRuntimeModelList>;

  doctor?(): Promise<AcpRuntimeDoctorReport>;

  /**
   * The backend's own sign-in, when it has one: with no code it starts one and
   * gives out the link to open; with the code the user got, it finishes.
   */
  signIn?(input: { code?: string }): Promise<AcpRuntimeSignInStep>;

  /**
   * Prepare the next ensureSession for this session key to start fresh instead
   * of reopening backend-owned persistent state.
   */
  prepareFreshSession?(input: { sessionKey: string }): Promise<void>;

  cancel(input: { handle: AcpRuntimeHandle; reason?: string }): Promise<void>;

  close(input: {
    handle: AcpRuntimeHandle;
    reason: string;
    /**
     * Discard backend-owned persistent session state so the next ensureSession
     * starts fresh instead of reopening the same conversation.
     */
    discardPersistentState?: boolean;
  }): Promise<void>;
}
