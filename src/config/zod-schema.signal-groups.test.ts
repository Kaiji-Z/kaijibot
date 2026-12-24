import { describe, expect, it } from "vitest";
import { validateConfigObject } from "./config.js";

// Renamed from "signal groups": signal is an upstream-reference channel without
// source in KaijiBot; feishu is the bundled channel whose groups schema guards
// the same per-group override + strict-entry behavior.
describe("bundled channel groups schema", () => {
  it("accepts top-level feishu groups overrides", () => {
    const res = validateConfigObject({
      channels: {
        feishu: {
          dmPolicy: "open",
          allowFrom: ["*"],
          groups: {
            "*": {
              requireMention: false,
            },
            ou_1234567890: {
              requireMention: true,
            },
          },
        },
      },
    });

    expect(res.ok).toBe(true);
  });

  it("accepts per-account feishu groups overrides", () => {
    const res = validateConfigObject({
      channels: {
        feishu: {
          dmPolicy: "open",
          allowFrom: ["*"],
          accounts: {
            primary: {
              groups: {
                "*": {
                  requireMention: false,
                },
              },
            },
          },
        },
      },
    });

    expect(res.ok).toBe(true);
  });

  it("rejects unknown keys in feishu groups entries", () => {
    const res = validateConfigObject({
      channels: {
        feishu: {
          dmPolicy: "open",
          allowFrom: ["*"],
          groups: {
            "*": {
              requireMention: false,
              nope: true,
            },
          },
        },
      },
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((issue) => issue.path.startsWith("channels.feishu.groups"))).toBe(
        true,
      );
    }
  });
});
