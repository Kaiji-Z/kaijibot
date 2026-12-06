import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveGatewayWatchdogTaskName } from "./constants.js";
import {
  installScheduledTask,
  readScheduledTaskCommand,
  resolveWatchdogScriptsDir,
} from "./schtasks.js";

const schtasksCalls: string[][] = [];
const schtasksResponses: { code: number; stdout: string; stderr: string }[] = [];

vi.mock("./schtasks-exec.js", () => ({
  execSchtasks: async (argv: string[]) => {
    schtasksCalls.push(argv);
    return schtasksResponses.shift() ?? { code: 0, stdout: "", stderr: "" };
  },
}));

beforeEach(() => {
  schtasksCalls.length = 0;
  schtasksResponses.length = 0;
});

describe("installScheduledTask", () => {
  async function withUserProfileDir(
    run: (tmpDir: string, env: Record<string, string>) => Promise<void>,
  ) {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-schtasks-install-"));
    const env = {
      USERPROFILE: tmpDir,
      KAIJIBOT_PROFILE: "default",
    };
    try {
      await run(tmpDir, env);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }

  it("writes quoted set assignments and escapes metacharacters", async () => {
    await withUserProfileDir(async (_tmpDir, env) => {
      const { scriptPath } = await installScheduledTask({
        env,
        stdout: new PassThrough(),
        programArguments: [
          "node",
          "gateway.js",
          "--display-name",
          "safe&whoami",
          "--percent",
          "%TEMP%",
          "--bang",
          "!token!",
        ],
        workingDirectory: "C:\\temp\\poc&calc",
        environment: {
          OC_INJECT: "safe & whoami | calc",
          OC_CARET: "a^b",
          OC_PERCENT: "%TEMP%",
          OC_BANG: "!token!",
          OC_QUOTE: 'he said "hi"',
          OC_EMPTY: "",
        },
      });

      const script = await fs.readFile(scriptPath, "utf8");
      expect(script).toContain('cd /d "C:\\temp\\poc&calc"');
      expect(script).toContain(
        'node gateway.js --display-name "safe&whoami" --percent "%%TEMP%%" --bang "^!token^!"',
      );
      expect(script).toContain('set "OC_INJECT=safe & whoami | calc"');
      expect(script).toContain('set "OC_CARET=a^^b"');
      expect(script).toContain('set "OC_PERCENT=%%TEMP%%"');
      expect(script).toContain('set "OC_BANG=^!token^!"');
      expect(script).toContain('set "OC_QUOTE=he said ^"hi^""');
      expect(script).not.toContain('set "OC_EMPTY=');
      expect(script).not.toContain("set OC_INJECT=");

      const parsed = await readScheduledTaskCommand(env);
      expect(parsed).toMatchObject({
        programArguments: [
          "node",
          "gateway.js",
          "--display-name",
          "safe&whoami",
          "--percent",
          "%TEMP%",
          "--bang",
          "!token!",
        ],
        workingDirectory: "C:\\temp\\poc&calc",
      });
      expect(parsed?.environment).toMatchObject({
        OC_INJECT: "safe & whoami | calc",
        OC_CARET: "a^b",
        OC_PERCENT: "%TEMP%",
        OC_BANG: "!token!",
        OC_QUOTE: 'he said "hi"',
      });
      expect(parsed?.environment).not.toHaveProperty("OC_EMPTY");

      expect(schtasksCalls[0]).toEqual(["/Query"]);
      expect(schtasksCalls[1]).toEqual(["/Query", "/TN", "KaijiBot Gateway"]);
      expect(schtasksCalls[2]?.[0]).toBe("/Change");
      expect(schtasksCalls[3]).toEqual(["/Run", "/TN", "KaijiBot Gateway"]);
    });
  });

  it("rejects line breaks in command arguments, env vars, and descriptions", async () => {
    await withUserProfileDir(async (_tmpDir, env) => {
      await expect(
        installScheduledTask({
          env,
          stdout: new PassThrough(),
          programArguments: ["node", "gateway.js", "bad\narg"],
          environment: {},
        }),
      ).rejects.toThrow(/Command argument cannot contain CR or LF/);

      await expect(
        installScheduledTask({
          env,
          stdout: new PassThrough(),
          programArguments: ["node", "gateway.js"],
          environment: { BAD: "line1\r\nline2" },
        }),
      ).rejects.toThrow(/Environment variable value cannot contain CR or LF/);

      await expect(
        installScheduledTask({
          env,
          stdout: new PassThrough(),
          description: "bad\ndescription",
          programArguments: ["node", "gateway.js"],
          environment: {},
        }),
      ).rejects.toThrow(/Task description cannot contain CR or LF/);
    });
  });

  it("uses /Create when the task does not exist yet", async () => {
    await withUserProfileDir(async (_tmpDir, env) => {
      schtasksResponses.push(
        { code: 0, stdout: "", stderr: "" },
        { code: 1, stdout: "", stderr: "ERROR: The system cannot find the file specified." },
      );

      await installScheduledTask({
        env,
        stdout: new PassThrough(),
        programArguments: ["node", "gateway.js"],
        environment: {},
      });

      expect(schtasksCalls[0]).toEqual(["/Query"]);
      expect(schtasksCalls[1]).toEqual(["/Query", "/TN", "KaijiBot Gateway"]);
      expect(schtasksCalls[2]?.[0]).toBe("/Create");
      expect(schtasksCalls[3]).toEqual(["/Run", "/TN", "KaijiBot Gateway"]);
    });
  });

  it("falls back to /Create when /Change fails on an existing task", async () => {
    await withUserProfileDir(async (_tmpDir, env) => {
      schtasksResponses.push(
        { code: 0, stdout: "", stderr: "" },
        { code: 0, stdout: "", stderr: "" },
        { code: 1, stdout: "", stderr: "ERROR: Access is denied." },
      );

      await installScheduledTask({
        env,
        stdout: new PassThrough(),
        programArguments: ["node", "gateway.js"],
        environment: {},
      });

      expect(schtasksCalls[0]).toEqual(["/Query"]);
      expect(schtasksCalls[1]).toEqual(["/Query", "/TN", "KaijiBot Gateway"]);
      expect(schtasksCalls[2]?.[0]).toBe("/Change");
      expect(schtasksCalls[3]?.[0]).toBe("/Create");
      expect(schtasksCalls[4]).toEqual(["/Run", "/TN", "KaijiBot Gateway"]);
    });
  });

  it("throws when /Run fails after updating an existing task", async () => {
    await withUserProfileDir(async (_tmpDir, env) => {
      schtasksResponses.push(
        { code: 0, stdout: "", stderr: "" },
        { code: 0, stdout: "", stderr: "" },
        { code: 0, stdout: "", stderr: "" },
        { code: 1, stdout: "", stderr: "ERROR: Access is denied." },
      );

      await expect(
        installScheduledTask({
          env,
          stdout: new PassThrough(),
          programArguments: ["node", "gateway.js"],
          environment: {},
        }),
      ).rejects.toThrow("schtasks run failed: ERROR: Access is denied.");

      expect(schtasksCalls[0]).toEqual(["/Query"]);
      expect(schtasksCalls[1]).toEqual(["/Query", "/TN", "KaijiBot Gateway"]);
      expect(schtasksCalls[2]?.[0]).toBe("/Change");
      expect(schtasksCalls[3]).toEqual(["/Run", "/TN", "KaijiBot Gateway"]);
    });
  });

  it("throws when /Run fails after creating a new task", async () => {
    await withUserProfileDir(async (_tmpDir, env) => {
      schtasksResponses.push(
        { code: 0, stdout: "", stderr: "" },
        { code: 1, stdout: "", stderr: "ERROR: The system cannot find the file specified." },
        { code: 0, stdout: "", stderr: "" },
        { code: 1, stdout: "", stderr: "ERROR: Access is denied." },
      );

      await expect(
        installScheduledTask({
          env,
          stdout: new PassThrough(),
          programArguments: ["node", "gateway.js"],
          environment: {},
        }),
      ).rejects.toThrow("schtasks run failed: ERROR: Access is denied.");

      expect(schtasksCalls[0]).toEqual(["/Query"]);
      expect(schtasksCalls[1]).toEqual(["/Query", "/TN", "KaijiBot Gateway"]);
      expect(schtasksCalls[2]?.[0]).toBe("/Create");
      expect(schtasksCalls[3]).toEqual(["/Run", "/TN", "KaijiBot Gateway"]);
    });
  });

  it("does not persist a frozen PATH snapshot into the generated task script", async () => {
    await withUserProfileDir(async (_tmpDir, env) => {
      const { scriptPath } = await installScheduledTask({
        env,
        stdout: new PassThrough(),
        programArguments: ["node", "gateway.js"],
        environment: {
          PATH: "C:\\Windows\\System32;C:\\Program Files\\Docker\\Docker\\resources\\bin",
          KAIJIBOT_GATEWAY_PORT: "18789",
        },
      });

      const script = await fs.readFile(scriptPath, "utf8");
      expect(script).not.toContain('set "PATH=');
      expect(script).toContain('set "KAIJIBOT_GATEWAY_PORT=18789"');
    });
  });

  // `kaijibot update` refreshes the service after installing, so that a new version's task
  // settings reach existing installs. When the files on disk are already the ones this version
  // writes, that refresh has nothing left to do.
  describe("skipUnchanged", () => {
    const GATEWAY_TASK = "KaijiBot Gateway";
    const WATCHDOG_TASK = resolveGatewayWatchdogTaskName("default");
    const registered = () => {
      for (let i = 0; i < 8; i += 1) {
        schtasksResponses.push({ code: 0, stdout: "", stderr: "" });
      }
    };
    const installArgs = (env: Record<string, string>) => ({
      env,
      programArguments: ["node", "gateway.js"],
      environment: { KAIJIBOT_GATEWAY_PORT: "18789" },
    });
    const refreshes = () =>
      schtasksCalls.filter((call) => call[0] === "/Change" || call[0] === "/Create");

    it("leaves a definition that is already the one this version writes", async () => {
      await withUserProfileDir(async (_tmpDir, env) => {
        registered();
        await installScheduledTask({ ...installArgs(env), stdout: new PassThrough() });
        // Replies the first install did not consume must not answer for the second one.
        schtasksCalls.length = 0;
        schtasksResponses.length = 0;
        registered();

        await installScheduledTask({
          ...installArgs(env),
          stdout: new PassThrough(),
          skipUnchanged: true,
        });

        expect(schtasksCalls).toEqual([
          ["/Query"],
          ["/Query", "/TN", GATEWAY_TASK],
          ["/Query", "/TN", WATCHDOG_TASK],
        ]);
      });
    });

    it("still refreshes when the gateway's launch settings changed", async () => {
      await withUserProfileDir(async (_tmpDir, env) => {
        registered();
        await installScheduledTask({ ...installArgs(env), stdout: new PassThrough() });
        // Replies the first install did not consume must not answer for the second one.
        schtasksCalls.length = 0;
        schtasksResponses.length = 0;
        registered();

        await installScheduledTask({
          ...installArgs(env),
          environment: { KAIJIBOT_GATEWAY_PORT: "18899" },
          stdout: new PassThrough(),
          skipUnchanged: true,
        });

        expect(refreshes().length).toBeGreaterThan(0);
      });
    });

    // The scheduler settings are not in the script; the revision line is what says the
    // definition on disk already has them.
    it("still refreshes a script written before the task revision line", async () => {
      await withUserProfileDir(async (_tmpDir, env) => {
        registered();
        const { scriptPath } = await installScheduledTask({
          ...installArgs(env),
          stdout: new PassThrough(),
        });
        const script = await fs.readFile(scriptPath, "utf8");
        await fs.writeFile(
          scriptPath,
          script.replace(/^rem kaijibot-task-revision: .*\r\n/m, ""),
          "utf8",
        );
        // Replies the first install did not consume must not answer for the second one.
        schtasksCalls.length = 0;
        schtasksResponses.length = 0;
        registered();

        await installScheduledTask({
          ...installArgs(env),
          stdout: new PassThrough(),
          skipUnchanged: true,
        });

        expect(refreshes().length).toBeGreaterThan(0);
      });
    });

    it.each([
      { name: "the gateway task is missing", missing: GATEWAY_TASK },
      { name: "the watchdog task is missing", missing: WATCHDOG_TASK },
    ])("still refreshes when $name", async ({ missing }) => {
      await withUserProfileDir(async (_tmpDir, env) => {
        registered();
        await installScheduledTask({ ...installArgs(env), stdout: new PassThrough() });
        // Replies the first install did not consume must not answer for the second one.
        schtasksCalls.length = 0;
        schtasksResponses.length = 0;
        schtasksResponses.push({ code: 0, stdout: "", stderr: "" });
        for (const task of [GATEWAY_TASK, WATCHDOG_TASK]) {
          schtasksResponses.push(
            task === missing
              ? { code: 1, stdout: "", stderr: "ERROR: The system cannot find the file specified." }
              : { code: 0, stdout: "", stderr: "" },
          );
        }
        registered();

        await installScheduledTask({
          ...installArgs(env),
          stdout: new PassThrough(),
          skipUnchanged: true,
        });

        expect(refreshes().length).toBeGreaterThan(0);
      });
    });

    it("still refreshes when a watchdog script on disk differs", async () => {
      await withUserProfileDir(async (_tmpDir, env) => {
        registered();
        await installScheduledTask({ ...installArgs(env), stdout: new PassThrough() });
        await fs.writeFile(
          path.join(resolveWatchdogScriptsDir(env), "watchdog.cmd"),
          "@echo off\r\n",
        );
        // Replies the first install did not consume must not answer for the second one.
        schtasksCalls.length = 0;
        schtasksResponses.length = 0;
        registered();

        await installScheduledTask({
          ...installArgs(env),
          stdout: new PassThrough(),
          skipUnchanged: true,
        });

        expect(refreshes().length).toBeGreaterThan(0);
      });
    });

    it("refreshes when not asked to skip", async () => {
      await withUserProfileDir(async (_tmpDir, env) => {
        registered();
        await installScheduledTask({ ...installArgs(env), stdout: new PassThrough() });
        // Replies the first install did not consume must not answer for the second one.
        schtasksCalls.length = 0;
        schtasksResponses.length = 0;
        registered();

        await installScheduledTask({ ...installArgs(env), stdout: new PassThrough() });

        expect(refreshes().length).toBeGreaterThan(0);
      });
    });
  });
});
