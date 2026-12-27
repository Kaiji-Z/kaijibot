import { describe, expect, it } from "vitest";
import { AuthStorage } from "../agent-engine/auth-storage.js";
import { ModelRegistry } from "../agent-engine/model-registry.js";

// A model that the bundled pi-ai provider data declares keeps the name that data gives it: the
// model catalog adds what live discovery finds and skips a provider+id the bundle already has, so
// a name the bundle gets wrong outlives the models.dev data that corrected it.
// `opencode-go/deepseek-v4.1-flash` read "DeepSeek V4.1 Flash 1017" after OpenCode Go pointed the
// id at the December 14 build, and went on reading that way until the bundle did (pi-ai 1.11.0).
describe("bundled provider data", () => {
  it("names opencode-go/deepseek-v4.1-flash after the build the id serves, not the retired 1017", () => {
    const registry = ModelRegistry.inMemory(AuthStorage.inMemory({}));
    const model = registry.find("opencode-go", "deepseek-v4.1-flash");

    expect(model, "the bundle no longer declares opencode-go/deepseek-v4.1-flash").not.toBeNull();
    expect(model?.name).not.toBe("DeepSeek V4.1 Flash 1017");
  });
});
