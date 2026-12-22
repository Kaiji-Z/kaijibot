// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=config"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { REDACTED_PLACEHOLDER } from "../../config-form/schema-shared.ts";
import { ConfigSection } from "./ConfigSection.tsx";

// T5.5 acceptance for 系统 › 配置: config.get + config.schema drive the form; the quick-field
// toggle patches the form and 保存 sends config.set {raw, baseHash}; sensitive values render
// masked with a reveal button and count in the actions strip; the search box filters the tree;
// and a gateway write rejection (the config-clobber guard) surfaces its message verbatim.

const LONG_DESC = "x".repeat(220);

const schema = {
  type: "object",
  properties: {
    cognitive: {
      type: "object",
      title: "Cognitive",
      properties: { enabled: { type: "boolean", default: false } },
    },
    websearch: {
      type: "object",
      title: "Web search",
      properties: { apiKey: { type: "string", title: "API key" } },
    },
    agent: {
      type: "object",
      title: "Agent",
      properties: {
        message: { type: "string", title: "Message", description: LONG_DESC },
      },
    },
  },
};

const baseConfig = (): Record<string, unknown> => ({
  cognitive: { enabled: false },
  websearch: { apiKey: "sk-secret-1" },
  agent: { message: "hi" },
});

const HASH = "abc12345def";

let configValue: Record<string, unknown>;
let setRejected: string | null;

const responders = (): Record<string, Responder> => ({
  "config.get": () => ({
    path: "/home/x/.kaijibot/kaijibot.json",
    exists: true,
    valid: true,
    hash: HASH,
    config: configValue,
    issues: [{ path: "cognitive.enabled", message: "should be a boolean" }],
  }),
  "config.schema": () => ({ schema, uiHints: {}, version: "1" }),
  "config.set": () => {
    if (setRejected) {
      throw new Error(setRejected);
    }
    return { saved: true };
  },
  "config.apply": () => ({ applied: true }),
  "update.run": () => ({ ok: true, result: { status: "ok" } }),
  "models.list": () => ({
    models: [
      { provider: "zai", id: "glm-5.3-flash", name: "GLM" },
      { provider: "zai", id: "glm-5.1", name: "GLM 5.1" },
    ],
  }),
});

let rig: SystemRig;

beforeEach(async () => {
  await i18n.setLocale("en");
  configValue = baseConfig();
  setRejected = null;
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

describe("ConfigSection", () => {
  it("loads config.get + config.schema and renders the tree, issues and clean state", async () => {
    rig = await SystemRig.start(responders());
    render(<ConfigSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cfg-tree")).toBeDefined();
    });
    expect(screen.getByTestId("cfg-cognitive.enabled")).toBeDefined();
    expect(screen.getByTestId("cfg-websearch.apiKey")).toBeDefined();
    expect(screen.getByTestId("cfg-issues").textContent).toContain("should be a boolean");
    expect(screen.getByTestId("cfg-dirty-strip").textContent).toContain("No changes");
  });

  it("masks the sensitive value until revealed and counts it", async () => {
    rig = await SystemRig.start(responders());
    render(<ConfigSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cfg-websearch.apiKey")).toBeDefined();
    });
    const masked = screen.getByTestId("cfg-websearch.apiKey").querySelector("input");
    expect(masked?.getAttribute("type")).toBe("password");
    expect(masked?.value).toBe(REDACTED_PLACEHOLDER);
    expect(screen.getByTestId("cfg-dirty-strip").textContent).toContain("1 masked values");

    fireEvent.click(screen.getByTestId("cfg-reveal-websearch.apiKey"));
    // Revealing swaps the masked password input for the plain value input (no type attr).
    await waitFor(() => {
      const revealedInput = screen
        .getByTestId("cfg-websearch.apiKey")
        .querySelector("input") as HTMLInputElement;
      expect(revealedInput.getAttribute("type")).not.toBe("password");
      expect(revealedInput.value).toBe("sk-secret-1");
    });
  });

  it("patches the form through a quick-field toggle and saves with the base hash", async () => {
    rig = await SystemRig.start(responders());
    render(<ConfigSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cfg-quick-cognitive.enabled")).toBeDefined();
    });
    expect(rig.sentMethods()).not.toContain("config.set");
    const save = screen.getByTestId("cfg-save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.click(
      screen.getByTestId("cfg-quick-cognitive.enabled").querySelector("input") as HTMLElement,
    );
    await waitFor(() => {
      expect((screen.getByTestId("cfg-save") as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId("cfg-save"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("config.set");
    });
    const params = rig.frames("config.set").at(-1)?.params as {
      raw: string;
      baseHash: string;
    };
    expect(params.baseHash).toBe(HASH);
    expect(JSON.parse(params.raw)).toMatchObject({ cognitive: { enabled: true } });
  });

  it("surfaces a write-rejection message verbatim (config-clobber guard)", async () => {
    setRejected = "ConfigClobberProtectionError: write would shrink the config by 51% (refused)";
    rig = await SystemRig.start(responders());
    render(<ConfigSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cfg-quick-cognitive.enabled")).toBeDefined();
    });
    fireEvent.click(
      screen.getByTestId("cfg-quick-cognitive.enabled").querySelector("input") as HTMLElement,
    );
    await waitFor(() => {
      expect((screen.getByTestId("cfg-save") as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId("cfg-save"));
    await waitAnswered(() => {
      expect(screen.getByTestId("cfg-error").textContent).toContain("ConfigClobberProtectionError");
    });
    expect(screen.getByTestId("cfg-error").textContent).toContain("51%");
  });

  it("filters the tree with the search box", async () => {
    rig = await SystemRig.start(responders());
    render(<ConfigSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cfg-tree")).toBeDefined();
    });
    fireEvent.change(screen.getByTestId("cfg-search"), { target: { value: "websearch" } });
    await waitFor(() => {
      expect(screen.queryByTestId("cfg-cognitive.enabled")).toBeNull();
    });
    expect(screen.getByTestId("cfg-websearch.apiKey")).toBeDefined();
  });
});
