import { describe, expect, it } from "vitest";
import type { ModelCatalogEntry } from "../../../rpc/system-data.ts";
import { pickerGroups, pickerRule, vendorGroup, WHOLE_CATALOG_FLOOR } from "./picker-options.ts";

// What the chat's model picker lists (operator 2026-12-25). `models.list` without the full
// catalog is what the gateway allows: the favorites (`agents.defaults.models`) when there are
// any, the whole catalog when there are none. So the list is taken as it is when favorites
// exist, and cut to the activated providers when they do not — a provider without a key is
// unreachable, and 46 providers of them is nobody's picker. The list is grouped by provider:
// the picker shows one provider at a time.

const model = (provider: string, id: string): ModelCatalogEntry => ({ provider, id });

const catalog = [
  model("anthropic", "claude-x"),
  model("deepseek", "deepseek-chat"),
  model("deepseek", "deepseek-reasoner"),
  model("openai", "gpt-x"),
  model("zai", "glm-5.3"),
  model("zai", "glm-5.3-flash"),
];

const scopeNone = { activated: [], running: [] };

describe("pickerRule", () => {
  it("follows the number of favorites, and says so when the config could not be read", () => {
    expect(pickerRule(2)).toEqual({ kind: "favorites", count: 2 });
    expect(pickerRule(0)).toEqual({ kind: "activated" });
    expect(pickerRule(null)).toEqual({ kind: "unknown" });
  });
});

describe("pickerGroups with favorites saved", () => {
  it("lists what the gateway allowed and nothing else — unfiltered", () => {
    // A favorite of a provider that lost its key still comes back from the gateway; the gateway
    // is the one that decides what a session may switch to, so the page does not cut its list.
    const groups = pickerGroups(
      [model("deepseek", "deepseek-chat"), model("openai", "gpt-x")],
      pickerRule(2),
      { activated: ["deepseek"], running: ["deepseek"] },
    );
    expect(groups.map((group) => group.provider)).toEqual(["deepseek", "openai"]);
  });

  it("puts the providers in use first — the session's, then the bot's default's — the rest behind", () => {
    const groups = pickerGroups(catalog, pickerRule(6), {
      activated: [],
      running: ["openai", "zai"],
    });
    expect(groups.map((group) => group.provider)).toEqual([
      "openai",
      "zai",
      "anthropic",
      "deepseek",
    ]);
    expect(groups[1]?.models.map((entry) => entry.id)).toEqual(["glm-5.3", "glm-5.3-flash"]);
  });

  it("names each model by the ref a pick is sent with", () => {
    const [group] = pickerGroups([model("zai", "glm-5.3")], pickerRule(1), scopeNone);
    expect(group?.models.map((entry) => entry.id)).toEqual(["glm-5.3"]);
  });
});

describe("pickerGroups with no favorite saved", () => {
  const rule = pickerRule(0);

  it("lists every model of the providers that hold a key, and of the ones in use", () => {
    const groups = pickerGroups(catalog, rule, { activated: ["deepseek"], running: ["zai"] });
    expect(groups.map((group) => group.provider)).toEqual(["zai", "deepseek"]);
    expect(groups.flatMap((group) => group.models.map((entry) => entry.id))).toEqual([
      "glm-5.3",
      "glm-5.3-flash",
      "deepseek-chat",
      "deepseek-reasoner",
    ]);
  });

  it("keeps a model that names no provider: there is nothing to judge it by", () => {
    const groups = pickerGroups([{ id: "bare" }, model("openai", "gpt-x")], rule, {
      activated: ["openai"],
      running: [],
    });
    expect(groups.map((group) => group.provider)).toEqual(["", "openai"]);
  });

  it("shows the whole list rather than nothing when the cut leaves nothing", () => {
    // The status call failed and nothing is in use: a picker with no model is no picker.
    const groups = pickerGroups(catalog, rule, scopeNone);
    expect(groups.flatMap((group) => group.models)).toHaveLength(catalog.length);
  });

  it("is empty for an empty catalog", () => {
    expect(pickerGroups([], rule, scopeNone)).toEqual([]);
  });
});

describe("pickerGroups when the config could not be read", () => {
  const many = Array.from({ length: WHOLE_CATALOG_FLOOR + 1 }, (_, index) =>
    model(`vendor-${index}`, "model"),
  );

  it("lists a short catalog whole — it is small enough to be nobody's problem", () => {
    const groups = pickerGroups(catalog, pickerRule(null), scopeNone);
    expect(groups.flatMap((group) => group.models)).toHaveLength(catalog.length);
  });

  it("cuts a long one to the providers that hold a key and the ones in use", () => {
    const groups = pickerGroups(many, pickerRule(null), {
      activated: ["vendor-3"],
      running: ["vendor-70"],
    });
    expect(groups.map((group) => group.provider)).toEqual(["vendor-3"]);
  });
});

describe("vendorGroup — a conversation on a vendor's own agent (C2)", () => {
  it("stands as a provider of its own: the backend names the group, each model is backend/id", () => {
    const group = vendorGroup({
      conversation: "switched",
      backend: "antigravity",
      current: "gemini-4-carbon-low",
      models: [
        { id: "gemini-4-carbon-low", name: "Gemini Carbon (Low)" },
        { id: "gemini-4-neon-high" },
      ],
    });
    expect(group.provider).toBe("antigravity");
    // The one the live session runs, as its agent states it — the picker marks it, whatever the
    // page's row says.
    expect(group.vendor).toEqual({ current: "gemini-4-carbon-low" });
    expect(group.models).toEqual([
      { id: "gemini-4-carbon-low", name: "Gemini Carbon (Low)", provider: "antigravity" },
      { id: "gemini-4-neon-high", provider: "antigravity" },
    ]);
  });

  it("keeps a conversation that has not started there yet as the vendor with no model to list", () => {
    // A bot configured for the vendor, before its first message: there is no session to read
    // the account's models off yet.
    const group = vendorGroup({
      conversation: "configured",
      backend: "antigravity",
      current: null,
      models: [],
      reason: "ACP_SESSION_NOT_FOUND",
    });
    expect(group.provider).toBe("antigravity");
    expect(group.models).toEqual([]);
    expect(group.vendor).toEqual({ current: null });
  });
});
