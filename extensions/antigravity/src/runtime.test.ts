import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AcpRuntimeEnsureInput, AcpRuntimeEvent } from "kaijibot/plugin-sdk/acp-runtime";
import { AcpRuntimeError } from "kaijibot/plugin-sdk/acp-runtime";
import { runAcpRuntimeAdapterContract } from "kaijibot/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AntigravityLaunchError } from "./launch.ts";
import type { AntigravityLaunch } from "./launch.ts";
import type { AntigravityLoginProcess } from "./login.ts";
import type { AntigravityProbe, AntigravityQuota } from "./probe.ts";
import { createAntigravityRuntime } from "./runtime.ts";
import type { AntigravityRuntime, AntigravityRuntimeDeps } from "./runtime.ts";
import { prepareAntigravitySessionSlot } from "./session-slot.ts";

// The scripted agent the client runtime is tested with; a path, not an import, so the extension stays behind its boundary.
const fakeAgent = fileURLToPath(
  new URL("../../../src/acp/client-runtime/testing/fake-acp-agent.mjs", import.meta.url),
);
const asAntigravity = ["--agent-name=Antigravity ACP Server", "--agent-version=1.6.7"];

type WireEntry = {
  dir: string;
  frame?: { id?: number | string; method?: string; params?: unknown; result?: unknown };
};

const sampleQuota: AntigravityQuota = {
  readAt: 1,
  groups: [
    {
      name: "Gemini Models",
      buckets: [
        {
          id: "gemini-weekly",
          name: "Weekly Limit Remaining",
          window: "weekly",
          remainingFraction: 0.55730367,
          resetTime: "2027-01-04T12:31:31Z",
        },
        {
          id: "gemini-5h",
          name: "Five Hour Limit Remaining",
          window: "5h",
          remainingFraction: 1,
          resetTime: "2027-01-01T13:27:07Z",
        },
      ],
    },
  ],
};

function fakeProbe() {
  return {
    signIn: vi.fn<AntigravityProbe["signIn"]>(async () => ({
      state: "signed-in",
      detail: "Signed in as someone@example.com (Google OAuth).",
    })),
    quota: vi.fn<AntigravityProbe["quota"]>(async () => sampleQuota),
    invalidate: vi.fn(),
  };
}

describe("createAntigravityRuntime", () => {
  const dirs: string[] = [];
  const runtimes: AntigravityRuntime[] = [];
  afterEach(async () => {
    for (const runtime of runtimes.splice(0)) {
      await runtime.shutdown();
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function harness(flags: string[] = asAntigravity, extra: Partial<AntigravityRuntimeDeps> = {}) {
    const dir = mkdtempSync(join(tmpdir(), "kaijibot-antigravity-runtime-"));
    dirs.push(dir);
    const logs: string[] = [];
    const launch = async (input: { sessionKey: string }): Promise<AntigravityLaunch> => {
      const log = join(dir, `wire-${logs.length}.jsonl`);
      logs.push(log);
      return {
        command: process.execPath,
        args: [fakeAgent, `--log=${log}`, ...flags],
        slot: await prepareAntigravitySessionSlot({
          homeDir: join(dir, "home"),
          sessionKey: input.sessionKey,
        }),
      };
    };
    const diagnose = vi.fn();
    // Never the real probe: it would ask the machine's own agy whether it is signed in.
    const probe = fakeProbe();
    const runtime = createAntigravityRuntime({
      launch,
      diagnose,
      resolveCommand: () => fakeAgent,
      probe,
      ...extra,
    });
    runtimes.push(runtime);
    const wire = (): WireEntry[] =>
      logs.flatMap((log) =>
        readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as WireEntry),
      );
    const sent = (method: string) =>
      wire().filter((entry) => entry.dir === "in" && entry.frame?.method === method);
    return { runtime, launch, wire, sent, diagnose, dir, logs, probe };
  }

  const ensure = (overrides: Partial<AcpRuntimeEnsureInput> = {}): AcpRuntimeEnsureInput => ({
    sessionKey: "agent:main:acp:s1",
    agent: "main",
    mode: "persistent",
    ...overrides,
  });

  async function collect(stream: AsyncIterable<AcpRuntimeEvent>): Promise<AcpRuntimeEvent[]> {
    const events: AcpRuntimeEvent[] = [];
    for await (const event of stream) {
      events.push(event);
    }
    return events;
  }

  it("satisfies the repo's ACP runtime adapter contract", async () => {
    const { runtime } = harness();
    await runAcpRuntimeAdapterContract({ createRuntime: () => runtime, agentId: "antigravity" });
  });

  it("opens a session with the bot's identity on the system prompt and our MCP servers, and names the handle", async () => {
    const { runtime, sent, logs } = harness();
    const handle = await runtime.ensureSession({
      ...ensure(),
      cwd: tmpdir(),
      systemPromptAppend: "You are Kaiji.",
      mcpServers: [{ type: "http", name: "kaiji", url: "https://example.test/mcp", headers: [] }],
    } as AcpRuntimeEnsureInput);
    expect(handle).toEqual({
      sessionKey: "agent:main:acp:s1",
      backend: "antigravity",
      runtimeSessionName: "antigravity:s-new",
      cwd: tmpdir(),
      backendSessionId: "s-new",
    });
    expect(sent("initialize")).toHaveLength(1);
    const opened = sent("session/new")[0]?.frame?.params as Record<string, unknown>;
    expect(opened._meta).toEqual({ antigravity: { systemPrompt: { append: "You are Kaiji." } } });
    expect(opened.mcpServers).toEqual([
      { type: "http", name: "kaiji", url: "https://example.test/mcp", headers: [] },
    ]);
    expect(logs).toHaveLength(1);
  });

  it("launches through the default launch with the home the operator named: the slot lands under it, not under the inherited home", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kaijibot-antigravity-real-home-"));
    dirs.push(dir);
    const geminiDir = join(dir, ".gemini");
    const runtime = createAntigravityRuntime({
      // The scripted agent is not a compatible Antigravity server, so the gate stops the session —
      // after the launch has had its say on where agy's home is.
      command: process.execPath,
      geminiDir,
      probe: fakeProbe(),
      diagnose: () => {},
    });
    runtimes.push(runtime);
    // (`node acp …` is no ACP agent: the connection ends, and the session is refused.)
    await expect(runtime.ensureSession(ensure({ cwd: tmpdir() }))).rejects.toBeInstanceOf(
      AcpRuntimeError,
    );
    expect(existsSync(join(geminiDir, "sessions"))).toBe(true);
  });

  it("logs agy's last words when it ends before answering, and keeps the error the operator can act on", async () => {
    const { runtime, diagnose } = harness([
      ...asAntigravity,
      "--stderr-on-start=segmentation fault",
      "--exit-on-start=139",
    ]);
    // The chat keeps the one-line reason with its next step; the words agy wrote are for the log.
    await expect(runtime.ensureSession(ensure({ cwd: tmpdir() }))).rejects.toMatchObject({
      code: "ACP_SESSION_INIT_FAILED",
      message: "Antigravity's agent process ended before it answered.",
    });
    expect(diagnose).toHaveBeenCalledWith(
      expect.stringMatching(/code 139[\s\S]*segmentation fault/),
    );
  });

  it("keeps one process per session and resumes an earlier session by id, without sending the identity again", async () => {
    const { runtime, sent, logs } = harness();
    const first = await runtime.ensureSession(ensure({ resumeSessionId: "s-old" }));
    const resumed = sent("session/resume")[0]?.frame?.params as Record<string, unknown>;
    expect(resumed).toMatchObject({ sessionId: "s-old" });
    expect(resumed._meta).toBeUndefined();
    expect(first.backendSessionId).toBe("s-old");

    const again = await runtime.ensureSession(ensure());
    expect(again.backendSessionId).toBe("s-old");
    expect(sent("initialize")).toHaveLength(1);
    expect(sent("session/new")).toHaveLength(0);
    expect(logs).toHaveLength(1);
  });

  it("refuses an agent that does not answer as a compatible Antigravity server, and ends its process", async () => {
    const { runtime, logs } = harness([]);
    const error = await runtime.ensureSession(ensure()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AcpRuntimeError);
    expect(error).toMatchObject({ code: "ACP_BACKEND_UNAVAILABLE" });
    expect((error as Error).message).toMatch(/fake-acp-agent/);
    // The next attempt starts a process of its own rather than reusing the one that was refused.
    const again = await runtime.ensureSession(ensure()).catch((caught: unknown) => caught);
    expect(again).toMatchObject({ code: "ACP_BACKEND_UNAVAILABLE" });
    expect(logs).toHaveLength(2);
  });

  it("says plainly when Antigravity needs a sign-in", async () => {
    const { runtime } = harness([...asAntigravity, "--auth-error"]);
    const error = await runtime.ensureSession(ensure()).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "ACP_BACKEND_UNAVAILABLE" });
    expect((error as Error).message).toMatch(/sign-in/i);
  });

  it("streams a turn as text, thought, tool calls and usage, and ends it with the agent's stop reason", async () => {
    const { runtime, diagnose } = harness();
    const handle = await runtime.ensureSession(ensure());
    const events = await collect(
      runtime.runTurn({ handle, text: "hi", mode: "prompt", requestId: "r1" }),
    );
    expect(events.map((event) => event.type)).toEqual([
      "text_delta",
      "text_delta",
      "text_delta",
      "tool_call",
      "tool_call",
      "status",
      "done",
    ]);
    expect(events[0]).toMatchObject({ text: "Hello", stream: "output" });
    expect(events[2]).toMatchObject({ text: "thinking…", stream: "thought" });
    expect(events[5]).toMatchObject({ tag: "usage_update", used: 1200, size: 100000 });
    expect(events[6]).toEqual({ type: "done", stopReason: "end_turn" });
    expect(diagnose).toHaveBeenCalledWith(expect.stringMatching(/unrecognized/));
  });

  it("turns an agent failure into an error event that keeps what the agent said", async () => {
    const { runtime } = harness([...asAntigravity, "--prompt-error=-32603"]);
    const handle = await runtime.ensureSession(ensure());
    const events = await collect(
      runtime.runTurn({ handle, text: "hi", mode: "prompt", requestId: "r2" }),
    );
    expect(events).toEqual([
      {
        type: "error",
        code: "ACP_TURN_FAILED",
        message: expect.stringContaining("-32603"),
        retryable: true,
      },
    ]);
  });

  it("puts a permission request to the caller for an answer, and answers cancelled when there is no caller", async () => {
    const onPermission = vi.fn(async () => ({
      outcome: { outcome: "selected" as const, optionId: "allow" },
    }));
    const asked = harness([...asAntigravity, "--ask-permission"]);
    const runtime = createAntigravityRuntime({ launch: asked.launch, onPermission });
    runtimes.push(runtime);
    const handle = await runtime.ensureSession(ensure());
    const events = await collect(
      runtime.runTurn({ handle, text: "go", mode: "prompt", requestId: "r3" }),
    );
    expect(onPermission).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toEqual({ type: "done", stopReason: "end_turn" });

    const unattended = harness([...asAntigravity, "--ask-permission"]);
    const handle2 = await unattended.runtime.ensureSession(ensure());
    const events2 = await collect(
      unattended.runtime.runTurn({ handle: handle2, text: "go", mode: "prompt", requestId: "r4" }),
    );
    expect(events2.at(-1)).toEqual({ type: "done", stopReason: "cancelled" });
  });

  it("tells the caller which conversation and agent a permission request is for", async () => {
    let scope: { sessionKey: string; agentId: string } | undefined;
    const asked = harness([...asAntigravity, "--ask-permission"]);
    const runtime = createAntigravityRuntime({
      launch: asked.launch,
      onPermission: async (_request, _context, told) => {
        scope = told;
        return { outcome: { outcome: "cancelled" } };
      },
    });
    runtimes.push(runtime);
    const handle = await runtime.ensureSession(ensure());
    await collect(runtime.runTurn({ handle, text: "go", mode: "prompt", requestId: "r9" }));
    expect(scope).toEqual({ sessionKey: "agent:main:acp:s1", agentId: "main" });
  });

  it("names the model a session runs the way agy states it on the real wire: the model option joined with the thought level", async () => {
    // agy 1.6.7 answers no models.currentModelId (2027-01-01): the model is read off the options.
    const { runtime } = harness([...asAntigravity, "--agy-session=gemini-4-neon:high"]);
    const handle = await runtime.ensureSession(ensure());
    const status = await runtime.getStatus?.({ handle });
    expect(status?.summary).toBe("Antigravity 1.6.7 on gemini-4-neon-high");
    expect(status?.details).toMatchObject({ model: "gemini-4-neon-high", thoughtLevel: "high" });
    expect(await runtime.getCapabilities?.({ handle })).toMatchObject({
      configOptionKeys: ["model", "thought_level"],
    });
  });

  it("ends a turn with the usage the agent reported for it", async () => {
    // agy 1.6.7 states a turn's tokens in session/prompt's answer (2027-01-01).
    const { runtime } = harness([...asAntigravity, "--turn-usage"]);
    const handle = await runtime.ensureSession(ensure());
    const events = await collect(
      runtime.runTurn({ handle, text: "go", mode: "prompt", requestId: "r-usage" }),
    );
    expect(events.at(-1)).toEqual({
      type: "done",
      stopReason: "end_turn",
      usage: {
        inputTokens: 18639,
        outputTokens: 251,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        thoughtTokens: 199,
        totalTokens: 18890,
      },
    });
  });

  it("cancels a turn, reports status and controls, and closes the process, removing the slot only when asked", async () => {
    const { runtime, sent, dir } = harness([...asAntigravity, "--hang=session/prompt"]);
    const handle = await runtime.ensureSession(ensure());
    const status = await runtime.getStatus?.({ handle });
    expect(status).toMatchObject({ backendSessionId: "s-new" });
    expect(status?.details).toMatchObject({
      model: "m-fast",
      version: "1.6.7",
      backend: "antigravity",
    });
    expect(typeof status?.details?.pid).toBe("number");

    expect(await runtime.getCapabilities?.({ handle })).toEqual({
      controls: ["session/set_mode", "session/set_config_option", "session/status"],
      configOptionKeys: ["effort"],
    });
    await runtime.setMode?.({ handle, mode: "ask" });
    await runtime.setConfigOption?.({ handle, key: "effort", value: "high" });
    expect(sent("session/set_mode")[0]?.frame?.params).toEqual({
      sessionId: "s-new",
      modeId: "ask",
    });
    expect(sent("session/set_config_option")[0]?.frame?.params).toMatchObject({
      sessionId: "s-new",
      configId: "effort",
      value: "high",
    });

    const turn = collect(
      runtime.runTurn({ handle, text: "hang", mode: "prompt", requestId: "r5" }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runtime.cancel({ handle, reason: "user" });
    expect((await turn).at(-1)).toEqual({ type: "done", stopReason: "cancelled" });

    const slotDir = join(dir, "home", ".gemini", "sessions");
    await runtime.close({ handle, reason: "done" });
    expect(existsSync(slotDir)).toBe(true);
    const fresh = await runtime.ensureSession(ensure());
    expect(sent("initialize")).toHaveLength(2);
    await runtime.close({ handle: fresh, reason: "reset", discardPersistentState: true });
    expect(existsSync(slotDir)).toBe(false);
  });

  it("lists the account's models as agy names them, and which one the session runs", async () => {
    const { runtime } = harness([...asAntigravity, "--agy-session=gemini-4-neon:high"]);
    const handle = await runtime.ensureSession({ ...ensure(), cwd: tmpdir() });

    const list = await runtime.listModels?.({ handle });

    expect(list?.current).toBe("gemini-4-neon-high");
    expect(list?.models.map((model) => model.id)).toEqual([
      "gemini-4-neon-low",
      "gemini-4-neon-medium",
      "gemini-4-neon-high",
      "gemini-4-neon-xhigh",
    ]);
    expect(list?.models[0]?.name).toBe("Gemini 4 Neon (Low)");
  });

  it("switches the model on the live session — a model id with a level is the family and the thought level, two options, no new session", async () => {
    const { runtime, sent } = harness([...asAntigravity, "--agy-session=gemini-4-neon:high"]);
    const handle = await runtime.ensureSession({ ...ensure(), cwd: tmpdir() });

    await runtime.setConfigOption?.({ handle, key: "model", value: "gemini-4-neon-low" });

    expect(sent("session/set_config_option").map((entry) => entry.frame?.params)).toEqual([
      expect.objectContaining({
        sessionId: "s-new",
        configId: "model",
        value: "gemini-4-neon",
      }),
      expect.objectContaining({
        sessionId: "s-new",
        configId: "thought_level",
        value: "low",
      }),
    ]);
    expect(sent("session/new")).toHaveLength(1);
    expect(sent("session/resume")).toHaveLength(0);
  });

  it("states the model the session was switched to — the status and the list read what the agent answered the write, not the snapshot the session opened with", async () => {
    // agy 1.6.7 answers session/set_config_option with the whole option list, values updated
    // (probed 2027-01-02); the session's own configOptions stay as they were at session/new.
    const { runtime } = harness([...asAntigravity, "--agy-session=gemini-4-neon:high"]);
    const handle = await runtime.ensureSession({ ...ensure(), cwd: tmpdir() });

    await runtime.setConfigOption?.({ handle, key: "model", value: "gemini-4-neon-low" });

    const status = await runtime.getStatus?.({ handle });
    expect(status?.details?.model).toBe("gemini-4-neon-low");
    expect(status?.details?.thoughtLevel).toBe("low");
    expect(status?.summary).toContain("gemini-4-neon-low");
    expect((await runtime.listModels?.({ handle }))?.current).toBe("gemini-4-neon-low");
  });

  it("hears an option the agent changes on its own: the config_option_update it announces is the session's value from then on", async () => {
    // An agent may state a write's result by the notification alone (agy sends both).
    const { runtime } = harness([
      ...asAntigravity,
      "--agy-session=gemini-4-neon:high",
      "--config-options-by-update",
    ]);
    const handle = await runtime.ensureSession({ ...ensure(), cwd: tmpdir() });

    await runtime.setConfigOption?.({ handle, key: "model", value: "gemini-4-neon-low" });
    // The notification travels; the status is asked after it arrived.
    await new Promise((resolve) => setTimeout(resolve, 200));

    const status = await runtime.getStatus?.({ handle });
    expect(status?.details?.model).toBe("gemini-4-neon-low");
    expect(status?.details?.thoughtLevel).toBe("low");
  });

  it("doctor says whether Antigravity is signed in, how to sign in when it is not, and what is left of the quota", async () => {
    const asked = harness();
    const report = await asked.runtime.doctor?.();
    expect(report).toMatchObject({ ok: true, message: expect.stringContaining("signed in") });
    expect(report?.details).toContain(
      "quota: Gemini Models: weekly 56% left (resets 2027-01-04T12:31:31Z), 5-hour 100% left (resets 2027-01-01T13:27:07Z)",
    );
    expect(asked.probe.signIn).toHaveBeenCalledTimes(1);

    const signedOut = harness();
    signedOut.probe.signIn.mockResolvedValue({
      state: "signed-out",
      detail: "Error: not signed in; run 'agy login' to sign in",
    });
    expect(await signedOut.runtime.doctor?.()).toMatchObject({
      ok: false,
      code: "AGY_SIGN_IN_REQUIRED",
      message: expect.stringContaining("/acp login"),
    });

    const unknown = harness();
    unknown.probe.signIn.mockResolvedValue({ state: "unknown", detail: "spawn agy ENOENT" });
    expect(await unknown.runtime.doctor?.()).toMatchObject({
      ok: false,
      code: "AGY_SIGN_IN_UNKNOWN",
    });
  });

  it("carries the quota with a session's status, for the transcript's reply metadata", async () => {
    const { runtime } = harness();
    const handle = await runtime.ensureSession(ensure());
    const status = await runtime.getStatus?.({ handle });
    expect(status?.details?.quota).toEqual(sampleQuota);
  });

  it("points a sign-in needed on the first message at /acp login", async () => {
    const { runtime } = harness([...asAntigravity, "--auth-error"]);
    const error = await runtime.ensureSession(ensure()).catch((caught: unknown) => caught);
    expect((error as Error).message).toContain("/acp login");
  });

  it("signs in from the chat: starts agy's no-browser login, gives out the link, takes the code, and forgets what it knew", async () => {
    const logins = fakeLoginRunner({ exitBeforeLink: false });
    const { runtime, probe } = harness([], {
      spawnLogin: logins.spawnLogin,
      loginWaitMs: 60_000,
    });
    const link = "https://accounts.google.com/o/oauth2/auth?state=xyz";

    const first = await runtime.signIn?.({});
    expect(first).toMatchObject({ kind: "url", url: link });
    expect(first?.message).toContain("/acp login");
    // Asked again before the code arrives, it is the same link and the same run.
    expect(await runtime.signIn?.({})).toEqual(first);
    expect(logins.spawned).toHaveLength(1);

    const done = await runtime.signIn?.({ code: "  4/0GOOD " });
    expect(done).toMatchObject({ kind: "done", message: expect.stringContaining("Signed in") });
    expect(logins.spawned[0]?.written).toEqual(["4/0GOOD\n"]);
    expect(probe.invalidate).toHaveBeenCalled();
    expect(await runtime.signIn?.({ code: "4/0GOOD" })).toMatchObject({
      kind: "failed",
      message: expect.stringMatching(/no sign-in is waiting/i),
    });
  });

  it("says what agy said when the code is wrong, and when agy ends without giving a link", async () => {
    const logins = fakeLoginRunner({ exitBeforeLink: false });
    const { runtime } = harness([], { spawnLogin: logins.spawnLogin, loginWaitMs: 60_000 });
    await runtime.signIn?.({});
    expect(await runtime.signIn?.({ code: "4/0WRONG" })).toMatchObject({
      kind: "failed",
      message: expect.stringContaining("invalid authorization code"),
    });

    const ended = fakeLoginRunner({ exitBeforeLink: true });
    const other = harness([], { spawnLogin: ended.spawnLogin, loginWaitMs: 60_000 });
    expect(await other.runtime.signIn?.({})).toMatchObject({
      kind: "failed",
      message: expect.stringContaining("login cancelled"),
    });
  });

  it("gives up on a sign-in that waited too long for its code", async () => {
    const logins = fakeLoginRunner({ exitBeforeLink: false });
    const { runtime } = harness([], { spawnLogin: logins.spawnLogin, loginWaitMs: 20 });
    await runtime.signIn?.({});
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(logins.spawned[0]?.killed).toBe(true);
    expect(await runtime.signIn?.({ code: "4/0GOOD" })).toMatchObject({
      kind: "failed",
      message: expect.stringMatching(/no sign-in is waiting/i),
    });
  });

  it("answers doctor with whether agy can be found on this machine, and how to get it when not", async () => {
    const { runtime } = harness();
    const report = await runtime.doctor?.();
    expect(report).toMatchObject({ ok: true });
    expect(report?.message).toMatch(/Antigravity/);

    const missing = createAntigravityRuntime({
      resolveCommand: () => {
        throw new AntigravityLaunchError("AGY_NOT_FOUND", "agy was not found");
      },
    });
    runtimes.push(missing);
    expect(await missing.doctor?.()).toMatchObject({
      ok: false,
      code: "AGY_NOT_FOUND",
      message: expect.stringContaining("agy was not found"),
      installCommand: expect.stringContaining("agy login"),
    });
  });
});

type FakeLogin = AntigravityLoginProcess & { written: string[]; killed: boolean };

/** agy login --no-browser as it behaved on 2027-01-01: the link, then a wait for the code on stdin. */
function fakeLoginRunner(options: { exitBeforeLink: boolean }) {
  const spawned: FakeLogin[] = [];
  const spawnLogin = vi.fn(async (): Promise<AntigravityLoginProcess> => {
    let stdout = "";
    const listeners: Array<(chunk: string) => void> = [];
    let exit: (value: { code: number | null; stdout: string; stderr: string }) => void = () => {};
    const process: FakeLogin = {
      written: [],
      killed: false,
      write(text) {
        process.written.push(text);
        const code = text.trim();
        if (code === "4/0GOOD") {
          stdout += "Signed in as someone@example.com (Google OAuth).\n";
        } else {
          stdout += "Error: invalid authorization code\n";
        }
        for (const listener of listeners) {
          listener(stdout.slice(stdout.lastIndexOf("\n", stdout.length - 2) + 1));
        }
        exit({ code: code === "4/0GOOD" ? 0 : 1, stdout, stderr: "" });
      },
      closeStdin() {},
      kill() {
        process.killed = true;
        exit({ code: null, stdout, stderr: "" });
      },
      onOutput(listener) {
        listeners.push(listener);
        listener(stdout);
      },
      exited: new Promise((resolve) => {
        exit = resolve;
        setTimeout(() => {
          if (process.written.length > 0 || process.killed) {
            return;
          }
          const chunk = options.exitBeforeLink
            ? "Error: login cancelled: no authorization code was entered\n"
            : "Open this URL in a browser to sign in with Google:\n\n  https://accounts.google.com/o/oauth2/auth?state=xyz\n\nPaste the authorization code (or full callback URL) and press enter:\n";
          stdout += chunk;
          for (const listener of listeners) {
            listener(chunk);
          }
          if (options.exitBeforeLink) {
            exit({ code: 1, stdout, stderr: "" });
          }
        }, 5);
      }),
    };
    spawned.push(process);
    return process;
  });
  return { spawnLogin, spawned };
}
