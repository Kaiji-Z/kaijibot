// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=usage"}
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { UsageSection } from "./UsageSection.tsx";

// T5.2: the usage dashboard — four summary cards, the daily bars, the model breakdown table
// and the provider quota fills (≥90% danger), from the three parallel RPCs the old page used.

const responders = (): Record<string, Responder> => ({
  "usage.cost": () => ({
    days: 30,
    updatedAt: Date.now(),
    daily: [
      { date: "2026-12-19", totalCost: 0.2, totalTokens: 1000 },
      { date: "2026-12-20", totalCost: 1.3, totalTokens: 9000 },
    ],
    totals: { totalCost: 1.5, totalTokens: 10_000 },
  }),
  "sessions.usage": () => ({
    aggregates: {
      messages: { total: 10, user: 6, assistant: 4 },
      tools: { totalCalls: 7, uniqueTools: 3 },
      byModel: [
        {
          model: "glm-5.3-flash",
          provider: "zai",
          count: 8,
          totals: { totalTokens: 8000, totalCost: 1.2 },
        },
      ],
    },
  }),
  "usage.status": () => ({
    providers: [
      { provider: "zai", displayName: "Z.AI", windows: [{ label: "5h", usedPercent: 92 }] },
    ],
  }),
});

let rig: SystemRig;

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  rig?.stop();
});

describe("UsageSection", () => {
  it("renders the summary cards, daily bars, model table and provider quota fills", async () => {
    rig = await SystemRig.start(responders());
    render(<UsageSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("usage-card-cost").textContent).toContain("$1.50");
    });
    expect(screen.getByTestId("usage-card-tokens").textContent).toContain("10.0K");
    expect(screen.getByTestId("usage-card-messages").textContent).toContain("10");
    expect(screen.getByTestId("usage-card-tools").textContent).toContain("7");
    expect(screen.getByTestId("usage-daily").textContent).toContain("12-19");
    expect(screen.getByTestId("usage-models").textContent).toContain("glm-5.3-flash");
    const fill = document.querySelector(".usage-window__fill");
    expect(fill?.className).toContain("is-danger");
  });

  it("with nothing spent yet it says so in one sentence, and still shows the quotas", async () => {
    // 2027-01-01, the 系统 page review: a fresh install showed four cards of zero, an empty
    // chart and two empty tables under them.
    const quiet = responders();
    quiet["usage.cost"] = () => ({
      days: 30,
      updatedAt: Date.now(),
      daily: [],
      totals: { totalCost: 0, totalTokens: 0 },
    });
    quiet["sessions.usage"] = () => ({
      aggregates: {
        messages: { total: 0, user: 0, assistant: 0 },
        tools: { totalCalls: 0, uniqueTools: 0 },
        byModel: [],
      },
    });
    rig = await SystemRig.start(quiet);
    render(<UsageSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("usage-empty")).toBeDefined();
    });
    expect(screen.getByTestId("usage-empty").textContent).toBe(i18n.t("usage.empty", { n: "30" }));
    expect(screen.queryByTestId("usage-card-cost")).toBeNull();
    expect(screen.queryByTestId("usage-daily")).toBeNull();
    expect(screen.queryByTestId("usage-models")).toBeNull();
    // A provider's quota window is worth seeing with no spending of one's own.
    expect(screen.getByTestId("usage-providers").textContent).toContain("Z.AI");
  });
});
