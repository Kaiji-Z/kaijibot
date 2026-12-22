// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=cognitive"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { CognitiveSection } from "./CognitiveSection.tsx";

// T5.3 acceptance for 系统 › 认知: with cognitive disabled, every one of the four sub-tabs
// shows the same explainer card (UNAVAILABLE + the enable hint); with it enabled, the persona
// detail blocks render from the persona tree, insight feedback goes out as
// cognitive.insights.feedback and reloads the list, evolution shows records + audit, and
// corrections uses its own corrections.users picker. Clicks answer follow-up frames inside
// the wait (a click's request chain only proceeds when the rig responds).

const personaTree = () => ({
  identity: {
    displayName: "Alice",
    primaryLanguage: "zh",
    communicationStyle: {
      formality: "formal",
      verbosity: "concise",
      technicalLevel: "expert",
      preferredLanguage: "zh",
    },
    expertDomains: ["rust", "agents"],
  },
  domains: {
    rust: {
      depth: 3,
      recurrence: 5,
      lastMentioned: 1_700_000_000_000,
      keyInsights: ["a", "b", "c", "d"],
      phase: "stable",
    },
  },
  recentFocus: ["rust tooling"],
  rapport: {
    trustScore: 0.8,
    totalExchanges: 42,
    avgResponseLength: 120,
    selfDisclosureLevel: 0.3,
  },
  lifecycle: { stage: "active", lastActiveAt: 1_700_000_000_000, totalActiveDays: 12 },
});

let insightFeedback: string | null = null;

const enabledResponders = (): Record<string, Responder> => ({
  "cognitive.persona.list": () => ({
    agents: [
      {
        agentId: "main",
        users: [{ userId: "ou_alice", displayName: "Alice", domainCount: 1, trustScore: 0.8 }],
      },
    ],
  }),
  "cognitive.persona.detail": () => personaTree(),
  "cognitive.insights.list": () => ({
    insights: [
      {
        id: "i1",
        content: "You keep circling back to rust tooling.",
        resolvedMode: "pattern",
        generatedAt: 1_700_000_000_000,
        feedback: insightFeedback,
      },
    ],
  }),
  "cognitive.insights.feedback": (params) => {
    insightFeedback = String(params?.feedback ?? "neutral");
    return { ok: true };
  },
  // The stored shapes, verbatim from the gateway: an `EvolutionRecord` keeps the task under
  // `candidate` and the drafted skill under `draft` (src/cognitive/evolution/types.ts); an
  // `AuditEntry` has `target` and `timestamp` (src/cognitive/evolution/audit-log.ts). The
  // fixture used to carry the names the page wrongly read.
  "cognitive.evolution.list": () => ({
    records: [
      {
        id: "r1",
        userId: "ou_alice",
        candidate: {
          taskSummary: "Deployed the site and rolled one release back",
          toolCalls: ["exec", "exec", "exec"],
          uniqueToolCount: 1,
          reasoningTurns: 4,
          durationMs: 80_000,
          domain: "devops",
        },
        draft: {
          name: "deploy-helper",
          description: "Create a deploy skill.",
          triggerPhrases: ["deploy the site"],
          bodyMarkdown: "# deploy",
        },
        userResponse: "accepted",
        savedSkillPath: "/skills/deploy-helper/SKILL.md",
        timestamp: 1_700_000_000_000,
      },
      {
        id: "r2",
        userId: "ou_alice",
        candidate: {
          taskSummary: "Answered where the config lives",
          toolCalls: ["read"],
          uniqueToolCount: 1,
          reasoningTurns: 1,
          durationMs: 2_000,
          domain: "general",
        },
        timestamp: 1_700_000_100_000,
      },
    ],
  }),
  "cognitive.evolution.audit": () => ({
    entries: [
      {
        id: "e1",
        timestamp: 1_700_000_000_000,
        operation: "skill_created",
        actor: "agent:main",
        target: "skill:deploy-helper",
        outcome: "success",
      },
    ],
  }),
  "cognitive.corrections.users": () => ({ userIds: ["ou_alice"] }),
  "cognitive.corrections.list": () => ({
    corrections: [
      {
        id: "c1",
        domain: "git",
        mistake: "used reset --hard",
        correction: "use git revert",
        reinforcedCount: 2,
      },
    ],
  }),
});

let rig: SystemRig;

beforeEach(async () => {
  await i18n.setLocale("en");
  insightFeedback = null;
});

afterEach(() => {
  cleanup();
  rig?.stop();
});

const waitAnswered = async (check: () => void): Promise<void> => {
  await waitFor(async () => {
    await rig.answerAll();
    check();
  });
};

describe("CognitiveSection", () => {
  it("shows the same disabled card on all four sub-tabs when the gateway says UNAVAILABLE", async () => {
    rig = await SystemRig.start({
      "cognitive.persona.list": () => {
        throw new Error("cognitive disabled (cognitive.enabled=false)");
      },
    });
    render(<CognitiveSection />);
    await rig.settle();
    for (const tab of ["persona", "insights", "evolution", "corrections"]) {
      fireEvent.click(screen.getByTestId(`cognitive-tab-${tab}`));
      await rig.settle();
      const card = screen.getByTestId("cognitive-disabled-card");
      expect(card.textContent).toContain("cognitive layer is off");
      expect(card.textContent).toContain("cognitive.enabled");
    }
  });

  it("renders the persona detail blocks from the persona tree", async () => {
    rig = await SystemRig.start(enabledResponders());
    render(<CognitiveSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("persona-identity")).toBeDefined();
    });
    const identity = screen.getByTestId("persona-identity").textContent ?? "";
    expect(identity).toContain("Alice");
    expect(identity).toContain("Formality: formal");
    expect(identity).toContain("rust");
    expect(screen.getByTestId("persona-trust").textContent).toContain("0.80");
    expect(screen.getByTestId("persona-trust").textContent).toContain("42");
    expect(screen.getByTestId("persona-trust").textContent).toContain("30%");
    expect(screen.getByTestId("persona-domains").textContent).toContain("rust");
    expect(screen.getByTestId("persona-domains").textContent).toContain("stable");
    expect(screen.getByTestId("persona-domains").textContent).toContain("Depth 3");
    expect(screen.getByTestId("persona-domains").textContent).toContain("+1 more insights");
    expect(screen.getByTestId("persona-focus").textContent).toContain("rust tooling");
    expect(screen.getByTestId("persona-lifecycle").textContent).toContain("active");
    expect(screen.getByTestId("persona-lifecycle").textContent).toContain("12");
  });

  it("sends insight feedback and reloads the list with the new state", async () => {
    rig = await SystemRig.start(enabledResponders());
    render(<CognitiveSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("persona-identity")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("cognitive-tab-insights"));
    await waitAnswered(() => {
      expect(screen.getByTestId("insight-card")).toBeDefined();
    });
    expect(rig.frames("cognitive.insights.list").at(-1)?.params).toEqual({
      agentId: "main",
      userId: "ou_alice",
    });
    fireEvent.click(screen.getByTestId("insight-feedback-up"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("cognitive.insights.feedback");
    });
    expect(rig.frames("cognitive.insights.feedback").at(-1)?.params).toEqual({
      agentId: "main",
      userId: "ou_alice",
      id: "i1",
      feedback: "positive",
    });
    await waitAnswered(() => {
      expect(screen.getByTestId("insight-card").className).toContain("insight-card--positive");
    });
  });

  it("shows evolution records plus the audit log", async () => {
    rig = await SystemRig.start(enabledResponders());
    render(<CognitiveSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("persona-identity")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("cognitive-tab-evolution"));
    await waitAnswered(() => {
      expect(screen.getByTestId("evolution-records").textContent).toContain("deploy-helper");
    });
    // Read off the stored record: the domain, the drafted skill's description; and a record
    // where nothing was drafted shows the task instead of a bare id.
    const records = screen.getByTestId("evolution-records").textContent ?? "";
    expect(records).toContain("devops");
    expect(records).toContain("Create a deploy skill.");
    expect(records).toContain("Evaluated — no skill drafted");
    expect(records).toContain("Answered where the config lives");
    expect(screen.getByTestId("evolution-audit").textContent).toContain("skill_created");
    expect(screen.getByTestId("evolution-audit").textContent).toContain("skill:deploy-helper");
  });

  it("picks the corrections user from corrections.users and lists the records", async () => {
    rig = await SystemRig.start(enabledResponders());
    render(<CognitiveSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("persona-identity")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("cognitive-tab-corrections"));
    await waitAnswered(() => {
      expect(screen.getByTestId("correction-card")).toBeDefined();
    });
    expect(rig.frames("cognitive.corrections.users").at(-1)?.params).toEqual({ agentId: "main" });
    expect(rig.frames("cognitive.corrections.list").at(-1)?.params).toEqual({
      agentId: "main",
      userId: "ou_alice",
    });
    const card = screen.getByTestId("correction-card").textContent ?? "";
    expect(card).toContain("git");
    expect(card).toContain("use git revert");
    expect(card).toContain("×2");
  });
});
