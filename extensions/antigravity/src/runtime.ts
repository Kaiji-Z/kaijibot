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
  AcpRuntimeSignInStep,
  AcpRuntimeStatus,
  AcpRuntimeTurnInput,
} from "kaijibot/plugin-sdk/acp-runtime";
import { createSpawnAgyRun } from "./agy-run.ts";
import { checkAntigravityCompatibility } from "./compatibility.ts";
import { ANTIGRAVITY_ACP_SERVER_NAME } from "./compatibility.ts";
import { mapSessionUpdateToRuntimeEvents } from "./events.ts";
import {
  AntigravityLaunchError,
  antigravityProbeEnv,
  buildAntigravityLaunch,
  resolveAgyCommand,
} from "./launch.ts";
import type { AntigravityLaunch } from "./launch.ts";
import { findSignInLink, spawnAgyLogin } from "./login.ts";
import type { AntigravityLoginProcess, AntigravitySpawnLogin } from "./login.ts";
import {
  type AntigravitySessionOfModels,
  readAntigravityCurrentModel,
  resolveAntigravityModelWrites,
} from "./models.ts";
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
  /** Where agy keeps its settings and conversations, when that is not `~/.gemini` under agy's home. */
  geminiDir?: string;
  /**
   * The home agy itself runs in — its sign-in follows HOME, not the data directory — when
   * KaijiBot runs under another; the default launch and agy's own questions are pointed at it.
   */
  agyHome?: string;
  /** Launch agy with its permission checks skipped. Off unless the operator chose full access (A5 decides what then answers requests). */
  fullAccess?: boolean;
  /** What to spawn for a session; the default resolves `agy` and gives the session its slot. */
  launch?: (input: {
    sessionKey: string;
    cwd?: string;
  }) => Promise<AntigravityLaunch> | AntigravityLaunch;
  /** Where `agy` is, for doctor; the default looks on PATH and in agy's install directories. */
  resolveCommand?: (env: Record<string, string | undefined>) => string;
  /**
   * Answers a permission request on the started session, told which conversation and agent it
   * is for; without one every request is answered cancelled.
   */
  onPermission?: (
    request: AcpPermissionRequest,
    context: AcpPermissionContext,
    scope: { sessionKey: string; agentId: string },
  ) => AcpPermissionDecision | Promise<AcpPermissionDecision>;
  limits?: AcpPeerLimitsInput;
  /** How agy is run for a question (sign-in, quota); the default spawns the resolved `agy`. */
  run?: AntigravityRun;
  /** Asks agy whether it is signed in and what is left of the quota; the default asks through `run`. */
  probe?: AntigravityProbe;
  /** Starts `agy login --no-browser` for `/acp login`; the default spawns the resolved `agy`. */
  spawnLogin?: AntigravitySpawnLogin;
  /** How long a sign-in waits for its code before it is given up (default five minutes). */
  loginWaitMs?: number;
  diagnose?: (message: string) => void;
};

export type AntigravityRuntime = AcpRuntime & {
  /** Ends every session this runtime runs; the gateway calls it when the plugin stops. */
  shutdown(): Promise<void>;
};

type ConfigOption = Record<string, unknown>;

type Live = {
  client: AcpAgentClient;
  session: AcpAgentSession;
  /**
   * The session's config options as the agent last stated them: at `session/new`, then with every
   * write it answered and every `config_option_update` it announced. The session object's own
   * list is the snapshot the session opened with (agy 1.6.7, 2027-01-02).
   */
  configOptions: ConfigOption[];
  /** Stops hearing the agent's session notifications; called when the entry goes. */
  stopListening: () => void;
  handle: AcpRuntimeHandle;
  hello: AcpInitializeResult;
  slot: AntigravitySessionSlot | undefined;
  agent: string;
};

type ImageAttachment = { mediaType: string; data: string };

export function createAntigravityRuntime(deps: AntigravityRuntimeDeps = {}): AntigravityRuntime {
  const live = new Map<string, Live>();
  const diagnose = deps.diagnose ?? (() => {});
  const resolveAgy =
    deps.resolveCommand ??
    ((env: Record<string, string | undefined>) =>
      resolveAgyCommand({ env, command: deps.command }));
  // agy's own questions and its sign-in run in agy's own home, when that was named.
  const agyEnv = () => antigravityProbeEnv(process.env, { agyHome: deps.agyHome });
  const probe =
    deps.probe ??
    createAntigravityProbe({
      run:
        deps.run ??
        ((args) => createSpawnAgyRun({ command: resolveAgy(process.env), env: agyEnv() })(args)),
    });
  const launchFor =
    deps.launch ??
    (({ sessionKey, cwd }: { sessionKey: string; cwd?: string }) =>
      buildAntigravityLaunch({
        env: process.env,
        sessionKey,
        cwd,
        command: deps.command,
        geminiDir: deps.geminiDir,
        agyHome: deps.agyHome,
        fullAccess: deps.fullAccess,
      }));

  async function closeEntry(entry: Live, discard: boolean): Promise<void> {
    entry.stopListening();
    await entry.client.close().catch(() => {});
    if (discard && entry.slot) {
      try {
        removeAntigravitySessionSlot(entry.slot);
      } catch (error) {
        diagnose(`antigravity: the session's slot was not removed: ${String(error)}`);
      }
    }
  }

  /** Five minutes for the user to open the link and send the code back. */
  const AGY_LOGIN_WAIT_MS = 300_000;
  /** agy prints its link in a moment; this is the ceiling. */
  const AGY_LOGIN_LINK_TIMEOUT_MS = 15_000;
  /** After the code, agy finishes in a moment; this is the ceiling. */
  const AGY_LOGIN_FINISH_TIMEOUT_MS = 60_000;
  type PendingLogin = {
    process: AntigravityLoginProcess;
    url: string;
    timer: ReturnType<typeof setTimeout> | null;
  };
  let pendingLogin: PendingLogin | null = null;

  const sleep = (ms: number): Promise<null> =>
    new Promise((resolve) => setTimeout(() => resolve(null), ms));

  /** The last few lines agy printed: its own words about how the sign-in went. */
  const lastWordsOf = (text: string): string =>
    text.trim().split("\n").filter(Boolean).slice(-3).join("\n").trim();

  const endPendingLogin = (): void => {
    if (pendingLogin?.timer) {
      clearTimeout(pendingLogin.timer);
    }
    pendingLogin = null;
  };

  const urlStep = (url: string, waitMs: number): AcpRuntimeSignInStep => ({
    kind: "url",
    url,
    message:
      "Open this link to sign in to Antigravity with Google, then send the authorization code back as " +
      "`/acp login <code>` (it waits " +
      Math.round(waitMs / 60_000) +
      " minutes for the code):",
  });

  /**
   * What the agent stated about its options, made the session's: an option it names is the one
   * already known with its value (and its choices, its name) replaced — the rest of what was
   * known about it stands, an agent may state an option in part; an option not known is added.
   */
  function stateConfigOptions(entry: Live, stated: unknown): void {
    if (!Array.isArray(stated)) {
      return;
    }
    const next = [...entry.configOptions];
    for (const option of stated) {
      if (!option || typeof option !== "object") {
        continue;
      }
      const statedOption = option as ConfigOption;
      const index = next.findIndex((known) => known.id === statedOption.id);
      const merged: ConfigOption =
        index === -1
          ? { ...statedOption }
          : {
              ...next[index],
              ...(statedOption.name !== undefined ? { name: statedOption.name } : {}),
              ...(statedOption.currentValue !== undefined
                ? { currentValue: statedOption.currentValue }
                : {}),
              ...(Array.isArray(statedOption.options) ? { options: statedOption.options } : {}),
            };
      if (index === -1) {
        next.push(merged);
      } else {
        next[index] = merged;
      }
    }
    entry.configOptions = next;
  }

  /** The session as the model readers take it: its model list, and its options as last stated. */
  function modelSession(entry: Live): AntigravitySessionOfModels {
    return { models: entry.session.models, configOptions: entry.configOptions };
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
        onPermission: deps.onPermission
          ? (request, context) => {
              const answer = deps.onPermission;
              if (!answer) {
                return { outcome: { outcome: "cancelled" as const } };
              }
              // agy names the session by its own id; the conversation behind it is ours to find.
              const owner = [...live.values()].find(
                (candidate) => candidate.session.sessionId === request.sessionId,
              );
              return answer(request, context, {
                sessionKey: owner?.handle.sessionKey ?? "",
                agentId: owner?.agent ?? "",
              });
            }
          : undefined,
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
          configOptions: [...(opened.configOptions ?? [])],
          stopListening: () => {},
          hello,
          slot: launch.slot,
          agent: input.agent,
          handle: {
            sessionKey,
            backend: ANTIGRAVITY_BACKEND_ID,
            runtimeSessionName: `${ANTIGRAVITY_BACKEND_ID}:${opened.sessionId}`,
            cwd,
            backendSessionId: opened.sessionId,
          },
        };
        // An option the agent changes on its own it announces; from then on that is the value.
        entry.stopListening = client.onSessionEvent((event) => {
          if (
            event.kind === "known" &&
            event.sessionId === opened.sessionId &&
            event.update.sessionUpdate === "config_option_update"
          ) {
            stateConfigOptions(entry, event.update.configOptions);
          }
        });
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
            yield {
              type: "done",
              stopReason: next.value.stopReason,
              ...(next.value.usage ? { usage: next.value.usage } : {}),
            };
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
      // agy states the model in the session's options, not as models.currentModelId — as it
      // last stated them, a switch included.
      const current = readAntigravityCurrentModel(modelSession(entry));
      const details: Record<string, unknown> = {
        backend: ANTIGRAVITY_BACKEND_ID,
        version: entry.hello.agentInfo?.version ?? "",
        model: current.id,
        ...(current.thoughtLevel ? { thoughtLevel: current.thoughtLevel } : {}),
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
      const entry = requireLive(handle);
      const { session } = entry;
      // The model selector takes a family and the thought level is an option of its own: a
      // model id that names a level (`gemini-4-carbon-low`, as the account's list does) is
      // the pair. The switch is made on the live session; no session is opened for it.
      const writes =
        key === "model"
          ? resolveAntigravityModelWrites(modelSession(entry), value)
          : [[key, value]];
      for (const [optionKey, optionValue] of writes) {
        const answer = await session
          .setConfigOption(optionKey, optionValue)
          .catch((error: unknown) => {
            throw toRuntimeError(error, "turn");
          });
        // What the agent answered about its options is the session's from now on: the status
        // and the list name the model it was switched to.
        stateConfigOptions(entry, answer.configOptions);
      }
    },

    async listModels({ handle }) {
      const entry = requireLive(handle);
      const listed = (entry.session.models?.availableModels ?? []).map((model) => ({
        id: model.id,
        ...(model.name ? { name: model.name } : {}),
      }));
      return {
        current: readAntigravityCurrentModel(modelSession(entry)).id,
        models: listed,
      };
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

    async signIn(input): Promise<AcpRuntimeSignInStep> {
      const waitMs = deps.loginWaitMs ?? AGY_LOGIN_WAIT_MS;
      const code = input?.code?.trim();
      if (code) {
        const current = pendingLogin;
        if (!current) {
          return {
            kind: "failed",
            message: "No sign-in is waiting for a code. Send `/acp login` to start one.",
          };
        }
        endPendingLogin();
        current.process.write(`${code}\n`);
        const result = await Promise.race([
          current.process.exited,
          sleep(AGY_LOGIN_FINISH_TIMEOUT_MS),
        ]);
        if (!result) {
          current.process.kill();
          return {
            kind: "failed",
            message:
              "Antigravity did not finish the sign-in in time. Send `/acp login` to start again.",
          };
        }
        if (result.code === 0) {
          probe.invalidate();
          return { kind: "done", message: lastWordsOf(result.stdout) || "Signed in." };
        }
        return {
          kind: "failed",
          message:
            lastWordsOf(`${result.stderr}\n${result.stdout}`) ||
            `agy login ended with code ${result.code}.`,
        };
      }

      if (pendingLogin) {
        return urlStep(pendingLogin.url, waitMs);
      }
      let command: string;
      try {
        command = resolveAgy(process.env);
      } catch (error) {
        throw toRuntimeError(error, "ensure");
      }
      const spawnLogin: AntigravitySpawnLogin =
        deps.spawnLogin ?? (({ command: agy }) => spawnAgyLogin({ command: agy, env: agyEnv() }));
      const loginProcess = await spawnLogin({ command });
      let output = "";
      let sawLink: ((url: string) => void) | null = null;
      const linkSeen = new Promise<string | null>((resolve) => {
        sawLink = resolve;
      });
      loginProcess.onOutput((chunk) => {
        output += chunk;
        const url = findSignInLink(output);
        if (url && sawLink) {
          const resolve = sawLink;
          sawLink = null;
          resolve(url);
        }
      });
      const link = await Promise.race([
        linkSeen,
        loginProcess.exited.then(() => null),
        sleep(AGY_LOGIN_LINK_TIMEOUT_MS),
      ]);
      if (!link) {
        loginProcess.kill();
        const ended = await Promise.race([loginProcess.exited, sleep(1_000)]);
        const words = ended ? lastWordsOf(`${ended.stderr}\n${ended.stdout}`) : "";
        return ended?.code === 0
          ? { kind: "done", message: words || "Signed in." }
          : {
              kind: "failed",
              message:
                words || "Antigravity gave no sign-in link. Run `agy login` where KaijiBot runs.",
            };
      }
      pendingLogin = {
        process: loginProcess,
        url: link,
        timer: setTimeout(() => {
          if (pendingLogin?.process === loginProcess) {
            endPendingLogin();
            loginProcess.kill();
          }
        }, waitMs),
      };
      return urlStep(link, waitMs);
    },

    async shutdown() {
      if (pendingLogin) {
        const { process } = pendingLogin;
        endPendingLogin();
        process.kill();
      }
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
