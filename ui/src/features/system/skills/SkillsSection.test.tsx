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
    expect(weather).toContain("not on the allow list");
    const nanoPdf = screen.getByTestId("skills-row-nano-pdf").textContent ?? "";
    expect(nanoPdf).toContain("disabled");
    expect(nanoPdf).not.toContain("allow list");
    expect(nanoPdf).not.toContain("Needs");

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

  it("the skills that can run come first in a group; a long description is clamped and opens on tap", async () => {
    // 2027-01-01, the 系统 page review: a stopped skill listed first read as the group's head,
    // and a skill's paragraph-long description pushed the next card off the screen.
    const long = "A skill with a great deal to say about itself. ".repeat(8).trim();
    const r = responders();
    r["skills.status"] = () => ({
      skills: [
        {
          name: "alpha-off",
          source: "workspace",
          eligible: false,
          disabled: true,
          description: "First in the list, but off.",
        },
        { name: "beta-on", source: "workspace", eligible: true, description: long },
      ],
    });
    rig = await SystemRig.start(r);
    render(<SkillsSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("skills-row-beta-on")).toBeDefined();
    });
    const off = screen.getByTestId("skills-row-alpha-off");
    const on = screen.getByTestId("skills-row-beta-on");
    // `on` precedes `off` in the document.
    expect(on.compareDocumentPosition(off) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The long description is clamped to three lines until asked for; a short one never is.
    const desc = screen.getByTestId("skills-desc-beta-on");
    expect(desc.className).toContain("skills-row__desc--clamp");
    const toggle = screen.getByTestId("skills-desc-toggle-beta-on");
    expect(toggle.textContent).toBe(i18n.t("skills.more"));
    fireEvent.click(toggle);
    expect(screen.getByTestId("skills-desc-beta-on").className).not.toContain("--clamp");
    expect(screen.getByTestId("skills-desc-toggle-beta-on").textContent).toBe(
      i18n.t("skills.less"),
    );
    expect(screen.queryByTestId("skills-desc-toggle-alpha-off")).toBeNull();
  });
});
