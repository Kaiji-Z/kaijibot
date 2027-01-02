// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=overview"}
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../../state/stores.ts";
import { SystemRig } from "../../../test-fixtures/system-rig.tsx";
import { memoryStateOf } from "./memory-state.ts";
import { OverviewSection } from "./OverviewSection.tsx";

// 系统 › 概览's memory row (2027-01-01, the 系统 page review). A fresh install used to show the
// gateway's embedding error whole — `No API key found for provider "openai". Auth store: …
// Configure auth for this agent (kaijibot agents add`, right-aligned down a phone's narrow column
// (seen live on a lab gateway that evening). The row now tells a person what is wrong and where
// to fix it; a real failure keeps its reason, without the paths.
//
// 2027-01-02 (the operator): 「记忆还没起来：还没有配置模型」 was wrong twice — the chat model was
// configured; what is missing is the EMBEDDING model, and memory without it is not down (it is
// written down; search goes by keyword) — and its button went to the models page, where nothing
// can be configured for it. The row says the embedding model and the button opens the config
// form searched for the embedding fields (the form brings the first one into view). The channels list said 「没有配置渠道」 whenever the gateway
// reported no channel instance — a claim about the config the page cannot make.

const HEALTH = {
  ok: true,
  ts: 1,
  channels: {},
  channelOrder: [],
  channelLabels: {},
  agents: [],
  sessions: { count: 0, recent: [] },
};

const COGNITIVE_OFF = { enabled: false, users: 0, domains: 0, insights: 0, corrections: 0 };

const NO_KEY =
  'No API key found for provider "openai". Auth store: /home/x/.kaijibot/credentials/auth.json (agentDir: /home/x/.kaijibot/workspace). Configure auth for this agent (kaijibot agents add)';

type Embedding = { ok: boolean; error?: string };

// The overview loads three things under one Promise.all; a request with no responder never
// answers, so every case answers all three.
function responders(
  memory: { provider: string; embedding: Embedding },
  health: Record<string, unknown> = HEALTH,
) {
  return {
    health: () => health,
    "cognitive.status": () => COGNITIVE_OFF,
    "doctor.memory.status": () => memory,
  };
}

let rig: SystemRig;
let stores: AppStores;

function renderOverview() {
  return render(
    <StoresProvider value={stores}>
      <OverviewSection />
    </StoresProvider>,
  );
}

beforeEach(async () => {
  await i18n.setLocale("en");
  stores = createAppStores();
  window.history.replaceState(window.history.state, "", "/system?section=overview");
});

afterEach(() => {
  cleanup();
  rig?.stop();
});

describe("OverviewSection's memory row", () => {
  it("with no embedding model it says so in plain words — memory is still kept — and opens the config form searched for the embedding fields", async () => {
    rig = await SystemRig.start(
      responders({ provider: "openai", embedding: { ok: false, error: NO_KEY } }),
    );
    renderOverview();
    await rig.settle();
    const row = screen.getByTestId("overview-memory");
    const said = i18n.t("system.overview.memoryNoEmbedding");
    expect(row.textContent).toContain(said);
    // What is missing is named, and memory is not called down.
    expect(said).toMatch(/embedding model/i);
    expect(said).not.toMatch(/no model configured/i);
    expect(row.textContent).not.toContain("No API key");
    expect(row.textContent).not.toContain("kaijibot agents add");
    expect(row.textContent).not.toContain("/home/x");
    expect(row.getAttribute("data-memory")).toBe("unconfigured");
    fireEvent.click(screen.getByTestId("overview-memory-setup"));
    await waitFor(() => {
      expect(window.location.search).toContain("section=config");
      expect(window.location.search).toContain("q=embedding");
    });
  });

  it("a real failure keeps its first line of reason — not the paths — and offers the same way in", async () => {
    rig = await SystemRig.start(
      responders({
        provider: "memory-lancedb",
        embedding: {
          ok: false,
          error:
            "vector store unreachable: ECONNREFUSED 127.0.0.1:6333\nconfig at /home/x/.kaijibot/x.json",
        },
      }),
    );
    renderOverview();
    await rig.settle();
    const row = screen.getByTestId("overview-memory");
    expect(row.textContent).toContain(
      i18n.t("system.overview.memoryFail", {
        error: "vector store unreachable: ECONNREFUSED 127.0.0.1:6333",
      }),
    );
    expect(row.textContent).not.toContain("/home/x");
    expect(row.getAttribute("data-memory")).toBe("failed");
    // A rejected key is fixed where the model is configured too.
    expect(screen.getByTestId("overview-memory-setup").textContent).toBe(
      i18n.t("system.overview.memorySetup"),
    );
  });

  it("a working memory reads as it did", async () => {
    rig = await SystemRig.start(
      responders({ provider: "memory-lancedb", embedding: { ok: true } }),
    );
    renderOverview();
    await rig.settle();
    const row = screen.getByTestId("overview-memory");
    expect(row.textContent).toContain(
      i18n.t("system.overview.memoryOk", { provider: "memory-lancedb" }),
    );
    expect(row.getAttribute("data-memory")).toBe("ok");
  });
});

describe("OverviewSection's channels", () => {
  const memoryOk = { provider: "memory-lancedb", embedding: { ok: true } as Embedding };
  const healthWith = (
    channels: Record<string, unknown>,
    order: string[],
  ): Record<string, unknown> => ({
    ...HEALTH,
    channels,
    channelOrder: order,
    channelLabels: { feishu: "Feishu", wechat: "WeChat", telegram: "Telegram" },
  });

  it("says each channel's state in words from what the gateway reports: set up or not, running or not, and why not", async () => {
    // The gateway's health map carries configured / running / probe — never a `state` word.
    rig = await SystemRig.start(
      responders(
        memoryOk,
        healthWith(
          {
            feishu: { configured: true, running: true, probe: { ok: true } },
            wechat: {
              configured: true,
              running: false,
              probe: { ok: false, error: "Request failed with status code 401\nmore lines" },
            },
            telegram: { configured: false, running: false },
          },
          ["feishu", "wechat", "telegram"],
        ),
      ),
    );
    renderOverview();
    await rig.settle();
    const rows = within(screen.getByTestId("overview-channels"))
      .getAllByRole("listitem")
      .map((row) => row.textContent);
    expect(rows).toEqual([
      "FeishuRunning",
      "WeChatNot running — Request failed with status code 401",
      "TelegramNot set up",
    ]);
  });

  it("with no channel instance reported it says that — not that none is configured — and points at the channels page", async () => {
    rig = await SystemRig.start(responders(memoryOk));
    renderOverview();
    await rig.settle();
    const list = screen.getByTestId("overview-channels");
    expect(list.textContent).toContain(i18n.t("system.overview.noChannels"));
    expect(list.textContent).not.toMatch(/no channels? configured/i);
    fireEvent.click(screen.getByTestId("overview-channels-link"));
    await waitFor(() => {
      expect(window.location.search).toContain("section=channels");
    });
  });
});

describe("memoryStateOf", () => {
  it("tells the one case a person can act on — nothing configured — from any other failure", () => {
    expect(memoryStateOf({ embeddingOk: true, provider: "memory-lancedb" })).toEqual({
      kind: "ok",
      provider: "memory-lancedb",
    });
    expect(memoryStateOf({ embeddingOk: false, embeddingError: NO_KEY })).toEqual({
      kind: "unconfigured",
    });
    // The gateway's wording, lower-cased, reads the same.
    expect(
      memoryStateOf({ embeddingOk: false, embeddingError: "no api key found (agentDir: /a)" }),
    ).toEqual({ kind: "unconfigured" });
    // A key that is set but rejected is a failure, not "nothing configured".
    expect(
      memoryStateOf({
        embeddingOk: false,
        embeddingError: 'Provider "openai" rejected the key: 401',
      }),
    ).toEqual({ kind: "failed", reason: 'Provider "openai" rejected the key: 401' });
    // A failure keeps one line, paths folded, and is cut.
    expect(
      memoryStateOf({
        embeddingOk: false,
        embeddingError: "store down at /home/x/.kaijibot/state/db.sqlite\nsecond line\nthird",
      }),
    ).toEqual({ kind: "failed", reason: "store down at …" });
    expect(memoryStateOf({ embeddingOk: false, embeddingError: "x".repeat(400) })).toEqual({
      kind: "failed",
      reason: "x".repeat(120),
    });
    expect(memoryStateOf({ embeddingOk: false })).toEqual({ kind: "failed", reason: "" });
    expect(memoryStateOf(null)).toEqual({ kind: "unknown" });
    expect(memoryStateOf({ embeddingOk: true })).toEqual({ kind: "ok", provider: "—" });
  });
});
