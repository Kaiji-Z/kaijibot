import { describe, expect, it } from "vitest";
import {
  collectUnsupportedSecretRefConfigCandidates,
  getUnsupportedSecretRefSurfacePatterns,
} from "./unsupported-surface-policy.js";

describe("unsupported SecretRef surface policy metadata", () => {
  it("exposes the canonical unsupported surface patterns", () => {
    // The canonical list is the core policy patterns plus whatever the bundled
    // channel security contracts contribute. In KaijiBot no bundled channel
    // contributes patterns (discord/whatsapp are upstream-only), so the
    // canonical list is exactly the core set.
    expect(getUnsupportedSecretRefSurfacePatterns()).toEqual([
      "commands.ownerDisplaySecret",
      "hooks.token",
      "hooks.gmail.pushToken",
      "hooks.mappings[].sessionKey",
      "auth-profiles.oauth.*",
    ]);
  });

  it("discovers concrete config candidates for unsupported mutable surfaces", () => {
    const candidates = collectUnsupportedSecretRefConfigCandidates({
      commands: { ownerDisplaySecret: { source: "env", provider: "default", id: "OWNER" } },
      hooks: {
        token: { source: "env", provider: "default", id: "HOOK_TOKEN" },
        gmail: { pushToken: { source: "env", provider: "default", id: "GMAIL_PUSH" } },
        mappings: [{ sessionKey: { source: "env", provider: "default", id: "S0" } }],
      },
      channels: {
        discord: {
          threadBindings: {
            webhookToken: { source: "env", provider: "default", id: "DISCORD_WEBHOOK" },
          },
          accounts: {
            ops: {
              threadBindings: {
                webhookToken: {
                  source: "env",
                  provider: "default",
                  id: "DISCORD_WEBHOOK_OPS",
                },
              },
            },
          },
        },
        whatsapp: {
          creds: { json: { source: "env", provider: "default", id: "WHATSAPP_JSON" } },
          accounts: {
            ops: {
              creds: {
                json: { source: "env", provider: "default", id: "WHATSAPP_JSON_OPS" },
              },
            },
          },
        },
      },
    });

    // Channels without a bundled security contract (discord/whatsapp above) are
    // ignored by the discovery loop — only the core surfaces produce candidates.
    expect(candidates.map((candidate) => candidate.path).toSorted()).toEqual(
      [
        "commands.ownerDisplaySecret",
        "hooks.token",
        "hooks.gmail.pushToken",
        "hooks.mappings.0.sessionKey",
      ].toSorted(),
    );
  });
});
