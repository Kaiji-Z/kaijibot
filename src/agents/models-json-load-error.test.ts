import { describe, expect, it, vi } from "vitest";
import { createModelsJsonLoadErrorReporter } from "./models-json-load-error.js";

const SCHEMA_ERROR = [
  "Invalid models.json schema:",
  "  - providers.zai.modelOverrides.glm-5.3-flash.input.2: must be equal to constant",
  "  - providers.openrouter.modelOverrides.a.input.2: must be equal to constant",
  "  - providers.openrouter.modelOverrides.b.input.2: must be equal to constant",
  "  - providers.openrouter.modelOverrides.c.input.2: must be equal to constant",
  "  - providers.openrouter.modelOverrides.d.input.2: must be equal to constant",
  "",
  "File: /agents/main/models.json",
].join("\n");

describe("the models.json load error reporter", () => {
  it("reports an error once, however many registries hit it", () => {
    const warn = vi.fn();
    const report = createModelsJsonLoadErrorReporter({ warn });

    report(SCHEMA_ERROR);
    report(SCHEMA_ERROR);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      [
        "models.json is not read by the model registry; only the built-in catalog is in use until it is fixed:",
        "Invalid models.json schema:",
        "  - providers.zai.modelOverrides.glm-5.3-flash.input.2: must be equal to constant",
        "  - providers.openrouter.modelOverrides.a.input.2: must be equal to constant",
        "… and 3 more",
        "File: /agents/main/models.json",
      ].join("\n"),
    );
  });

  it("reports a different error, and the same one again after a read that succeeded", () => {
    const warn = vi.fn();
    const report = createModelsJsonLoadErrorReporter({ warn });

    report("Failed to parse models.json: Unexpected token\n\nFile: /a/models.json");
    report(SCHEMA_ERROR);
    report(undefined);
    report(undefined);
    report(SCHEMA_ERROR);

    expect(warn).toHaveBeenCalledTimes(3);
  });

  it("says nothing while the file reads", () => {
    const warn = vi.fn();
    const report = createModelsJsonLoadErrorReporter({ warn });

    report(undefined);

    expect(warn).not.toHaveBeenCalled();
  });
});
