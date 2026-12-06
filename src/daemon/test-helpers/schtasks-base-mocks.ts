import { vi } from "vitest";
import type { StopGatewayGracefullyParams } from "../../infra/gateway-graceful-stop-client.js";
import {
  inspectPortUsage,
  killProcessTree,
  schtasksCalls,
  schtasksResponses,
  stopGatewayGracefully,
} from "./schtasks-fixtures.js";

// The stand-ins are imported inside the factory on purpose: the factory runs while this
// module's own imports are still initializing (fixtures -> schtasks -> this mock), so a
// static binding here would still be in its temporal dead zone.
vi.mock("../schtasks-powershell.js", async () => {
  const { powerShellTaskMocks } = await import("./schtasks-powershell-mocks.js");
  return {
    registerScheduledTaskViaPowerShell: (...args: unknown[]) =>
      powerShellTaskMocks.register(...args),
    updateScheduledTaskActionViaPowerShell: (...args: unknown[]) =>
      powerShellTaskMocks.updateAction(...args),
    updateScheduledTaskSettingsViaPowerShell: (...args: unknown[]) =>
      powerShellTaskMocks.updateSettings(...args),
  };
});

// Stopping and restarting a task first ask its gateway to exit by itself. Left alone, that
// request goes to whatever listens on the port, the default one included, with whatever
// credentials the machine has: on Windows these tests would stop a real gateway.
vi.mock("../../infra/gateway-graceful-stop-client.js", () => ({
  stopGatewayGracefully: (params: StopGatewayGracefullyParams) => stopGatewayGracefully(params),
}));

vi.mock("../schtasks-exec.js", () => ({
  execSchtasks: async (argv: string[]) => {
    schtasksCalls.push(argv);
    return schtasksResponses.shift() ?? { code: 0, stdout: "", stderr: "" };
  },
}));

vi.mock("../../infra/ports.js", () => ({
  inspectPortUsage: (port: number) => inspectPortUsage(port),
}));

vi.mock("../../process/kill-tree.js", () => ({
  killProcessTree: (pid: number, opts?: { graceMs?: number }) => killProcessTree(pid, opts),
}));
