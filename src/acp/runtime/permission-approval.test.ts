import { describe, expect, it, vi } from "vitest";
import {
  classifyPermissionRequest,
  createApprovalPermissionHandler,
  describePermissionRequest,
  pickPermissionOption,
} from "./permission-approval.js";

const options = {
  allowOnce: { optionId: "allow", name: "Allow once", kind: "allow_once" as const },
  allowAlways: { optionId: "always", name: "Allow always", kind: "allow_always" as const },
  rejectOnce: { optionId: "reject", name: "Reject", kind: "reject_once" as const },
  rejectAlways: { optionId: "never", name: "Always reject", kind: "reject_always" as const },
};

const runCommand = {
  sessionId: "s-1",
  toolCall: {
    toolCallId: "tc-1",
    title: "Run rm -rf build",
    kind: "execute" as const,
    status: "pending" as const,
    rawInput: { command: "rm -rf build" },
  },
  options: [options.allowOnce, options.rejectOnce],
};

const continuePlan = {
  sessionId: "s-1",
  toolCall: {
    toolCallId: "tc-2",
    title: "Continue with the plan?",
    kind: "other" as const,
    status: "pending" as const,
    rawInput: { plan: ["a", "b"] },
  },
  options: [
    { optionId: "yes", name: "Yes, continue", kind: "allow_once" as const },
    { optionId: "no", name: "No, stop", kind: "reject_once" as const },
  ],
};

describe("classifyPermissionRequest / describePermissionRequest", () => {
  it("tells a plan to confirm or a question to answer from an ordinary tool call", () => {
    expect(classifyPermissionRequest(runCommand.toolCall)).toBe("tool");
    expect(classifyPermissionRequest(continuePlan.toolCall)).toBe("plan-or-question");
    expect(
      classifyPermissionRequest({
        toolCallId: "tc-3",
        title: "Which file did you mean?",
        kind: "other",
        status: "pending",
        rawInput: { questions: [{ question: "Which file?" }] },
      }),
    ).toBe("plan-or-question");
  });

  it("says what the request is about in a few words a person can judge", () => {
    expect(describePermissionRequest(runCommand.toolCall)).toEqual({
      title: "Run a command",
      description: "rm -rf build",
      severity: "warning",
    });
    // A plan to confirm is described by its own question: the chain requires at least one
    // character, and an empty description is what the gateway refuses (2027-01-01).
    expect(describePermissionRequest(continuePlan.toolCall)).toEqual({
      title: "Continue with the plan?",
      description: "Continue with the plan?",
      severity: "warning",
    });
    const long = describePermissionRequest({
      toolCallId: "tc-4",
      title: "Edit file",
      kind: "edit",
      status: "pending",
      rawInput: { path: "/a/very/long/path.txt" },
      locations: [{ path: "/a/very/long/path.txt", line: 3 }],
    });
    expect(long).toEqual({
      title: "Change a file",
      description: "/a/very/long/path.txt:3",
      severity: "warning",
    });
    // agy 1.6.7's own shape for a command (lab gateway, 2027-01-01): the command is `CommandLine`.
    // Read as nothing before, the card's description was empty, and the gateway refused the
    // approval request itself — so agy was told the operator had denied it.
    expect(
      describePermissionRequest({
        toolCallId: "tc-agy-1",
        title: "List workspace files",
        kind: "execute",
        status: "pending",
        rawInput: {
          CommandLine: "ls -la",
          WaitMsBeforeAsync: 5000,
          toolSummary: "List workspace files",
        },
      }),
    ).toEqual({ title: "Run a command", description: "ls -la", severity: "warning" });

    // The description is never empty: the approval request requires at least one character.
    for (const rawInput of [{}, { WaitMsBeforeAsync: 5000 }, undefined]) {
      const described = describePermissionRequest({
        toolCallId: "tc-agy-2",
        title: "Do something",
        kind: "other",
        status: "pending",
        rawInput,
      });
      expect(described.description.length, JSON.stringify(rawInput)).toBeGreaterThan(0);
    }

    const tooLong = "x".repeat(600);
    expect(
      describePermissionRequest({
        toolCallId: "tc-5",
        title: "Read file",
        kind: "read",
        status: "pending",
        rawInput: { path: tooLong },
      }).description,
    ).toHaveLength(256);
  });
});

describe("pickPermissionOption", () => {
  it("turns the operator's decision into the agent's own option, and a missing one into a refusal", () => {
    const all = [options.allowOnce, options.allowAlways, options.rejectOnce, options.rejectAlways];
    expect(pickPermissionOption(all, "allow-once")).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(pickPermissionOption(all, "allow-always")).toEqual({
      outcome: { outcome: "selected", optionId: "always" },
    });
    expect(pickPermissionOption(all, "deny")).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    // A timeout or no route to an approver is a refusal.
    expect(pickPermissionOption(all, null)).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    // Without the exact kind, the nearest one stands in; without any, the request is cancelled.
    expect(pickPermissionOption([options.allowAlways, options.rejectOnce], "allow-once")).toEqual({
      outcome: { outcome: "selected", optionId: "always" },
    });
    expect(pickPermissionOption([options.allowOnce], "deny")).toEqual({
      outcome: { outcome: "cancelled" },
    });
  });
});

describe("createApprovalPermissionHandler", () => {
  const context = { signal: new AbortController().signal };

  it("asks the operator through the approval chain and answers agy with the operator's decision", async () => {
    const ask = vi.fn(async () => "allow-once" as const);
    const handler = createApprovalPermissionHandler({ ask });
    const decision = await handler(runCommand, context, {
      sessionKey: "agent:main:main",
      agentId: "main",
    });
    expect(decision).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(ask).toHaveBeenCalledWith({
      pluginId: undefined,
      title: "Run a command",
      description: "rm -rf build",
      severity: "warning",
      toolName: "execute",
      toolCallId: "tc-1",
      agentId: "main",
      sessionKey: "agent:main:main",
    });
  });

  it("refuses when the chain times out, has no approver, or fails — and still asks about a plan", async () => {
    const refusing = createApprovalPermissionHandler({ ask: async () => null });
    expect(await refusing(runCommand, context, {})).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    const failing = createApprovalPermissionHandler({
      ask: async () => {
        throw new Error("gateway down");
      },
    });
    expect(await failing(runCommand, context, {})).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });

    const ask = vi.fn(async () => "deny" as const);
    const handler = createApprovalPermissionHandler({ ask });
    expect(await handler(continuePlan, context, {})).toEqual({
      outcome: { outcome: "selected", optionId: "no" },
    });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("under full access answers an ordinary tool call itself, but never a plan, a question, or an option that carries a warning", async () => {
    const ask = vi.fn(async () => "deny" as const);
    const handler = createApprovalPermissionHandler({ ask, fullAccess: true });
    expect(await handler(runCommand, context, {})).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(ask).not.toHaveBeenCalled();

    expect(await handler(continuePlan, context, {})).toEqual({
      outcome: { outcome: "selected", optionId: "no" },
    });
    expect(ask).toHaveBeenCalledTimes(1);

    const warned = {
      sessionId: "s-1",
      toolCall: { ...runCommand.toolCall, toolCallId: "tc-9" },
      options: [
        { optionId: "force", name: "Force delete (irreversible)", kind: "allow_once" as const },
        options.rejectOnce,
      ],
    };
    expect(await handler(warned, context, {})).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ severity: "critical" }));
  });
});
