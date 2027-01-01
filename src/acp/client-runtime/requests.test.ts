import { RequestError } from "@agentclientprotocol/sdk";
import { describe, expect, it, vi } from "vitest";
import { createAcpClientHandler } from "./requests.ts";
import type { AcpPermissionRequest } from "./requests.ts";

const permissionRequest = (sessionId: string) => ({
  sessionId,
  toolCall: {
    toolCallId: "tc-1",
    title: "Write a file",
    kind: "edit" as const,
    status: "pending" as const,
  },
  options: [
    { optionId: "allow", name: "Allow", kind: "allow_once" as const },
    { optionId: "reject", name: "Reject", kind: "reject_once" as const },
  ],
});

const allow = { outcome: { outcome: "selected" as const, optionId: "allow" } };
const cancelled = { outcome: { outcome: "cancelled" as const } };

describe("createAcpClientHandler", () => {
  it("asks the caller about the started session and returns the decision it made", async () => {
    const onPermission = vi.fn(async (_request: AcpPermissionRequest) => allow);
    const client = createAcpClientHandler({
      startedSessionId: () => "s-1",
      onPermission,
    });
    const answer = await client.requestPermission(permissionRequest("s-1"));
    expect(answer).toEqual(allow);
    expect(onPermission).toHaveBeenCalledTimes(1);
    expect(onPermission.mock.calls[0]?.[0]).toMatchObject({
      sessionId: "s-1",
      toolCall: { title: "Write a file", kind: "edit" },
    });
  });

  it("answers cancelled for any other session without waking the caller", async () => {
    const onPermission = vi.fn(async (_request: AcpPermissionRequest) => allow);
    const client = createAcpClientHandler({
      startedSessionId: () => "s-1",
      onPermission,
    });
    expect(await client.requestPermission(permissionRequest("s-other"))).toEqual(cancelled);
    expect(onPermission).not.toHaveBeenCalled();
  });

  it("answers cancelled when no session has been started yet", async () => {
    const onPermission = vi.fn(async (_request: AcpPermissionRequest) => allow);
    const client = createAcpClientHandler({ startedSessionId: () => undefined, onPermission });
    expect(await client.requestPermission(permissionRequest("s-1"))).toEqual(cancelled);
    expect(onPermission).not.toHaveBeenCalled();
  });

  it("answers cancelled when the caller throws or hands back something that is not a decision", async () => {
    const throwing = createAcpClientHandler({
      startedSessionId: () => "s-1",
      onPermission: async () => {
        throw new Error("approval channel is down");
      },
    });
    expect(await throwing.requestPermission(permissionRequest("s-1"))).toEqual(cancelled);

    for (const bad of [
      undefined,
      null,
      {},
      { outcome: { outcome: "selected" } },
      { outcome: "allow" },
    ]) {
      const odd = createAcpClientHandler({
        startedSessionId: () => "s-1",
        // The shape is what is under test, so the cast stands in for a careless caller.
        onPermission: async () => bad as never,
      });
      expect(await odd.requestPermission(permissionRequest("s-1"))).toEqual(cancelled);
    }
  });

  it("answers cancelled when the connection aborts while the caller is still deciding", async () => {
    const abort = new AbortController();
    const client = createAcpClientHandler({
      startedSessionId: () => "s-1",
      onPermission: () => new Promise(() => {}),
      signal: abort.signal,
    });
    const pending = client.requestPermission(permissionRequest("s-1"));
    abort.abort(new Error("agent exited"));
    expect(await pending).toEqual(cancelled);
  });

  it("answers cancelled once the incoming-request cap is reached, instead of piling decisions up", async () => {
    let active = 0;
    const client = createAcpClientHandler({
      startedSessionId: () => "s-1",
      maxIncomingRequests: 2,
      onPermission: async () => {
        active += 1;
        return new Promise(() => {});
      },
    });
    const first = client.requestPermission(permissionRequest("s-1"));
    const second = client.requestPermission(permissionRequest("s-1"));
    const third = await client.requestPermission(permissionRequest("s-1"));
    expect(third).toEqual(cancelled);
    expect(active).toBe(2);
    void first;
    void second;
  });

  it("refuses the file and terminal methods it never advertised, by name", async () => {
    const client = createAcpClientHandler({ startedSessionId: () => undefined });
    const refusals = [
      () => client.writeTextFile?.({ sessionId: "s-1", path: "/tmp/x", content: "x" }),
      () => client.readTextFile?.({ sessionId: "s-1", path: "/tmp/x" }),
      () => client.createTerminal?.({ sessionId: "s-1" }),
      () => client.killTerminal?.({ sessionId: "s-1", terminalId: "t" }),
    ];
    for (const refuse of refusals) {
      await expect(refuse()).rejects.toMatchObject({ code: -32601 });
      await expect(refuse()).rejects.toBeInstanceOf(RequestError);
    }
  });

  it("hands an extension request to onRequest, and refuses it when no handler was given", async () => {
    const onRequest = vi.fn((method: string) => ({ echoed: method }));
    const withHandler = createAcpClientHandler({ onRequest });
    expect(await withHandler.extMethod?.("vendor/ask", { q: 1 })).toEqual({ echoed: "vendor/ask" });

    const without = createAcpClientHandler({});
    await expect(without.extMethod?.("vendor/ask", {})).rejects.toMatchObject({ code: -32601 });
  });
});
