import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import type { ContentBlock, McpServer, StopReason } from "@agentclientprotocol/sdk";
import { z } from "zod";
import type { AcpTurnUsage } from "../runtime/types.ts";
import { AcpClientError, isAuthRequiredCode } from "./errors.ts";
import { readAcpSessionEvent } from "./events.ts";
import type { AcpSessionEvent } from "./events.ts";
import { resolveAcpPeerLimits } from "./limits.ts";
import type { AcpPeerLimitsInput } from "./limits.ts";
import type { AcpPeerResponse } from "./peer.ts";
import { spawnAcpAgent } from "./process.ts";
import type { AcpAgentProcess } from "./process.ts";
import { createAcpClientHandler } from "./requests.ts";
import type {
  AcpClientHandlerOptions,
  AcpPermissionContext,
  AcpPermissionDecision,
  AcpPermissionRequest,
} from "./requests.ts";

/**
 * The session-level client an ACP runtime backend talks to: spawn the vendor's
 * own agent, shake hands, open (or reopen) one session, stream its turns, and
 * answer its permission requests from the caller's approval chain.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), MIT License,
 * Copyright (c) 2026 Lovecast Inc. — src/main/acp/protocol/acp-session-runtime.ts
 */

/** The handshake gets a deadline of its own even when other requests get none: an agent that never says hello must not hold a chat. */
export const ACP_HANDSHAKE_TIMEOUT_MS = 60_000;

const CLIENT_INFO = { name: "kaijibot" } as const;

export type AcpInitializeResult = {
  protocolVersion: number;
  agentInfo: { name: string; version?: string } | undefined;
  authMethods: Array<{ id: string; name: string }>;
  /** `agentCapabilities` as the agent sent it; a backend reads the vendor's own fields here. */
  capabilities: Record<string, unknown>;
  /** The agent's `_meta`, where a vendor puts its extensions. */
  meta: unknown;
};

export type AcpOpenSessionInput =
  | { kind: "new"; cwd: string; mcpServers?: McpServer[]; meta?: Record<string, unknown> }
  | {
      kind: "load";
      cwd: string;
      sessionId: string;
      mcpServers?: McpServer[];
      meta?: Record<string, unknown>;
    }
  | {
      kind: "resume";
      cwd: string;
      sessionId: string;
      mcpServers?: McpServer[];
      meta?: Record<string, unknown>;
    };

export type AcpSessionListEntry = { sessionId: string; cwd?: string; title?: string | null };

export type AcpPromptResult = { stopReason: StopReason; usage?: AcpTurnUsage };

/**
 * The usage an agent states in its answer to a prompt, as the protocol's own numbers: the
 * counts it gave as finite numbers of zero or more, and nothing for the rest. agy 1.6.7
 * answers `inputTokens`, `outputTokens`, `cachedReadTokens`, `cachedWriteTokens`,
 * `thoughtTokens` and `totalTokens` (2027-01-01); anything else is left as it found it.
 */
export function readAcpTurnUsage(usage: unknown): AcpTurnUsage | undefined {
  if (typeof usage !== "object" || usage === null || Array.isArray(usage)) {
    return undefined;
  }
  const raw = usage as Record<string, unknown>;
  const count = (key: string): number | undefined => {
    const value = raw[key];
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
  };
  const read: AcpTurnUsage = {
    inputTokens: count("inputTokens"),
    outputTokens: count("outputTokens"),
    cacheReadTokens: count("cachedReadTokens"),
    cacheWriteTokens: count("cachedWriteTokens"),
    thoughtTokens: count("thoughtTokens"),
    totalTokens: count("totalTokens"),
  };
  // An object that states no count at all is no usage.
  return Object.values(read).every((value) => value === undefined) ? undefined : read;
}

export type AcpPromptOptions = {
  signal?: AbortSignal;
  /** A deadline for the whole turn; null means the turn may run as long as it takes. */
  timeoutMs?: number | null;
};

export type AcpAgentSession = {
  readonly sessionId: string;
  readonly modes: SessionShape["modes"];
  readonly models: SessionShape["models"];
  readonly configOptions: SessionShape["configOptions"];
  /** Streams the turn's updates and ends with the agent's answer. */
  prompt(
    input: string | ContentBlock[],
    options?: AcpPromptOptions,
  ): AsyncGenerator<AcpSessionEvent, AcpPromptResult, void>;
  cancel(): Promise<void>;
  setMode(modeId: string): Promise<Record<string, unknown>>;
  setModel(modelId: string): Promise<Record<string, unknown>>;
  setConfigOption(
    configId: string,
    value: string | boolean,
  ): Promise<{ configOptions?: unknown[] }>;
};

export type AcpAgentClient = {
  readonly pid: number | undefined;
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stderrTail(): string;
  initialize(): Promise<AcpInitializeResult>;
  authenticate(methodId: string): Promise<void>;
  listSessions(): Promise<AcpSessionListEntry[]>;
  openSession(input: AcpOpenSessionInput): Promise<AcpAgentSession>;
  /** Every update from every session on this connection; returns the unsubscribe. */
  onSessionEvent(listener: (event: AcpSessionEvent) => void): () => void;
  close(): Promise<void>;
};

export type AcpConnectInput = {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  envRemove?: readonly string[];
  clientInfo?: { name: string; version?: string };
  limits?: AcpPeerLimitsInput;
  exitGraceMs?: number;
  /** A permission request on the started session; what it returns is what the agent is told. */
  onPermission?: (
    request: AcpPermissionRequest,
    context: AcpPermissionContext,
  ) => AcpPermissionDecision | Promise<AcpPermissionDecision>;
  onRequest?: AcpClientHandlerOptions["onRequest"];
  onExtensionNotification?: (method: string, params: unknown) => void;
  /** A line for the backend's diagnostic log; the client never logs on its own. */
  diagnose?: (message: string) => void;
};

const loose = <const T extends z.ZodRawShape>(shape: T) => z.looseObject(shape);

const initializeSchema = loose({
  protocolVersion: z.number(),
  agentInfo: loose({ name: z.string() }).optional(),
  authMethods: z.array(loose({ id: z.string(), name: z.string() })).optional(),
  agentCapabilities: z.record(z.string(), z.unknown()).optional(),
  _meta: z.unknown().optional(),
});

const namedSchema = loose({ id: z.string(), name: z.string() });

// A model in the list is named by `modelId` in the protocol (SDK 0.18.0's ModelInfo, and what
// agy 1.6.7 answers); an agent that still says `id` is read too. The session names it by `id`
// either way.
const modelSchema = loose({
  modelId: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
}).transform((model) => ({ ...model, id: model.modelId ?? model.id ?? "" }));

const sessionSchema = loose({
  sessionId: z.string(),
  modes: loose({
    currentModeId: z.string().optional(),
    availableModes: z.array(namedSchema).optional(),
  }).nullish(),
  models: loose({
    currentModelId: z.string().nullish(),
    availableModels: z.array(modelSchema).optional(),
  }).nullish(),
  configOptions: z.array(z.record(z.string(), z.unknown())).nullish(),
});

type SessionShape = z.infer<typeof sessionSchema>;

const sessionListSchema = loose({
  sessions: z.array(
    loose({ sessionId: z.string(), cwd: z.string().optional(), title: z.string().nullish() }),
  ),
});

const promptSchema = loose({
  stopReason: z.enum(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"]),
}).transform((answer): AcpPromptResult => {
  const usage = readAcpTurnUsage(answer.usage);
  return { stopReason: answer.stopReason, ...(usage ? { usage } : {}) };
});

const configOptionsSchema = loose({ configOptions: z.array(z.unknown()).optional() });

/**
 * Reads an answer: an agent's refusal keeps its code (-32000 means it needs a
 * sign-in), and an answer that is not in the protocol's shape is refused
 * rather than used.
 */
function settleResponse<T>(method: string, schema: z.ZodType<T>): (response: AcpPeerResponse) => T {
  return (response) => {
    if ("error" in response) {
      const { code, message } = response.error;
      if (isAuthRequiredCode(code)) {
        throw new AcpClientError(
          "auth_required",
          `ACP agent needs a sign-in (${method}): ${message}`,
          {
            method,
            agentCode: code,
          },
        );
      }
      throw new AcpClientError("agent_error", `ACP agent refused ${method} (${code}): ${message}`, {
        method,
        agentCode: code,
      });
    }
    const parsed = schema.safeParse(response.result);
    if (!parsed.success) {
      throw new AcpClientError(
        "invalid_response",
        `ACP agent answered ${method} in a shape the protocol does not define`,
        {
          method,
          cause: parsed.error,
        },
      );
    }
    return parsed.data;
  };
}

const SESSION_METHOD_BY_KIND = {
  new: "session/new",
  load: "session/load",
  resume: "session/resume",
} as const;

export function connectAcpAgent(input: AcpConnectInput): AcpAgentClient {
  const limits = resolveAcpPeerLimits(input.limits);
  const diagnose = input.diagnose ?? (() => {});
  let startedSessionId: string | undefined;
  const eventListeners = new Set<(event: AcpSessionEvent) => void>();
  const abort = new AbortController();

  const client = createAcpClientHandler({
    startedSessionId: () => startedSessionId,
    onPermission: input.onPermission,
    onRequest: input.onRequest,
    onExtensionNotification: input.onExtensionNotification,
    maxIncomingRequests: limits.maxIncomingRequests,
    signal: abort.signal,
  });

  let agent: AcpAgentProcess;
  try {
    agent = spawnAcpAgent({
      command: input.command,
      args: input.args,
      cwd: input.cwd,
      env: input.env,
      envRemove: input.envRemove,
      client,
      limits,
      exitGraceMs: input.exitGraceMs,
    });
  } catch (error) {
    throw new AcpClientError(
      "connection_closed",
      `ACP agent ${input.command} could not be started`,
      { cause: error },
    );
  }
  const peer = agent.peer;
  peer.signal.addEventListener("abort", () => abort.abort(new Error("ACP connection ended")), {
    once: true,
  });
  // An agent that ends before it answered says why on stderr, if it says anything: the last of
  // it goes to the diagnostic line, and rides on the failure the waiting requests get.
  let lastWords = "";
  void agent.exited.then(({ code, signal }) => {
    lastWords = agent.stderrTail().trim().slice(-400);
    if (lastWords) {
      diagnose(
        `ACP agent ended (code ${code ?? "null"}, signal ${signal ?? "null"}): ${lastWords}`,
      );
    }
  });

  peer.onNotification("session/update", (params) => {
    const event = readAcpSessionEvent(params);
    if (!event) {
      diagnose("Ignored invalid ACP session update envelope");
      return;
    }
    if (event.kind === "unrecognized") {
      diagnose("Forwarded unrecognized ACP session update");
    }
    for (const listener of eventListeners) {
      try {
        listener(event);
      } catch (error) {
        diagnose(`ACP event listener failed: ${String(error)}`);
      }
    }
  });

  const handshakeTimeout = (): number | null => limits.requestTimeoutMs ?? ACP_HANDSHAKE_TIMEOUT_MS;

  const subscribe = (listener: (event: AcpSessionEvent) => void): (() => void) => {
    eventListeners.add(listener);
    return () => {
      eventListeners.delete(listener);
    };
  };

  return {
    pid: agent.pid,
    exited: agent.exited,
    stderrTail: () => agent.stderrTail(),
    async initialize() {
      const result = await peer.request(
        "initialize",
        {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: input.clientInfo ?? CLIENT_INFO,
        },
        settleResponse("initialize", initializeSchema),
        { timeoutMs: handshakeTimeout() },
      );
      if (result.protocolVersion !== PROTOCOL_VERSION) {
        throw new AcpClientError(
          "protocol_version",
          `ACP agent speaks protocol version ${result.protocolVersion}; this client speaks ${PROTOCOL_VERSION}`,
          { method: "initialize" },
        );
      }
      return {
        protocolVersion: result.protocolVersion,
        agentInfo: result.agentInfo,
        authMethods: result.authMethods ?? [],
        capabilities: result.agentCapabilities ?? {},
        meta: result._meta,
      };
    },
    authenticate(methodId) {
      return peer
        .request("authenticate", { methodId }, settleResponse("authenticate", z.unknown()), {
          timeoutMs: handshakeTimeout(),
        })
        .then(() => undefined);
    },
    async listSessions() {
      const result = await peer.request(
        "session/list",
        {},
        settleResponse("session/list", sessionListSchema),
        { timeoutMs: handshakeTimeout() },
      );
      return result.sessions;
    },
    async openSession(open) {
      const method = SESSION_METHOD_BY_KIND[open.kind];
      const params =
        open.kind === "new"
          ? { cwd: open.cwd, mcpServers: open.mcpServers, _meta: open.meta }
          : {
              cwd: open.cwd,
              sessionId: open.sessionId,
              mcpServers: open.mcpServers,
              _meta: open.meta,
            };
      const handle = await peer.request(method, params, settleResponse(method, sessionSchema), {
        timeoutMs: handshakeTimeout(),
      });
      startedSessionId = handle.sessionId;
      const sessionId = handle.sessionId;
      return {
        sessionId,
        modes: handle.modes,
        models: handle.models,
        configOptions: handle.configOptions,
        async *prompt(text, options = {}) {
          const prompt: ContentBlock[] = typeof text === "string" ? [{ type: "text", text }] : text;
          const queue: AcpSessionEvent[] = [];
          let wake: (() => void) | undefined;
          let finished = false;
          let failure: AcpClientError | undefined;
          let answer: AcpPromptResult | undefined;
          const unsubscribe = subscribe((event) => {
            if (event.sessionId !== sessionId) {
              return;
            }
            queue.push(event);
            wake?.();
          });
          const request = peer
            .request(
              "session/prompt",
              { sessionId, prompt },
              settleResponse("session/prompt", promptSchema),
              {
                signal: options.signal,
                timeoutMs: options.timeoutMs,
              },
            )
            .then(
              (result) => {
                answer = result;
              },
              (error: unknown) => {
                failure =
                  error instanceof AcpClientError
                    ? error
                    : new AcpClientError("agent_error", String(error));
              },
            )
            .finally(() => {
              finished = true;
              wake?.();
            });
          try {
            while (true) {
              while (queue.length > 0) {
                yield queue.shift() as AcpSessionEvent;
              }
              if (finished) {
                break;
              }
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
              wake = undefined;
            }
            if (failure) {
              throw failure;
            }
            return answer as AcpPromptResult;
          } finally {
            unsubscribe();
            void request;
          }
        },
        cancel() {
          return peer.notify("session/cancel", { sessionId });
        },
        setMode(modeId) {
          return peer.request(
            "session/set_mode",
            { sessionId, modeId },
            settleResponse("session/set_mode", z.record(z.string(), z.unknown())),
          );
        },
        setModel(modelId) {
          return peer.request(
            "session/set_model",
            { sessionId, modelId },
            settleResponse("session/set_model", z.record(z.string(), z.unknown())),
          );
        },
        setConfigOption(configId, value) {
          const params =
            typeof value === "boolean"
              ? { sessionId, configId, value, type: "boolean" as const }
              : { sessionId, configId, value };
          return peer.request(
            "session/set_config_option",
            params,
            settleResponse("session/set_config_option", configOptionsSchema),
          );
        },
      };
    },
    onSessionEvent(listener) {
      return subscribe(listener);
    },
    close() {
      return agent.close();
    },
  };
}
