import { describe, expect, it } from "vitest";
import { createAcpReplyProjector } from "./acp-projector.js";
import { createAcpTestConfig as createCfg } from "./test-fixtures/acp-runtime.js";

type Delivery = { kind: string; text?: string };

function createProjectorHarness(cfgOverrides?: Parameters<typeof createCfg>[0]) {
  const deliveries: Delivery[] = [];
  const projector = createAcpReplyProjector({
    cfg: createCfg(cfgOverrides),
    shouldSendToolSummaries: true,
    deliver: async (kind, payload) => {
      deliveries.push({ kind, text: payload.text });
      return true;
    },
  });
  return { deliveries, projector };
}

const planText = (entries: Array<[string, string]>) =>
  `Plan:\n${entries.map(([mark, text]) => `${mark} ${text}`).join("\n")}`;

const planEvent = (entries: Array<[string, string]>, mark: Record<string, string>) => ({
  type: "status" as const,
  tag: "plan" as const,
  text: planText(entries.map(([status, text]) => [mark[status] ?? "?", text])),
  plan: entries.map(([status, text]) => ({ content: text, status })),
});

const marks: Record<string, string> = { pending: "○", in_progress: "▸", completed: "✓" };

describe("createAcpReplyProjector — plans", () => {
  it("shows a plan by default: the first snapshot of a turn, then the finished one, and not every step between", async () => {
    const { deliveries, projector } = createProjectorHarness();
    await projector.onEvent(
      planEvent(
        [
          ["pending", "List files"],
          ["pending", "Write summary"],
        ],
        marks,
      ),
    );
    await projector.onEvent(
      planEvent(
        [
          ["in_progress", "List files"],
          ["pending", "Write summary"],
        ],
        marks,
      ),
    );
    await projector.onEvent(
      planEvent(
        [
          ["completed", "List files"],
          ["in_progress", "Write summary"],
        ],
        marks,
      ),
    );
    await projector.onEvent(
      planEvent(
        [
          ["completed", "List files"],
          ["completed", "Write summary"],
        ],
        marks,
      ),
    );
    await projector.onEvent(
      planEvent(
        [
          ["completed", "List files"],
          ["completed", "Write summary"],
        ],
        marks,
      ),
    );

    await projector.onEvent({ type: "done", stopReason: "end_turn" });
    const plans = deliveries.filter((entry) => entry.kind === "tool");
    expect(plans).toHaveLength(2);
    expect(plans[0]?.text).toContain("○ List files");
    expect(plans[1]?.text).toContain("✓ Write summary");
    expect(plans[1]?.text).not.toContain("○");
  });

  it("shows each snapshot of a turn again once a new turn begins", async () => {
    const { deliveries, projector } = createProjectorHarness();
    await projector.onEvent(planEvent([["pending", "Read"]], marks));
    await projector.onEvent({ type: "done", stopReason: "end_turn" });
    await projector.onEvent(planEvent([["pending", "Read"]], marks));
    await projector.onEvent({ type: "done", stopReason: "end_turn" });
    expect(deliveries.filter((entry) => entry.kind === "tool")).toHaveLength(2);
  });

  it("treats a plan without its entries as an ordinary status line", async () => {
    const { deliveries, projector } = createProjectorHarness();
    await projector.onEvent({ type: "status", tag: "plan", text: "plan updated" });
    await projector.onEvent({ type: "status", tag: "plan", text: "plan updated" });
    await projector.onEvent({ type: "done", stopReason: "end_turn" });
    expect(deliveries.filter((entry) => entry.kind === "tool")).toHaveLength(1);
  });

  it("shows nothing of plans when the user turned the plan tag off", async () => {
    const { deliveries, projector } = createProjectorHarness({
      acp: { enabled: true, stream: { tagVisibility: { plan: false } } },
    } as Parameters<typeof createCfg>[0]);
    await projector.onEvent(planEvent([["pending", "Read"]], marks));
    expect(deliveries).toEqual([]);
  });
});
