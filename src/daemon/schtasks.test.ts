import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  deriveScheduledTaskRuntimeStatus,
  parseSchtasksQuery,
  readScheduledTaskCommand,
  resolveTaskScriptPath,
} from "./schtasks.js";

describe("schtasks runtime parsing", () => {
  it.each(["Ready", "Running"])("parses %s status", (status) => {
    const output = [
      "TaskName: \\KaijiBot Gateway",
      `Status: ${status}`,
      "Last Run Time: 1/8/2026 1:23:45 AM",
      "Last Run Result: 0x0",
    ].join("\r\n");
    expect(parseSchtasksQuery(output)).toEqual({
      status,
      lastRunTime: "1/8/2026 1:23:45 AM",
      lastRunResult: "0x0",
    });
  });

  it("parses 'Last Result' key variant (without 'Run') (#47726)", () => {
    const output = [
      "TaskName: \\KaijiBot Gateway",
      "Status: Running",
      "Last Run Time: 2026/3/16 8:34:15",
      "Last Result: 267009",
    ].join("\r\n");
    expect(parseSchtasksQuery(output)).toEqual({
      status: "Running",
      lastRunTime: "2026/3/16 8:34:15",
      lastRunResult: "267009",
    });
  });
});

describe("scheduled task runtime derivation", () => {
  it("treats Running + 0x41301 as running", () => {
    expect(
      deriveScheduledTaskRuntimeStatus({
        status: "Running",
        lastRunResult: "0x41301",
      }),
    ).toEqual({ status: "running" });
  });

  it("treats Running + decimal 267009 as running", () => {
    expect(
      deriveScheduledTaskRuntimeStatus({
        status: "Running",
        lastRunResult: "267009",
      }),
    ).toEqual({ status: "running" });
  });

  it("treats Running without numeric result as unknown", () => {
    expect(
      deriveScheduledTaskRuntimeStatus({
        status: "Running",
      }),
    ).toEqual({
      status: "unknown",
      detail: "Task status is locale-dependent and no numeric Last Run Result was available.",
    });
  });

  it("treats non-running result codes as stopped", () => {
    expect(
      deriveScheduledTaskRuntimeStatus({
        status: "Running",
        lastRunResult: "0x0",
      }),
    ).toEqual({
      status: "stopped",
      detail: "Task Last Run Result=0x0; treating as not running.",
    });
  });

  it("detects running via result code when status is localized (German)", () => {
    expect(
      deriveScheduledTaskRuntimeStatus({
        status: "Wird ausgeführt",
        lastRunResult: "0x41301",
      }),
    ).toEqual({ status: "running" });
  });

  it("detects running via result code when status is localized (French)", () => {
    expect(
      deriveScheduledTaskRuntimeStatus({
        status: "En cours",
        lastRunResult: "267009",
      }),
    ).toEqual({ status: "running" });
  });

  it("treats localized status as stopped when result code is not a running code", () => {
    expect(
      deriveScheduledTaskRuntimeStatus({
        status: "Wird ausgeführt",
        lastRunResult: "0x0",
      }),
    ).toEqual({
      status: "stopped",
      detail: "Task Last Run Result=0x0; treating as not running.",
    });
  });

  it("treats localized status without result code as unknown", () => {
    expect(
      deriveScheduledTaskRuntimeStatus({
        status: "Wird ausgeführt",
      }),
    ).toEqual({
      status: "unknown",
      detail: "Task status is locale-dependent and no numeric Last Run Result was available.",
    });
  });
});

// Fixture lines are verbatim `schtasks /Query /V /FO LIST` output captured on a zh-CN
// Windows 11 machine (Windows PowerShell 5.1). 模式 / 上次运行时间 / 上次结果 are filled per test.
const ZH_CN_VERBOSE_PREFIX = [
  "文件夹: \\",
  "主机名:                             KAIJILENOVO",
  "任务名:                             \\KaijiBot Gateway",
  "下次运行时间:                       N/A",
];
const ZH_CN_VERBOSE_LOGON_MODE = "登录状态:                           只使用交互方式";
const ZH_CN_VERBOSE_SUFFIX = [
  "创建者:                             KAIJILENOVO\\kaiji",
  "要运行的任务:                       C:\\Users\\kaiji\\.kaijibot\\gateway.cmd",
  "起始于:                             N/A",
  "注释:                               N/A",
  "计划任务状态:                       已启用",
  "空闲时间:                           已禁用",
  "电源管理:                           在电池模式停止, 不用电池启动",
  "作为用户运行:                       kaiji",
  "删除没有计划的任务:                 已禁用",
  "如果运行了 X 小时 X 分钟，停止任务: 72:00:00",
  "计划:                               计划数据在此格式中不可用。",
  "计划类型:                           按需",
];

function zhCnVerboseListing(params: { status: string; lastRunTime: string; result: string }) {
  return [
    ...ZH_CN_VERBOSE_PREFIX,
    `模式:                               ${params.status}`,
    ZH_CN_VERBOSE_LOGON_MODE,
    `上次运行时间:                       ${params.lastRunTime}`,
    `上次结果:                           ${params.result}`,
    ...ZH_CN_VERBOSE_SUFFIX,
  ].join("\r\n");
}

describe("schtasks runtime parsing on a zh-CN Windows", () => {
  it("reads status, last run time and result from the localized verbose listing", () => {
    const output = zhCnVerboseListing({
      status: "正在运行",
      lastRunTime: "2026/12/5 21:01:17",
      result: "267009",
    });
    expect(parseSchtasksQuery(output)).toEqual({
      status: "正在运行",
      lastRunTime: "2026/12/5 21:01:17",
      lastRunResult: "267009",
    });
  });

  it("reports a running task as running", () => {
    const parsed = parseSchtasksQuery(
      zhCnVerboseListing({
        status: "正在运行",
        lastRunTime: "2026/12/5 21:01:17",
        result: "267009",
      }),
    );
    expect(deriveScheduledTaskRuntimeStatus(parsed)).toEqual({ status: "running" });
  });

  it("reports a ready task as stopped (never run, 0x41303)", () => {
    const parsed = parseSchtasksQuery(
      zhCnVerboseListing({ status: "就绪", lastRunTime: "1999/11/30 0:00:00", result: "267011" }),
    );
    expect(deriveScheduledTaskRuntimeStatus(parsed).status).toBe("stopped");
  });

  it("reports a task ended with /End as stopped (0x41306)", () => {
    const parsed = parseSchtasksQuery(
      zhCnVerboseListing({ status: "就绪", lastRunTime: "2026/12/5 21:01:17", result: "267014" }),
    );
    expect(deriveScheduledTaskRuntimeStatus(parsed).status).toBe("stopped");
  });

  it("finds the numeric result even when no label is recognized", () => {
    const output = [
      "Görev Adı:                              \\KaijiBot Gateway",
      "Durum:                                  Çalışıyor",
      "Son Çalışma Zamanı:                     2026/12/5 21:01:17",
      "Son Sonuç:                              267009",
    ].join("\r\n");
    const parsed = parseSchtasksQuery(output);
    expect(parsed.lastRunResult).toBe("267009");
    expect(deriveScheduledTaskRuntimeStatus(parsed)).toEqual({ status: "running" });
  });

  it("does not mistake ordinary time fields for the result code", () => {
    const parsed = parseSchtasksQuery(
      [
        "HostName:                               KAIJILENOVO",
        "TaskName:                               \\KaijiBot Gateway",
        "Next Run Time:                          2026/12/5 23:59:00",
        "Status:                                 Ready",
      ].join("\r\n"),
    );
    expect(parsed.lastRunResult).toBeUndefined();
  });
});

describe("ignored /Run on a running task (Last Result 0x800710E0)", () => {
  // schtasks prints HRESULT-style results as signed decimals: -2147020576 === 0x800710E0.
  it("keeps reporting running when the status says running", () => {
    expect(
      deriveScheduledTaskRuntimeStatus({ status: "Running", lastRunResult: "-2147020576" }),
    ).toEqual({ status: "running" });
    expect(
      deriveScheduledTaskRuntimeStatus({ status: "正在运行", lastRunResult: "-2147020576" }),
    ).toEqual({ status: "running" });
    expect(
      deriveScheduledTaskRuntimeStatus({ status: "Running", lastRunResult: "0x800710E0" }),
    ).toEqual({ status: "running" });
  });

  it("reports unknown instead of stopped when the status cannot be read", () => {
    const derived = deriveScheduledTaskRuntimeStatus({ lastRunResult: "-2147020576" });
    expect(derived.status).toBe("unknown");
    expect(derived.detail).toContain("0x800710e0");
  });
});

describe("resolveTaskScriptPath", () => {
  it.each([
    {
      name: "uses default path when KAIJIBOT_PROFILE is unset",
      env: { USERPROFILE: "C:\\Users\\test" },
      expected: path.join("C:\\Users\\test", ".kaijibot", "gateway.cmd"),
    },
    {
      name: "uses profile-specific path when KAIJIBOT_PROFILE is set to a custom value",
      env: { USERPROFILE: "C:\\Users\\test", KAIJIBOT_PROFILE: "jbphoenix" },
      expected: path.join("C:\\Users\\test", ".kaijibot-jbphoenix", "gateway.cmd"),
    },
    {
      name: "prefers KAIJIBOT_STATE_DIR over profile-derived defaults",
      env: {
        USERPROFILE: "C:\\Users\\test",
        KAIJIBOT_PROFILE: "rescue",
        KAIJIBOT_STATE_DIR: "C:\\State\\kaijibot",
      },
      expected: path.join("C:\\State\\kaijibot", "gateway.cmd"),
    },
    {
      name: "falls back to HOME when USERPROFILE is not set",
      env: { HOME: "/home/test", KAIJIBOT_PROFILE: "default" },
      expected: path.join("/home/test", ".kaijibot", "gateway.cmd"),
    },
  ])("$name", ({ env, expected }) => {
    expect(resolveTaskScriptPath(env)).toBe(expected);
  });
});

describe("readScheduledTaskCommand", () => {
  async function withScheduledTaskScript(
    options: {
      scriptLines?: string[];
      env?:
        | Record<string, string | undefined>
        | ((tmpDir: string) => Record<string, string | undefined>);
    },
    run: (env: Record<string, string | undefined>) => Promise<void>,
  ) {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-schtasks-test-"));
    try {
      const extraEnv = typeof options.env === "function" ? options.env(tmpDir) : options.env;
      const env = {
        USERPROFILE: tmpDir,
        KAIJIBOT_PROFILE: "default",
        ...extraEnv,
      };
      if (options.scriptLines) {
        const scriptPath = resolveTaskScriptPath(env);
        await fs.mkdir(path.dirname(scriptPath), { recursive: true });
        await fs.writeFile(scriptPath, options.scriptLines.join("\r\n"), "utf8");
      }
      await run(env);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }

  it("parses script with quoted arguments containing spaces", async () => {
    await withScheduledTaskScript(
      {
        // Use forward slashes which work in Windows cmd and avoid escape parsing issues.
        scriptLines: ["@echo off", '"C:/Program Files/Node/node.exe" gateway.js'],
      },
      async (env) => {
        const result = await readScheduledTaskCommand(env);
        expect(result).toEqual({
          programArguments: ["C:/Program Files/Node/node.exe", "gateway.js"],
          sourcePath: resolveTaskScriptPath(env),
        });
      },
    );
  });

  it("returns null when script does not exist", async () => {
    await withScheduledTaskScript({}, async (env) => {
      const result = await readScheduledTaskCommand(env);
      expect(result).toBeNull();
    });
  });

  it("returns null when script has no command", async () => {
    await withScheduledTaskScript(
      { scriptLines: ["@echo off", "rem This is just a comment"] },
      async (env) => {
        const result = await readScheduledTaskCommand(env);
        expect(result).toBeNull();
      },
    );
  });

  it("parses full script with all components", async () => {
    await withScheduledTaskScript(
      {
        scriptLines: [
          "@echo off",
          "rem KaijiBot Gateway",
          "cd /d C:\\Projects\\kaijibot",
          "set NODE_ENV=production",
          "set KAIJIBOT_PORT=18789",
          "node gateway.js --verbose",
        ],
      },
      async (env) => {
        const result = await readScheduledTaskCommand(env);
        expect(result).toEqual({
          programArguments: ["node", "gateway.js", "--verbose"],
          workingDirectory: "C:\\Projects\\kaijibot",
          environment: {
            NODE_ENV: "production",
            KAIJIBOT_PORT: "18789",
          },
          sourcePath: resolveTaskScriptPath(env),
        });
      },
    );
  });

  it("parses command with Windows backslash paths", async () => {
    await withScheduledTaskScript(
      {
        scriptLines: [
          "@echo off",
          '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\test\\AppData\\Roaming\\npm\\node_modules\\kaijibot\\dist\\index.js gateway --port 18789',
        ],
      },
      async (env) => {
        const result = await readScheduledTaskCommand(env);
        expect(result).toEqual({
          programArguments: [
            "C:\\Program Files\\nodejs\\node.exe",
            "C:\\Users\\test\\AppData\\Roaming\\npm\\node_modules\\kaijibot\\dist\\index.js",
            "gateway",
            "--port",
            "18789",
          ],
          sourcePath: resolveTaskScriptPath(env),
        });
      },
    );
  });

  it("preserves UNC paths in command arguments", async () => {
    await withScheduledTaskScript(
      {
        scriptLines: [
          "@echo off",
          '"\\\\fileserver\\KaijiBot Share\\node.exe" "\\\\fileserver\\KaijiBot Share\\dist\\index.js" gateway --port 18789',
        ],
      },
      async (env) => {
        const result = await readScheduledTaskCommand(env);
        expect(result).toEqual({
          programArguments: [
            "\\\\fileserver\\KaijiBot Share\\node.exe",
            "\\\\fileserver\\KaijiBot Share\\dist\\index.js",
            "gateway",
            "--port",
            "18789",
          ],
          sourcePath: resolveTaskScriptPath(env),
        });
      },
    );
  });

  it("reads script from KAIJIBOT_STATE_DIR override", async () => {
    await withScheduledTaskScript(
      {
        env: (tmpDir) => ({ KAIJIBOT_STATE_DIR: path.join(tmpDir, "custom-state") }),
        scriptLines: ["@echo off", "node gateway.js --from-state-dir"],
      },
      async (env) => {
        const result = await readScheduledTaskCommand(env);
        expect(result).toEqual({
          programArguments: ["node", "gateway.js", "--from-state-dir"],
          sourcePath: resolveTaskScriptPath(env),
        });
      },
    );
  });

  it("parses quoted set assignments with escaped metacharacters", async () => {
    await withScheduledTaskScript(
      {
        scriptLines: [
          "@echo off",
          'set "OC_AMP=left & right"',
          'set "OC_PIPE=a | b"',
          'set "OC_CARET=^^"',
          'set "OC_PERCENT=%%TEMP%%"',
          'set "OC_BANG=^!token^!"',
          'set "OC_QUOTE=he said ^"hi^""',
          "node gateway.js --verbose",
        ],
      },
      async (env) => {
        const result = await readScheduledTaskCommand(env);
        expect(result?.environment).toEqual({
          OC_AMP: "left & right",
          OC_PIPE: "a | b",
          OC_CARET: "^",
          OC_PERCENT: "%TEMP%",
          OC_BANG: "!token!",
          OC_QUOTE: 'he said "hi"',
        });
      },
    );
  });
});
