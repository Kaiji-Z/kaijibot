import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { withEnvAsync } from "../test-utils/env.js";
import { connectOk, installGatewayTestHooks, rpcReq } from "./test-helpers.js";
import { withServer } from "./test-with-server.js";

installGatewayTestHooks({ scope: "suite" });

// Skip on CI: requires upstream-only channels/plugins not bundled in KaijiBot
describe.skipIf(process.env.CI)("gateway skills.status", () => {
  it("does not expose raw config values to operator.read clients", async () => {
    // This fork bundles only feishu/wechat channels and ships no skill that requires channel
    // config, so the check targets a temp bundled-skills dir with a probe skill whose
    // metadata requires the feishu channel credential — the intent (skills.status reports
    // config requirement checks without leaking raw values) is channel-generic.
    const skillsDir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-skills-status-"));
    try {
      await fs.mkdir(path.join(skillsDir, "channel-secret-probe"), { recursive: true });
      await fs.writeFile(
        path.join(skillsDir, "channel-secret-probe", "SKILL.md"),
        [
          "---",
          "name: channel-secret-probe",
          'description: "Probe skill verifying skills.status config checks never leak raw config values."',
          "metadata:",
          "  {",
          '    "kaijibot":',
          "      {",
          '        "requires": { "config": ["channels.feishu.appSecret"] },',
          "      },",
          "  }",
          "---",
          "",
          "Probe body.",
          "",
        ].join("\n"),
        "utf-8",
      );

      await withEnvAsync({ KAIJIBOT_BUNDLED_SKILLS_DIR: skillsDir }, async () => {
        const secret = "feishu-app-secret-abc"; // pragma: allowlist secret
        const { writeConfigFile } = await import("../config/config.js");
        await writeConfigFile({
          session: { mainKey: "main-test" },
          channels: {
            feishu: {
              appId: "cli-test-app",
              appSecret: secret,
            },
          },
        });

        await withServer(async (ws) => {
          await connectOk(ws, { token: "secret", scopes: ["operator.read"] });
          const res = await rpcReq<{
            skills?: Array<{
              name?: string;
              configChecks?: Array<
                { path?: string; satisfied?: boolean } & Record<string, unknown>
              >;
            }>;
          }>(ws, "skills.status", {});

          expect(res.ok).toBe(true);
          expect(JSON.stringify(res.payload)).not.toContain(secret);

          const probe = res.payload?.skills?.find((s) => s.name === "channel-secret-probe");
          expect(probe).toBeTruthy();
          const check = probe?.configChecks?.find((c) => c.path === "channels.feishu.appSecret");
          expect(check).toBeTruthy();
          expect(check?.satisfied).toBe(true);
          expect(check && "value" in check).toBe(false);
        });
      });
    } finally {
      await fs.rm(skillsDir, { recursive: true, force: true });
    }
  });
});
