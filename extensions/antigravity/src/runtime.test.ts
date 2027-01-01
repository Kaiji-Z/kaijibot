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
import type { AntigravityProbe, AntigravityQuota } from "./probe.ts";
import { createAntigravityRuntime } from "./runtime.ts";
import type { AntigravityRuntime } from "./runtime.ts";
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

  function harness(flags: string[] = asAntigravity) {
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

  it("answers doctor with whether agy can be found on this machine, and how to get it when not", async () => {
    const { runtime } = harness();
    const report = await runtime.doctor?.();
    expect(report).toMatchObject({ ok: true });
    expect(report?.message).toMatch(/Antigravity/);

    const missing = createAntigravityRuntime({
      resolveCommand: () => {
        throw new AntigravityLaunchError("agy was not found");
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
