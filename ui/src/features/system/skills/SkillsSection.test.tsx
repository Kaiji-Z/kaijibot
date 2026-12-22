// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=skills"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { SkillsSection } from "./SkillsSection.tsx";

// T5.2: the skills section — installed skills grouped by source with the eligibility pill,
// missing-deps line and the managed skill's Update button, plus the ClawHub search that
// installs through skills.install {source: "clawhub", slug}.

const responders = (): Record<string, Responder> => ({
  "skills.status": () => ({
    // The gateway's `SkillStatusEntry` shape (src/agents/skills-status.ts): `missing` is a
    // `Requirements` object and there is no `reasons`. The fixture used to carry the shape the
    // wrapper wrongly expected, which is how the missing line went missing unnoticed.
    skills: [
      { name: "github", source: "kaijibot-managed", eligible: true, description: "GitHub helpers" },
      {
        name: "weather",
        source: "workspace",
        eligible: false,
        blockedByAllowlist: true,
        description: "Weather lookups",
        missing: { bins: ["curl"], anyBins: [], env: ["WEATHER_KEY"], config: [], os: [] },
      },
      {
        name: "nano-pdf",
        source: "bundled",
        bundled: true,
        eligible: false,
        disabled: true,
        description: "Read a PDF",
        missing: { bins: [], anyBins: [], env: [], config: [], os: [] },
      },
    ],
  }),
  "skills.search": () => ({
    results: [
      { slug: "nano-pdf", displayName: "Nano PDF", summary: "Small PDF reader", score: 0.9 },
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

describe("SkillsSection", () => {
  it("groups installed skills and installs a ClawHub result", async () => {
    rig = await SystemRig.start(responders());
    render(<SkillsSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("skills-row-github")).toBeDefined();
    });
    expect(screen.getByTestId("skills-row-github").textContent).toContain("Update");
    // The missing line names what the skill needs (the object's groups, flattened), and the pill
    // says why a skill is held back: the allowlist, or the bot's own switch.
    const weather = screen.getByTestId("skills-row-weather").textContent ?? "";
    expect(weather).toContain("curl");
    expect(weather).toContain("WEATHER_KEY");
    expect(weather).toContain("blocked by allowlist");
    const nanoPdf = screen.getByTestId("skills-row-nano-pdf").textContent ?? "";
    expect(nanoPdf).toContain("disabled");
    expect(nanoPdf).not.toContain("blocked");
    expect(nanoPdf).not.toContain("Missing");

    fireEvent.change(screen.getByTestId("skills-search-input"), { target: { value: "pdf" } });
    fireEvent.click(screen.getByTestId("skills-search"));
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("skills-result-nano-pdf")).toBeDefined();
    });
    expect(rig.frames("skills.search").at(-1)?.params).toEqual({ query: "pdf", limit: 20 });
    fireEvent.click(screen.getByTestId("skills-install-nano-pdf"));
    await waitFor(() => {
      expect(rig.sentMethods()).toContain("skills.install");
    });
    expect(rig.frames("skills.install").at(-1)?.params).toEqual({
      source: "clawhub",
      slug: "nano-pdf",
    });
  });
});
