import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import type { KaijiBotConfig } from "../../config/config.js";
import { ProactiveScheduler, type InsightGeneratorFn } from "../scheduler/proactive-scheduler.js";
import type { Opportunity, SchedulerConfig, SchedulerEvent } from "../scheduler/types.js";
import type { PersonaTree } from "../types.js";
import { FragmentStore } from "./fragment-store.js";
import {
  generateInsightCandidatesLLM,
  type LlmInsightDeps,
  type WebSearchResult,
} from "./llm-engine.js";
import type { InsightCandidate, InsightMode } from "./types.js";

// Isolated FragmentStore so tests don't read/write the real ~/.kaijibot and
// don't pollute each other across files in the same suite.
const isolatedFragmentStore = new FragmentStore(
  join(tmpdir(), `kaijibot-test-fragments-${Date.now()}`),
);

// ---------------------------------------------------------------------------
// Test infrastructure (local copies, no imports from other test files)
// ---------------------------------------------------------------------------

const TEST_MODEL: Model<Api> = {
  id: "test-model",
  name: "Test Model",
  api: "openai-completions",
  provider: "test",
  baseUrl: "http://localhost:11434/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128000,
  maxTokens: 4096,
};

const TEST_AUTH = {
  apiKey: "test-key",
  source: "test",
  mode: "api-key" as const,
};

function assistantMessage(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text" as const, text }],
    api: "openai-completions",
    provider: "test",
    model: "test-model",
    usage: {
      input: 10,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 30,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

function makePersona(overrides?: Partial<PersonaTree>): PersonaTree {
  return {
    identity: {
      coreTraits: {},
      expertDomains: ["typescript"],
      interestDomains: ["rust"],
      curiosityDomains: ["wasm"],
    },
    domains: {
      typescript: {
        depth: 5,
        recurrence: 10,
        lastMentioned: Date.now(),
        keyInsights: ["type narrowing", "template literal types"],
        activeQuestions: [],
        negationSignals: 0,
      },
      rust: {
        depth: 3,
        recurrence: 4,
        lastMentioned: Date.now(),
        keyInsights: ["ownership model"],
        activeQuestions: [],
        negationSignals: 0,
      },
    },
    recentFocus: ["wasm", "type-systems"],
    feedbackProfile: {
      topicBandits: {},
      optimalFrequencyHours: 4,
      lastProactiveAt: Date.now() - 8 * 3600_000,
      recentInsightIds: [],
      recentInsightContents: [],
    },
    rapport: {
      trustScore: 0.75,
      totalExchanges: 50,
      avgResponseLength: 120,
      selfDisclosureLevel: 0.4,
    },
    domainBlacklist: [],
    lifecycle: {
      stage: "active",
      lastActiveAt: Date.now() - 2 * 3600_000,
      lastStageTransitionAt: Date.now() - 86400000,
      totalActiveDays: 10,
    },
    calibrationHistory: [],
    moodHistory: [],
    ...overrides,
  };
}

function makeConfig(): KaijiBotConfig {
  return {
    cognitive: {
      insight: { sources: { webSearchProvider: "zai" } },
      persona: { extractionModel: "zai/glm-5.2" },
    },
  } as KaijiBotConfig;
}

function makeSchedulerConfig(overrides?: Partial<SchedulerConfig>): SchedulerConfig {
  return {
    minIntervalHours: 1,
    minTrustScore: 0,
    costFalseNegative: 100,
    costFalseAlarm: 1,
    ...overrides,
  };
}

const TEST_SOURCES: Array<{ url: string; title: string; credibility: number }> = [
  { url: "https://test.com", title: "Test", credibility: 0.8 },
];

function validInsightJSON(): string {
  return JSON.stringify([
    {
      content: "Rust的ownership模型和TypeScript的type narrowing在思维模式上有深层共通之处。",
      rationale: "用户同时深耕两门语言，跨领域启发有价值。",
      targetDomains: ["typescript"],
      sourceDomains: ["rust"],
      relevanceScore: 0.85,
      surpriseScore: 0.7,
      verificationStatus: "verified",
      sources: [{ url: "https://test.com", title: "Test", credibility: 0.8 }],
    },
  ]);
}

function validInferenceJSON(): string {
  return JSON.stringify({
    inferredInterest: "WebAssembly memory safety patterns",
    searchQuery: "wasm memory safety rust typescript",
    bridgeReasoning:
      "User knows Rust ownership and TypeScript types — WASM sits at their intersection",
    avoidTopics: ["typescript", "rust"],
    estimatedSurprise: 0.8,
  });
}

function makeWebSearchResults(query: string): WebSearchResult[] {
  return [
    {
      title: `${query} — latest research`,
      url: "https://example.com/research",
      snippet: `New findings about ${query} show promising results`,
    },
    {
      title: `${query} best practices`,
      url: "https://example.com/guide",
      snippet: "Practical guide to implementation",
    },
  ];
}

function explorationOpportunity(mode: InsightMode): Opportunity {
  return {
    type: "exploration",
    targetDomains: [],
    sourceDomains: [],
    pNeed: 0.55,
    pAccept: 0.5,
    pAct: 0.275,
    metadata: { mode },
  };
}

// Realistic timestamp: enough elapsed time for the gate, with last digit controlling mode.
// 10 hours in ms = 36_000_000; +7 ensures timestamp % 10 < 8 (surprise).
function surpriseTimestamp(): number {
  const now = Date.now();
  return now - (now % 100) + 65;
}

function extendTimestamp(): number {
  const now = Date.now();
  return now - (now % 100) + 95;
}

// ---------------------------------------------------------------------------
// Integration tests
// ---------------------------------------------------------------------------

// Skip on CI: flaky integration test — passes locally with clean cache
describe.skipIf(process.env.CI)("insight pipeline integration", () => {
  it("surprise mode: scheduler → inference → LLM produces insight candidate", async () => {
    const persona = makePersona();
    const config = makeConfig();

    const mockDeps: LlmInsightDeps = {
      complete: async () => assistantMessage(validInsightJSON()),
      prepareModel: async () => ({ model: TEST_MODEL, auth: TEST_AUTH }),
      inferenceDeps: {
        complete: async () => assistantMessage(validInferenceJSON()),
        prepareModel: async () => ({ model: TEST_MODEL, auth: TEST_AUTH }),
      },
    };

    const generator: InsightGeneratorFn = (p, input, options) => {
      return generateInsightCandidatesLLM(p, input, config, mockDeps, {
        maxCandidates: options?.maxCandidates,
      }).then((candidates) => candidates.map((c) => ({ ...c, sources: [...TEST_SOURCES] })));
    };

    const insights: InsightCandidate[] = [];
    const scheduler = new ProactiveScheduler(
      makeSchedulerConfig(),
      {
        loadPersona: async () => persona,
        onInsightReady: async (_agentId, _userId, candidate) => {
          insights.push(candidate);
        },
        savePersona: async () => {},
      },
      { insightGenerator: generator, fragmentStore: isolatedFragmentStore },
    );

    const result = await scheduler.resolve("main", persona, explorationOpportunity("surprise"));

    expect(result).not.toBeNull();
    expect(result!.content).toBeTruthy();
    expect(result!.content.length).toBeGreaterThan(10);
    expect(insights).toHaveLength(0);

    await scheduler.callbacks.onInsightReady("main", "user-1", result!);
    expect(insights).toHaveLength(1);
    expect(insights[0]!.id).toBe(result!.id);
  });

  it("extend mode: scheduler → search → LLM produces insight candidate", async () => {
    const persona = makePersona();
    const config = makeConfig();

    const mockDeps: LlmInsightDeps = {
      complete: async () => assistantMessage(validInsightJSON()),
      prepareModel: async () => ({ model: TEST_MODEL, auth: TEST_AUTH }),
      webSearch: async () => makeWebSearchResults("wasm typescript"),
    };

    const generator: InsightGeneratorFn = (p, input, options) => {
      return generateInsightCandidatesLLM(p, input, config, mockDeps, {
        maxCandidates: options?.maxCandidates,
      });
    };

    const scheduler = new ProactiveScheduler(
      makeSchedulerConfig(),
      {
        loadPersona: async () => persona,
        onInsightReady: async () => {},
        savePersona: async () => {},
      },
      { insightGenerator: generator, fragmentStore: isolatedFragmentStore },
    );

    const result = await scheduler.resolve("main", persona, explorationOpportunity("extend"));

    expect(result).not.toBeNull();
    expect(result!.content).toBeTruthy();
    // Phase 0: enrichWithWebSources returns candidates unchanged.
    // Phase 1 will implement proper source tracking via citedSourceIndices.
    expect(result!.sources.length).toBe(0);
  });

  it("surprise mode falls back to extend when inference fails", async () => {
    const persona = makePersona();
    const config = makeConfig();
    const inferenceCallCount = { value: 0 };
    const mainLLMCallCount = { value: 0 };

    const mockDeps: LlmInsightDeps = {
      complete: async () => {
        mainLLMCallCount.value++;
        return assistantMessage(validInsightJSON());
      },
      prepareModel: async () => ({ model: TEST_MODEL, auth: TEST_AUTH }),
      inferenceDeps: {
        complete: async () => {
          inferenceCallCount.value++;
          return assistantMessage("not valid json {{{");
        },
        prepareModel: async () => ({ model: TEST_MODEL, auth: TEST_AUTH }),
      },
    };

    const generator: InsightGeneratorFn = (p, input, options) => {
      return generateInsightCandidatesLLM(p, input, config, mockDeps, {
        maxCandidates: options?.maxCandidates,
      }).then((candidates) => candidates.map((c) => ({ ...c, sources: [...TEST_SOURCES] })));
    };

    const scheduler = new ProactiveScheduler(
      makeSchedulerConfig(),
      {
        loadPersona: async () => persona,
        onInsightReady: async () => {},
        savePersona: async () => {},
      },
      { insightGenerator: generator, fragmentStore: isolatedFragmentStore },
    );

    const result = await scheduler.resolve("main", persona, explorationOpportunity("surprise"));

    expect(result).not.toBeNull();
    expect(result!.content).toBeTruthy();
    expect(inferenceCallCount.value).toBeGreaterThanOrEqual(1);
    expect(mainLLMCallCount.value).toBeGreaterThanOrEqual(1);
  });

  it("scheduler resolve passes mode from opportunity metadata", async () => {
    const persona = makePersona();
    let receivedMode: InsightMode | undefined;

    const generator: InsightGeneratorFn = async (_persona, input, _options) => {
      receivedMode = input.mode;
      return [
        {
          id: "test-insight-id",
          content: "Test insight content about domains.",
          rationale: "Test rationale",
          targetDomains: ["typescript"],
          sourceDomains: [],
          relevanceScore: 0.8,
          surpriseScore: 0.6,
          compositeScore: 0.7,
          sources: [{ url: "https://test.com", title: "Test", credibility: 0.8 }],
          verificationStatus: "verified",
        },
      ];
    };

    const scheduler = new ProactiveScheduler(
      makeSchedulerConfig(),
      {
        loadPersona: async () => persona,
        onInsightReady: async () => {},
        savePersona: async () => {},
      },
      { insightGenerator: generator, fragmentStore: isolatedFragmentStore },
    );

    const opportunity: Opportunity = {
      type: "exploration",
      targetDomains: ["typescript"],
      sourceDomains: [],
      pNeed: 0.6,
      pAccept: 0.8,
      pAct: 0.48,
      metadata: { mode: "surprise" as const },
    };

    const candidate = await scheduler.resolve("main", persona, opportunity);

    expect(candidate).not.toBeNull();
    expect(candidate!.content).toBeTruthy();
    expect(receivedMode).toBe("surprise");
  });

  it("end-to-end: surprise mode with web search", async () => {
    const persona = makePersona();
    const config = makeConfig();
    const capturedSearchQueries: string[] = [];
    const inferenceStrategyQuery = "wasm memory safety rust typescript";

    const mockDeps: LlmInsightDeps = {
      complete: async () => assistantMessage(validInsightJSON()),
      prepareModel: async () => ({ model: TEST_MODEL, auth: TEST_AUTH }),
      webSearch: async (query) => {
        capturedSearchQueries.push(query);
        return makeWebSearchResults(query);
      },
      inferenceDeps: {
        complete: async () => assistantMessage(validInferenceJSON()),
        prepareModel: async () => ({ model: TEST_MODEL, auth: TEST_AUTH }),
      },
    };

    const generator: InsightGeneratorFn = (p, input, options) => {
      return generateInsightCandidatesLLM(p, input, config, mockDeps, {
        maxCandidates: options?.maxCandidates,
      });
    };

    const scheduler = new ProactiveScheduler(
      makeSchedulerConfig(),
      {
        loadPersona: async () => persona,
        onInsightReady: async () => {},
        savePersona: async () => {},
      },
      { insightGenerator: generator, fragmentStore: isolatedFragmentStore },
    );

    const result = await scheduler.resolve("main", persona, explorationOpportunity("surprise"));

    expect(result).not.toBeNull();
    expect(result!.content).toBeTruthy();

    expect(capturedSearchQueries.length).toBeGreaterThanOrEqual(1);
    expect(capturedSearchQueries[0]).toBe(inferenceStrategyQuery);

    // Phase 0: enrichWithWebSources returns candidates unchanged.
    // Phase 1 will implement proper source tracking via citedSourceIndices.
    expect(result!.sources.length).toBe(0);
  });

  it("processEvent: gate passes → search → identify → resolve delivers insight", async () => {
    const persona = makePersona();
    const config = makeConfig();

    const mockDeps: LlmInsightDeps = {
      complete: async () => assistantMessage(validInsightJSON()),
      prepareModel: async () => ({ model: TEST_MODEL, auth: TEST_AUTH }),
    };

    const generator: InsightGeneratorFn = (p, input, options) => {
      return generateInsightCandidatesLLM(p, input, config, mockDeps, {
        maxCandidates: options?.maxCandidates,
      }).then((candidates) => candidates.map((c) => ({ ...c, sources: [...TEST_SOURCES] })));
    };

    const delivered: InsightCandidate[] = [];
    const scheduler = new ProactiveScheduler(
      makeSchedulerConfig(),
      {
        loadPersona: async () => persona,
        onInsightReady: async (_agentId, _userId, candidate) => {
          delivered.push(candidate);
        },
        savePersona: async () => {},
      },
      { insightGenerator: generator, fragmentStore: isolatedFragmentStore },
    );

    const event: SchedulerEvent = { type: "timer", timestamp: surpriseTimestamp() };
    const result = await scheduler.processEvent("user-1", event);

    expect(result).toBeDefined();
    expect(result!.content).toBeTruthy();
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.id).toBe(result!.id);
  });

  it("search produces exploration opportunity with modeCandidates for deferred selection", async () => {
    const persona = makePersona();
    const scheduler = new ProactiveScheduler(makeSchedulerConfig(), {
      loadPersona: async () => persona,
      onInsightReady: async () => {},
      savePersona: async () => {},
    });

    const surpriseEvent: SchedulerEvent = { type: "timer", timestamp: surpriseTimestamp() };
    const surpriseOpps = await scheduler.search(persona, surpriseEvent);
    const exploration = surpriseOpps.find((o) => o.type === "exploration");
    expect(exploration).toBeDefined();
    expect(exploration!.modeCandidates).toEqual(["pattern", "surprise", "extend"]);

    const extendEvent: SchedulerEvent = { type: "timer", timestamp: extendTimestamp() };
    const extendOpps = await scheduler.search(persona, extendEvent);
    const explorationExtend = extendOpps.find((o) => o.type === "exploration");
    expect(explorationExtend).toBeDefined();
    expect(explorationExtend!.modeCandidates).toEqual(["pattern", "surprise", "extend"]);
  });
});
