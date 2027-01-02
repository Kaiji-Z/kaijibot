import { describe, expect, it, vi } from "vitest";
import type { AgentMessage } from "../../agent-engine/types.js";
import { postTurnWords } from "../../agents/pi-embedded-runner/run/attempt.post-turn-words.js";
import type { KaijiBotConfig } from "../../config/types.kaijibot.js";
import type { Fragment } from "../insight/fragment-types.js";
import { buildModePromptSection } from "../mode-router.js";
import { createDefaultPersona } from "../persona/store.js";
import type { ExtractionResult } from "../persona/types.js";
import {
  cleanAfterTurnWords,
  fireAfterTurn,
  isWriteBackTurn,
  type AfterTurnDeps,
  type AfterTurnRecord,
} from "./after-turn.js";

/**
 * What a turn that is over teaches the cognitive layer — through one entry, whichever backend
 * answered. The LLM calls and the stores are injected; the rules between them are the entry's.
 */

const cfg = { cognitive: { enabled: true } } as unknown as KaijiBotConfig;

const USER_WORDS = "我最近在学尤克里里，每周练两次";
const ASSISTANT_WORDS = "尤克里里很适合入门，先练 C 和弦。";

const SENDER_BLOCK = [
  "Sender (untrusted metadata):",
  "```json",
  "{",
  '  "label": "KaijiBot Control UI (operator)"',
  '  "id": "operator"',
  "}",
  "```",
].join("\n");

/** Six tool calls: the default threshold a turn needs to raise an evolution signal. */
const SIX = ["read_file", "grep", "write", "edit", "exec", "web_search"];

function record(overrides: Partial<AfterTurnRecord> = {}): AfterTurnRecord {
  return {
    sessionKey: "agent:main:main",
    agentId: "main",
    senderId: "ou_lab",
    trigger: "user",
    userText: USER_WORDS,
    assistantText: ASSISTANT_WORDS,
    toolCalls: [],
    config: cfg,
    started: 1_000,
    ...overrides,
  };
}

function emptyExtraction(): ExtractionResult {
  return { attributes: [], domains: [], recentFocus: [] };
}

type FakeCalls = {
  extract: Array<{ userText: string; assistantText: string }>;
  fragments: Array<{ userText: string; assistantText: string }>;
  added: unknown[];
  personaUpdates: number;
  signals: Array<{ toolNames: string[]; sessionKey: string; trigger: string | undefined }>;
};

function fakeDeps(overrides: Partial<AfterTurnDeps> = {}): AfterTurnDeps & { calls: FakeCalls } {
  const calls: FakeCalls = {
    extract: [],
    fragments: [],
    added: [],
    personaUpdates: 0,
    signals: [],
  };
  let persona = createDefaultPersona();
  return {
    calls,
    async extractFromMessageLLM(input) {
      calls.extract.push({ userText: input.userText, assistantText: input.assistantText });
      return emptyExtraction();
    },
    personaStore: () => ({
      async loadOrCreate() {
        return persona;
      },
      async update(_agentId, _userId, mutator) {
        calls.personaUpdates += 1;
        persona = await mutator(persona);
        return persona;
      },
    }),
    async collectFragments(input) {
      calls.fragments.push({ userText: input.userText, assistantText: input.assistantText });
      return [
        {
          id: "frag-1",
          userId: "",
          createdAt: 1,
          expiresAt: 2,
          kind: "methodological_habit",
          evidence: "每周练两次",
          domains: ["尤克里里"],
          structuralTag: "频率",
          strength: 0.5,
        } satisfies Fragment,
      ];
    },
    fragmentStore: () => ({
      async addFragment(_agentId, _userId, fragment) {
        calls.added.push(fragment);
      },
    }),
    async evaluateHardTrigger(input) {
      calls.signals.push({
        toolNames: (input.toolMetas ?? []).map((meta) => meta.toolName ?? ""),
        sessionKey: input.sessionKey,
        trigger: input.trigger,
      });
    },
    ...overrides,
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe("after-turn write-back", () => {
  it("hands the turn's user and assistant words to the extractor, the persona store and the fragments", async () => {
    const deps = fakeDeps();

    fireAfterTurn(record(), deps);
    await settle();

    expect(deps.calls.extract).toEqual([{ userText: USER_WORDS, assistantText: ASSISTANT_WORDS }]);
    expect(deps.calls.personaUpdates).toBe(1);
    expect(deps.calls.fragments).toEqual([
      { userText: USER_WORDS, assistantText: ASSISTANT_WORDS },
    ]);
    expect(deps.calls.added).toHaveLength(1);
  });

  it("cleans the words by the embedded loop's rule: a stored turn is the user's own words, 2,000 characters from the end", () => {
    // The order `withContextPrefix` lays out: the sender block, the mode section, then the body.
    const stored = [
      SENDER_BLOCK,
      buildModePromptSection("hybrid"),
      `[Tue 2026-12-29 09:03 GMT+8] ${USER_WORDS}`,
    ].join("\n\n");
    expect(cleanAfterTurnWords(stored, ASSISTANT_WORDS)).toEqual({
      userText: USER_WORDS,
      assistantText: ASSISTANT_WORDS,
    });
    // What the embedded loop's own cleaner gives for the same turn.
    expect(cleanAfterTurnWords(stored, ASSISTANT_WORDS)).toEqual(
      postTurnWords([
        { role: "user", content: stored },
        { role: "assistant", content: [{ type: "text", text: ASSISTANT_WORDS }] },
      ] as unknown as AgentMessage[]),
    );
    const long = `前${"长".repeat(2500)}后`;
    const cleaned = cleanAfterTurnWords(long, "答").userText;
    expect(cleaned).toHaveLength(2000);
    expect(cleaned.endsWith("后")).toBe(true);
  });

  it("reads a person's turn only — a heartbeat's, a cron's or a memory run's words are the system's", () => {
    expect(isWriteBackTurn("user")).toBe(true);
    expect(isWriteBackTurn("manual")).toBe(true);
    expect(isWriteBackTurn("heartbeat")).toBe(false);
    expect(isWriteBackTurn("cron")).toBe(false);
    expect(isWriteBackTurn(undefined)).toBe(false);
  });

  it("does not read a heartbeat's turn, and still lets the evolution signal judge its tool calls", async () => {
    const deps = fakeDeps();

    fireAfterTurn(
      record({
        trigger: "heartbeat",
        toolCalls: SIX.map((toolName) => ({ toolName })),
      }),
      deps,
    );
    await settle();

    expect(deps.calls.extract).toEqual([]);
    expect(deps.calls.personaUpdates).toBe(0);
    expect(deps.calls.added).toEqual([]);
    // The hard trigger keeps its own rule on the trigger; the entry hands the turn over.
    expect(deps.calls.signals).toEqual([
      {
        toolNames: SIX,
        sessionKey: "agent:main:main",
        trigger: "heartbeat",
      },
    ]);
  });

  it("writes no persona for a turn nobody is behind (no sender), and names who spoke otherwise", async () => {
    const withoutSender = fakeDeps();
    fireAfterTurn(
      record({
        senderId: undefined,
        toolCalls: SIX.map((toolName) => ({ toolName })),
      }),
      withoutSender,
    );
    await settle();
    expect(withoutSender.calls.extract).toEqual([]);
    expect(withoutSender.calls.personaUpdates).toBe(0);
    expect(withoutSender.calls.added).toEqual([]);
    expect(withoutSender.calls.signals).toHaveLength(1);

    const update = vi.fn();
    const deps = fakeDeps({
      personaStore: () => ({
        loadOrCreate: async () => createDefaultPersona(),
        update,
      }),
    });
    fireAfterTurn(record(), deps);
    await settle();
    expect(update).toHaveBeenCalledWith("main", "ou_lab", expect.any(Function));
  });

  it("signals evolution only for a turn that reaches the tool-call threshold, by name", async () => {
    // Six since 2027-01-02 (cognitive.evolution.minToolCalls; three until then): the entry's own
    // look and the hard trigger read the same threshold, so a turn below it costs nothing.
    const below = fakeDeps();
    fireAfterTurn(record({ toolCalls: ["a", "b"].map((toolName) => ({ toolName })) }), below);
    fireAfterTurn(
      record({ toolCalls: ["a", "b", "c", "d", "e"].map((toolName) => ({ toolName })) }),
      below,
    );
    await settle();
    expect(below.calls.signals).toEqual([]);

    const six = fakeDeps();
    fireAfterTurn(record({ toolCalls: SIX.map((toolName) => ({ toolName })) }), six);
    await settle();
    expect(six.calls.signals).toEqual([
      { toolNames: SIX, sessionKey: "agent:main:main", trigger: "user" },
    ]);
  });

  it("reads the threshold the turn's own config names", async () => {
    const lowered = fakeDeps();
    fireAfterTurn(
      record({
        toolCalls: ["a", "b", "c"].map((toolName) => ({ toolName })),
        config: { cognitive: { evolution: { minToolCalls: 3 } } } as KaijiBotConfig,
      }),
      lowered,
    );
    await settle();
    expect(lowered.calls.signals).toHaveLength(1);

    const raised = fakeDeps();
    fireAfterTurn(
      record({
        toolCalls: SIX.map((toolName) => ({ toolName })),
        config: { cognitive: { evolution: { minToolCalls: 10 } } } as KaijiBotConfig,
      }),
      raised,
    );
    await settle();
    expect(raised.calls.signals).toEqual([]);
  });

  it("never holds the reply and never throws: a failed write-back is logged, and the evolution signal still goes", async () => {
    const deps = fakeDeps({
      extractFromMessageLLM: vi.fn(async () => {
        throw new Error("model down");
      }),
    });

    expect(() =>
      fireAfterTurn(record({ toolCalls: SIX.map((toolName) => ({ toolName })) }), deps),
    ).not.toThrow();
    await settle();

    expect(deps.calls.signals).toHaveLength(1);
  });
});
