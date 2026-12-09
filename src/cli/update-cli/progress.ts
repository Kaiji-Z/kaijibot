import { spinner } from "@clack/prompts";
import { formatDurationPrecise } from "../../infra/format-time/format-duration.ts";
import { resolveUpdateTargetRisk } from "../../infra/update-check.js";
import { PRIMARY_PACKAGE_NAME } from "../../infra/update-global.js";
import {
  detectInstallDirRenameFailure,
  isWorkingDirectoryInsideOnDisk,
} from "../../infra/update-install-dir-in-use.js";
import type {
  UpdateRunResult,
  UpdateStepInfo,
  UpdateStepProgress,
  UpdateStepResult,
} from "../../infra/update-runner.js";
import { defaultRuntime } from "../../runtime.js";
import { normalizeLowercaseStringOrEmpty } from "../../shared/string-coerce.js";
import { theme } from "../../terminal/theme.js";
import { t } from "../i18n/translate.js";
import type { UpdateCommandOptions } from "./shared.js";

const STEP_LABEL_KEYS: Record<string, string> = {
  "clean check": "cli.update.step.cleanCheck",
  "upstream check": "cli.update.step.upstreamCheck",
  "git fetch": "cli.update.step.gitFetch",
  "git rebase": "cli.update.step.gitRebase",
  "git rev-parse @{upstream}": "cli.update.step.revParseUpstream",
  "git rev-list": "cli.update.step.gitRevList",
  "git clone": "cli.update.step.gitClone",
  "preflight worktree": "cli.update.step.preflightWorktree",
  "preflight cleanup": "cli.update.step.preflightCleanup",
  "deps install": "cli.update.step.depsInstall",
  build: "cli.update.step.build",
  "ui:build": "cli.update.step.uiBuild",
  "ui:build (post-doctor repair)": "cli.update.step.uiBuildPostDoctor",
  "ui assets verify": "cli.update.step.uiAssetsVerify",
  "kaijibot doctor entry": "cli.update.step.doctorEntry",
  "kaijibot doctor": "cli.update.step.doctor",
  "git rev-parse HEAD (after)": "cli.update.step.revParseHeadAfter",
  "global update": "cli.update.step.globalUpdate",
  "global update (omit optional)": "cli.update.step.globalUpdateOmitOptional",
  "global install": "cli.update.step.globalInstall",
};

function getStepLabel(step: UpdateStepInfo): string {
  const key = STEP_LABEL_KEYS[step.name];
  return key ? t(key) : step.name;
}

export async function inferUpdateFailureHints(result: UpdateRunResult): Promise<string[]> {
  if (result.status !== "error") {
    return [];
  }
  if (result.reason === "pnpm-corepack-missing") {
    return [t("cli.update.hint.corepackMissing"), t("cli.update.hint.corepackMissingAction")];
  }
  if (result.reason === "pnpm-corepack-enable-failed") {
    return [
      t("cli.update.hint.corepackEnableFailed"),
      t("cli.update.hint.corepackEnableFailedAction"),
    ];
  }
  if (result.reason === "pnpm-npm-bootstrap-failed") {
    return [t("cli.update.hint.npmBootstrapFailed"), t("cli.update.hint.npmBootstrapFailedAction")];
  }
  if (result.reason === "preferred-manager-unavailable") {
    return [
      t("cli.update.hint.preferredManagerUnavailable"),
      t("cli.update.hint.preferredManagerUnavailableAction"),
    ];
  }
  if (result.mode !== "npm") {
    return [];
  }
  const failedSteps = result.steps.filter((step) => step.exitCode !== 0);
  // What an npm install failed of is in the install step's output. The run goes on after a
  // failed install, and the verify and doctor steps that follow only report that it failed, so
  // the step that failed last is not necessarily the one that says why.
  const failedStep =
    failedSteps.findLast((step) => step.name.startsWith("global update")) ?? failedSteps.at(-1);
  if (!failedStep) {
    return [];
  }

  const stderr = normalizeLowercaseStringOrEmpty(failedStep.stderrTail);
  const hints: string[] = [];

  if (failedStep.name.startsWith("global update") && stderr.includes("eacces")) {
    hints.push(t("cli.update.hint.eaccesDetected"));
    hints.push(t("cli.update.hint.eaccesExample"));
  }

  if (
    failedStep.name.startsWith("global update") &&
    (stderr.includes("node-gyp") || stderr.includes("prebuild"))
  ) {
    hints.push(t("cli.update.hint.nativeDepFailure"));
    hints.push(t("cli.update.hint.nativeDepExample"));
  }

  if (failedStep.name.startsWith("global update")) {
    hints.push(...(await inferInstallFolderInUseHints(result, failedStep)));
  }

  return hints;
}

// npm's lines for this failure name neither the folder nor what holds it (measured 2026-12-09
// on Windows 11); the rename and its error code do.
async function inferInstallFolderInUseHints(
  result: UpdateRunResult,
  failedStep: UpdateStepResult,
): Promise<string[]> {
  const renameFailure = detectInstallDirRenameFailure({
    stderr: failedStep.stderrTail ?? "",
    packageName: PRIMARY_PACKAGE_NAME,
  });
  if (!renameFailure) {
    return [];
  }
  const hints = [
    t(
      renameFailure.code === "EBUSY"
        ? "cli.update.hint.installDirBusy"
        : "cli.update.hint.installDirLocked",
    ),
  ];
  const packageRoot = renameFailure.packageRoot ?? result.root ?? "";
  if (await isWorkingDirectoryInsideOnDisk(failedStep.cwd, packageRoot)) {
    hints.push(
      t("cli.update.hint.installDirIsCwd", { cwd: failedStep.cwd }),
      t("cli.update.hint.installDirOwnCwdAction"),
    );
  } else {
    hints.push(t("cli.update.hint.installDirInUseAction"));
  }
  return hints;
}

/**
 * Why a registry lookup came back without a version, in words. `lookupError` is what the
 * lookup reports: the HTTP status, or what Node's fetch threw.
 */
export function describeRegistryLookupError(lookupError: string | null): string {
  const error = lookupError?.trim();
  if (!error) {
    return "the version could not be looked up";
  }
  if (error === "HTTP 404") {
    return "the registry has no such version";
  }
  const httpStatus = /^HTTP (\d+)$/.exec(error);
  if (httpStatus) {
    return `the registry answered HTTP ${httpStatus[1]}`;
  }
  if (/abort|timed? ?out/i.test(error)) {
    return "the registry did not answer in time";
  }
  if (/json|unexpected (token|end)/i.test(error)) {
    return "the registry did not send a package record";
  }
  return "the registry could not be reached";
}

export type UpdateTargetNotice =
  | { kind: "none" }
  | { kind: "downgrade"; prompt: string; nonInteractive: string[] }
  | { kind: "unknown"; prompt: string; nonInteractive: string[]; note: string };

/**
 * What `update` says about the version it is about to install, from what the registry said.
 * A known older version asks for confirmation, as it always did. An unknown one asks too, as
 * it may be older — but as what it is: through v2026.12.9 the lookup gave the registry 3.5 s,
 * it answered in 2-4 s on the operator's other computer (measured 2026-12-09), and `update`
 * asked "Downgrading from 2026.12.7 to latest (unknown) can break configuration" there for an
 * upgrade.
 */
export function resolveUpdateTargetNotice(params: {
  currentVersion: string | null;
  targetVersion: string | null;
  /** What the user asked for, in the form the command shows it. */
  targetSpec: string;
  /** Why `targetVersion` is null, in the lookup's words. */
  lookupError: string | null;
}): UpdateTargetNotice {
  const risk = resolveUpdateTargetRisk({
    currentVersion: params.currentVersion,
    targetVersion: params.targetVersion,
  });
  if (risk.targetUnknown) {
    const reason = describeRegistryLookupError(params.lookupError);
    const subject = `The version that ${params.targetSpec} installs`;
    return {
      kind: "unknown",
      prompt: `${subject} could not be determined: ${reason}. It may be a downgrade. Install it anyway?`,
      nonInteractive: [
        "Confirmation required.",
        `${subject} could not be determined (${reason}), so it may be a downgrade. Re-run in a TTY to confirm.`,
      ],
      note: `${subject} could not be determined (${reason}); a real run asks to confirm installing it.`,
    };
  }
  if (risk.downgradeRisk && params.currentVersion && params.targetVersion) {
    return {
      kind: "downgrade",
      prompt: `Downgrading from ${params.currentVersion} to ${params.targetVersion} can break configuration. Continue?`,
      nonInteractive: [
        "Downgrade confirmation required.",
        "Downgrading can break configuration. Re-run in a TTY to confirm.",
      ],
    };
  }
  return { kind: "none" };
}

export type ProgressController = {
  progress: UpdateStepProgress;
  stop: () => void;
};

export function createUpdateProgress(enabled: boolean): ProgressController {
  if (!enabled) {
    return {
      progress: {},
      stop: () => {},
    };
  }

  let currentSpinner: ReturnType<typeof spinner> | null = null;

  const progress: UpdateStepProgress = {
    onStepStart: (step) => {
      currentSpinner = spinner();
      currentSpinner.start(theme.accent(getStepLabel(step)));
    },
    onStepComplete: (step) => {
      if (!currentSpinner) {
        return;
      }

      const label = getStepLabel(step);
      const duration = theme.muted(`(${formatDurationPrecise(step.durationMs)})`);
      const icon = step.exitCode === 0 ? theme.success("\u2713") : theme.error("\u2717");

      currentSpinner.stop(`${icon} ${label} ${duration}`);
      currentSpinner = null;

      if (step.exitCode !== 0 && step.stderrTail) {
        const lines = step.stderrTail.split("\n").slice(-10);
        for (const line of lines) {
          if (line.trim()) {
            defaultRuntime.log(`    ${theme.error(line)}`);
          }
        }
      }
    },
  };

  return {
    progress,
    stop: () => {
      if (currentSpinner) {
        currentSpinner.stop();
        currentSpinner = null;
      }
    },
  };
}

function formatStepStatus(exitCode: number | null): string {
  if (exitCode === 0) {
    return theme.success("\u2713");
  }
  if (exitCode === null) {
    return theme.warn("?");
  }
  return theme.error("\u2717");
}

type PrintResultOptions = UpdateCommandOptions & {
  hideSteps?: boolean;
};

export async function printResult(
  result: UpdateRunResult,
  opts: PrintResultOptions,
): Promise<void> {
  if (opts.json) {
    defaultRuntime.writeJson(result);
    return;
  }

  const statusColor =
    result.status === "ok" ? theme.success : result.status === "skipped" ? theme.warn : theme.error;

  defaultRuntime.log("");
  defaultRuntime.log(
    `${theme.heading(t("cli.update.result.heading"))} ${statusColor(result.status.toUpperCase())}`,
  );
  if (result.root) {
    defaultRuntime.log(`  ${t("cli.update.result.root")}: ${theme.muted(result.root)}`);
  }
  if (result.reason) {
    defaultRuntime.log(`  ${t("cli.update.result.reason")}: ${theme.muted(result.reason)}`);
  }

  if (result.before?.version || result.before?.sha) {
    const before = result.before.version ?? result.before.sha?.slice(0, 8) ?? "";
    defaultRuntime.log(`  ${t("cli.update.result.before")}: ${theme.muted(before)}`);
  }
  if (result.after?.version || result.after?.sha) {
    const after = result.after.version ?? result.after.sha?.slice(0, 8) ?? "";
    defaultRuntime.log(`  ${t("cli.update.result.after")}: ${theme.muted(after)}`);
  }

  if (!opts.hideSteps && result.steps.length > 0) {
    defaultRuntime.log("");
    defaultRuntime.log(theme.heading(t("cli.update.result.steps")));
    for (const step of result.steps) {
      const status = formatStepStatus(step.exitCode);
      const duration = theme.muted(`(${formatDurationPrecise(step.durationMs)})`);
      defaultRuntime.log(`  ${status} ${step.name} ${duration}`);

      if (step.exitCode !== 0 && step.stderrTail) {
        const lines = step.stderrTail.split("\n").slice(0, 5);
        for (const line of lines) {
          if (line.trim()) {
            defaultRuntime.log(`      ${theme.error(line)}`);
          }
        }
      }
    }
  }

  const hints = await inferUpdateFailureHints(result);
  if (hints.length > 0) {
    defaultRuntime.log("");
    defaultRuntime.log(theme.heading(t("cli.update.result.recoveryHints")));
    for (const hint of hints) {
      defaultRuntime.log(`  - ${theme.warn(hint)}`);
    }
  }

  defaultRuntime.log("");
  defaultRuntime.log(
    `${t("cli.update.result.totalTime")}: ${theme.muted(formatDurationPrecise(result.durationMs))}`,
  );
}
