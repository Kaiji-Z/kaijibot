import { describe, expect, it } from "vitest";
import {
  antigravityConcreteModelId,
  readAntigravityCurrentModel,
  readAntigravityModelOptions,
} from "./models.ts";

// agy 1.6.7's session/new, as the wire probe of 2027-01-01 read it (A7-wire-probe.txt), trimmed.
const AGY_SESSION = {
  models: {
    availableModels: [
      { id: "gemini-4-neon-low", name: "Gemini Neon (Low)" },
      { id: "gemini-4-neon-medium", name: "Gemini Neon (Medium)" },
      { id: "gemini-4-neon-high", name: "Gemini Neon (High)" },
      { id: "gemini-4-neon-xhigh", name: "Gemini Neon (XHigh)" },
      { id: "gemini-4-carbon-high", name: "Gemini Carbon (High)" },
      { id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
      { id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
    ],
  },
  configOptions: [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: "gemini-4-neon",
      options: [
        { value: "gemini-4-neon", name: "Gemini Neon" },
        { value: "gemini-4-carbon", name: "Gemini Carbon" },
        { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
      ],
    },
    {
      id: "thought_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: "high",
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "Extra" },
      ],
    },
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: "default",
      options: [{ value: "default", name: "Default" }],
    },
  ],
};

describe("readAntigravityCurrentModel", () => {
  it("reads the model and the thought level from the options agy answers with, and joins them as the list does", () => {
    expect(readAntigravityModelOptions(AGY_SESSION)).toEqual({
      model: "gemini-4-neon",
      thoughtLevel: "high",
    });
    expect(readAntigravityCurrentModel(AGY_SESSION)).toEqual({
      id: "gemini-4-neon-high",
      model: "gemini-4-neon",
      thoughtLevel: "high",
    });
  });

  it("names the model alone when the list has no variant of it with that level", () => {
    const orchestrator = {
      ...AGY_SESSION,
      configOptions: AGY_SESSION.configOptions.map((option) =>
        option.id === "model" ? { ...option, currentValue: "gemini-pro-orchestrator" } : option,
      ),
    };
    expect(readAntigravityCurrentModel(orchestrator).id).toBe("gemini-pro-orchestrator");
  });

  it("falls back to the currentModelId the protocol names, and to nothing when the session says nothing", () => {
    expect(readAntigravityCurrentModel({ models: { currentModelId: "m-fast" } })).toEqual({
      id: "m-fast",
      model: "m-fast",
      thoughtLevel: "",
    });
    expect(readAntigravityCurrentModel({})).toEqual({ id: "", model: "", thoughtLevel: "" });
    expect(readAntigravityCurrentModel({ configOptions: null, models: null }).id).toBe("");
  });

  it("leaves a level out that the list does not pair with the model", () => {
    expect(
      antigravityConcreteModelId(
        { model: "gemini-4-neon", thoughtLevel: "ultra" },
        AGY_SESSION.models.availableModels.map((m) => m.id),
      ),
    ).toBe("gemini-4-neon");
    expect(antigravityConcreteModelId({ model: "", thoughtLevel: "high" }, [])).toBe("");
  });
});
