// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=config"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  // The real schema is titled after itself; the root's legend used to say so.
  title: "KaijiBotConfig",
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

const openGroup = (key: string) => fireEvent.click(screen.getByTestId(`cfg-group-${key}`));

describe("ConfigSection", () => {
  it("the groups stand folded until opened, and a search opens the ones it finds", async () => {
    // 2027-01-01, the 系统 page review: the real form is ~11,000 nodes and 1,600 inputs on
    // first paint. Each top-level group is a header now; its fields render when it opens,
    // and a search opens what it finds without a click.
    rig = await SystemRig.start(responders());
    render(<ConfigSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cfg-group-cognitive")).toBeDefined();
    });
    expect(screen.getByTestId("cfg-group-cognitive").getAttribute("aria-expanded")).toBe("false");
    // The root's own title is the schema's name; the page already says 配置.
    expect(screen.getByTestId("cfg-tree").textContent).not.toContain("KaijiBotConfig");
    expect(screen.queryByTestId("cfg-cognitive.enabled")).toBeNull();
    expect(screen.queryByTestId("cfg-websearch.apiKey")).toBeNull();
    expect(screen.queryByTestId("cfg-agent.message")).toBeNull();
    // One opens; the others stay as they are.
    openGroup("websearch");
    expect(screen.getByTestId("cfg-group-websearch").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("cfg-websearch.apiKey")).toBeDefined();
    expect(screen.queryByTestId("cfg-cognitive.enabled")).toBeNull();
    // A search opens the groups it finds, folded or not.
    fireEvent.change(screen.getByTestId("cfg-search"), { target: { value: "enabled" } });
    expect(screen.getByTestId("cfg-cognitive.enabled")).toBeDefined();
    expect(screen.queryByTestId("cfg-websearch.apiKey")).toBeNull();
    // Clearing the search returns to what was opened by hand.
    fireEvent.change(screen.getByTestId("cfg-search"), { target: { value: "" } });
    expect(screen.queryByTestId("cfg-cognitive.enabled")).toBeNull();
    expect(screen.getByTestId("cfg-websearch.apiKey")).toBeDefined();
  });

  it("loads config.get + config.schema and renders the tree, issues and clean state", async () => {
    rig = await SystemRig.start(responders());
    render(<ConfigSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cfg-tree")).toBeDefined();
    });
    openGroup("cognitive");
    openGroup("websearch");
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
      expect(screen.getByTestId("cfg-group-websearch")).toBeDefined();
    });
    openGroup("websearch");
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

  it("a config file the gateway cannot parse is shown as such, and nothing is saved over it", async () => {
    // `config.get` answers an empty config for a broken file. Loaded as editable state, that
    // emptiness saved fine — `config.set` checks the incoming text, not the file it replaces —
    // and one click on the empty-looking form wrote a minimal config over the user's whole file
    // (review 2026-12-23).
    const broken = responders();
    broken["config.get"] = () => ({
      path: "/home/x/.kaijibot/kaijibot.json",
      exists: true,
      valid: false,
      hash: HASH,
      config: {},
      issues: [{ path: "agents.defaults.model", message: "Expected a string" }],
    });
    rig = await SystemRig.start(broken);
    render(<ConfigSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cfg-file-broken")).toBeDefined();
    });
    expect(screen.getByTestId("cfg-file-broken").textContent).toContain("kaijibot.json");
    expect(screen.getByTestId("cfg-issues").textContent).toContain("Expected a string");
    expect(screen.queryByTestId("cfg-tree")).toBeNull();
    // The quick fields read that emptiness too — their ticks would be defaults, not what the
    // user set — so they wait with the tree (seen live on the gateway 2026-12-23).
    expect(screen.queryByTestId("cfg-quick")).toBeNull();
    expect((screen.getByTestId("cfg-save") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("cfg-apply") as HTMLButtonElement).disabled).toBe(true);
    expect(rig.sentMethods()).not.toContain("config.set");

    // The file fixed, one refresh brings the form back.
    broken["config.get"] = responders()["config.get"];
    fireEvent.click(screen.getByTestId("cfg-reload"));
    await waitFor(async () => {
      await rig.answerAll();
      expect(screen.queryByTestId("cfg-file-broken")).toBeNull();
    });
    expect(screen.getByTestId("cfg-quick")).toBeDefined();
    expect(screen.getByTestId("cfg-tree")).toBeDefined();
  });

  it("a save re-syncs the form from what the gateway holds and says when a restart follows", async () => {
    const withRestart = responders();
    withRestart["config.set"] = () => {
      // The gateway ends up holding more than the form sent (another writer, a normalization).
      configValue = { ...configValue, agent: { message: "hi from the gateway" } };
      return { ok: true, restart: { delayMs: 300, reason: "config.patch" } };
    };
    rig = await SystemRig.start(withRestart);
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
      expect(rig.sentMethods()).toContain("config.set");
    });
    // The strip said 「No changes」 while the tree kept the typed values (the reload after a
    // save was skipped by the stale dirty flag). This field's long help makes it a textarea.
    openGroup("agent");
    await waitAnswered(() => {
      const control = screen
        .getByTestId("cfg-agent.message")
        .querySelector("input, textarea") as HTMLInputElement | null;
      expect(control?.value).toBe("hi from the gateway");
    });
    expect(screen.getByTestId("cfg-dirty-strip").textContent).toContain("No changes");
    expect(screen.getByTestId("cfg-restart-note").textContent).toContain("restarts on its own");
  });

  it("a search handed in by the page's address opens the form on what it finds and brings the first field into view — the overview's memory row comes this way", async () => {
    // 2027-01-02: 「配置 Embedding 模型」 on the overview navigates to 配置 with a query; the form
    // opens on those fields instead of standing folded. The first field is scrolled into view:
    // the ancestor groups' help texts stood 1,600 px over it on a phone (lab, 320 px).
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      rig = await SystemRig.start(responders());
      render(<ConfigSection initialQuery="websearch" />);
      await rig.settle();
      await waitFor(() => {
        expect(screen.getByTestId("cfg-search")).toBeDefined();
      });
      expect((screen.getByTestId("cfg-search") as HTMLInputElement).value).toBe("websearch");
      const apiKey = screen.getByTestId("cfg-websearch.apiKey");
      expect(apiKey).toBeDefined();
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.instances[0]).toBe(
        apiKey.querySelector("input, select, textarea"),
      );
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("a search leaves only the groups it finds standing, and the quick strip waits until it is cleared", async () => {
    // 2027-01-02: with every group head standing over the matches, the overview's 「配置 Embedding
    // 模型」 landed 6,700 px above the embedding fields (lab, 320 px, 36 heads). A group the search
    // finds nothing in does not stand while the search is on; the quick strip — a browsing aid —
    // waits with it.
    rig = await SystemRig.start(responders());
    render(<ConfigSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cfg-group-cognitive")).toBeDefined();
    });
    expect(screen.getByTestId("cfg-quick")).toBeDefined();
    fireEvent.change(screen.getByTestId("cfg-search"), { target: { value: "enabled" } });
    expect(screen.getByTestId("cfg-group-cognitive")).toBeDefined();
    expect(screen.queryByTestId("cfg-group-websearch")).toBeNull();
    expect(screen.queryByTestId("cfg-quick")).toBeNull();
    fireEvent.change(screen.getByTestId("cfg-search"), { target: { value: "" } });
    expect(screen.getByTestId("cfg-group-websearch")).toBeDefined();
    expect(screen.getByTestId("cfg-quick")).toBeDefined();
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
