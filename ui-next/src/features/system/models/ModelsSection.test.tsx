// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=models"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { ModelsSection } from "./ModelsSection.tsx";

// T5.2: the model catalog section groups by provider with the configured ✓, and the toggle
// re-requests models.list with fullCatalog: true.

let fullRequested = false;

const responders = (): Record<string, Responder> => ({
  "models.list": (params) => {
    fullRequested = params?.fullCatalog === true;
    return {
      models: [
        { provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash", contextWindow: 1_000_000 },
        { provider: "zai", id: "glm-5.1", name: "GLM 5.1", reasoning: true },
        ...(fullRequested ? [{ provider: "other", id: "m1", name: "Other Model" }] : []),
      ],
    };
  },
  "auth.listProviderStatus": () => ({ providers: ["zai"] }),
});

let rig: SystemRig;

beforeEach(async () => {
  await i18n.setLocale("en");
  fullRequested = false;
});

afterEach(() => {
  cleanup();
  rig?.stop();
});

describe("ModelsSection", () => {
  it("shows the configured catalog grouped by provider with the ✓ and switches to the full catalog", async () => {
    rig = await SystemRig.start(responders());
    render(<ModelsSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("models-provider-zai")).toBeDefined();
    });
    expect(screen.getByTestId("models-provider-zai").textContent).toContain("GLM 5.3 Flash");
    expect(screen.getByTestId("models-provider-zai").textContent).toContain("reasoning");
    expect(screen.queryByTestId("models-provider-other")).toBeNull();
    expect(screen.getByTestId("models-provider-zai").textContent).toContain("configured");

    fireEvent.click(screen.getByTestId("models-full-catalog"));
    await rig.settle();
    await waitFor(() => {
      expect(fullRequested).toBe(true);
    });
    expect(screen.getByTestId("models-provider-other")).toBeDefined();
  });
});
