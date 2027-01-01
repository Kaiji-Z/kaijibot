import { describe, expect, it } from "vitest";
import { resolveAntigravityPluginConfig } from "./config.ts";

describe("resolveAntigravityPluginConfig", () => {
  it("reads the command, agy's home and full access, and defaults to managed", () => {
    expect(
      resolveAntigravityPluginConfig({
        command: " /opt/agy ",
        geminiDir: " /real/home/.gemini ",
        fullAccess: true,
      }),
    ).toEqual({ command: "/opt/agy", geminiDir: "/real/home/.gemini", fullAccess: true });
    expect(
      resolveAntigravityPluginConfig({ agyHome: " /real/home ", fullAccess: "yes", geminiDir: 7 }),
    ).toEqual({ agyHome: "/real/home", fullAccess: false });
    expect(resolveAntigravityPluginConfig(null)).toEqual({ fullAccess: false });
  });
});
