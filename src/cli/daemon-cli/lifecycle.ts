import { isRestartEnabled } from "../../config/commands.js";
import { readBestEffortConfig, resolveGatewayPort } from "../../config/config.js";
import { tryResolveGatewayService } from "../../daemon/service.js";
import { isWindowsServiceLegacyMode } from "../../daemon/windows-service-legacy.js";
import { probeGateway } from "../../gateway/probe.js";
import type { GatewayGracefulStopOutcome } from "../../infra/gateway-graceful-stop-client.js";
import {
  findVerifiedGatewayListenerPidsOnPortSync,
  formatGatewayPidList,
  signalVerifiedGatewayPidSync,
} from "../../infra/gateway-processes.js";
import { writeGatewayRestartHandoffSync } from "../../infra/restart-handoff.js";
import { defaultRuntime } from "../../runtime.js";
import { normalizeOptionalString } from "../../shared/string-coerce.js";
import { theme } from "../../terminal/theme.js";
import { formatCliCommand } from "../command-format.js";
import { t } from "../i18n/translate.js";
import { recoverInstalledLaunchAgent } from "./launchd-recovery.js";
import {
  runServiceRestart,
  runServiceStart,
  runServiceStop,
  runServiceUninstall,
} from "./lifecycle-core.js";
import {
  DEFAULT_RESTART_HEALTH_ATTEMPTS,
  DEFAULT_RESTART_HEALTH_DELAY_MS,
  type GatewayRestartSnapshot,
  renderGatewayPortHealthDiagnostics,
  renderRestartDiagnostics,
  terminateStaleGatewayPids,
  waitForGatewayHealthyListener,
  waitForGatewayHealthyRestart,
} from "./restart-health.js";
import { parsePortFromArgs, renderGatewayServiceStartHints } from "./shared.js";
import type { DaemonLifecycleOptions } from "./types.js";
import {
  isPidAlive,
  restartUnmanagedWindowsGateway,
  stopUnmanagedWindowsGateway,
} from "./windows-unmanaged-restart.js";

const POST_RESTART_HEALTH_ATTEMPTS = DEFAULT_RESTART_HEALTH_ATTEMPTS;
const POST_RESTART_HEALTH_DELAY_MS = DEFAULT_RESTART_HEALTH_DELAY_MS;

function formatRestartFailure(params: {
  health: GatewayRestartSnapshot;
  port: number;
  timeoutSeconds: number;
}): { statusLine: string; failMessage: string } {
  if (params.health.waitOutcome === "stopped-free") {
    const elapsedSeconds = Math.max(1, Math.round((params.health.elapsedMs ?? 0) / 1000));
    return {
      statusLine: `Gateway restart failed after ${elapsedSeconds}s: service stayed stopped and port ${params.port} stayed free.`,
      failMessage: `Gateway restart failed after ${elapsedSeconds}s: service stayed stopped and health checks never came up.`,
    };
  }

  return {
    statusLine: `Timed out after ${params.timeoutSeconds}s waiting for gateway port ${params.port} to become healthy.`,
    failMessage: `Gateway restart timed out after ${params.timeoutSeconds}s waiting for health checks.`,
  };
}

async function resolveGatewayLifecyclePort(service = tryResolveGatewayService()): Promise<number> {
  if (!service) {
    return resolveGatewayPortFallback();
  }
  const command = await service.readCommand(process.env).catch(() => null);
  const serviceEnv = command?.environment ?? undefined;
  const mergedEnv = {
    ...(process.env as Record<string, string | undefined>),
    ...(serviceEnv ?? undefined),
  } as NodeJS.ProcessEnv;

  const portFromArgs = parsePortFromArgs(command?.programArguments);
  return portFromArgs ?? resolveGatewayPort(await readBestEffortConfig(), mergedEnv);
}

function resolveGatewayPortFallback(): Promise<number> {
  return readBestEffortConfig()
    .then((cfg) => resolveGatewayPort(cfg, process.env))
    .catch(() => resolveGatewayPort(undefined, process.env));
}

async function assertUnmanagedGatewayRestartEnabled(port: number): Promise<void> {
  const cfg = await readBestEffortConfig().catch(() => undefined);
  const tlsEnabled = !!cfg?.gateway?.tls?.enabled;
  const scheme = tlsEnabled ? "wss" : "ws";
  const probe = await probeGateway({
    url: `${scheme}://127.0.0.1:${port}`,
    auth: {
      token: normalizeOptionalString(process.env.KAIJIBOT_GATEWAY_TOKEN),
      password: normalizeOptionalString(process.env.KAIJIBOT_GATEWAY_PASSWORD),
    },
    timeoutMs: 1_000,
  }).catch(() => null);

  if (!probe?.ok) {
    return;
  }
  if (!isRestartEnabled(probe.configSnapshot as { commands?: unknown } | undefined)) {
    throw new Error(
      "Gateway restart is disabled in the running gateway config (commands.restart=false); unmanaged SIGUSR1 restart would be ignored",
    );
  }
}

function resolveVerifiedGatewayListenerPids(port: number): number[] {
  return findVerifiedGatewayListenerPidsOnPortSync(port).filter(
    (pid): pid is number => Number.isFinite(pid) && pid > 0,
  );
}

type UnmanagedGatewayActionResult = {
  result: "stopped" | "restarted";
  message: string;
  newPid?: number;
};

// Node on Windows has no SIGUSR1 (ERR_UNKNOWN_SIGNAL) and SIGTERM is a hard kill of the one
// listener pid. The Windows path stops the verified process tree and, for a restart, starts a
// detached replacement. KAIJIBOT_WINDOWS_SERVICE_LEGACY=1 restores the signal path.
function useWindowsUnmanagedRestart(): boolean {
  return process.platform === "win32" && !isWindowsServiceLegacyMode();
}

// Terminating the tree cuts off in-flight turns, so the gateway is first asked to drain and
// exit by itself. Whatever goes wrong with that request only costs time; the tree is then
// terminated as before.
function requestUnmanagedGatewayStop(reason: string) {
  return async (params: {
    port: number;
    isProcessAlive: () => boolean;
  }): Promise<GatewayGracefulStopOutcome> => {
    const { stopGatewayGracefully } = await import("../../infra/gateway-graceful-stop-client.js");
    return await stopGatewayGracefully({
      port: params.port,
      reason,
      isProcessAlive: params.isProcessAlive,
    });
  };
}

async function stopGatewayWithoutServiceManager(
  port: number,
): Promise<UnmanagedGatewayActionResult | null> {
  const pids = resolveVerifiedGatewayListenerPids(port);
  if (pids.length === 0) {
    return null;
  }
  if (useWindowsUnmanagedRestart()) {
    const pid = pids[0] as number;
    const outcome = await stopUnmanagedWindowsGateway(
      { pid, port },
      { requestGracefulStop: requestUnmanagedGatewayStop("gateway stop") },
    );
    return { result: "stopped", message: outcome.message };
  }
  for (const pid of pids) {
    signalVerifiedGatewayPidSync(pid, "SIGTERM");
  }
  return {
    result: "stopped",
    message: `Gateway stop signal sent to unmanaged process${pids.length === 1 ? "" : "es"} on port ${port}: ${formatGatewayPidList(pids)}.`,
  };
}

async function restartGatewayWithoutServiceManager(
  port: number,
): Promise<UnmanagedGatewayActionResult | null> {
  await assertUnmanagedGatewayRestartEnabled(port);
  const pids = resolveVerifiedGatewayListenerPids(port);
  if (pids.length === 0) {
    return null;
  }
  if (pids.length > 1) {
    throw new Error(
      `multiple gateway processes are listening on port ${port}: ${formatGatewayPidList(pids)}; use "kaijibot gateway status --deep" before retrying restart`,
    );
  }
  if (useWindowsUnmanagedRestart()) {
    const pid = pids[0] as number;
    const outcome = await restartUnmanagedWindowsGateway(
      { pid, port },
      { requestGracefulStop: requestUnmanagedGatewayStop("gateway restart") },
    );
    if (outcome.outcome === "failed") {
      throw new Error(outcome.message);
    }
    return {
      result: "restarted",
      message: outcome.message,
      ...(outcome.newPid != null ? { newPid: outcome.newPid } : {}),
    };
  }
  signalVerifiedGatewayPidSync(pids[0], "SIGUSR1");
  return {
    result: "restarted",
    message: `Gateway restart signal sent to unmanaged process on port ${port}: ${pids[0]}.`,
  };
}

// A replacement process that is alive but has not opened its port yet is still booting
// (measured: 5-6 minutes cold start on a slow Windows machine against a 180s health budget).
// That is not a failed restart, so the caller reports it as "still starting" instead.
function describeStillStarting(
  action: UnmanagedGatewayActionResult | null,
  waitSeconds: number,
): string | null {
  const newPid = action?.newPid;
  if (newPid == null || !isPidAlive(newPid)) {
    return null;
  }
  return `Gateway restart started, but the new process (pid ${newPid}) is still starting after ${waitSeconds}s; it keeps booting in the background. Check \`${formatCliCommand("kaijibot gateway status")}\`.`;
}

export async function runDaemonUninstall(opts: DaemonLifecycleOptions = {}) {
  const service = tryResolveGatewayService();
  if (!service) {
    defaultRuntime.log(t("cli.daemon.uninstall.noServiceManager", { platform: process.platform }));
    return;
  }
  return await runServiceUninstall({
    serviceNoun: "Gateway",
    service,
    opts,
    stopBeforeUninstall: true,
    assertNotLoadedAfterUninstall: true,
  });
}

export async function runDaemonStart(opts: DaemonLifecycleOptions = {}) {
  const service = tryResolveGatewayService();
  if (!service) {
    defaultRuntime.log(
      theme.warn(
        t("cli.daemon.start.noServiceManager", {
          platform: process.platform,
          cmd: formatCliCommand("kaijibot gateway"),
        }),
      ),
    );
    return false;
  }
  await runServiceStart({
    serviceNoun: "Gateway",
    service,
    renderStartHints: renderGatewayServiceStartHints,
    onNotLoaded:
      process.platform === "darwin"
        ? async () => await recoverInstalledLaunchAgent({ result: "started" })
        : undefined,
    opts,
  });
  return true;
}

export async function runDaemonStop(opts: DaemonLifecycleOptions = {}) {
  const service = tryResolveGatewayService();
  const gatewayPort = await resolveGatewayLifecyclePort(service).catch(() =>
    resolveGatewayPortFallback(),
  );
  if (!service) {
    const handled = await stopGatewayWithoutServiceManager(gatewayPort);
    if (handled) {
      defaultRuntime.log(theme.success(handled.message));
      return true;
    }
    defaultRuntime.log(theme.muted(t("cli.daemon.stop.notRunning")));
    return false;
  }
  await runServiceStop({
    serviceNoun: "Gateway",
    service,
    opts,
    onNotLoaded: async () => stopGatewayWithoutServiceManager(gatewayPort),
  });
  return true;
}

/**
 * Restart the gateway service service.
 * @returns `true` if restart succeeded, `false` if the service was not loaded.
 * Throws/exits on check or restart failures.
 */
export async function runDaemonRestart(opts: DaemonLifecycleOptions = {}): Promise<boolean> {
  const json = Boolean(opts.json);
  const service = tryResolveGatewayService();
  let restartedWithoutServiceManager = false;
  const restartPort = await resolveGatewayLifecyclePort(service).catch(() =>
    resolveGatewayPortFallback(),
  );
  const restartWaitMs = POST_RESTART_HEALTH_ATTEMPTS * POST_RESTART_HEALTH_DELAY_MS;
  const restartWaitSeconds = Math.round(restartWaitMs / 1000);

  if (!service) {
    const handled = await restartGatewayWithoutServiceManager(restartPort);
    if (!handled) {
      if (!json) {
        defaultRuntime.log(
          theme.warn(
            t("cli.daemon.restart.noProcess", {
              port: restartPort,
              cmd: formatCliCommand("kaijibot gateway"),
            }),
          ),
        );
      }
      return false;
    }
    if (!json) {
      defaultRuntime.log(theme.success(handled.message));
    }
    const health = await waitForGatewayHealthyListener({
      port: restartPort,
      attempts: POST_RESTART_HEALTH_ATTEMPTS,
      delayMs: POST_RESTART_HEALTH_DELAY_MS,
    });
    if (health.healthy) {
      return true;
    }
    const diagnostics = renderGatewayPortHealthDiagnostics(health);
    const timeoutLine = t("cli.daemon.restart.timeoutPort", {
      seconds: restartWaitSeconds,
      port: restartPort,
    });
    const stillStarting = describeStillStarting(handled, restartWaitSeconds);
    if (!json) {
      defaultRuntime.log(theme.warn(stillStarting ?? timeoutLine));
      for (const line of diagnostics) {
        defaultRuntime.log(theme.muted(line));
      }
    }
    return false;
  }

  let unmanagedRestart: UnmanagedGatewayActionResult | null = null;
  if (process.platform === "win32") {
    writeGatewayRestartHandoffSync({
      restartKind: "full-process",
      reason: "gateway.restart",
      supervisorMode: "schtasks",
    });
  }
  return await runServiceRestart({
    serviceNoun: "Gateway",
    service,
    renderStartHints: renderGatewayServiceStartHints,
    opts,
    checkTokenDrift: true,
    onNotLoaded: async () => {
      const handled = await restartGatewayWithoutServiceManager(restartPort);
      if (handled) {
        restartedWithoutServiceManager = true;
        unmanagedRestart = handled;
        return handled;
      }
      return await recoverInstalledLaunchAgent({ result: "restarted" });
    },
    postRestartCheck: async ({ warnings, fail, stdout }) => {
      if (restartedWithoutServiceManager) {
        const health = await waitForGatewayHealthyListener({
          port: restartPort,
          attempts: POST_RESTART_HEALTH_ATTEMPTS,
          delayMs: POST_RESTART_HEALTH_DELAY_MS,
        });
        if (health.healthy) {
          return;
        }

        const diagnostics = renderGatewayPortHealthDiagnostics(health);
        const timeoutLine = t("cli.daemon.restart.timeoutPort", {
          seconds: restartWaitSeconds,
          port: restartPort,
        });
        const stillStarting = describeStillStarting(unmanagedRestart, restartWaitSeconds);
        if (stillStarting) {
          if (!json) {
            defaultRuntime.log(theme.warn(stillStarting));
          } else {
            warnings.push(stillStarting);
          }
          return;
        }
        if (!json) {
          defaultRuntime.log(theme.warn(timeoutLine));
          for (const line of diagnostics) {
            defaultRuntime.log(theme.muted(line));
          }
        } else {
          warnings.push(timeoutLine);
          warnings.push(...diagnostics);
        }

        fail(`Gateway restart timed out after ${restartWaitSeconds}s waiting for health checks.`, [
          formatCliCommand("kaijibot gateway status --deep"),
          formatCliCommand("kaijibot doctor"),
        ]);
      }

      let health = await waitForGatewayHealthyRestart({
        service,
        port: restartPort,
        attempts: POST_RESTART_HEALTH_ATTEMPTS,
        delayMs: POST_RESTART_HEALTH_DELAY_MS,
        includeUnknownListenersAsStale: process.platform === "win32",
      });

      if (!health.healthy && health.staleGatewayPids.length > 0) {
        const staleMsg = `Found stale gateway process(es): ${health.staleGatewayPids.join(", ")}.`;
        warnings.push(staleMsg);
        if (!json) {
          defaultRuntime.log(theme.warn(staleMsg));
          defaultRuntime.log(theme.muted(t("cli.daemon.restart.stoppingStale")));
        }

        await terminateStaleGatewayPids(health.staleGatewayPids);
        const retryRestart = await service.restart({ env: process.env, stdout });
        if (retryRestart.outcome === "scheduled") {
          return retryRestart;
        }
        health = await waitForGatewayHealthyRestart({
          service,
          port: restartPort,
          attempts: POST_RESTART_HEALTH_ATTEMPTS,
          delayMs: POST_RESTART_HEALTH_DELAY_MS,
          includeUnknownListenersAsStale: process.platform === "win32",
        });
      }

      if (health.healthy) {
        return;
      }
      if (health.waitOutcome === "still-starting") {
        const stillStartingLine = `Gateway restarted, but the new process is still starting after ${restartWaitSeconds}s; it keeps booting in the background. Check \`${formatCliCommand("kaijibot gateway status")}\`.`;
        if (!json) {
          defaultRuntime.log(theme.warn(stillStartingLine));
        } else {
          warnings.push(stillStartingLine);
        }
        return;
      }

      const diagnostics = renderRestartDiagnostics(health);
      const failure = formatRestartFailure({
        health,
        port: restartPort,
        timeoutSeconds: restartWaitSeconds,
      });
      const runningNoPortLine =
        health.runtime.status === "running" && health.portUsage.status === "free"
          ? `Gateway process is running but port ${restartPort} is still free (startup hang/crash loop or very slow VM startup).`
          : null;
      if (!json) {
        defaultRuntime.log(theme.warn(failure.statusLine));
        if (runningNoPortLine) {
          defaultRuntime.log(theme.warn(runningNoPortLine));
        }
        for (const line of diagnostics) {
          defaultRuntime.log(theme.muted(line));
        }
      } else {
        warnings.push(failure.statusLine);
        if (runningNoPortLine) {
          warnings.push(runningNoPortLine);
        }
        warnings.push(...diagnostics);
      }

      fail(failure.failMessage, [
        formatCliCommand("kaijibot gateway status --deep"),
        formatCliCommand("kaijibot doctor"),
      ]);
    },
  });
}
