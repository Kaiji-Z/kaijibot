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

  it("the model tab offers nowhere to run: a bot's conversations are KaijiBot's own, and a vendor's agent is a conversation's own choice", async () => {
    // 「默认运行在」 stood here for one day (2027-01-02, .goal/SPEC-model-picker-vendor.md
    // §3.4): it wrote `agents.list[].runtime`, and the bot's own conversations ran on the
    // vendor's agent from the first message, heartbeats included. The operator ended it the same
    // day: a bot defaults to KaijiBot's own models, and a conversation switches from the chat
    // page's picker or with `/model`.
    rig = await SystemRig.start({
      ...responders(),
      "acp.backends": () => ({ backends: [{ id: "antigravity", healthy: true }] }),
    });
    render(<BotsSection />);
    await rig.settle();
    fireEvent.click(screen.getByTestId("bots-tab-model"));
    await rig.settle();
    expect(screen.queryByTestId("bots-runtime-select")).toBeNull();

    cleanup();
    // A config that still carries the key from that day: the tab does not draw it, and a model
    // save leaves it as it is — the key keeps its older meaning for bindings of type acp, and it
    // is not read for a conversation.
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
    expect(screen.queryByTestId("bots-runtime-select")).toBeNull();
    fireEvent.change(screen.getByTestId("bots-model-select"), { target: { value: "zai/glm-5.1" } });
    fireEvent.click(screen.getByTestId("bots-model-save"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("config.patch");
    });
    const entry = (
      JSON.parse(String(rig.frames("config.patch").at(-1)?.params?.raw)) as {
        agents?: { list?: Array<{ id?: string; model?: unknown; runtime?: unknown }> };
      }
    ).agents?.list?.find((candidate) => candidate.id === "main");
    expect(entry?.model).toBe("zai/glm-5.1");
    expect(entry?.runtime).toEqual({ type: "acp", acp: { backend: "antigravity" } });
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
