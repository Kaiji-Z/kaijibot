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
