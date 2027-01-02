import { beforeEach, describe, expect, it, vi } from "vitest";

const mockEnqueue = vi.fn().mockReturnValue(true);
vi.mock("../../infra/system-events.js", () => ({
  enqueueSystemEvent: mockEnqueue,
}));

const mockHeartbeat = vi.fn();
vi.mock("../../infra/heartbeat-wake.js", () => ({
  requestHeartbeatNow: mockHeartbeat,
}));

// The machine gate is a count of tool calls and nothing else: a turn that reaches the threshold
// raises a signal, and the Agent decides in the heartbeat that follows whether a skill is worth
// it. The operator moved the threshold from 3 to 6 on 2027-01-02 (three fired on nearly every
// substantive answer) and made it a config key, so it can be tuned without a release.

/** `n` tool calls over as many as six distinct tools. */
const calls = (n: number) =>
  Array.from({ length: n }, (_, index) => ({ toolName: "abcdef"[index % 6] }));

const params = (toolCount: number) => ({
  toolMetas: calls(toolCount),
  sessionKey: "agent:main:feishu:direct:ou_test",
  trigger: "user",
  senderId: "ou_test",
  started: Date.now() - 5000,
});

describe("evaluateHardTrigger", () => {
  beforeEach(() => vi.clearAllMocks());

  it("enqueues evolution signal and requests heartbeat once a turn reaches six tool calls", async () => {
    const { evaluateHardTrigger } = await import("./hard-trigger.js");

    await evaluateHardTrigger(params(7));

    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    const [signalText, opts] = mockEnqueue.mock.calls[0];
    expect(signalText).toContain("[Evolution Signal]");
    expect(signalText).toContain("7 次工具调用");
    expect(opts.sessionKey).toBe("agent:main:feishu:direct:ou_test");

    expect(mockHeartbeat).toHaveBeenCalledTimes(1);
    expect(mockHeartbeat.mock.calls[0][0].reason).toBe("cognitive-evolution");
    expect(mockHeartbeat.mock.calls[0][0].sessionKey).toBe("agent:main:feishu:direct:ou_test");
  });

  it("raises no signal below six tool calls — three used to be enough", async () => {
    const { evaluateHardTrigger } = await import("./hard-trigger.js");

    await evaluateHardTrigger(params(3));
    await evaluateHardTrigger(params(5));

    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(mockHeartbeat).not.toHaveBeenCalled();
  });

  it("reads the threshold from cognitive.evolution.minToolCalls", async () => {
    const { evaluateHardTrigger } = await import("./hard-trigger.js");
    const { DEFAULT_EVOLUTION_MIN_TOOL_CALLS } = await import("./min-tool-calls.js");

    await evaluateHardTrigger({
      ...params(3),
      config: { cognitive: { evolution: { minToolCalls: 3 } } },
    });
    await evaluateHardTrigger({
      ...params(6),
      config: { cognitive: { evolution: { minToolCalls: 10 } } },
    });
    await evaluateHardTrigger({
      ...params(1),
      config: { cognitive: { evolution: { minToolCalls: 1 } } },
    });

    expect(mockEnqueue).toHaveBeenCalledTimes(2);
    expect(mockEnqueue.mock.calls[0][0] as string).toContain("3 次工具调用");
    expect(mockEnqueue.mock.calls[1][0] as string).toContain("1 次工具调用");
    expect(DEFAULT_EVOLUTION_MIN_TOOL_CALLS).toBe(6);
  });

  it("falls back to six when the configured threshold is not a usable integer", async () => {
    const { resolveEvolutionMinToolCalls } = await import("./min-tool-calls.js");

    expect(resolveEvolutionMinToolCalls(undefined)).toBe(6);
    expect(resolveEvolutionMinToolCalls({} as never)).toBe(6);
    expect(
      resolveEvolutionMinToolCalls({ cognitive: { evolution: { minToolCalls: 0 } } } as never),
    ).toBe(6);
    expect(
      resolveEvolutionMinToolCalls({ cognitive: { evolution: { minToolCalls: -2 } } } as never),
    ).toBe(6);
    expect(
      resolveEvolutionMinToolCalls({ cognitive: { evolution: { minToolCalls: 2.5 } } } as never),
    ).toBe(6);
    expect(
      resolveEvolutionMinToolCalls({ cognitive: { evolution: { minToolCalls: 4 } } } as never),
    ).toBe(4);
  });

  it("routes signal to original session, not heartbeat session", async () => {
    const { evaluateHardTrigger } = await import("./hard-trigger.js");

    await evaluateHardTrigger(params(6));

    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    expect(mockEnqueue.mock.calls[0][1].sessionKey).toBe("agent:main:feishu:direct:ou_test");
    expect(mockHeartbeat.mock.calls[0][0].sessionKey).toBe("agent:main:feishu:direct:ou_test");
  });

  it("skips when trigger is not user/manual/undefined", async () => {
    const { evaluateHardTrigger } = await import("./hard-trigger.js");

    await evaluateHardTrigger({ ...params(6), trigger: "heartbeat", started: Date.now() });

    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(mockHeartbeat).not.toHaveBeenCalled();
  });

  it("skips when the cognitive layer or evolution is disabled", async () => {
    const { evaluateHardTrigger } = await import("./hard-trigger.js");
    const base = params(6);

    // The evolution tools are not registered while the feature is off, so the
    // signal would only buy an extra heartbeat turn that cannot act on it.
    await evaluateHardTrigger({ ...base, config: { cognitive: { enabled: false } } });
    await evaluateHardTrigger({
      ...base,
      config: { cognitive: { evolution: { enabled: false } } },
    });

    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(mockHeartbeat).not.toHaveBeenCalled();
  });

  it("signal text includes stats but not tool sequence", async () => {
    const { evaluateHardTrigger } = await import("./hard-trigger.js");

    await evaluateHardTrigger({
      ...params(6),
      toolMetas: [
        { toolName: "web_search" },
        { toolName: "read_file" },
        { toolName: "web_search" },
        { toolName: "read_file" },
        { toolName: "web_search" },
        { toolName: "read_file" },
      ],
      started: Date.now() - 3000,
    });

    const signalText = mockEnqueue.mock.calls[0][0] as string;
    expect(signalText).toContain("6 次工具调用");
    expect(signalText).toContain("2 种");
    expect(signalText).toContain("evaluate_skill_evolution");
    expect(signalText).not.toContain("web_search, read_file, web_search");
  });

  it("signal text includes guidance for user review", async () => {
    const { evaluateHardTrigger } = await import("./hard-trigger.js");

    await evaluateHardTrigger({ ...params(6), started: Date.now() - 2000 });

    const signalText = mockEnqueue.mock.calls[0][0] as string;
    expect(signalText).toContain("生成技能草稿");
    expect(signalText).toContain("让用户审核");
    expect(signalText).toContain("改进已有技能");
  });

  it("signal includes existing skills when configDir has skills", async () => {
    const { evaluateHardTrigger } = await import("./hard-trigger.js");
    const { SkillPersistenceWriter } = await import("./skill-writer.js");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");

    const tempDir = mkdtempSync(join(tmpdir(), "kaijibot-trigger-skills-test-"));
    try {
      const writer = new SkillPersistenceWriter(tempDir);
      await writer.writeSkill({
        name: "existing-skill",
        description: "An existing skill",
        triggerPhrases: ["test"],
        bodyMarkdown: "# Test",
      });

      await evaluateHardTrigger({ ...params(6), configDir: tempDir });

      expect(mockEnqueue).toHaveBeenCalledTimes(1);
      const signalText = mockEnqueue.mock.calls[0][0] as string;
      expect(signalText).toContain("已有技能：");
      expect(signalText).toContain("existing-skill");
      expect(signalText).toContain("An existing skill");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("signal works without configDir (backward compat)", async () => {
    const { evaluateHardTrigger } = await import("./hard-trigger.js");

    await evaluateHardTrigger({ ...params(6), started: Date.now() - 1000 });

    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    const signalText = mockEnqueue.mock.calls[0][0] as string;
    expect(signalText).not.toContain("已有技能：");
  });
});
