import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AcpClientError } from "./errors.ts";
import type { AcpPermissionRequest } from "./requests.ts";
import {
  connectAcpAgent,
  type AcpAgentClient,
  type AcpConnectInput,
  type AcpPromptResult,
} from "./runtime.ts";

const fakeAgentPath = fileURLToPath(new URL("./testing/fake-acp-agent.mjs", import.meta.url));

type WireEntry = { dir: string; frame?: Record<string, unknown>; note?: string };

function readWire(log: string): WireEntry[] {
  return readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as WireEntry);
}

describe("AcpAgentClient over a scripted agent process", () => {
  const clients: AcpAgentClient[] = [];
  const dirs: string[] = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      await client.close().catch(() => {});
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  async function start(flags: string[], options: Partial<AcpConnectInput> = {}) {
    const dir = mkdtempSync(join(tmpdir(), "kaijibot-acp-runtime-"));
    dirs.push(dir);
    const log = join(dir, "wire.jsonl");
    const client = await connectAcpAgent({
      command: process.execPath,
      args: [fakeAgentPath, `--log=${log}`, ...flags],
      ...options,
    });
    clients.push(client);
    const wire = () => readWire(log);
    const sent = (method: string) =>
      wire().filter((e) => e.dir === "in" && e.frame?.method === method);
    return { client, wire, sent };
  }

  async function collect<TEvent, TResult>(
    stream: AsyncIterable<TEvent>,
  ): Promise<{ events: TEvent[]; result: TResult }> {
    const events: TEvent[] = [];
    let result: TResult | undefined;
    while (true) {
      const { value, done } = await stream[Symbol.asyncIterator]().next();
      if (done) {
        result = value as TResult;
        break;
      }
      events.push(value);
    }
    return { events, result: result as TResult };
  }

  /** The wire log is written by the agent process, a few milliseconds behind our own promises. */
  async function until(check: () => boolean, ms = 2_000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!check()) {
      if (Date.now() > deadline) {
        throw new Error("the wire never showed it");
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  it("handshakes at protocol version 1 and advertises no file or terminal capability", async () => {
    const { client, sent } = await start([]);
    const hello = await client.initialize();
    expect(hello.protocolVersion).toBe(1);
    expect(hello.agentInfo?.name).toBe("fake-acp-agent");
    expect(hello.authMethods.map((method) => method.id)).toEqual([
      "oauth-personal",
      "gemini-api-key",
    ]);
    expect(hello.capabilities).toMatchObject({
      loadSession: true,
      sessionCapabilities: { resume: {}, list: {} },
      mcpCapabilities: { http: true },
    });
    expect(hello.meta).toMatchObject({ antigravity: { systemPrompt: { append: true } } });

    const params = sent("initialize")[0]?.frame?.params as Record<string, unknown>;
    expect(params.clientInfo).toMatchObject({ name: "kaijibot" });
    expect(params.clientCapabilities).toEqual({});
    expect(params.protocolVersion).toBe(1);
  });

  it("refuses an agent that answers with another protocol version", async () => {
    const { client } = await start(["--protocol-version=99"]);
    await expect(client.initialize()).rejects.toMatchObject({ code: "protocol_version" });
  });

  it("classifies the agent's -32000 as auth required, on authenticate and on session/new", async () => {
    const { client } = await start(["--auth-error"]);
    await client.initialize();
    const authenticate = await client
      .authenticate("oauth-personal")
      .catch((error: unknown) => error);
    expect(authenticate).toBeInstanceOf(AcpClientError);
    expect(authenticate).toMatchObject({ code: "auth_required", agentCode: -32000 });
    const open = await client
      .openSession({ kind: "new", cwd: tmpdir() })
      .catch((error: unknown) => error);
    expect(open).toMatchObject({ code: "auth_required", agentCode: -32000 });
  });

  it("opens a new session and carries the MCP servers and the identity metadata on the wire", async () => {
    const { client, sent } = await start([]);
    await client.initialize();
    const session = await client.openSession({
      kind: "new",
      cwd: tmpdir(),
      mcpServers: [{ type: "http", name: "kaiji", url: "https://example.test/mcp", headers: [] }],
      meta: { antigravity: { systemPrompt: { append: "You are Kaiji." } } },
    });
    expect(session.sessionId).toBe("s-new");
    expect(session.modes?.currentModeId).toBe("code");
    expect(session.models?.availableModels?.map((model) => model.id)).toEqual(["m-fast", "m-pro"]);
    expect(session.configOptions?.[0]?.id).toBe("effort");

    const params = sent("session/new")[0]?.frame?.params as Record<string, unknown>;
    expect(params.cwd).toBe(tmpdir());
    expect(params.mcpServers).toEqual([
      { type: "http", name: "kaiji", url: "https://example.test/mcp", headers: [] },
    ]);
    expect(params._meta).toEqual({ antigravity: { systemPrompt: { append: "You are Kaiji." } } });
  });

  it("reads the model list as the protocol names it, by modelId, and the older id spelling too", async () => {
    // agy 1.6.7 names each model by `modelId` (2027-01-01); the session names it by `id` either way.
    const byProtocol = await start([]);
    const session = await byProtocol.client.openSession({ kind: "new", cwd: tmpdir() });
    expect(session.models?.availableModels?.map((model) => [model.id, model.name])).toEqual([
      ["m-fast", "Fast"],
      ["m-pro", "Pro"],
    ]);
    await byProtocol.client.close();

    const older = await start(["--models-named-by-id"]);
    const olderSession = await older.client.openSession({ kind: "new", cwd: tmpdir() });
    expect(olderSession.models?.availableModels?.map((model) => model.id)).toEqual([
      "m-fast",
      "m-pro",
    ]);
  });

  it("reads a session the way agy 1.6.7 answers one: no currentModelId, the model and the thought level as options", async () => {
    const { client } = await start(["--agy-session=gemini-4-neon:high"]);
    const session = await client.openSession({ kind: "new", cwd: tmpdir() });
    expect(session.models?.currentModelId).toBeUndefined();
    expect(session.models?.availableModels?.map((model) => model.id)).toEqual([
      "gemini-4-neon-low",
      "gemini-4-neon-medium",
      "gemini-4-neon-high",
      "gemini-4-neon-xhigh",
    ]);
    expect(session.configOptions?.map((option) => [option.category, option.currentValue])).toEqual([
      ["model", "gemini-4-neon"],
      ["thought_level", "high"],
    ]);
  });

  it("loads and resumes an earlier session by id", async () => {
    const { client, sent } = await start([]);
    await client.initialize();
    const loaded = await client.openSession({ kind: "load", cwd: tmpdir(), sessionId: "s-1" });
    expect(loaded.sessionId).toBe("s-1");
    const resumed = await client.openSession({ kind: "resume", cwd: tmpdir(), sessionId: "s-2" });
    expect(resumed.sessionId).toBe("s-2");
    expect(sent("session/load")[0]?.frame?.params).toMatchObject({ sessionId: "s-1" });
    expect(sent("session/resume")[0]?.frame?.params).toMatchObject({ sessionId: "s-2" });
  });

  it("lists the sessions the agent knows", async () => {
    const { client } = await start([]);
    await client.initialize();
    expect(await client.listSessions()).toMatchObject([{ sessionId: "s-1", title: "Earlier" }]);
  });

  it("streams a turn: known updates in order, an unknown one kept, a malformed one rejected, then the answer", async () => {
    const diagnose = vi.fn();
    const { client, sent } = await start([], { diagnose });
    await client.initialize();
    const session = await client.openSession({ kind: "new", cwd: tmpdir() });
    const { events, result } = await collect(session.prompt("hi"));

    expect(result).toEqual({ stopReason: "end_turn" });
    expect(
      events.map((event) => (event.kind === "known" ? event.update.sessionUpdate : event.kind)),
    ).toEqual([
      "agent_message_chunk",
      "agent_message_chunk",
      "agent_thought_chunk",
      "tool_call",
      "tool_call_update",
      "usage_update",
      "unrecognized",
    ]);
    const text = events
      .flatMap((event) =>
        event.kind === "known" && event.update.sessionUpdate === "agent_message_chunk"
          ? [event.update.content]
          : [],
      )
      .map((content) => (content.type === "text" ? content.text : ""))
      .join("");
    expect(text).toBe("Hello world");
    expect(events[0]).toMatchObject({ sessionId: "s-new", isReplay: false });
    expect(events[5]).toMatchObject({
      update: { sessionUpdate: "usage_update", used: 1200, size: 100000 },
    });
    expect(events[6]).toMatchObject({
      kind: "unrecognized",
      raw: { sessionUpdate: "vendor/custom_update", payload: { kept: true } },
    });
    expect(diagnose).toHaveBeenCalledWith(
      expect.stringMatching(/invalid ACP session update envelope/i),
    );
    expect(sent("session/prompt")).toHaveLength(1);
    expect(sent("session/prompt")[0]?.frame?.params).toMatchObject({
      sessionId: "s-new",
      prompt: [{ type: "text", text: "hi" }],
    });
  });

  it("carries the turn's usage from the agent's answer as the protocol's numbers", async () => {
    // What agy 1.6.7 answered with on 2027-01-01; the field is the prompt response's own `usage`.
    const { client } = await start(["--turn-usage"]);
    const session = await client.openSession({ kind: "new", cwd: tmpdir() });
    const { result } = await collect<unknown, AcpPromptResult>(session.prompt("hi"));
    expect(result.usage).toEqual({
      inputTokens: 18639,
      outputTokens: 251,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      thoughtTokens: 199,
      totalTokens: 18890,
    });
    await client.close();

    // An answer without usage leaves it out; one that is not a usage object is not invented from.
    const bare = await start([]);
    const bareSession = await bare.client.openSession({ kind: "new", cwd: tmpdir() });
    const bareAnswer = await collect<unknown, AcpPromptResult>(bareSession.prompt("hi"));
    expect(bareAnswer.result.usage).toBeUndefined();
  });

  it("marks the updates the agent replays from its saved session", async () => {
    const { client } = await start(["--replay"]);
    await client.initialize();
    const session = await client.openSession({ kind: "new", cwd: tmpdir() });
    const { events } = await collect(session.prompt("hi"));
    expect(events.slice(0, 3).map((event) => event.isReplay)).toEqual([true, false, false]);
  });

  it("cancels a running turn and the agent ends it as cancelled", async () => {
    const { client, sent } = await start(["--hang=session/prompt"], {
      limits: { requestTimeoutMs: null },
    });
    await client.initialize();
    const session = await client.openSession({ kind: "new", cwd: tmpdir() });
    const turn = collect(session.prompt("hi"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await session.cancel();
    const { events, result } = await turn;
    expect(events).toEqual([]);
    expect(result).toEqual({ stopReason: "cancelled" });
    expect(sent("session/cancel")[0]?.frame?.params).toEqual({ sessionId: "s-new" });
  });

  it("asks the caller about a permission request on the started session and returns its decision", async () => {
    const onPermission = vi.fn(async (_request: AcpPermissionRequest) => ({
      outcome: { outcome: "selected" as const, optionId: "allow" },
    }));
    const { client, wire } = await start(["--ask-permission"], { onPermission });
    await client.initialize();
    const session = await client.openSession({ kind: "new", cwd: tmpdir() });
    const { result } = await collect(session.prompt("write the file"));

    expect(onPermission).toHaveBeenCalledTimes(1);
    expect(onPermission.mock.calls[0]?.[0]).toMatchObject({
      sessionId: "s-new",
      toolCall: { toolCallId: "tc-1", title: "Write a file", kind: "edit" },
      options: expect.arrayContaining([
        expect.objectContaining({ optionId: "allow", kind: "allow_once" }),
      ]),
    });
    const asked = wire().find((entry) => entry.frame?.method === "session/request_permission");
    expect(asked?.frame?.params).toMatchObject({ sessionId: "s-new" });
    const answer = wire().find(
      (entry) => entry.dir === "in" && entry.frame?.id === asked?.frame?.id,
    );
    expect(answer?.frame?.result).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(result).toEqual({ stopReason: "end_turn" });
  });

  it("answers a permission request for another session with cancelled and never wakes the caller", async () => {
    const onPermission = vi.fn(async (_request: AcpPermissionRequest) => ({
      outcome: { outcome: "selected" as const, optionId: "allow" },
    }));
    const { client, wire } = await start(["--ask-permission", "--permission-session=s-other"], {
      onPermission,
    });
    await client.initialize();
    const session = await client.openSession({ kind: "new", cwd: tmpdir() });
    const { result } = await collect(session.prompt("write the file"));
    expect(onPermission).not.toHaveBeenCalled();
    expect(wire().some((entry) => entry.note === "permissionAnswer")).toBe(true);
    expect(result).toEqual({ stopReason: "cancelled" });
  });

  it("fails a request that passes its deadline as a timeout and asks the agent to drop it", async () => {
    const { client, wire, sent } = await start(["--hang=session/prompt"], {
      limits: { requestTimeoutMs: 300 },
    });
    await client.initialize();
    const session = await client.openSession({ kind: "new", cwd: tmpdir() });
    const error = await session
      .prompt("hi")
      .next()
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "timeout", method: "session/prompt" });

    const promptFrame = sent("session/prompt")[0]?.frame;
    await until(() => wire().some((entry) => entry.frame?.method === "$/cancel_request"));
    const cancel = wire().find((entry) => entry.frame?.method === "$/cancel_request");
    expect(cancel?.frame?.params).toEqual({ id: promptFrame?.id });
    expect(sent("session/cancel")).toHaveLength(0);
  });

  it("refuses the request past the pending cap without putting it on the wire", async () => {
    const { client, sent } = await start(["--hang=session/list"], {
      limits: { maxPendingRequests: 4, requestTimeoutMs: null },
    });
    await client.initialize();
    const waiting = Promise.allSettled(Array.from({ length: 4 }, () => client.listSessions()));
    const fifth = await client.listSessions().catch((error: unknown) => error);
    expect(fifth).toMatchObject({ code: "too_many_requests", method: "session/list" });
    await until(() => sent("session/list").length >= 4);
    expect(sent("session/list")).toHaveLength(4);
    await client.close();
    const outcomes = await waiting;
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "rejected",
      "rejected",
      "rejected",
      "rejected",
    ]);
    expect(outcomes[0]).toMatchObject({
      reason: { code: "connection_closed", method: "session/list" },
    });
  });

  it("fails the connection when one frame passes the line cap", async () => {
    const { client } = await start(["--giant-line"]);
    const error = await client.initialize().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "frame_too_large" });
    await client.close();
    await expect(client.exited).resolves.toBeDefined();
  });

  it("fails a request as connection_closed when the agent exits before answering", async () => {
    const { client } = await start(["--exit-on-start=3"]);
    const error = await client.initialize().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "connection_closed", method: "initialize" });
    await expect(client.exited).resolves.toMatchObject({ code: 3 });
  });

  it("hands the agent's last words on stderr to the diagnostic line when it exits before answering", async () => {
    // An agent that refuses to start says why on stderr (a lab gateway's agy did, 2027-01-01);
    // without the line the operator reads only "the process ended".
    const diagnose = vi.fn();
    const { client } = await start(
      ["--stderr-on-start=agy: cannot find the language server", "--exit-on-start=2"],
      { diagnose },
    );
    await client.initialize().catch(() => {});
    await client.exited;
    expect(diagnose).toHaveBeenCalledWith(
      expect.stringMatching(/agy: cannot find the language server/),
    );
    await client.close().catch(() => {});
  });

  it("keeps the agent's own error code, and reads -32000 as auth required", async () => {
    const failing = await start(["--prompt-error=-32603"]);
    await failing.client.initialize();
    const session = await failing.client.openSession({ kind: "new", cwd: tmpdir() });
    await expect(session.prompt("hi").next()).rejects.toMatchObject({
      code: "agent_error",
      agentCode: -32603,
    });

    const signedOut = await start(["--prompt-error=-32000"]);
    await signedOut.client.initialize();
    const session2 = await signedOut.client.openSession({ kind: "new", cwd: tmpdir() });
    await expect(session2.prompt("hi").next()).rejects.toMatchObject({
      code: "auth_required",
      agentCode: -32000,
    });
  });

  it("carries mode, model and config option changes to the wire and returns the agent's answer", async () => {
    const { client, sent } = await start([]);
    await client.initialize();
    const session = await client.openSession({ kind: "new", cwd: tmpdir() });
    expect(await session.setMode("ask")).toEqual({ mode: "changed" });
    expect(await session.setModel("m-pro")).toEqual({ modelId: "m-pro" });
    const option = await session.setConfigOption("effort", "high");
    expect(option.configOptions?.[0]).toMatchObject({ id: "effort", currentValue: "high" });
    expect(sent("session/set_mode")[0]?.frame?.params).toEqual({
      sessionId: "s-new",
      modeId: "ask",
    });
    expect(sent("session/set_model")[0]?.frame?.params).toEqual({
      sessionId: "s-new",
      modelId: "m-pro",
    });
    expect(sent("session/set_config_option")[0]?.frame?.params).toMatchObject({
      sessionId: "s-new",
      configId: "effort",
      value: "high",
    });
  });

  it("close ends the agent process and later requests fail as connection_closed", async () => {
    const { client } = await start([]);
    await client.initialize();
    await client.close();
    await expect(client.exited).resolves.toBeDefined();
    await expect(client.listSessions()).rejects.toMatchObject({ code: "connection_closed" });
  });
});
