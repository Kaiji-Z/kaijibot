// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=models"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { mergePatch } from "../../test-fixtures/merge-patch.ts";
import { SystemRig, type Responder } from "../../test-fixtures/system-rig.tsx";
import { ModelConfigPanel } from "./ModelConfigPanel.tsx";

// 系统 › 模型 acceptance (operator 2026-12-22): the provider list renders from
// auth.listProviderAuthOptions with the active/keyed dots, a pasted key goes out as
// auth.storeApiKey, selecting a model writes agents.defaults.model through the
// read-modify-write config patch, a custom provider is created/read/deleted through
// models.providers in the same patch, and the search filters the list. The catalog card
// keeps its fullCatalog toggle.

let diskConfig: Record<string, unknown>;
let storeKeyCalls: Array<Record<string, unknown>>;

const baseConfig = () => ({
  agents: {
    defaultId: "main",
    defaults: { model: "zai/glm-5.3-flash" },
    list: [{ id: "main" }],
  },
  models: {
    providers: {
      zai: { baseUrl: "https://api.z.ai", models: [{ id: "glm-5.3-flash" }] },
      "my-relay": {
        baseUrl: "https://relay.example/v1",
        api: "openai-completions",
        models: [{ id: "relay-mini", name: "Relay Mini", reasoning: true, contextWindow: 32000 }],
      },
    },
  },
});

const responders = (): Record<string, Responder> => ({
  "auth.listProviderAuthOptions": () => ({
    providers: [
      {
        providerId: "zai",
        providerLabel: "Z.AI",
        configured: true,
        authOptions: [{ id: "api_key", label: "API key", kind: "api_key", endpoint: "ep-1" }],
      },
      {
        providerId: "openai",
        providerLabel: "OpenAI",
        // The store flips after a key was saved (as the gateway's auth-profile store would).
        configured: storeKeyCalls.length > 0,
        authOptions: [{ id: "api_key", label: "API key", kind: "api_key" }],
      },
    ],
  }),
  "auth.listProviderStatus": () => ({ providers: ["zai"] }),
  "auth.storeApiKey": (params: Record<string, unknown> | undefined) => {
    storeKeyCalls.push(params ?? {});
    return { ok: true };
  },
  "models.list": (params: Record<string, unknown> | undefined) => ({
    models: [
      { provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash", contextWindow: 1_000_000 },
      { provider: "zai", id: "glm-5.1", name: "GLM 5.1", reasoning: true },
      ...(params?.fullCatalog === true
        ? [{ provider: "openai", id: "gpt-x", name: "GPT X", contextWindow: 128_000 }]
        : []),
    ],
  }),
  "config.get": () => ({ exists: true, valid: true, hash: "h1", resolved: diskConfig }),
  "config.patch": (params: Record<string, unknown> | undefined) => {
    // The gateway merges the patch (null deletes, omitted keys survive) — answering with a
    // wholesale replace would let a broken patch shape slip through the assertions.
    diskConfig = mergePatch(diskConfig, JSON.parse(String(params?.raw))) as Record<string, unknown>;
    return { ok: true };
  },
});

let rig: SystemRig;

beforeEach(async () => {
  await i18n.setLocale("en");
  diskConfig = baseConfig();
  storeKeyCalls = [];
});

afterEach(() => {
  cleanup();
  rig?.stop();
});

const renderPanel = async () => {
  rig = await SystemRig.start(responders());
  render(<ModelConfigPanel />);
  await rig.settle();
};

const waitAnswered = async (check: () => void): Promise<void> => {
  await waitFor(async () => {
    await rig.answerAll();
    check();
  });
};

describe("ModelConfigPanel", () => {
  it("renders the default card and the provider list, and marks the active provider", async () => {
    await renderPanel();
    expect(screen.getByTestId("models-default-value").textContent).toBe("zai/glm-5.3-flash");
    const zaiRow = screen.getByTestId("models-provider-zai");
    expect(zaiRow.className).toContain("is-selected"); // the default model's provider pre-selected
    expect(zaiRow.querySelector(".models-mgr__dot")?.className).toContain("is-active");
    expect(screen.getByTestId("models-provider-openai")).toBeDefined();
    // The custom provider shows its own group.
    expect(screen.getByTestId("models-provider-my-relay")).toBeDefined();
    // The catalog card is there with its toggle.
    expect(screen.getByTestId("models-catalog-card")).toBeDefined();
  });

  it("saves a pasted API key through auth.storeApiKey with the auth endpoint", async () => {
    await renderPanel();
    fireEvent.click(screen.getByTestId("models-provider-openai"));
    await rig.settle();
    fireEvent.change(screen.getByTestId("models-key-input"), { target: { value: "sk-test" } });
    fireEvent.click(screen.getByTestId("models-key-save"));
    await waitAnswered(() => {
      expect(storeKeyCalls.length).toBe(1);
    });
    // openai's auth option carries no endpoint — the key goes out without one.
    expect(storeKeyCalls[0]).toEqual({ provider: "openai", apiKey: "sk-test" });
    await waitAnswered(() => {
      expect(
        screen.getByTestId("models-provider-openai").querySelector(".models-mgr__dot")?.className,
      ).toContain("is-keyed");
    });
  });

  it("selecting a model writes the default model through the config patch", async () => {
    await renderPanel();
    fireEvent.change(screen.getByTestId("models-model-select"), {
      target: { value: "zai/glm-5.1" },
    });
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("config.patch");
    });
    const raw = JSON.parse(String(rig.frames("config.patch").at(-1)?.params?.raw)) as {
      agents?: { defaults?: { model?: unknown } };
    };
    expect(raw.agents?.defaults?.model).toBe("zai/glm-5.1");
    expect(rig.frames("config.patch").at(-1)?.params?.baseHash).toBe("h1");
    await waitAnswered(() => {
      expect(screen.getByTestId("models-default-value").textContent).toBe("zai/glm-5.1");
    });
  });

  it("creates a custom provider through the config patch and shows its detail", async () => {
    await renderPanel();
    fireEvent.click(screen.getByTestId("models-add-custom"));
    fireEvent.change(screen.getByTestId("models-custom-name"), {
      target: { value: "Relay Two" },
    });
    fireEvent.change(screen.getByTestId("models-custom-baseurl"), {
      target: { value: "https://relay2.example/v1" },
    });
    fireEvent.change(screen.getByTestId("models-custom-model"), {
      target: { value: "relay2-big" },
    });
    fireEvent.click(screen.getByTestId("models-custom-create"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("config.patch");
    });
    const raw = JSON.parse(String(rig.frames("config.patch").at(-1)?.params?.raw)) as {
      models?: { providers?: Record<string, Record<string, unknown>> };
    };
    const entry = raw.models?.providers?.["relay-two"];
    expect(entry).toMatchObject({
      baseUrl: "https://relay2.example/v1",
      api: "openai-completions",
    });
    expect((entry?.models as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: "relay2-big",
      contextWindow: 128000,
    });
    await waitAnswered(() => {
      expect(screen.getByTestId("models-custom-key-input")).toBeDefined();
    });
    expect(screen.getByTestId("models-manager-detail").textContent).toContain(
      "https://relay2.example/v1",
    );
  });
  it("adds a model to an existing custom provider and deletes the provider on confirm", async () => {
    await renderPanel();
    fireEvent.click(screen.getByTestId("models-provider-my-relay"));
    await rig.settle();
    fireEvent.change(screen.getByTestId("models-custom-model-id"), {
      target: { value: "relay-max" },
    });
    fireEvent.change(screen.getByTestId("models-custom-model-window"), {
      target: { value: "64000" },
    });
    fireEvent.click(screen.getByTestId("models-custom-model-add"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("config.patch");
    });
    const raw = JSON.parse(String(rig.frames("config.patch").at(-1)?.params?.raw)) as {
      models?: { providers?: Record<string, { models?: Array<{ id: string }> }> };
    };
    expect(raw.models?.providers?.["my-relay"]?.models?.map((model) => model.id)).toEqual([
      "relay-mini",
      "relay-max",
    ]);

    // Let the add-model save's reload finish so the delete buttons unlock (busy clears).
    await rig.settle();
    fireEvent.click(screen.getByTestId("models-custom-delete"));
    fireEvent.click(screen.getByTestId("models-custom-delete-yes"));
    // The delete patch lands only when its answer is processed — poll on the state, not on
    // the sent frames (a frame being SENT does not mean its responder has run yet).
    await waitAnswered(() => {
      expect(
        (diskConfig as { models?: { providers?: Record<string, unknown> } }).models?.providers?.[
          "my-relay"
        ],
      ).toBeUndefined();
    });
    expect(
      (diskConfig as { models?: { providers?: Record<string, unknown> } }).models?.providers?.zai,
    ).toBeDefined();
  });

  it("saves a custom provider key into the config entry", async () => {
    await renderPanel();
    fireEvent.click(screen.getByTestId("models-provider-my-relay"));
    await rig.settle();
    fireEvent.change(screen.getByTestId("models-custom-key-input"), {
      target: { value: "sk-relay" },
    });
    fireEvent.click(screen.getByTestId("models-custom-key-save"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("config.patch");
    });
    const raw = JSON.parse(String(rig.frames("config.patch").at(-1)?.params?.raw)) as {
      models?: { providers?: Record<string, { apiKey?: string }> };
    };
    expect(raw.models?.providers?.["my-relay"]?.apiKey).toBe("sk-relay");
    await waitAnswered(() => {
      expect(screen.getByTestId("models-custom-key-configured")).toBeDefined();
    });
  });

  it("the search filters the provider list", async () => {
    await renderPanel();
    fireEvent.change(screen.getByTestId("models-search"), { target: { value: "open" } });
    expect(screen.getByTestId("models-provider-openai")).toBeDefined();
    expect(screen.queryByTestId("models-provider-zai")).toBeNull();
    expect(screen.queryByTestId("models-provider-my-relay")).toBeNull();
  });
});

// The favorites (operator 2026-12-25): the model allowlist (`agents.defaults.models`) edited
// from the catalog. A star is an unsaved change; one save is one minimal merge patch — the
// gateway lets `config.patch` through three times a minute.
describe("ModelConfigPanel favorites", () => {
  const withFavorites = (models: Record<string, unknown>) => {
    const base = baseConfig();
    diskConfig = {
      ...base,
      agents: { ...base.agents, defaults: { ...base.agents.defaults, models } },
    };
  };
  const favoritesOnDisk = () =>
    (diskConfig as { agents: { defaults: { models?: Record<string, unknown> } } }).agents.defaults
      .models;

  it("with no favorite saved the card says so, and every model of the keyed providers carries a star", async () => {
    await renderPanel();
    expect(screen.getByTestId("models-favorites-empty").textContent).toBe(
      "No favorites yet. Star models in the catalog below.",
    );
    expect(screen.getByTestId("models-favorite-zai/glm-5.1").getAttribute("aria-pressed")).toBe(
      "false",
    );
    // The catalog shows the keyed providers only until the full one is asked for.
    expect(screen.queryByTestId("models-favorite-openai/gpt-x")).toBeNull();
    expect(screen.queryByTestId("models-pending")).toBeNull();
  });

  it("stars are held as unsaved changes, and one save writes one patch", async () => {
    await renderPanel();
    fireEvent.click(screen.getByTestId("models-favorite-zai/glm-5.1"));
    expect(screen.getByTestId("models-pending").textContent).toContain("Unsaved changes: 1");
    fireEvent.click(screen.getByTestId("models-favorite-zai/glm-5.3-flash"));
    expect(screen.getByTestId("models-pending").textContent).toContain("Unsaved changes: 2");
    // What the picker will list once saved is shown at once.
    expect(screen.getByTestId("models-favorites-card").textContent).toContain("GLM 5.1");
    expect(screen.queryByTestId("models-favorites-empty")).toBeNull();
    expect(rig.frames("config.patch")).toHaveLength(0);

    fireEvent.click(screen.getByTestId("models-pending-save"));
    // The bar stands until the reload has landed: the stars never blink between the save and
    // the saved list coming back.
    await waitAnswered(() => {
      expect(screen.queryByTestId("models-pending")).toBeNull();
    });
    const patches = rig.frames("config.patch");
    expect(patches).toHaveLength(1);
    // Only the two changed keys, each with the empty entry: the rest of the config is not in it.
    expect(JSON.parse(String(patches[0]?.params?.raw))).toEqual({
      agents: { defaults: { models: { "zai/glm-5.1": {}, "zai/glm-5.3-flash": {} } } },
    });
    expect(patches[0]?.params?.baseHash).toBe("h1");
    expect(screen.getByTestId("models-notice").textContent).toBe("Favorites saved");
    expect(screen.getByTestId("models-favorite-zai/glm-5.1").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(favoritesOnDisk()).toEqual({ "zai/glm-5.1": {}, "zai/glm-5.3-flash": {} });
  });

  it("a saved favorite goes by an explicit null, a discarded change sends nothing", async () => {
    withFavorites({ "zai/glm-5.3-flash": { alias: "GLM" }, "old-model": {} });
    await renderPanel();
    expect(
      screen.getByTestId("models-favorite-zai/glm-5.3-flash").getAttribute("aria-pressed"),
    ).toBe("true");
    // An entry the catalog does not know (a bare id) is listed as it is written, and can go.
    const orphan = screen.getByTestId("models-favorite-row-old-model");
    expect(orphan.textContent).toContain("old-model");
    expect(orphan.textContent).toContain("not in the catalog");

    fireEvent.click(screen.getByTestId("models-favorite-remove-old-model"));
    expect(screen.getByTestId("models-pending").textContent).toContain("Unsaved changes: 1");
    fireEvent.click(screen.getByTestId("models-pending-discard"));
    expect(screen.queryByTestId("models-pending")).toBeNull();
    expect(screen.getByTestId("models-favorite-row-old-model")).toBeDefined();
    expect(rig.frames("config.patch")).toHaveLength(0);

    fireEvent.click(screen.getByTestId("models-favorite-zai/glm-5.3-flash"));
    fireEvent.click(screen.getByTestId("models-pending-save"));
    await waitAnswered(() => {
      expect(favoritesOnDisk()).toEqual({ "old-model": {} });
    });
    const patches = rig.frames("config.patch");
    expect(patches).toHaveLength(1);
    expect(JSON.parse(String(patches[0]?.params?.raw))).toEqual({
      agents: { defaults: { models: { "zai/glm-5.3-flash": null } } },
    });
    // The entry the patch does not name is what a merge patch leaves alone.
    await waitAnswered(() => {
      expect(screen.queryByTestId("models-pending")).toBeNull();
    });
    expect(
      screen.getByTestId("models-favorite-zai/glm-5.3-flash").getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("the last favorite can go too: saved, the list is empty again and every model is back", async () => {
    withFavorites({ "zai/glm-5.1": {} });
    await renderPanel();
    expect(screen.getByTestId("models-favorite-zai/glm-5.1").getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(screen.getByTestId("models-favorite-remove-zai/glm-5.1"));
    // The card shows what is saved plus the unsaved changes: with the last one taken out, the
    // empty state stands before the save as after it.
    expect(screen.getByTestId("models-favorites-empty")).toBeDefined();
    fireEvent.click(screen.getByTestId("models-pending-save"));
    await waitAnswered(() => {
      expect(favoritesOnDisk()).toEqual({});
    });
    const patches = rig.frames("config.patch");
    expect(patches).toHaveLength(1);
    expect(JSON.parse(String(patches[0]?.params?.raw))).toEqual({
      agents: { defaults: { models: { "zai/glm-5.1": null } } },
    });
    await waitAnswered(() => {
      expect(screen.queryByTestId("models-pending")).toBeNull();
    });
    expect(screen.getByTestId("models-favorites-empty").textContent).toBe(
      "No favorites yet. Star models in the catalog below.",
    );
    expect(screen.getByTestId("models-favorite-zai/glm-5.1").getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("the catalog search keeps the rows that match", async () => {
    await renderPanel();
    fireEvent.change(screen.getByTestId("models-catalog-search"), {
      target: { value: "glm-5.1" },
    });
    expect(screen.getByTestId("models-favorite-zai/glm-5.1")).toBeDefined();
    expect(screen.queryByTestId("models-favorite-zai/glm-5.3-flash")).toBeNull();
  });

  it("with favorites saved the catalog still lists every model of the keyed providers", async () => {
    // `models.list` without the full catalog is the allowlist: asked that way the card would
    // shrink to the favorites, and nothing could be starred again.
    withFavorites({ "zai/glm-5.3": {} });
    const zai = [
      { provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash", contextWindow: 1_000_000 },
      { provider: "zai", id: "glm-5.3", name: "GLM 5.3" },
      { provider: "zai", id: "glm-5.1", name: "GLM 5.1", reasoning: true },
    ];
    rig = await SystemRig.start({
      ...responders(),
      "models.list": (params: Record<string, unknown> | undefined) => ({
        models: params?.fullCatalog === true ? zai : zai.filter((model) => model.id === "glm-5.3"),
      }),
    });
    render(<ModelConfigPanel />);
    await rig.settle();
    expect(screen.getByTestId("models-favorite-zai/glm-5.3").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByTestId("models-favorite-zai/glm-5.3-flash")).toBeDefined();
    expect(screen.getByTestId("models-favorite-zai/glm-5.1")).toBeDefined();
  });
});
