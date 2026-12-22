// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { SetupCard, modelConfiguredOf } from "./setup-card.tsx";

// T5.8: the first-run card only makes sense when no model is configured — the pure check
// covers agents.defaults.model.primary AND per-agent entries (agents.list is an ARRAY).

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
});

function snapshot(resolved: unknown): Parameters<typeof modelConfiguredOf>[0] {
  return { resolved: resolved as Record<string, unknown> };
}

describe("modelConfiguredOf", () => {
  it("is true when agents.defaults.model.primary is set", () => {
    expect(
      modelConfiguredOf(
        snapshot({ agents: { defaults: { model: { primary: "zai/glm-5.3-flash" } } } }),
      ),
    ).toBe(true);
  });

  it("is true when any per-agent entry carries a model (agents.list is an array)", () => {
    expect(
      modelConfiguredOf(
        snapshot({
          agents: {
            defaults: { model: {} },
            list: [{ id: "writer" }, { id: "main", model: { primary: "zai/glm-5.3" } }],
          },
        }),
      ),
    ).toBe(true);
  });

  it("is true for the bare string too — the shape the model page writes without fallbacks", () => {
    // The card used to know the object only, and stayed on the home page for good after a
    // default was picked on 系统 › 模型 (review 2026-12-23).
    expect(
      modelConfiguredOf(snapshot({ agents: { defaults: { model: "zai/glm-5.3-flash" } } })),
    ).toBe(true);
    expect(
      modelConfiguredOf(
        snapshot({ agents: { defaults: {}, list: [{ id: "main", model: "a/b" }] } }),
      ),
    ).toBe(true);
    expect(modelConfiguredOf(snapshot({ agents: { defaults: { model: "  " } } }))).toBe(false);
  });

  it("is false on a fresh install with no model anywhere", () => {
    expect(
      modelConfiguredOf(
        snapshot({ agents: { defaults: {}, list: [{ id: "main" }] }, gateway: { port: 18789 } }),
      ),
    ).toBe(false);
    expect(modelConfiguredOf(snapshot({}))).toBe(false);
    expect(modelConfiguredOf(snapshot(null))).toBe(false);
  });
});

describe("SetupCard", () => {
  it("renders the card and launches the wizard from the button", () => {
    let launched = false;
    render(<SetupCard onLaunch={() => (launched = true)} />);
    expect(screen.getByTestId("home-setup-card")).toBeDefined();
    fireEvent.click(screen.getByTestId("setup-card-open"));
    expect(launched).toBe(true);
  });
});
