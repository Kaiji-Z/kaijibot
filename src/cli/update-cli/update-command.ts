import path from "node:path";
import { confirm, isCancel } from "@clack/prompts";
import {
  checkShellCompletionStatus,
  ensureCompletionCacheExists,
} from "../../commands/doctor-completion.js";
import { doctorCommand } from "../../commands/doctor.js";
import {
  readConfigFileSnapshot,
  replaceConfigFile,
  resolveGatewayPort,
} from "../../config/config.js";
import { formatConfigIssueLines } from "../../config/issue-format.js";
import { asResolvedSourceConfig, asRuntimeConfig } from "../../config/materialize.js";
import { listCliDistEntrypoints } from "../../daemon/program-args.js";
import { resolveGatewayRestartLogPath } from "../../daemon/restart-logs.js";
import {
  readScheduledTaskGatewayAuth,
  syncWatchdogScriptBeforeHold,
} from "../../daemon/schtasks.js";
import { tryResolveGatewayService } from "../../daemon/service.js";
import { isWindowsServiceLegacyMode } from "../../daemon/windows-service-legacy.js";
import { findVerifiedGatewayListenerPidsOnPortSync } from "../../infra/gateway-processes.js";
import { resolveNpmInstallRegistry } from "../../infra/npm-registry-config.js";
import { writeGatewayRestartHandoffSync } from "../../infra/restart-handoff.js";
import { nodeVersionSatisfiesEngine } from "../../infra/runtime-guard.js";
import {
  channelToNpmTag,
  DEFAULT_GIT_CHANNEL,
  DEFAULT_PACKAGE_CHANNEL,
  normalizeUpdateChannel,
} from "../../infra/update-channels.js";
import { checkUpdateStatus, fetchNpmPackageTargetStatus } from "../../infra/update-check.js";
import {
  collectInstalledGlobalPackageErrors,
  canResolveRegistryVersionForPackageTarget,
  createGlobalInstallEnv,
  cleanupGlobalRenameDirs,
  globalInstallArgs,
  resolveExpectedInstalledVersionFromSpec,
  resolveGlobalInstallTarget,
  resolveGlobalInstallSpec,
} from "../../infra/update-global.js";
import {
  leavePackageFoldersForInstall,
  resolveGlobalInstallCwd,
} from "../../infra/update-install-dir-in-use.js";
import { runGatewayUpdate, type UpdateRunResult } from "../../infra/update-runner.js";
import { holdWatchdogForRestart } from "../../infra/watchdog-guard.js";
import { syncPluginsForUpdateChannel, updateNpmInstalledPlugins } from "../../plugins/update.js";
import { runCommandWithTimeout } from "../../process/exec.js";
import { defaultRuntime } from "../../runtime.js";
import { stylePromptMessage } from "../../terminal/prompt-style.js";
import { theme } from "../../terminal/theme.js";
import { pathExists } from "../../utils.js";
import { replaceCliName, resolveCliName } from "../cli-name.js";
import { formatCliCommand } from "../command-format.js";
import { installCompletion, resolveInstallableCompletionShell } from "../completion-cli.js";
import { runDaemonInstall, runDaemonRestart } from "../daemon-cli.js";
import {
  renderRestartDiagnostics,
  terminateStaleGatewayPids,
  waitForGatewayHealthyRestart,
  waitForGatewayListenersToLeavePort,
} from "../daemon-cli/restart-health.js";
import { t } from "../i18n/translate.js";
import { createUpdateProgress, printResult, type UpdateTargetNotice } from "./progress.js";
import { prepareRestartScript, runRestartScript } from "./restart-helper.js";
import { loadRestartPhaseModules } from "./restart-modules.js";
import {
  DEFAULT_PACKAGE_NAME,
  createGlobalCommandRunner,
  ensureGitCheckout,
  formatCommandFailure,
  normalizeTag,
  parseTimeoutMsOrExit,
  readPackageName,
  readPackageVersion,
  resolveGitInstallDir,
  resolveGlobalManager,
  resolveNodeRunner,
  resolveUpdateRoot,
  runUpdateStep,
  tryWriteCompletionCache,
  type UpdateCommandOptions,
} from "./shared.js";
import { suppressDeprecations } from "./suppress-deprecations.js";
import { resolvePackageUpdateTarget } from "./target.js";

const CLI_NAME = resolveCliName();
// `gateway install --force` is a child CLI run. Measured on a slow zh-CN Windows machine:
// the child alone took more than the old 60s budget, which turned a successful refresh into
// "Failed to refresh gateway service environment". Same budget as the restart health wait.
const SERVICE_REFRESH_TIMEOUT_MS = 180_000;
const SERVICE_REFRESH_PATH_ENV_KEYS = [
  "KAIJIBOT_HOME",
  "KAIJIBOT_STATE_DIR",
  "KAIJIBOT_CONFIG_PATH",
] as const;

const UPDATE_QUIP_COUNT = 16;

function pickUpdateQuip(): string {
  const index = Math.floor(Math.random() * UPDATE_QUIP_COUNT);
  return t(`cli.update.quip.${index}`);
}

const ALREADY_LATEST_REASON = "already-latest";

/** Result of a package update whose target is the version already on disk. */
function makeAlreadyLatestResult(params: {
  // The manager a real update would run: the one that owns the install, not the configured one.
  mode: UpdateRunResult["mode"];
  root: string;
  version: string;
  startedAt: number;
}): UpdateRunResult {
  return {
    status: "ok",
    mode: params.mode,
    root: params.root,
    reason: ALREADY_LATEST_REASON,
    before: { version: params.version },
    after: { version: params.version },
    steps: [],
    durationMs: Date.now() - params.startedAt,
  };
}

// The refreshed service must end up with the entry file `gateway install` and doctor resolve,
// so the refresh child runs the first candidate of that same list.
function resolveGatewayInstallEntrypointCandidates(root?: string): string[] {
  return root ? listCliDistEntrypoints(path.join(root, "dist")) : [];
}

function tryResolveInvocationCwd(): string | undefined {
  try {
    return process.cwd();
  } catch {
    return undefined;
  }
}

async function resolvePackageRuntimePreflightError(params: {
  tag: string;
  timeoutMs?: number;
  registry?: string;
}): Promise<string | null> {
  if (!canResolveRegistryVersionForPackageTarget(params.tag)) {
    return null;
  }
  const target = params.tag.trim();
  if (!target) {
    return null;
  }
  const status = await fetchNpmPackageTargetStatus({
    target,
    timeoutMs: params.timeoutMs,
    registry: params.registry,
  });
  if (status.error) {
    return null;
  }
  const satisfies = nodeVersionSatisfiesEngine(process.versions.node ?? null, status.nodeEngine);
  if (satisfies !== false) {
    return null;
  }
  const targetLabel = status.version ?? target;
  return [
    `Node ${process.versions.node ?? "unknown"} is too old for kaijibot@${targetLabel}.`,
    `The requested package requires ${status.nodeEngine}.`,
    "Upgrade Node to 22.14+ or Node 24, then rerun `kaijibot update`.",
    "Bare `npm i -g kaijibot` can silently install an older compatible release.",
    "After upgrading Node, use `npm i -g kaijibot@latest`.",
  ].join("\n");
}

function resolveServiceRefreshEnv(
  env: NodeJS.ProcessEnv,
  invocationCwd?: string,
): NodeJS.ProcessEnv {
  const resolvedEnv: NodeJS.ProcessEnv = { ...env };
  for (const key of SERVICE_REFRESH_PATH_ENV_KEYS) {
    const rawValue = resolvedEnv[key]?.trim();
    if (!rawValue) {
      continue;
    }
    if (rawValue.startsWith("~") || path.isAbsolute(rawValue) || path.win32.isAbsolute(rawValue)) {
      resolvedEnv[key] = rawValue;
      continue;
    }
    if (!invocationCwd) {
      resolvedEnv[key] = rawValue;
      continue;
    }
    resolvedEnv[key] = path.resolve(invocationCwd, rawValue);
  }
  return resolvedEnv;
}

type UpdateDryRunPreview = {
  dryRun: true;
  root: string;
  installKind: "git" | "package" | "unknown";
  mode: UpdateRunResult["mode"];
  updateInstallKind: "git" | "package" | "unknown";
  switchToGit: boolean;
  switchToPackage: boolean;
  restart: boolean;
  requestedChannel: "stable" | "beta" | "dev" | null;
  storedChannel: "stable" | "beta" | "dev" | null;
  effectiveChannel: "stable" | "beta" | "dev";
  tag: string;
  currentVersion: string | null;
  targetVersion: string | null;
  downgradeRisk: boolean;
  /** The registry did not say which version the target is. */
  targetUnknown: boolean;
  actions: string[];
  notes: string[];
};

function printDryRunPreview(preview: UpdateDryRunPreview, jsonMode: boolean): void {
  if (jsonMode) {
    defaultRuntime.writeJson(preview);
    return;
  }

  defaultRuntime.log(theme.heading("Update dry-run"));
  defaultRuntime.log(theme.muted("No changes were applied."));
  defaultRuntime.log("");
  defaultRuntime.log(`  Root: ${theme.muted(preview.root)}`);
  defaultRuntime.log(`  Install kind: ${theme.muted(preview.installKind)}`);
  defaultRuntime.log(`  Mode: ${theme.muted(preview.mode)}`);
  defaultRuntime.log(`  Channel: ${theme.muted(preview.effectiveChannel)}`);
  defaultRuntime.log(`  Tag/spec: ${theme.muted(preview.tag)}`);
  if (preview.currentVersion) {
    defaultRuntime.log(`  Current version: ${theme.muted(preview.currentVersion)}`);
  }
  if (preview.targetVersion) {
    defaultRuntime.log(`  Target version: ${theme.muted(preview.targetVersion)}`);
  }
  if (preview.downgradeRisk) {
    defaultRuntime.log(theme.warn("  Downgrade confirmation would be required in a real run."));
  } else if (preview.targetUnknown) {
    defaultRuntime.log(
      theme.warn("  Target version unknown: a real run asks to confirm installing it."),
    );
  }

  defaultRuntime.log("");
  defaultRuntime.log(theme.heading("Planned actions:"));
  for (const action of preview.actions) {
    defaultRuntime.log(`  - ${action}`);
  }

  if (preview.notes.length > 0) {
    defaultRuntime.log("");
    defaultRuntime.log(theme.heading("Notes:"));
    for (const note of preview.notes) {
      defaultRuntime.log(`  - ${theme.muted(note)}`);
    }
  }
}

async function refreshGatewayServiceEnv(params: {
  result: UpdateRunResult;
  jsonMode: boolean;
  invocationCwd?: string;
}): Promise<void> {
  const args = ["gateway", "install", "--force"];
  if (params.jsonMode) {
    args.push("--json");
  }

  for (const candidate of resolveGatewayInstallEntrypointCandidates(params.result.root)) {
    if (!(await pathExists(candidate))) {
      continue;
    }
    const res = await runCommandWithTimeout([resolveNodeRunner(), candidate, ...args], {
      cwd: params.result.root,
      // A definition the new version would not change is left alone: re-registering the task
      // (PowerShell, a fresh start, the watchdog) was most of the refresh's time on Windows.
      env: {
        ...resolveServiceRefreshEnv(process.env, params.invocationCwd),
        KAIJIBOT_GATEWAY_INSTALL_SKIP_UNCHANGED: "1",
      },
      timeoutMs: SERVICE_REFRESH_TIMEOUT_MS,
    });
    if (res.code === 0) {
      return;
    }
    throw new Error(
      `updated install refresh failed (${candidate}): ${formatCommandFailure(res.stdout, res.stderr)}`,
    );
  }

  await runDaemonInstall({ force: true, json: params.jsonMode || undefined });
}

// The detached Windows restart script ends the Scheduled Task with /End a few seconds after it
// starts. /End reaches the task's cmd.exe only, not the node processes it started, so the
// gateway is asked to drain and exit first and /End only meets what is left of it. Nothing
// answered, or it did not exit in time: the script stops it as before.
async function stopGatewayBeforeRestartScript(params: {
  port: number;
  json: boolean;
}): Promise<void> {
  if (process.platform !== "win32" || isWindowsServiceLegacyMode()) {
    return;
  }
  const { stopGatewayGracefully } = await import("../../infra/gateway-graceful-stop-client.js");
  const auth = await readScheduledTaskGatewayAuth(process.env);
  const outcome = await stopGatewayGracefully({
    port: params.port,
    reason: "update",
    ...(auth ? { auth } : {}),
  });
  if (outcome.kind === "stopped" && !params.json) {
    defaultRuntime.log(
      theme.muted("The gateway finished its running turns and stopped by itself."),
    );
  }
}

// A scheduler's console is a TTY too, and nobody answers it. Measured 2026-12-06: `update
// --force` started from a Scheduled Task sat 17 minutes on the shell completion question.
const SHELL_COMPLETION_PROMPT_SECONDS = 20;
const SHELL_COMPLETION_PROMPT_TIMEOUT_MS = SHELL_COMPLETION_PROMPT_SECONDS * 1000;

type AnswerWithDeadline = { answer: boolean | symbol; timedOut: boolean };

/** Asks a yes/no question with a deadline; past it the prompt is cancelled, which reads as No. */
async function confirmWithDeadline(message: string): Promise<AnswerWithDeadline> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), SHELL_COMPLETION_PROMPT_TIMEOUT_MS);
  try {
    const answer = await confirm({ message, initialValue: true, signal: deadline.signal });
    return { answer, timedOut: deadline.signal.aborted };
  } finally {
    clearTimeout(timer);
  }
}

async function tryInstallShellCompletion(opts: {
  jsonMode: boolean;
  skipPrompt: boolean;
}): Promise<void> {
  if (opts.jsonMode || !process.stdin.isTTY) {
    return;
  }

  // Only a shell the environment names and `completion --install` can wire up is offered. The
  // zsh fallback would ask a Windows console about zsh.
  const shell = resolveInstallableCompletionShell();
  if (!shell) {
    return;
  }

  const status = await checkShellCompletionStatus(CLI_NAME, shell);

  if (status.usesSlowPattern) {
    defaultRuntime.log(theme.muted("Upgrading shell completion to cached version..."));
    const cacheGenerated = await ensureCompletionCacheExists(CLI_NAME);
    if (cacheGenerated) {
      await installCompletion(status.shell, true, CLI_NAME);
    }
    return;
  }

  if (status.profileInstalled && !status.cacheExists) {
    defaultRuntime.log(theme.muted("Regenerating shell completion cache..."));
    await ensureCompletionCacheExists(CLI_NAME);
    return;
  }

  if (!status.profileInstalled) {
    // `--yes` is documented as skipping confirmation prompts.
    if (opts.skipPrompt) {
      return;
    }
    defaultRuntime.log("");
    defaultRuntime.log(theme.heading("Shell completion"));

    const { answer, timedOut } = await confirmWithDeadline(
      stylePromptMessage(`Enable ${status.shell} shell completion for ${CLI_NAME}?`),
    );

    if (isCancel(answer) || !answer) {
      const enableLater = replaceCliName(
        formatCliCommand("kaijibot completion --install"),
        CLI_NAME,
      );
      defaultRuntime.log(
        theme.muted(
          timedOut
            ? `No answer in ${SHELL_COMPLETION_PROMPT_SECONDS}s, skipped. Run \`${enableLater}\` later to enable.`
            : `Skipped. Run \`${enableLater}\` later to enable.`,
        ),
      );
      return;
    }

    const cacheGenerated = await ensureCompletionCacheExists(CLI_NAME);
    if (!cacheGenerated) {
      defaultRuntime.log(theme.warn("Failed to generate completion cache."));
      return;
    }

    await installCompletion(status.shell, opts.skipPrompt, CLI_NAME);
  }
}

async function runPackageInstallUpdate(params: {
  root: string;
  installKind: "git" | "package" | "unknown";
  tag: string;
  timeoutMs: number;
  startedAt: number;
  progress: ReturnType<typeof createUpdateProgress>["progress"];
}): Promise<UpdateRunResult> {
  const manager = await resolveGlobalManager({
    root: params.root,
    installKind: params.installKind,
    timeoutMs: params.timeoutMs,
  });
  const installEnv = await createGlobalInstallEnv();
  const runCommand = createGlobalCommandRunner();
  const installTarget = await resolveGlobalInstallTarget({
    manager,
    runCommand,
    timeoutMs: params.timeoutMs,
    pkgRoot: params.root,
  });
  const pkgRoot = installTarget.packageRoot;
  const packageName =
    (pkgRoot ? await readPackageName(pkgRoot) : await readPackageName(params.root)) ??
    DEFAULT_PACKAGE_NAME;
  const installSpec = resolveGlobalInstallSpec({
    packageName,
    tag: params.tag,
    env: installEnv,
  });

  const beforeVersion = pkgRoot ? await readPackageVersion(pkgRoot) : null;
  if (pkgRoot) {
    await cleanupGlobalRenameDirs({
      globalRoot: path.dirname(pkgRoot),
      packageName,
    });
  }

  // npm's first step is to rename the package folder, and Windows refuses while this command's
  // own working directory is inside it (EBUSY, measured 2026-12-09), so that is moved out first.
  try {
    await leavePackageFoldersForInstall({
      cwd: tryResolveInvocationCwd(),
      packageRoots: [pkgRoot, params.root],
      fallback: resolveGlobalInstallCwd(pkgRoot ?? params.root),
    });
  } catch {
    // Nothing moved: the install runs as it would have, and the hints after a failed one
    // name the folder.
  }

  const updateStep = await runUpdateStep({
    name: "global update",
    argv: globalInstallArgs(installTarget, installSpec),
    env: installEnv,
    timeoutMs: params.timeoutMs,
    progress: params.progress,
  });

  const steps = [updateStep];
  let afterVersion = beforeVersion;

  const verifiedPackageRoot =
    (
      await resolveGlobalInstallTarget({
        manager: installTarget,
        runCommand,
        timeoutMs: params.timeoutMs,
      })
    ).packageRoot ?? pkgRoot;
  if (verifiedPackageRoot) {
    afterVersion = await readPackageVersion(verifiedPackageRoot);
    const expectedVersion = resolveExpectedInstalledVersionFromSpec(packageName, installSpec);
    const verificationErrors = await collectInstalledGlobalPackageErrors({
      packageRoot: verifiedPackageRoot,
      expectedVersion,
    });
    if (verificationErrors.length > 0) {
      steps.push({
        name: "global install verify",
        command: `verify ${verifiedPackageRoot}`,
        cwd: verifiedPackageRoot,
        durationMs: 0,
        exitCode: 1,
        stderrTail: verificationErrors.join("\n"),
        stdoutTail: null,
      });
    }
    const entryPath = path.join(verifiedPackageRoot, "dist", "entry.js");
    if (await pathExists(entryPath)) {
      const doctorStep = await runUpdateStep({
        name: `${CLI_NAME} doctor`,
        argv: [resolveNodeRunner(), entryPath, "doctor", "--non-interactive"],
        // Marks it as the doctor that follows an update (the git path does the same in
        // update-runner.ts), so it runs the checks an update can break or fix.
        env: { ...process.env, KAIJIBOT_UPDATE_IN_PROGRESS: "1" },
        timeoutMs: params.timeoutMs,
        progress: params.progress,
      });
      steps.push(doctorStep);
    }
  }

  const failedStep = steps.find((step) => step.exitCode !== 0);
  return {
    status: failedStep ? "error" : "ok",
    mode: manager,
    root: verifiedPackageRoot ?? params.root,
    reason: failedStep ? failedStep.name : undefined,
    before: { version: beforeVersion },
    after: { version: afterVersion },
    steps,
    durationMs: Date.now() - params.startedAt,
  };
}

async function runGitUpdate(params: {
  root: string;
  switchToGit: boolean;
  installKind: "git" | "package" | "unknown";
  timeoutMs: number | undefined;
  startedAt: number;
  progress: ReturnType<typeof createUpdateProgress>["progress"];
  channel: "stable" | "beta" | "dev";
  tag: string;
  showProgress: boolean;
  opts: UpdateCommandOptions;
  stop: () => void;
}): Promise<UpdateRunResult> {
  const updateRoot = params.switchToGit ? resolveGitInstallDir() : params.root;
  const effectiveTimeout = params.timeoutMs ?? 20 * 60_000;
  const installEnv = await createGlobalInstallEnv();

  const cloneStep = params.switchToGit
    ? await ensureGitCheckout({
        dir: updateRoot,
        env: installEnv,
        timeoutMs: effectiveTimeout,
        progress: params.progress,
      })
    : null;

  if (cloneStep && cloneStep.exitCode !== 0) {
    const result: UpdateRunResult = {
      status: "error",
      mode: "git",
      root: updateRoot,
      reason: cloneStep.name,
      steps: [cloneStep],
      durationMs: Date.now() - params.startedAt,
    };
    params.stop();
    await printResult(result, { ...params.opts, hideSteps: params.showProgress });
    defaultRuntime.exit(1);
    return result;
  }

  const updateResult = await runGatewayUpdate({
    cwd: updateRoot,
    argv1: params.switchToGit ? undefined : process.argv[1],
    timeoutMs: params.timeoutMs,
    progress: params.progress,
    channel: params.channel,
    tag: params.tag,
  });
  const steps = [...(cloneStep ? [cloneStep] : []), ...updateResult.steps];

  if (params.switchToGit && updateResult.status === "ok") {
    const manager = await resolveGlobalManager({
      root: params.root,
      installKind: params.installKind,
      timeoutMs: effectiveTimeout,
    });
    const runCommand = createGlobalCommandRunner();
    const installTarget = await resolveGlobalInstallTarget({
      manager,
      runCommand,
      timeoutMs: effectiveTimeout,
      pkgRoot: params.root,
    });
    const installStep = await runUpdateStep({
      name: "global install",
      argv: globalInstallArgs(installTarget, updateRoot),
      cwd: updateRoot,
      env: installEnv,
      timeoutMs: effectiveTimeout,
      progress: params.progress,
    });
    steps.push(installStep);

    const failedStep = installStep.exitCode !== 0 ? installStep : null;
    return {
      ...updateResult,
      status: updateResult.status === "ok" && !failedStep ? "ok" : "error",
      steps,
      durationMs: Date.now() - params.startedAt,
    };
  }

  return {
    ...updateResult,
    steps,
    durationMs: Date.now() - params.startedAt,
  };
}

async function updatePluginsAfterCoreUpdate(params: {
  root: string;
  channel: "stable" | "beta" | "dev";
  configSnapshot: Awaited<ReturnType<typeof readConfigFileSnapshot>>;
  opts: UpdateCommandOptions;
}): Promise<void> {
  if (!params.configSnapshot.valid) {
    if (!params.opts.json) {
      defaultRuntime.log(theme.warn("Skipping plugin updates: config is invalid."));
    }
    return;
  }

  const pluginLogger = params.opts.json
    ? {}
    : {
        info: (msg: string) => defaultRuntime.log(msg),
        warn: (msg: string) => defaultRuntime.log(theme.warn(msg)),
        error: (msg: string) => defaultRuntime.log(theme.error(msg)),
      };

  if (!params.opts.json) {
    defaultRuntime.log("");
    defaultRuntime.log(theme.heading("Updating plugins..."));
  }

  const syncResult = await syncPluginsForUpdateChannel({
    config: params.configSnapshot.config,
    channel: params.channel,
    workspaceDir: params.root,
    logger: pluginLogger,
  });
  let pluginConfig = syncResult.config;

  const npmResult = await updateNpmInstalledPlugins({
    config: pluginConfig,
    skipIds: new Set(syncResult.summary.switchedToNpm),
    logger: pluginLogger,
  });
  pluginConfig = npmResult.config;

  if (syncResult.changed || npmResult.changed) {
    await replaceConfigFile({
      nextConfig: pluginConfig,
      baseHash: params.configSnapshot.hash,
    });
  }

  if (params.opts.json) {
    return;
  }

  const summarizeList = (list: string[]) => {
    if (list.length <= 6) {
      return list.join(", ");
    }
    return `${list.slice(0, 6).join(", ")} +${list.length - 6} more`;
  };

  if (syncResult.summary.switchedToBundled.length > 0) {
    defaultRuntime.log(
      theme.muted(
        `Switched to bundled plugins: ${summarizeList(syncResult.summary.switchedToBundled)}.`,
      ),
    );
  }
  if (syncResult.summary.switchedToNpm.length > 0) {
    defaultRuntime.log(
      theme.muted(`Restored npm plugins: ${summarizeList(syncResult.summary.switchedToNpm)}.`),
    );
  }
  for (const warning of syncResult.summary.warnings) {
    defaultRuntime.log(theme.warn(warning));
  }
  for (const error of syncResult.summary.errors) {
    defaultRuntime.log(theme.error(error));
  }

  const updated = npmResult.outcomes.filter((entry) => entry.status === "updated").length;
  const unchanged = npmResult.outcomes.filter((entry) => entry.status === "unchanged").length;
  const failed = npmResult.outcomes.filter((entry) => entry.status === "error").length;
  const skipped = npmResult.outcomes.filter((entry) => entry.status === "skipped").length;

  if (npmResult.outcomes.length === 0) {
    defaultRuntime.log(theme.muted("No plugin updates needed."));
  } else {
    const parts = [`${updated} updated`, `${unchanged} unchanged`];
    if (failed > 0) {
      parts.push(`${failed} failed`);
    }
    if (skipped > 0) {
      parts.push(`${skipped} skipped`);
    }
    defaultRuntime.log(theme.muted(`npm plugins: ${parts.join(", ")}.`));
  }

  for (const outcome of npmResult.outcomes) {
    if (outcome.status !== "error") {
      continue;
    }
    defaultRuntime.log(theme.error(outcome.message));
  }
}

async function maybeRestartService(params: {
  shouldRestart: boolean;
  result: UpdateRunResult;
  opts: UpdateCommandOptions;
  refreshServiceEnv: boolean;
  gatewayPort: number;
  restartScriptPath?: string | null;
  invocationCwd?: string;
}): Promise<void> {
  if (params.shouldRestart) {
    if (!params.opts.json) {
      defaultRuntime.log("");
      defaultRuntime.log(theme.heading("Restarting service..."));
    }

    try {
      let restarted = false;
      let restartInitiated = false;
      let oldListenerPids: number[] = [];
      if (params.refreshServiceEnv) {
        try {
          await refreshGatewayServiceEnv({
            result: params.result,
            jsonMode: Boolean(params.opts.json),
            invocationCwd: params.invocationCwd,
          });
        } catch (err) {
          // Always log the refresh failure so callers can detect it (issue #56772).
          // Previously this was silently suppressed in --json mode, hiding the root
          // cause and preventing auto-update callers from detecting the failure.
          const message = `Failed to refresh gateway service environment from updated install: ${String(err)}`;
          if (params.opts.json) {
            defaultRuntime.error(message);
          } else {
            defaultRuntime.log(theme.warn(message));
          }
        }
      }
      if (params.restartScriptPath) {
        writeGatewayRestartHandoffSync({
          restartKind: "full-process",
          reason: "update.run",
          source: "gateway-update",
        });
        // The script stops the old instance asynchronously; its pids are the reference for
        // "the restart actually happened".
        oldListenerPids = findVerifiedGatewayListenerPidsOnPortSync(params.gatewayPort);
        // From the gateway's exit to the script's /Run the Windows watchdog would see a crashed
        // gateway and start one itself (measured 2026-12-06: two instances). The script releases
        // the hold once the task runs again. The watchdog script is made the one that knows the
        // hold first: the refresh above, which installs it, may have been cut short.
        if (process.platform === "win32") {
          await syncWatchdogScriptBeforeHold(process.env, (message) => {
            const warning = `The watchdog is not held for this restart: ${message}`;
            if (params.opts.json) {
              defaultRuntime.error(warning);
            } else {
              defaultRuntime.log(theme.warn(warning));
            }
          });
          await holdWatchdogForRestart(process.env);
        }
        // Each is best-effort on its own: a stop request that fails must not keep the script
        // from running, because the script is what stops and starts the gateway.
        try {
          await stopGatewayBeforeRestartScript({
            port: params.gatewayPort,
            json: Boolean(params.opts.json),
          });
        } catch {
          // Nothing answered, or the request could not be made: the script stops what is left.
        }
        try {
          await runRestartScript(params.restartScriptPath);
        } catch {
          // Restart script spawn is best-effort; update completion must not crash here.
        }
        restartInitiated = true;
      } else {
        restarted = await runDaemonRestart();
      }

      if (!params.opts.json && restarted) {
        defaultRuntime.log(theme.success("Daemon restarted successfully."));
        defaultRuntime.log("");
        process.env.KAIJIBOT_UPDATE_IN_PROGRESS = "1";
        try {
          const interactiveDoctor =
            Boolean(process.stdin.isTTY) && !params.opts.json && params.opts.yes !== true;
          await doctorCommand(defaultRuntime, {
            nonInteractive: !interactiveDoctor,
          });
        } catch (err) {
          defaultRuntime.log(theme.warn(`Doctor failed: ${String(err)}`));
        } finally {
          delete process.env.KAIJIBOT_UPDATE_IN_PROGRESS;
        }
      }

      if (!params.opts.json && restartInitiated) {
        const service = tryResolveGatewayService();
        if (!service) {
          defaultRuntime.log(theme.muted("Gateway health check skipped (no service manager)."));
        } else {
          // Until the old pids have left the port, every health probe is answered by the old
          // instance and would vouch for a restart that has not happened.
          const departure = await waitForGatewayListenersToLeavePort({
            port: params.gatewayPort,
            pids: oldListenerPids,
          });
          if (!departure.left) {
            if (!params.opts.json) {
              defaultRuntime.log(
                theme.warn(
                  `The restart did not stop the old gateway process(es): ${departure.remainingPids.join(", ")}. Restarting it directly...`,
                ),
              );
            }
            await terminateStaleGatewayPids(departure.remainingPids);
            await runDaemonRestart();
          }

          let health = await waitForGatewayHealthyRestart({
            service,
            port: params.gatewayPort,
          });
          if (!health.healthy && health.staleGatewayPids.length > 0) {
            if (!params.opts.json) {
              defaultRuntime.log(
                theme.warn(
                  `Found stale gateway process(es) after restart: ${health.staleGatewayPids.join(", ")}. Cleaning up...`,
                ),
              );
            }
            await terminateStaleGatewayPids(health.staleGatewayPids);
            await runDaemonRestart();
            health = await waitForGatewayHealthyRestart({
              service,
              port: params.gatewayPort,
            });
          }

          if (health.healthy) {
            defaultRuntime.log(theme.success("Daemon restart completed."));
          } else if (health.waitOutcome === "still-starting") {
            // The supervised process is alive and booting (a cold start can outlast the
            // health budget); that is not a failed restart.
            defaultRuntime.log(
              theme.warn(
                "Daemon restart started; the new gateway process is still booting. Check `kaijibot gateway status` in a minute.",
              ),
            );
          } else {
            defaultRuntime.log(theme.warn("Gateway did not become healthy after restart."));
            for (const line of renderRestartDiagnostics(health)) {
              defaultRuntime.log(theme.muted(line));
            }
            defaultRuntime.log(
              theme.muted(
                `Run \`${replaceCliName(formatCliCommand("kaijibot gateway status --deep"), CLI_NAME)}\` for details.`,
              ),
            );
            defaultRuntime.log(
              theme.muted(`Restart log: ${resolveGatewayRestartLogPath(process.env)}`),
            );
          }
          defaultRuntime.log("");
        }
      }
    } catch (err) {
      if (!params.opts.json) {
        defaultRuntime.log(theme.warn(`Daemon restart failed: ${String(err)}`));
        defaultRuntime.log(
          theme.muted(
            `You may need to restart the service manually: ${replaceCliName(formatCliCommand("kaijibot gateway restart"), CLI_NAME)}`,
          ),
        );
      }
    }
    return;
  }

  if (!params.opts.json) {
    defaultRuntime.log("");
    if (params.result.mode === "npm" || params.result.mode === "pnpm") {
      defaultRuntime.log(
        theme.muted(
          `Tip: Run \`${replaceCliName(formatCliCommand("kaijibot doctor"), CLI_NAME)}\`, then \`${replaceCliName(formatCliCommand("kaijibot gateway restart"), CLI_NAME)}\` to apply updates to a running gateway.`,
        ),
      );
    } else {
      defaultRuntime.log(
        theme.muted(
          `Tip: Run \`${replaceCliName(formatCliCommand("kaijibot gateway restart"), CLI_NAME)}\` to apply updates to a running gateway.`,
        ),
      );
    }
  }
}

export async function updateCommand(opts: UpdateCommandOptions): Promise<void> {
  suppressDeprecations();
  const invocationCwd = tryResolveInvocationCwd();

  const timeoutMs = parseTimeoutMsOrExit(opts.timeout);
  const shouldRestart = opts.restart !== false;
  if (timeoutMs === null) {
    return;
  }

  const root = await resolveUpdateRoot();
  const updateStatus = await checkUpdateStatus({
    root,
    timeoutMs: timeoutMs ?? 3500,
    fetchGit: false,
    includeRegistry: false,
  });

  const configSnapshot = await readConfigFileSnapshot();
  const storedChannel = configSnapshot.valid
    ? normalizeUpdateChannel(configSnapshot.config.update?.channel)
    : null;

  const requestedChannel = normalizeUpdateChannel(opts.channel);
  if (opts.channel && !requestedChannel) {
    defaultRuntime.error(`--channel must be "stable", "beta", or "dev" (got "${opts.channel}")`);
    defaultRuntime.exit(1);
    return;
  }
  if (opts.channel && !configSnapshot.valid) {
    const issues = formatConfigIssueLines(configSnapshot.issues, "-");
    defaultRuntime.error(["Config is invalid; cannot set update channel.", ...issues].join("\n"));
    defaultRuntime.exit(1);
    return;
  }

  const installKind = updateStatus.installKind;
  const switchToGit = requestedChannel === "dev" && installKind !== "git";
  const switchToPackage =
    requestedChannel !== null && requestedChannel !== "dev" && installKind === "git";
  const updateInstallKind = switchToGit ? "git" : switchToPackage ? "package" : installKind;
  const defaultChannel =
    updateInstallKind === "git" ? DEFAULT_GIT_CHANNEL : DEFAULT_PACKAGE_CHANNEL;
  const channel = requestedChannel ?? storedChannel ?? defaultChannel;

  const explicitTag = normalizeTag(opts.tag);
  const channelTag = explicitTag ?? channelToNpmTag(channel);
  // npm's registry, read from its configuration once per run: the target version is looked up
  // there, and so is the Node version it requires.
  let registryRequest: Promise<string> | null = null;
  const resolveRegistry = (): Promise<string> => {
    registryRequest ??= resolveNpmInstallRegistry({ cwd: invocationCwd, env: process.env });
    return registryRequest;
  };
  const target =
    updateInstallKind !== "git"
      ? await resolvePackageUpdateTarget({
          tag: channelTag,
          explicitTag: explicitTag !== null,
          channel,
          switchToPackage,
          root,
          timeoutMs,
          registry: await resolveRegistry(),
        })
      : null;
  const tag = target?.tag ?? channelTag;
  const currentVersion = target?.currentVersion ?? null;
  const targetVersion = target?.targetVersion ?? null;
  const fallbackToLatest = target?.fallbackToLatest ?? false;
  const targetNotice: UpdateTargetNotice = target?.notice ?? { kind: "none" };
  const downgradeRisk = targetNotice.kind === "downgrade";
  const targetUnknown = targetNotice.kind === "unknown";

  // The channel target is the version already on disk. Reinstalling that build costs
  // minutes (measured: about 20 on a slow Windows host) and restarts a healthy gateway
  // for nothing, so the reinstall, doctor, service refresh and restart are skipped.
  // Compared as exact version strings: a same-day re-release (`-N`) must still install.
  // Channel persistence and the plugin sync below still run; --force reinstalls.
  const installedVersionMatchingTarget =
    currentVersion !== null && currentVersion === targetVersion ? currentVersion : null;
  const alreadyLatest =
    updateInstallKind === "package" &&
    opts.force !== true &&
    installedVersionMatchingTarget != null;

  if (opts.dryRun) {
    let mode: UpdateRunResult["mode"] = "unknown";
    if (updateInstallKind === "git") {
      mode = "git";
    } else if (updateInstallKind === "package") {
      mode = await resolveGlobalManager({
        root,
        installKind,
        timeoutMs: timeoutMs ?? 20 * 60_000,
      });
    }

    const actions: string[] = [];
    if (requestedChannel && requestedChannel !== storedChannel) {
      actions.push(`Persist update.channel=${requestedChannel} in config`);
    }
    if (switchToGit) {
      actions.push("Switch install mode from package to git checkout (dev channel)");
    } else if (switchToPackage) {
      actions.push(`Switch install mode from git to package manager (${mode})`);
    } else if (updateInstallKind === "git") {
      actions.push(`Run git update flow on channel ${channel} (fetch/rebase/build/doctor)`);
    } else if (alreadyLatest) {
      actions.push("Skip reinstall: the installed version already matches the target");
    } else {
      actions.push(
        `Run global package manager update with spec ${target?.packageInstallSpec ?? tag}`,
      );
    }
    actions.push("Run plugin update sync after core update");
    actions.push(
      alreadyLatest
        ? "Skip completion cache refresh (already up to date)"
        : "Refresh shell completion cache (if needed)",
    );
    actions.push(
      alreadyLatest
        ? "Skip restart (already up to date)"
        : shouldRestart
          ? "Restart gateway service and run doctor checks"
          : "Skip restart (because --no-restart is set)",
    );

    const notes: string[] = [];
    if (opts.tag && updateInstallKind === "git") {
      notes.push("--tag applies to npm installs only; git updates ignore it.");
    }
    if (fallbackToLatest) {
      notes.push("Beta channel resolves to latest for this run (fallback).");
    }
    if (explicitTag && !canResolveRegistryVersionForPackageTarget(tag)) {
      notes.push("Non-registry package specs skip npm version lookup and downgrade previews.");
    }
    if (targetNotice.kind === "unknown") {
      notes.push(targetNotice.note);
    }

    printDryRunPreview(
      {
        dryRun: true,
        root,
        installKind,
        mode,
        updateInstallKind,
        switchToGit,
        switchToPackage,
        restart: shouldRestart,
        requestedChannel,
        storedChannel,
        effectiveChannel: channel,
        tag: target?.packageInstallSpec ?? tag,
        currentVersion,
        targetVersion,
        downgradeRisk,
        targetUnknown,
        actions,
        notes,
      },
      Boolean(opts.json),
    );
    return;
  }

  // A downgrade, or a target whose version the registry did not name: both may put an older
  // build in place, so both are confirmed. `--yes` answers yes to both.
  if (targetNotice.kind !== "none" && !opts.yes) {
    if (!process.stdin.isTTY || opts.json) {
      defaultRuntime.error(targetNotice.nonInteractive.join("\n"));
      defaultRuntime.exit(1);
      return;
    }

    const ok = await confirm({
      message: stylePromptMessage(targetNotice.prompt),
      initialValue: false,
    });
    if (isCancel(ok) || !ok) {
      if (!opts.json) {
        defaultRuntime.log(theme.muted("Update cancelled."));
      }
      defaultRuntime.exit(0);
      return;
    }
  }

  if (updateInstallKind === "git" && opts.tag && !opts.json) {
    defaultRuntime.log(
      theme.muted("Note: --tag applies to npm installs only; git updates ignore it."),
    );
  }

  if (updateInstallKind === "package") {
    const runtimePreflightError = await resolvePackageRuntimePreflightError({
      tag,
      timeoutMs,
      registry: await resolveRegistry(),
    });
    if (runtimePreflightError) {
      defaultRuntime.error(runtimePreflightError);
      defaultRuntime.exit(1);
      return;
    }
  }

  const showProgress = !opts.json && process.stdout.isTTY;
  if (!opts.json) {
    defaultRuntime.log(theme.heading("Updating KaijiBot..."));
    defaultRuntime.log("");
  }

  const { progress, stop } = createUpdateProgress(showProgress);
  const startedAt = Date.now();

  let restartScriptPath: string | null = null;
  let refreshGatewayServiceEnv = false;
  const gatewayPort = resolveGatewayPort(
    configSnapshot.valid ? configSnapshot.config : undefined,
    process.env,
  );
  if (shouldRestart && !alreadyLatest) {
    try {
      const service = tryResolveGatewayService();
      if (service && (await service.isLoaded({ env: process.env }))) {
        restartScriptPath = await prepareRestartScript(process.env, gatewayPort);
        refreshGatewayServiceEnv = true;
      } else if (!service) {
        restartScriptPath = await prepareRestartScript(process.env, gatewayPort);
      }
    } catch {
      // Ignore errors during pre-check; fallback to standard restart
    }
    // From here on the package manager replaces the package under this process. The restart
    // phase must not load anything for the first time after that; see restart-modules.ts.
    try {
      await loadRestartPhaseModules();
    } catch {
      // The restart phase reports what it then cannot do; the update itself goes on.
    }
  }

  const result: UpdateRunResult = alreadyLatest
    ? makeAlreadyLatestResult({
        // The same detection a real update and the dry-run go through, so `mode` reads the same
        // whichever of the three ran.
        mode: await resolveGlobalManager({
          root,
          installKind,
          timeoutMs: timeoutMs ?? 20 * 60_000,
        }),
        root,
        version: installedVersionMatchingTarget,
        startedAt,
      })
    : updateInstallKind === "package"
      ? await runPackageInstallUpdate({
          root,
          installKind,
          tag,
          timeoutMs: timeoutMs ?? 20 * 60_000,
          startedAt,
          progress,
        })
      : await runGitUpdate({
          root,
          switchToGit,
          installKind,
          timeoutMs,
          startedAt,
          progress,
          channel,
          tag,
          showProgress,
          opts,
          stop,
        });

  stop();
  if (alreadyLatest && !opts.json) {
    defaultRuntime.log("");
    defaultRuntime.log(
      theme.success(`${CLI_NAME} is already up to date (${installedVersionMatchingTarget}).`),
    );
  } else {
    await printResult(result, { ...opts, hideSteps: showProgress });
  }

  if (result.status === "error") {
    defaultRuntime.exit(1);
    return;
  }

  if (result.status === "skipped") {
    if (result.reason === "dirty") {
      defaultRuntime.error(theme.error("Update blocked: local files are edited in this checkout."));
      defaultRuntime.log(
        theme.warn(
          "Git-based updates need a clean working tree before they can switch commits, fetch, or rebase.",
        ),
      );
      defaultRuntime.log(
        theme.muted("Commit, stash, or discard the local changes, then rerun `kaijibot update`."),
      );
    }
    if (result.reason === "not-git-install") {
      defaultRuntime.log(
        theme.warn(
          `Skipped: this KaijiBot install isn't a git checkout, and the package manager couldn't be detected. Update via your package manager, then run \`${replaceCliName(formatCliCommand("kaijibot doctor"), CLI_NAME)}\` and \`${replaceCliName(formatCliCommand("kaijibot gateway restart"), CLI_NAME)}\`.`,
        ),
      );
      defaultRuntime.log(
        theme.muted(
          `Examples: \`${replaceCliName("npm i -g kaijibot@latest", CLI_NAME)}\` or \`${replaceCliName("pnpm add -g kaijibot@latest", CLI_NAME)}\``,
        ),
      );
    }
    defaultRuntime.exit(0);
    return;
  }

  if (switchToGit && result.status === "ok" && result.mode === "git") {
    if (!opts.json) {
      defaultRuntime.log(
        theme.muted(
          "Switched from a package install to a git checkout. Skipping remaining post-update work in the old CLI process; rerun follow-up commands from the new git install if needed.",
        ),
      );
    }
    defaultRuntime.exit(0);
    return;
  }

  let postUpdateConfigSnapshot = configSnapshot;
  if (requestedChannel && configSnapshot.valid && requestedChannel !== storedChannel) {
    if (switchToGit) {
      if (!opts.json) {
        defaultRuntime.log(
          theme.muted(
            `Skipped persisting update.channel=${requestedChannel} in the pre-update CLI process after switching to a git install.`,
          ),
        );
      }
    } else {
      const next = {
        ...configSnapshot.config,
        update: {
          ...configSnapshot.config.update,
          channel: requestedChannel,
        },
      };
      await replaceConfigFile({
        nextConfig: next,
        baseHash: configSnapshot.hash,
      });
      postUpdateConfigSnapshot = {
        ...configSnapshot,
        hash: undefined,
        parsed: next,
        sourceConfig: asResolvedSourceConfig(next),
        resolved: asResolvedSourceConfig(next),
        runtimeConfig: asRuntimeConfig(next),
        config: asRuntimeConfig(next),
      };
      if (!opts.json) {
        defaultRuntime.log(theme.muted(`Update channel set to ${requestedChannel}.`));
      }
    }
  }

  const postUpdateRoot = result.root ?? root;

  // A package -> git switch still runs inside the pre-update CLI process.
  // Any follow-up work that re-enters the CLI can then compare new bundled
  // plugin minima against the old host version and fail even though the
  // install itself succeeded. Leave the switched checkout alone and let the
  // new git install handle follow-up commands in a fresh process.
  const deferOldProcessPostUpdateWork = switchToGit && result.mode === "git";
  if (deferOldProcessPostUpdateWork) {
    if (!opts.json) {
      defaultRuntime.log(
        theme.muted(
          "Skipped plugin update sync in the pre-update CLI process after switching to a git install.",
        ),
      );
    }
  } else {
    await updatePluginsAfterCoreUpdate({
      root: postUpdateRoot,
      channel,
      configSnapshot: postUpdateConfigSnapshot,
      opts,
    });
  }

  if (deferOldProcessPostUpdateWork) {
    if (!opts.json) {
      defaultRuntime.log(
        theme.muted(
          "Skipped completion/restart follow-ups in the pre-update CLI process after switching to a git install.",
        ),
      );
    }
  } else if (alreadyLatest) {
    // Nothing was installed: there is no completion cache to refresh and no gateway to restart.
  } else {
    await tryWriteCompletionCache(postUpdateRoot, Boolean(opts.json));
    await tryInstallShellCompletion({
      jsonMode: Boolean(opts.json),
      skipPrompt: Boolean(opts.yes),
    });

    await maybeRestartService({
      shouldRestart,
      result,
      opts,
      refreshServiceEnv: refreshGatewayServiceEnv,
      gatewayPort,
      restartScriptPath,
      invocationCwd,
    });
  }

  if (!opts.json) {
    defaultRuntime.log(theme.muted(pickUpdateQuip()));
  }
}
