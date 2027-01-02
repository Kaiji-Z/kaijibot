import { describe, expect, it } from "vitest";
import {
  resolveLegacyAuthChoiceAliasesForCli,
  formatDeprecatedNonInteractiveAuthChoiceError,
  normalizeLegacyOnboardAuthChoice,
  resolveDeprecatedAuthChoiceReplacement,
} from "./auth-choice-legacy.js";

describe("auth choice legacy aliases", () => {
  // The alias mechanism is manifest-driven (deprecatedChoiceIds). Since 2027-01-02 the one
  // declared is openai's codex-cli: the anthropic cli choice — and its claude-cli alias — left
  // with the Claude CLI credential route.
  it("maps the declared cli alias (codex-cli) to its plugin's choice", () => {
    expect(normalizeLegacyOnboardAuthChoice("codex-cli")).toBe("openai-codex");
    expect(resolveDeprecatedAuthChoiceReplacement("codex-cli")).toEqual({
      normalized: "openai-codex",
      message:
        'Auth choice "codex-cli" is deprecated; using OpenAI Codex (ChatGPT OAuth) setup instead.',
    });
    expect(formatDeprecatedNonInteractiveAuthChoiceError("codex-cli")).toBe(
      'Auth choice "codex-cli" is deprecated.\nUse "--auth-choice openai-codex".',
    );
  });

  it("sources deprecated cli aliases from plugin manifests, and claude-cli is no longer one", () => {
    expect(resolveLegacyAuthChoiceAliasesForCli()).toEqual(["codex-cli"]);
    expect(normalizeLegacyOnboardAuthChoice("claude-cli")).toBe("claude-cli");
    expect(resolveDeprecatedAuthChoiceReplacement("claude-cli")).toBeUndefined();
  });
});
