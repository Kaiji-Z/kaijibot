// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=bots"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { BotsSection } from "./BotsSection.tsx";

// T5.2 acceptance for 系统 › 机器人: the list renders from agents.list with the default badge,
// the overview kv rows come from the config entry, 新建 goes out as agents.create, 删除 goes
// out as agents.delete with deleteFiles (and keeps files when unchecked), 设为默认 writes
// agents.defaultId through the read-modify-write config patch, the model tab writes
// entry.model, and the tools tab writes the deny override. Clicks answer their follow-up
// frames inside the wait (a click's request chain only proceeds when the rig responds).

let agents: { agents: Array<Record<string, unknown>>; defaultId?: string };
let diskConfig: Record<string, unknown>;

const responders = (): Record<string, Responder> => ({
  "agents.list": () => agents,
  "agent.identity.get": (params) =>
    params?.agentId === "main" ? { name: "Main", emoji: "🤖" } : null,
  "config.get": () => ({ exists: true, valid: true, hash: "h1", resolved: diskConfig }),
  "config.patch": (params) => {
    diskConfig = JSON.parse(String(params?.raw)) as Record<string, unknown>;
    return {};
  },
  "agents.create": (params) => {
    agents = {
      agents: [...agents.agents, { id: "scout", name: String(params?.name ?? "scout") }],
      defaultId: "main",
    };
    return { ok: true, agentId: "scout" };
  },
  "agents.delete": () => ({ ok: true }),
  "auth.listProviderStatus": () => ({ providers: ["zai"] }),
  "models.list": () => ({
    models: [
      { provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash", contextWindow: 1_000_000 },
      { provider: "zai", id: "glm-5.1", name: "GLM 5.1", reasoning: true },
      { provider: "other", id: "m1", name: "Other Model" },
    ],
  }),
  "tools.catalog": () => ({
    profiles: [
      { id: "full", label: "Full" },
      { id: "minimal", label: "Minimal" },
    ],
    groups: [
      {
        id: "core",
        label: "Core",
        source: "core",
        tools: [
          {
            id: "exec",
            label: "exec",
            description: "run commands",
            defaultProfiles: ["full", "minimal"],
          },
          {
            id: "browser",
            label: "browser",
            description: "browse the web",
            defaultProfiles: ["full"],
          },
        ],
      },
    ],
  }),
  "tools.effective": () => ({
    groups: [{ label: "Core", tools: [{ label: "exec", description: "run commands" }] }],
  }),
  "agents.files.list": () => ({
    agentId: "main",
    workspace: "/ws/main",
    files: [
      { name: "AGENTS.md", path: "/ws/main/AGENTS.md" },
      { name: "SOUL.md", path: "/ws/main/SOUL.md", missing: true },
    ],
  }),
  "agents.files.get": (params) => ({ file: { name: params?.name, content: "# hello\n" } }),
});

const baseAgents = () => ({
  agents: [
    { id: "main", name: "main", model: { primary: "zai/glm-5.3-flash" }, workspace: "/ws/main" },
    { id: "writer", name: "writer", workspace: "/ws/writer" },
  ],
  defaultId: "main",
});

const baseConfig = () => ({
  agents: {
    defaultId: "main",
    defaults: { model: "zai/glm-5.3-flash" },
    list: [{ id: "main", name: "main", model: { primary: "zai/glm-5.3-flash" } }, { id: "writer" }],
  },
  tools: {},
});

let rig: SystemRig;

beforeEach(async () => {
  await i18n.setLocale("en");
  agents = baseAgents();
  diskConfig = baseConfig();
});

afterEach(() => {
  cleanup();
  rig?.stop();
});

const renderSection = async () => {
  rig = await SystemRig.start(responders());
  render(<BotsSection />);
  await rig.settle();
};

const waitAnswered = async (check: () => void): Promise<void> => {
  await waitFor(async () => {
    await rig.answerAll();
    check();
  });
};

describe("BotsSection", () => {
  it("lists the bots with the default badge and shows the overview kv rows", async () => {
    await renderSection();
    expect(screen.getByTestId("bots-card-main")).toBeDefined();
    expect(screen.getByTestId("bots-card-writer").textContent).toContain("writer");
    expect(screen.getByTestId("bots-card-main").textContent).toContain("zai/glm-5.3-flash");
    expect(screen.getByTestId("bots-detail")).toBeDefined();
    expect(screen.getByTestId("bots-overview").textContent).toContain("main");
    expect(screen.getByTestId("bots-overview").textContent).toContain("/ws/main");
    expect(screen.getByTestId("bots-overview").textContent).toContain("🤖 Main");
  });

  it("a bot card's second line is its model, or that it has none — not the workspace path", async () => {
    // 2027-01-01, the 系统 page review: the card's one line under the name was
    // 「zai/glm-5.3-flash · /ws/main」, and a bot without a model read 「— · /ws/writer」.
    await renderSection();
    const main = screen.getByTestId("bots-card-main");
    expect(main.textContent).toContain("zai/glm-5.3-flash");
    expect(main.textContent).not.toContain("/ws/main");
    const writer = screen.getByTestId("bots-card-writer");
    expect(writer.textContent).toContain(i18n.t("bots.noModel"));
    expect(writer.textContent).not.toContain("/ws/writer");
    // The workspace is still one tap away, in the detail.
    fireEvent.click(writer);
    await waitAnswered(() => {
      expect(screen.getByTestId("bots-overview").textContent).toContain("/ws/writer");
    });
  });

  it("新建 goes out as agents.create and the list reloads", async () => {
    await renderSection();
    fireEvent.click(screen.getByTestId("bots-create"));
    fireEvent.change(screen.getByTestId("bots-create-name"), { target: { value: "scout" } });
    fireEvent.change(screen.getByTestId("bots-create-workspace"), {
      target: { value: "/ws/scout" },
    });
    fireEvent.click(screen.getByTestId("bots-create-confirm"));
    await waitAnswered(() => expect(rig.sentMethods()).toContain("agents.create"));
    expect(rig.frames("agents.create").at(-1)?.params).toEqual({
      name: "scout",
      workspace: "/ws/scout",
    });
    await waitAnswered(() => {
      expect(screen.getByTestId("bots-card-scout")).toBeDefined();
    });
  });

  it("删除 sends agents.delete with deleteFiles; unchecking keeps the files", async () => {
    await renderSection();
    fireEvent.click(screen.getByTestId("bots-card-writer"));
    await rig.settle();
    fireEvent.click(screen.getByTestId("bots-delete"));
    fireEvent.click(screen.getByTestId("bots-delete-confirm"));
    await waitAnswered(() => {
      expect(rig.frames("agents.delete").length).toBeGreaterThanOrEqual(1);
    });
    expect(rig.frames("agents.delete").at(-1)?.params).toEqual({
      agentId: "writer",
      deleteFiles: true,
    });

    await rig.settle(); // let the first delete's reload finish so the button unlocks
    fireEvent.click(screen.getByTestId("bots-delete"));
    fireEvent.click(screen.getByTestId("bots-delete-files"));
    fireEvent.click(screen.getByTestId("bots-delete-confirm"));
    await waitAnswered(() => {
      expect(rig.frames("agents.delete").length).toBeGreaterThanOrEqual(2);
    });
    expect(rig.frames("agents.delete").at(-1)?.params).toEqual({
      agentId: "writer",
      deleteFiles: false,
    });
  });

  it("设为默认 writes agents.defaultId through the config patch", async () => {
    await renderSection();
    fireEvent.click(screen.getByTestId("bots-card-writer"));
    await rig.settle();
    fireEvent.click(screen.getByTestId("bots-set-default"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("config.patch");
    });
    const raw = JSON.parse(String(rig.frames("config.patch").at(-1)?.params?.raw)) as {
      agents?: { defaultId?: string };
    };
    expect(raw.agents?.defaultId).toBe("writer");
    expect(rig.frames("config.patch").at(-1)?.params?.baseHash).toBe("h1");
  });

  it("the model tab writes entry.model through the config patch", async () => {
    await renderSection();
    fireEvent.click(screen.getByTestId("bots-tab-model"));
    await rig.settle();
    expect(screen.getByTestId("bots-model-provider").textContent).toContain("zai");
    fireEvent.change(screen.getByTestId("bots-model-select"), { target: { value: "zai/glm-5.1" } });
    fireEvent.click(screen.getByTestId("bots-model-save"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("config.patch");
    });
    const raw = JSON.parse(String(rig.frames("config.patch").at(-1)?.params?.raw)) as {
      agents?: { list?: Array<{ id?: string; model?: unknown }> };
    };
    const entry = raw.agents?.list?.find((candidate) => candidate.id === "main");
    expect(entry?.model).toBe("zai/glm-5.1");
  });

  it("the model tab sets where the bot runs by default — a vendor's agent through the config patch — and back to KaijiBot deletes it", async () => {
    // 「默认运行在」(.goal/SPEC-model-picker-vendor.md §3.4): the bot's conversations run on
    // the vendor's own agent by default; the model stays the bot's for what runs on KaijiBot.
    rig = await SystemRig.start({
      ...responders(),
      "acp.backends": () => ({ backends: [{ id: "antigravity", healthy: true }] }),
    });
    render(<BotsSection />);
    await rig.settle();
    fireEvent.click(screen.getByTestId("bots-tab-model"));
    await waitAnswered(() => {
      expect(screen.getByTestId("bots-runtime-select")).toBeDefined();
    });
    const select = screen.getByTestId("bots-runtime-select") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.textContent).toContain("KaijiBot");
    expect(select.textContent).toContain("Antigravity");

    fireEvent.change(select, { target: { value: "antigravity" } });
    fireEvent.click(screen.getByTestId("bots-model-save"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("config.patch");
    });
    const readEntry = () =>
      (
        JSON.parse(String(rig.frames("config.patch").at(-1)?.params?.raw)) as {
          agents?: { list?: Array<{ id?: string; model?: unknown; runtime?: unknown }> };
        }
      ).agents?.list?.find((candidate) => candidate.id === "main");
    expect(readEntry()?.runtime).toEqual({ type: "acp", acp: { backend: "antigravity" } });
    // The model is the bot's still, in the tab's own write shape: a group and a scheduled job
    // run on it.
    expect(readEntry()?.model).toBe("zai/glm-5.3-flash");

    // Back to KaijiBot: the key goes out as an explicit null — the merge patch's delete.
    await rig.settle();
    fireEvent.change(screen.getByTestId("bots-runtime-select"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("bots-model-save"));
    await waitAnswered(() => {
      expect(rig.frames("config.patch").length).toBeGreaterThan(1);
    });
    expect(readEntry()?.runtime).toBeNull();
  });

  it("with no vendor to name the runtime field is not drawn; a bot already on one still reads it", async () => {
    await renderSection();
    fireEvent.click(screen.getByTestId("bots-tab-model"));
    await rig.settle();
    expect(screen.queryByTestId("bots-runtime-select")).toBeNull();

    cleanup();
    // A second gateway for the second half: the first one's socket goes first.
    rig.stop();
    diskConfig = {
      ...baseConfig(),
      agents: {
        ...baseConfig().agents,
        list: [
          {
            id: "main",
            name: "main",
            model: { primary: "zai/glm-5.3-flash" },
            runtime: { type: "acp", acp: { backend: "antigravity" } },
          },
          { id: "writer" },
        ],
      },
    };
    await renderSection();
    fireEvent.click(screen.getByTestId("bots-tab-model"));
    await rig.settle();
    const select = screen.getByTestId("bots-runtime-select") as HTMLSelectElement;
    // The stored backend is an option whether or not the gateway names it: a stale setting
    // reads as what it is.
    expect(select.value).toBe("antigravity");
    expect(select.textContent).toContain("KaijiBot");
    expect(select.textContent).toContain("Antigravity");
  });

  it("the tools tab shows the effective set and writes the deny override", async () => {
    await renderSection();
    fireEvent.click(screen.getByTestId("bots-tab-tools"));
    await rig.settle();
    // Both catalog tools are in the default full profile — 2/2 on, browser checked.
    expect(screen.getByTestId("bots-tools").textContent).toContain("2/2");
    expect(screen.getByTestId("bots-tool-toggle-browser").hasAttribute("checked")).toBe(true);
    fireEvent.click(screen.getByTestId("bots-tool-toggle-browser"));
    fireEvent.click(screen.getByTestId("bots-tools-save"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("config.patch");
    });
    const raw = JSON.parse(String(rig.frames("config.patch").at(-1)?.params?.raw)) as {
      agents?: { list?: Array<{ id?: string; tools?: { deny?: string[] } }> };
    };
    const entry = raw.agents?.list?.find((candidate) => candidate.id === "main");
    expect(entry?.tools?.deny).toEqual(["browser"]);
  });

  it("the preset buttons are named in the page's language", async () => {
    // The catalog carries the gateway's English labels (Minimal, Full); passed to the translator
    // as if they were keys, they showed as they were in the Chinese UI too (review 2026-12-23).
    await i18n.setLocale("zh-CN");
    await renderSection();
    fireEvent.click(screen.getByTestId("bots-tab-tools"));
    await rig.settle();
    expect(screen.getByTestId("bots-tools-preset-minimal").textContent).toBe("最小");
    expect(screen.getByTestId("bots-tools-preset-full").textContent).toBe("完整");
  });

  it("Enable all, then a tool switched off and on again, saves no allow beside alsoAllow", async () => {
    await renderSection();
    fireEvent.click(screen.getByTestId("bots-tab-tools"));
    await rig.settle();
    // Under the minimal profile the browser tool is not in the base set, so switching it back on
    // reaches for alsoAllow — beside the 「allow everything」 list Enable all left behind. The
    // gateway's validator refuses the two together, and the save came back as an error.
    fireEvent.click(screen.getByTestId("bots-tools-preset-minimal"));
    fireEvent.click(screen.getByTestId("bots-tools-enable-all"));
    fireEvent.click(screen.getByTestId("bots-tool-toggle-browser"));
    fireEvent.click(screen.getByTestId("bots-tool-toggle-browser"));
    fireEvent.click(screen.getByTestId("bots-tools-save"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("config.patch");
    });
    const raw = JSON.parse(String(rig.frames("config.patch").at(-1)?.params?.raw)) as {
      agents?: {
        list?: Array<{ id?: string; tools?: { allow?: string[]; alsoAllow?: string[] | null } }>;
      };
    };
    const entry = raw.agents?.list?.find((candidate) => candidate.id === "main");
    expect(entry?.tools?.allow).toEqual(["*"]);
    expect(entry?.tools?.alsoAllow ?? []).toEqual([]);
  });
});
