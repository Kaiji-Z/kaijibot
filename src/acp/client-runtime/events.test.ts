import type { SessionNotification } from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";
import { KNOWN_SESSION_UPDATE_KINDS, readAcpSessionEvent } from "./events.ts";

const update = (sessionUpdate: string, extra: Record<string, unknown> = {}) => ({
  sessionId: "s-1",
  update: { sessionUpdate, ...extra },
});

describe("readAcpSessionEvent", () => {
  it("maps every update kind the protocol defines to a known event", () => {
    expect([...KNOWN_SESSION_UPDATE_KINDS]).toEqual(
      expect.arrayContaining([
        "user_message_chunk",
        "agent_message_chunk",
        "agent_thought_chunk",
        "tool_call",
        "tool_call_update",
        "plan",
        "available_commands_update",
        "current_mode_update",
        "config_option_update",
        "session_info_update",
        "usage_update",
      ]),
    );
  });

  it("returns a known event carrying the parsed notification and its replay flag", () => {
    const event = readAcpSessionEvent({
      sessionId: "s-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Hello" },
      },
      _meta: { isReplay: true },
    });
    expect(event).toEqual({
      kind: "known",
      sessionId: "s-1",
      isReplay: true,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } },
    });
  });

  it("keeps a well-formed envelope whose update kind it does not know, raw and unfiltered", () => {
    const raw = update("vendor/custom_update", { payload: { kept: true }, extra: 1 });
    const event = readAcpSessionEvent(raw);
    expect(event).toEqual({
      kind: "unrecognized",
      sessionId: "s-1",
      isReplay: false,
      raw: raw.update,
    });
  });

  it("keeps a known kind whose payload does not match its shape as unrecognized instead of dropping it", () => {
    const event = readAcpSessionEvent(update("tool_call", { toolCallId: 42 }));
    expect(event?.kind).toBe("unrecognized");
  });

  it("rejects a malformed envelope with null", () => {
    expect(readAcpSessionEvent(undefined)).toBeNull();
    expect(readAcpSessionEvent(null)).toBeNull();
    expect(readAcpSessionEvent("session/update")).toBeNull();
    expect(readAcpSessionEvent({})).toBeNull();
    expect(
      readAcpSessionEvent({ sessionId: 7, update: { sessionUpdate: "agent_message_chunk" } }),
    ).toBeNull();
    expect(readAcpSessionEvent({ sessionId: "s-1", update: "agent_message_chunk" })).toBeNull();
    expect(readAcpSessionEvent({ sessionId: "s-1", update: {} })).toBeNull();
    expect(readAcpSessionEvent({ sessionId: "s-1", update: { sessionUpdate: 7 } })).toBeNull();
    expect(readAcpSessionEvent({ sessionId: "s-1", update: null })).toBeNull();
  });

  it("reads a replay flag only when it is a boolean and otherwise says not a replay", () => {
    expect(
      readAcpSessionEvent(update("agent_thought_chunk", { content: { type: "text", text: "t" } }))
        ?.isReplay,
    ).toBe(false);
    const replayed = readAcpSessionEvent({
      ...update("agent_thought_chunk", { content: { type: "text", text: "t" } }),
      _meta: { isReplay: true },
    });
    expect(replayed?.isReplay).toBe(true);
    const odd = readAcpSessionEvent({
      ...update("agent_thought_chunk", { content: { type: "text", text: "t" } }),
      _meta: { isReplay: "yes" },
    });
    expect(odd?.isReplay).toBe(false);
  });

  it("passes extra fields of a known update through to the backend", () => {
    const event = readAcpSessionEvent(
      update("tool_call", {
        toolCallId: "tc-1",
        title: "Read notes.md",
        kind: "read",
        status: "pending",
        vendor: { kept: true },
      }),
    );
    const notification = (event as { update?: SessionNotification["update"] }).update;
    expect(notification).toMatchObject({ toolCallId: "tc-1", kind: "read", status: "pending" });
    expect(notification).toHaveProperty("vendor", { kept: true });
  });
});
