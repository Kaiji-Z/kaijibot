import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateConfigObject } from "./config.js";

// iMessage is upstream-reference only in KaijiBot: its schema (including the
// remoteHost/attachmentRoot hardening) ships with the upstream checkout, and a
// channel this fork does not bundle validates as passthrough. These guards
// reactivate as soon as the imessage schema is bundled.
const imessageSchemaBundled = existsSync(
  path.join(process.cwd(), "extensions", "imessage", "kaijibot.plugin.json"),
);

describe("config schema regressions", () => {
  it("accepts nested feishu group overrides", () => {
    const res = validateConfigObject({
      channels: {
        feishu: {
          groups: {
            "-1001234567890": {
              requireMention: true,
              allowFrom: ["ou_sender_1"],
            },
          },
        },
      },
    });

    expect(res.ok).toBe(true);
  });

  it('accepts memorySearch fallback "voyage"', () => {
    const res = validateConfigObject({
      agents: {
        defaults: {
          memorySearch: {
            fallback: "voyage",
          },
        },
      },
    });

    expect(res.ok).toBe(true);
  });

  it('accepts memorySearch provider "mistral"', () => {
    const res = validateConfigObject({
      agents: {
        defaults: {
          memorySearch: {
            provider: "mistral",
          },
        },
      },
    });

    expect(res.ok).toBe(true);
  });

  it('accepts memorySearch provider "bedrock"', () => {
    const res = validateConfigObject({
      agents: {
        defaults: {
          memorySearch: {
            provider: "bedrock",
          },
        },
      },
    });

    expect(res.ok).toBe(true);
  });

  it("accepts memorySearch.qmd.extraCollections", () => {
    const res = validateConfigObject({
      agents: {
        defaults: {
          memorySearch: {
            qmd: {
              extraCollections: [
                { path: "/shared/team-notes", name: "team-notes", pattern: "**/*.md" },
              ],
            },
          },
        },
      },
    });

    expect(res.ok).toBe(true);
  });

  it("accepts agents.list[].memorySearch.qmd.extraCollections", () => {
    const res = validateConfigObject({
      agents: {
        list: [
          {
            id: "main",
            memorySearch: {
              qmd: {
                extraCollections: [
                  { path: "/shared/team-notes", name: "team-notes", pattern: "**/*.md" },
                ],
              },
            },
          },
        ],
      },
    });

    expect(res.ok).toBe(true);
  });

  it("accepts string values for agents defaults model inputs", () => {
    const res = validateConfigObject({
      agents: {
        defaults: {
          model: "anthropic/claude-opus-4-6",
          imageModel: "openai/gpt-4.1-mini",
        },
      },
    });

    expect(res.ok).toBe(true);
  });

  it("accepts pdf default model and limits", () => {
    const res = validateConfigObject({
      agents: {
        defaults: {
          pdfModel: {
            primary: "anthropic/claude-opus-4-6",
            fallbacks: ["openai/gpt-5.4-mini"],
          },
          pdfMaxBytesMb: 12,
          pdfMaxPages: 25,
        },
      },
    });

    expect(res.ok).toBe(true);
  });

  it("rejects non-positive pdf limits", () => {
    const res = validateConfigObject({
      agents: {
        defaults: {
          pdfModel: { primary: "openai/gpt-5.4-mini" },
          pdfMaxBytesMb: 0,
          pdfMaxPages: 0,
        },
      },
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((issue) => issue.path.includes("agents.defaults.pdfMax"))).toBe(true);
    }
  });

  it("accepts browser.extraArgs for proxy and custom flags", () => {
    const res = validateConfigObject({
      browser: {
        extraArgs: ["--proxy-server=http://127.0.0.1:7890"],
      },
    });

    expect(res.ok).toBe(true);
  });

  it("rejects browser.extraArgs with non-array value", () => {
    const res = validateConfigObject({
      browser: {
        extraArgs: "--proxy-server=http://127.0.0.1:7890" as unknown,
      },
    });

    expect(res.ok).toBe(false);
  });

  it("accepts discovery.wideArea.domain for unicast DNS-SD", () => {
    const res = validateConfigObject({
      discovery: {
        wideArea: {
          enabled: true,
          domain: "kaijibot.internal",
        },
      },
    });

    expect(res.ok).toBe(true);
  });

  describe.skipIf(!imessageSchemaBundled)("iMessage schema hardening (upstream)", () => {
    it("accepts safe iMessage remoteHost", () => {
      const res = validateConfigObject({
        channels: {
          imessage: {
            remoteHost: "bot@gateway-host",
          },
        },
      });

      expect(res.ok).toBe(true);
    });

    it("rejects unsafe iMessage remoteHost", () => {
      const res = validateConfigObject({
        channels: {
          imessage: {
            remoteHost: "bot@gateway-host -oProxyCommand=whoami",
          },
        },
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.issues[0]?.path).toBe("channels.imessage.remoteHost");
      }
    });

    it("accepts iMessage attachment root patterns", () => {
      const res = validateConfigObject({
        channels: {
          imessage: {
            attachmentRoots: ["/Users/*/Library/Messages/Attachments"],
            remoteAttachmentRoots: ["/Volumes/relay/attachments"],
          },
        },
      });

      expect(res.ok).toBe(true);
    });

    it("rejects relative iMessage attachment roots", () => {
      const res = validateConfigObject({
        channels: {
          imessage: {
            attachmentRoots: ["./attachments"],
          },
        },
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.issues[0]?.path).toBe("channels.imessage.attachmentRoots.0");
      }
    });
  });

  // Documents as attachments (D1 of .goal/SPEC-docs-attachments.md). `gateway` is a strict
  // object: the switch has to be declared here, or a config that sets it would not load at all.
  it("accepts gateway.attachments.documents, and nothing else under attachments", () => {
    expect(validateConfigObject({ gateway: { attachments: { documents: true } } }).ok).toBe(true);
    expect(validateConfigObject({ gateway: { attachments: {} } }).ok).toBe(true);

    const unknown = validateConfigObject({ gateway: { attachments: { spreadsheets: true } } });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.issues[0]?.path).toBe("gateway.attachments");
    }
  });

  // U1 (.goal/SPEC-needs-you-activity.md §3): gateway.controlUi.multiUser — the Control UI
  // multi-user switch, default true. `controlUi` is a strict object, so the key has to be
  // declared here; the default is zod's, and an explicit false is what turns the feature off.
  it("accepts gateway.controlUi.multiUser, defaulting to true, with an explicit false", () => {
    const byDefault = validateConfigObject({ gateway: { controlUi: {} } });
    expect(byDefault.ok).toBe(true);
    if (byDefault.ok) {
      expect(byDefault.config.gateway?.controlUi?.multiUser).toBe(true);
    }

    const off = validateConfigObject({ gateway: { controlUi: { multiUser: false } } });
    expect(off.ok).toBe(true);
    if (off.ok) {
      expect(off.config.gateway?.controlUi?.multiUser).toBe(false);
    }

    const notBoolean = validateConfigObject({ gateway: { controlUi: { multiUser: "yes" } } });
    expect(notBoolean.ok).toBe(false);
    if (!notBoolean.ok) {
      expect(notBoolean.issues[0]?.path).toBe("gateway.controlUi.multiUser");
    }
  });
});
