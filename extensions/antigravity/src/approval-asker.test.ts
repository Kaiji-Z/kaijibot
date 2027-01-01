import { describe, expect, it, vi } from "vitest";
import { createGatewayPermissionAsker } from "./approval-asker.ts";
import type { GatewayCaller } from "./approval-asker.ts";

describe("createGatewayPermissionAsker", () => {
  it("puts the request to the gateway's plugin-approval chain and brings back its decision", async () => {
    const call = vi.fn<GatewayCaller>(async () => ({ id: "plugin:abc", decision: "allow-always" }));
    const ask = createGatewayPermissionAsker({ call });
    const decision = await ask({
      title: "Run a command",
      description: "rm -rf build",
      severity: "warning",
      toolName: "execute",
      toolCallId: "tc-1",
      agentId: "main",
      sessionKey: "agent:main:main",
    });
    expect(decision).toBe("allow-always");
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]?.[0]).toBe("plugin.approval.request");
    expect(call.mock.calls[0]?.[2]).toEqual({
      pluginId: "antigravity",
      title: "Run a command",
      description: "rm -rf build",
      severity: "warning",
      toolName: "execute",
      toolCallId: "tc-1",
      agentId: "main",
      sessionKey: "agent:main:main",
      timeoutMs: 120_000,
    });
    // The gateway call outlives the approval's own wait.
    expect(call.mock.calls[0]?.[1]).toEqual({ timeoutMs: 135_000 });
  });

  it("answers null when nobody decided, the gateway failed, or the answer is not a decision", async () => {
    const timedOut = createGatewayPermissionAsker({ call: async () => ({ decision: null }) });
    expect(
      await timedOut({
        title: "t",
        description: "",
        severity: "info",
        toolName: "read",
        toolCallId: "x",
      }),
    ).toBeNull();
    const down = createGatewayPermissionAsker({
      call: async () => {
        throw new Error("gateway down");
      },
    });
    expect(
      await down({
        title: "t",
        description: "",
        severity: "info",
        toolName: "read",
        toolCallId: "x",
      }),
    ).toBeNull();
    const odd = createGatewayPermissionAsker({ call: async () => ({ decision: "maybe" }) });
    expect(
      await odd({
        title: "t",
        description: "",
        severity: "info",
        toolName: "read",
        toolCallId: "x",
      }),
    ).toBeNull();
  });
});
