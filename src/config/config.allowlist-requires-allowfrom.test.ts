import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateConfigObject } from "./config.js";

// The strict "allowlist requires non-empty allowFrom" refinement ships with the upstream
// channel schemas (telegram/signal/discord/whatsapp), which are upstream-reference only in
// KaijiBot — an unbundled channel validates as passthrough here. These guards reactivate as
// soon as one of those channel schemas is bundled.
const upstreamChannelSchemaBundled = ["telegram", "signal", "discord", "whatsapp"].some((id) =>
  existsSync(path.join(process.cwd(), "extensions", id, "kaijibot.plugin.json")),
);

function expectChannelAllowlistIssue(
  result: ReturnType<typeof validateConfigObject>,
  path: string | readonly string[],
) {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    const pathParts = Array.isArray(path) ? path : [path];
    expect(
      result.issues.some((issue) => pathParts.every((part) => issue.path.includes(part))),
    ).toBe(true);
  }
}

// KaijiBot bundles only feishu/wechat channels; the strict
// dmPolicy="allowlist" requires non-empty allowFrom check belonged to
// upstream-only channels (telegram/signal/discord/whatsapp) that have no code
// in this repo. Feishu defaults allowFrom to ["*"], so the allowlist invariant
// is satisfied by default there; the policy/allowFrom consistency that IS
// enforced for the bundled feishu channel is guarded below.
describe("channels policy/allowFrom consistency (bundled channels)", () => {
  it('rejects feishu dmPolicy="open" with non-wildcard allowFrom', () => {
    expectChannelAllowlistIssue(
      validateConfigObject({
        channels: { feishu: { dmPolicy: "open", allowFrom: ["ou_sender_1"] } },
      }),
      "channels.feishu.allowFrom",
    );
  });

  it('accepts feishu dmPolicy="open" with wildcard allowFrom', () => {
    const res = validateConfigObject({
      channels: { feishu: { dmPolicy: "open", allowFrom: ["*"] } },
    });
    expect(res.ok).toBe(true);
  });

  it('accepts feishu dmPolicy="allowlist" with allowFrom', () => {
    const res = validateConfigObject({
      channels: { feishu: { dmPolicy: "allowlist", allowFrom: ["ou_sender_1"] } },
    });
    expect(res.ok).toBe(true);
  });

  it('accepts feishu dmPolicy="allowlist" without allowFrom (allowFrom defaults to ["*"])', () => {
    const res = validateConfigObject({
      channels: { feishu: { dmPolicy: "allowlist" } },
    });
    expect(res.ok).toBe(true);
  });

  it("accepts feishu account allowlist when parent allowFrom exists", () => {
    const res = validateConfigObject({
      channels: {
        feishu: {
          dmPolicy: "allowlist",
          allowFrom: ["ou_sender_1"],
          accounts: { work: { dmPolicy: "allowlist" } },
        },
      },
    });
    expect(res.ok).toBe(true);
  });
});

describe.skipIf(!upstreamChannelSchemaBundled)(
  'dmPolicy="allowlist" requires non-empty allowFrom (upstream channel schemas)',
  () => {
    it.each([
      {
        name: "telegram",
        config: { telegram: { dmPolicy: "allowlist", botToken: "fake" } },
        issuePath: "channels.telegram.allowFrom",
      },
      {
        name: "signal",
        config: { signal: { dmPolicy: "allowlist" } },
        issuePath: "channels.signal.allowFrom",
      },
      {
        name: "discord",
        config: { discord: { dmPolicy: "allowlist" } },
        issuePath: ["channels.discord", "allowFrom"],
      },
      {
        name: "whatsapp",
        config: { whatsapp: { dmPolicy: "allowlist" } },
        issuePath: "channels.whatsapp.allowFrom",
      },
    ] as const)('rejects $name dmPolicy="allowlist" without allowFrom', ({ config, issuePath }) => {
      expectChannelAllowlistIssue(validateConfigObject({ channels: config }), issuePath);
    });
  },
);
