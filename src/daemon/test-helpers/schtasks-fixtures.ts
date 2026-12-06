import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";
import type { stopGatewayGracefully as stopGatewayGracefullyImpl } from "../../infra/gateway-graceful-stop-client.js";
import type { PortUsage } from "../../infra/ports-types.js";
import type { killProcessTree as killProcessTreeImpl } from "../../process/kill-tree.js";
import type { MockFn } from "../../test-utils/vitest-mock-fn.js";
import { resolveTaskScriptPath } from "../schtasks.js";
import { resetPowerShellTaskMocks } from "./schtasks-powershell-mocks.js";

export const schtasksResponses: Array<{ code: number; stdout: string; stderr: string }> = [];
export const schtasksCalls: string[][] = [];

export const inspectPortUsage: MockFn<(port: number) => Promise<PortUsage>> = vi.fn();
export const killProcessTree: MockFn<typeof killProcessTreeImpl> = vi.fn();
export const stopGatewayGracefully: MockFn<typeof stopGatewayGracefullyImpl> = vi.fn();

export async function withWindowsEnv(
  prefix: string,
  run: (params: { tmpDir: string; env: Record<string, string> }) => Promise<void>,
) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const env = {
    USERPROFILE: tmpDir,
    APPDATA: path.join(tmpDir, "AppData", "Roaming"),
    KAIJIBOT_PROFILE: "default",
    KAIJIBOT_GATEWAY_PORT: "18789",
  };
  try {
    await run({ tmpDir, env });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

export function resetSchtasksBaseMocks() {
  schtasksResponses.length = 0;
  schtasksCalls.length = 0;
  inspectPortUsage.mockReset();
  killProcessTree.mockReset();
  // Nothing answered: the stop and restart paths fall through to ending the task themselves.
  stopGatewayGracefully.mockReset();
  stopGatewayGracefully.mockResolvedValue({ kind: "unreachable" });
  resetPowerShellTaskMocks();
}

export async function writeGatewayScript(
  env: Record<string, string>,
  // A private port, never the machine's gateway port: the stop and restart paths parse the
  // port back out of this script, and when the stand-ins fail to apply (they did once, in a
  // non-isolated local run) the real listener lookup runs against whatever the script says.
  port = Number(env.KAIJIBOT_GATEWAY_PORT || "18995"),
) {
  const scriptPath = resolveTaskScriptPath(env);
  await fs.mkdir(path.dirname(scriptPath), { recursive: true });
  await fs.writeFile(
    scriptPath,
    [
      "@echo off",
      `set "KAIJIBOT_GATEWAY_PORT=${port}"`,
      `"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\steipete\\AppData\\Roaming\\npm\\node_modules\\kaijibot\\dist\\index.js" gateway --port ${port}`,
      "",
    ].join("\r\n"),
    "utf8",
  );
}
