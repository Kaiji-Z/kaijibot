import { AcpClientError, AcpRuntimeError, connectAcpAgent } from "kaijibot/plugin-sdk/acp-runtime";
import type {
  AcpAgentClient,
  AcpAgentSession,
  AcpInitializeResult,
  AcpPeerLimitsInput,
  AcpPermissionContext,
  AcpPermissionDecision,
  AcpPermissionRequest,
  AcpRuntime,
  AcpRuntimeCapabilities,
  AcpRuntimeDoctorReport,
  AcpRuntimeEvent,
  AcpRuntimeHandle,
  AcpRuntimeMcpServer,
  AcpRuntimeStatus,
  AcpRuntimeTurnInput,
} from "kaijibot/plugin-sdk/acp-runtime";
import { createSpawnAgyRun } from "./agy-run.ts";
import { checkAntigravityCompatibility } from "./compatibility.ts";
import { ANTIGRAVITY_ACP_SERVER_NAME } from "./compatibility.ts";
import { mapSessionUpdateToRuntimeEvents } from "./events.ts";
import { AntigravityLaunchError, buildAntigravityLaunch, resolveAgyCommand } from "./launch.ts";
import type { AntigravityLaunch } from "./launch.ts";
import { createAntigravityProbe, formatAntigravityQuota } from "./probe.ts";
import type { AntigravityProbe, AntigravityRun } from "./probe.ts";
import { removeAntigravitySessionSlot } from "./session-slot.ts";
import type { AntigravitySessionSlot } from "./session-slot.ts";

/**
 * The ACP runtime backend that runs a chat on Google Antigravity: the vendor's
 * own `agy acp` process, one per session, on the user's own Antigravity login
 * and quota. The bot's identity rides the system prompt on `session/new`;
 * a reopened session is resumed, and agy keeps the identity with it.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), MIT License,
 * Copyright (c) 2026 Lovecast Inc. — src/main/antigravity/acp/
 */

export const ANTIGRAVITY_BACKEND_ID = "antigravity";

/** An HTTP MCP server as ACP carries it; the bot's tools reach agy this way. */
export type AntigravityMcpServer = AcpRuntimeMcpServer;

export type AntigravityRuntimeDeps = {
  /** Where `agy` is, when the operator named it; used by the default launch and by doctor. */
  command?: string;
  /** Launch agy with its permission checks skipped. Off unless the operator chose full access (A5 decides what then answers requests). */
  fullAccess?: boolean;
  /** What to spawn for a session; the default resolves `agy` and gives the session its slot. */
  launch?: (input: {
    sessionKey: string;
    cwd?: string;
  }) => Promise<AntigravityLaunch> | AntigravityLaunch;
  /** Where `agy` is, for doctor; the default looks on PATH and in agy's install directories. */
  resolveCommand?: (env: Record<string, string | undefined>) => string;
  /** Answers a permission request on the started session; without one every request is answered cancelled. */
  onPermission?: (
    request: AcpPermissionRequest,
    context: AcpPermissionContext,
  ) => AcpPermissionDecision | Promise<AcpPermissionDecision>;
  limits?: AcpPeerLimitsInput;
  /** How agy is run for a question (sign-in, quota); the default spawns the resolved `agy`. */
  run?: AntigravityRun;
  /** Asks agy whether it is signed in and what is left of the quota; the default asks through `run`. */
  probe?: AntigravityProbe;
  diagnose?: (message: string) => void;
};

export type AntigravityRuntime = AcpRuntime & {
  /** Ends every session this runtime runs; the gateway calls it when the plugin stops. */
  shutdown(): Promise<void>;
};

type Live = {
  client: AcpAgentClient;
  session: AcpAgentSession;
  handle: AcpRuntimeHandle;
  hello: AcpInitializeResult;
  slot: AntigravitySessionSlot | undefined;
};

type ImageAttachment = { mediaType: string; data: string };

export function createAntigravityRuntime(deps: AntigravityRuntimeDeps = {}): AntigravityRuntime {
  const live = new Map<string, Live>();
  const diagnose = deps.diagnose ?? (() => {});
  const resolveAgy =
    deps.resolveCommand ??
    ((env: Record<string, string | undefined>) =>
      resolveAgyCommand({ env, command: deps.command }));
  const probe =
    deps.probe ??
    createAntigravityProbe({
      run:
        deps.run ??
        ((args) => createSpawnAgyRun({ command: resolveAgy(process.env), env: process.env })(args)),
    });
  const launchFor =
    deps.launch ??
    (({ sessionKey, cwd }: { sessionKey: string; cwd?: string }) =>
      buildAntigravityLaunch({
        env: process.env,
        sessionKey,
        cwd,
        command: deps.command,
        fullAccess: deps.fullAccess,
      }));

  async function closeEntry(entry: Live, discard: boolean): Promise<void> {
    await entry.client.close().catch(() => {});
    if (discard && entry.slot) {
      try {
        removeAntigravitySessionSlot(entry.slot);
      } catch (error) {
        diagnose(`antigravity: the session's slot was not removed: ${String(error)}`);
      }
    }
  }

  function requireLive(handle: AcpRuntimeHandle | undefined): Live {
    const entry = handle ? live.get(handle.sessionKey) : undefined;
    if (!entry) {
      throw new AcpRuntimeError(
        "ACP_SESSION_INIT_FAILED",
        "This conversation has no running Antigravity session; start one first.",
      );
    }
    return entry;
  }

  return {
    async ensureSession(input) {
      const sessionKey = input.sessionKey;
      const existing = live.get(sessionKey);
      if (existing) {
        return existing.handle;
      }
      let launch: AntigravityLaunch;
      try {
        launch = await launchFor({ sessionKey, cwd: input.cwd });
      } catch (error) {
        throw toRuntimeError(error, "ensure");
      }
      const cwd = input.cwd ?? launch.cwd ?? process.cwd();
      const client = connectAcpAgent({
        command: launch.command,
        args: launch.args,
        env: { ...launch.env, ...input.env },
        envRemove: launch.envRemove,
        cwd,
        limits: { requestTimeoutMs: null, ...deps.limits },
        onPermission: deps.onPermission,
        diagnose,
      });
      try {
        const hello = await client.initialize();
        const compatibility = checkAntigravityCompatibility(hello);
        if (!compatibility.ok) {
          throw new AcpRuntimeError(
            "ACP_BACKEND_UNAVAILABLE",
            `The agent that answered is not a compatible ${ANTIGRAVITY_ACP_SERVER_NAME}: ${compatibility.reason}. ` +
              "Update Google Antigravity, or point the antigravity plugin's command setting at the right agy.",
          );
        }
        const extra = input;
        const opened = await client.openSession(
          input.resumeSessionId
            ? // agy keeps the identity with the session, so a reopened one is resumed as it is.
              { kind: "resume", cwd, sessionId: input.resumeSessionId }
            : {
                kind: "new",
                cwd,
                mcpServers: extra.mcpServers?.map((server) => ({
                  type: "http" as const,
                  name: server.name,
                  url: server.url,
                  headers: server.headers ?? [],
                })),
                ...(extra.systemPromptAppend
                  ? {
                      meta: { antigravity: { systemPrompt: { append: extra.systemPromptAppend } } },
                    }
                  : {}),
              },
        );
        const entry: Live = {
          client,
          session: opened,
          hello,
          slot: launch.slot,
          handle: {
            sessionKey,
            backend: ANTIGRAVITY_BACKEND_ID,
            runtimeSessionName: `${ANTIGRAVITY_BACKEND_ID}:${opened.sessionId}`,
            cwd,
            backendSessionId: opened.sessionId,
          },
        };
        live.set(sessionKey, entry);
        return entry.handle;
      } catch (error) {
        await client.close().catch(() => {});
        throw toRuntimeError(error, "ensure");
      }
    },

    async *runTurn(turnInput: AcpRuntimeTurnInput): AsyncIterable<AcpRuntimeEvent> {
      let entry: Live;
      try {
        entry = requireLive(turnInput.handle);
      } catch (error) {
        const failure = toRuntimeError(error, "turn");
        yield { type: "error", code: failure.code, message: failure.message, retryable: true };
        return;
      }
      const stream = entry.session.prompt(toPrompt(turnInput), { signal: turnInput.signal });
      const iterator = stream[Symbol.asyncIterator]();
      try {
        while (true) {
          const next = await iterator.next();
          if (next.done) {
            yield { type: "done", stopReason: next.value.stopReason };
            return;
          }
          for (const event of mapSessionUpdateToRuntimeEvents(next.value)) {
            yield event;
          }
        }
      } catch (error) {
        if (error instanceof AcpClientError && error.code === "cancelled") {
          yield { type: "done", stopReason: "cancelled" };
          return;
        }
        const failure = toRuntimeError(error, "turn");
        yield {
          type: "error",
          code: failure.code,
          message: failure.message,
          retryable: isRetryable(error),
        };
      }
    },

    async getCapabilities({ handle }) {
      const { session } = requireLive(handle);
      const options = session.configOptions ?? [];
      const keys = options
        .map((option) => option.id)
        .filter((id): id is string => typeof id === "string");
      return {
        controls: ["session/set_mode", "session/set_config_option", "session/status"],
        configOptionKeys: keys,
      } satisfies AcpRuntimeCapabilities;
    },

    async getStatus({ handle }): Promise<AcpRuntimeStatus> {
      const entry = requireLive(handle);
      const details: Record<string, unknown> = {
        backend: ANTIGRAVITY_BACKEND_ID,
        version: entry.hello.agentInfo?.version ?? "",
        model: entry.session.models?.currentModelId ?? "",
        mode: entry.session.modes?.currentModeId ?? "",
        pid: entry.client.pid ?? null,
      };
      // What is left of the account's quota, as agy said it lately; the transcript's reply
      // metadata carries it. A failure to read it is not worth failing the status over.
      const quota = await probe.quota().catch(() => null);
      if (quota) {
        details.quota = quota;
      }
      return {
        backendSessionId: entry.session.sessionId,
        summary: `Antigravity ${details.version || "agy"} on ${details.model || "its default model"}`,
        details,
      };
    },

    async setMode({ handle, mode }) {
      const { session } = requireLive(handle);
      await session.setMode(mode).catch((error: unknown) => {
        throw toRuntimeError(error, "turn");
      });
    },

    async setConfigOption({ handle, key, value }) {
      const { session } = requireLive(handle);
      await session.setConfigOption(key, value).catch((error: unknown) => {
        throw toRuntimeError(error, "turn");
      });
    },

    async cancel({ handle }) {
      const entry = live.get(handle?.sessionKey ?? "");
      if (!entry) {
        return;
      }
      await entry.session.cancel();
    },

    async close({ handle, discardPersistentState }) {
      const entry = live.get(handle.sessionKey);
      if (!entry) {
        return;
      }
      live.delete(handle.sessionKey);
      await closeEntry(entry, discardPersistentState === true);
    },

    async prepareFreshSession({ sessionKey }) {
      const entry = live.get(sessionKey);
      if (!entry) {
        return;
      }
      live.delete(sessionKey);
      await closeEntry(entry, false);
    },

    async doctor(): Promise<AcpRuntimeDoctorReport> {
      let command: string;
      try {
        command = resolveAgy(process.env);
      } catch (error) {
        if (error instanceof AntigravityLaunchError) {
          return {
            ok: false,
            code: error.code,
            message: error.message,
            installCommand:
              "Install Google Antigravity from https://antigravity.google, then sign in with `agy login`.",
            details: [],
          };
        }
        throw error;
      }
      const details = [`command: ${command}`];
      // agy itself says whether it is signed in; a session that needs one says so on `session/new`.
      const signIn = await probe.signIn();
      const quota = signIn.state === "signed-in" ? await probe.quota().catch(() => null) : null;
      for (const line of quota ? formatAntigravityQuota(quota) : []) {
        details.push(`quota: ${line}`);
      }
      if (signIn.state === "signed-out") {
        return {
          ok: false,
          code: "AGY_SIGN_IN_REQUIRED",
          message:
            "Antigravity is not signed in on this machine. Send `/acp login` to sign in from here, or run `agy login` where KaijiBot runs.",
          installCommand: "agy login",
          details,
        };
      }
      if (signIn.state === "unknown") {
        return {
          ok: false,
          code: "AGY_SIGN_IN_UNKNOWN",
          message: `Could not tell whether Antigravity is signed in: ${signIn.detail}`,
          details,
        };
      }
      return {
        ok: true,
        message: `Antigravity is signed in on this machine. ${signIn.detail}`,
        details,
      };
    },

    async shutdown() {
      const entries = [...live.values()];
      live.clear();
      await Promise.all(entries.map((entry) => closeEntry(entry, false)));
    },
  };
}

/** ACP has no steering: a turn is a prompt, with image attachments as image blocks. */
type PromptBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

function toPrompt(turnInput: AcpRuntimeTurnInput): string | PromptBlock[] {
  const images = (turnInput.attachments ?? []).filter((attachment): attachment is ImageAttachment =>
    attachment.mediaType.startsWith("image/"),
  );
  if (images.length === 0) {
    return turnInput.text;
  }
  return [
    { type: "text", text: turnInput.text },
    ...images.map((image) => ({
      type: "image" as const,
      data: image.data,
      mimeType: image.mediaType,
    })),
  ];
}

function toRuntimeError(error: unknown, stage: "ensure" | "turn"): AcpRuntimeError {
  if (error instanceof AcpRuntimeError) {
    return error;
  }
  if (error instanceof AntigravityLaunchError) {
    return new AcpRuntimeError("ACP_BACKEND_UNAVAILABLE", error.message, { cause: error });
  }
  const failureCode = stage === "ensure" ? "ACP_SESSION_INIT_FAILED" : "ACP_TURN_FAILED";
  if (error instanceof AcpClientError) {
    switch (error.code) {
      case "auth_required":
        return new AcpRuntimeError(
          "ACP_BACKEND_UNAVAILABLE",
          "Antigravity needs a sign-in before it can answer. Send `/acp login` to sign in from here, or run `agy login` on the machine KaijiBot runs on.",
          { cause: error },
        );
      case "protocol_version":
      case "invalid_response":
        return new AcpRuntimeError(
          "ACP_BACKEND_UNAVAILABLE",
          `The agy on this machine answered in a shape this KaijiBot cannot read (${error.code}). Update KaijiBot or Antigravity.`,
          { cause: error },
        );
      case "frame_too_large":
        return new AcpRuntimeError(failureCode, "Antigravity sent one frame too large to read.", {
          cause: error,
        });
      case "too_many_requests":
        return new AcpRuntimeError(
          failureCode,
          "Too many requests were waiting on Antigravity at once.",
          {
            cause: error,
          },
        );
      case "timeout":
        return new AcpRuntimeError(failureCode, "Antigravity did not answer in time.", {
          cause: error,
        });
      case "connection_closed":
        return new AcpRuntimeError(
          failureCode,
          "Antigravity's agent process ended before it answered.",
          {
            cause: error,
          },
        );
      case "cancelled":
        return new AcpRuntimeError(failureCode, "The request to Antigravity was cancelled.", {
          cause: error,
        });
      case "agent_error":
        return new AcpRuntimeError(failureCode, error.message, { cause: error });
      default:
        return new AcpRuntimeError(failureCode, error.message, { cause: error });
    }
  }
  return new AcpRuntimeError(failureCode, error instanceof Error ? error.message : String(error), {
    cause: error,
  });
}

function isRetryable(error: unknown): boolean {
  if (!(error instanceof AcpClientError)) {
    return true;
  }
  return (
    error.code !== "auth_required" &&
    error.code !== "protocol_version" &&
    error.code !== "invalid_response"
  );
}
