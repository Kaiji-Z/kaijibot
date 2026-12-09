import { describe, expect, it } from "vitest";
import {
  NPM_INSTALL_DIR_IN_USE_OUTPUT,
  NPM_INSTALL_DIR_IN_USE_ROOT,
} from "../../infra/update-install-dir-in-use.test-helpers.js";
import type { UpdateRunResult } from "../../infra/update-runner.js";
import {
  describeRegistryLookupError,
  inferUpdateFailureHints,
  resolveUpdateTargetNotice,
} from "./progress.js";

function makeResult(
  stepName: string,
  stderrTail: string,
  mode: UpdateRunResult["mode"] = "npm",
  cwd = "/tmp",
): UpdateRunResult {
  return {
    status: "error",
    mode,
    reason: stepName,
    steps: [
      {
        name: stepName,
        command: "npm i -g kaijibot@latest",
        cwd,
        durationMs: 1,
        exitCode: 1,
        stderrTail,
      },
    ],
    durationMs: 1,
  };
}

describe("inferUpdateFailureHints", () => {
  it("returns a package-manager bootstrap hint for pnpm npm-bootstrap failures", async () => {
    const result = {
      status: "error",
      mode: "git",
      reason: "pnpm-npm-bootstrap-failed",
      steps: [],
      durationMs: 1,
    } satisfies UpdateRunResult;

    const hints = await inferUpdateFailureHints(result);

    expect(hints.join("\n")).toContain("bootstrap pnpm from npm");
    expect(hints.join("\n")).toContain("Install pnpm manually");
  });

  it("returns a corepack hint when corepack is missing", async () => {
    const result = {
      status: "error",
      mode: "git",
      reason: "pnpm-corepack-missing",
      steps: [],
      durationMs: 1,
    } satisfies UpdateRunResult;

    const hints = await inferUpdateFailureHints(result);

    expect(hints.join("\n")).toContain("corepack is missing");
    expect(hints.join("\n")).toContain("Install pnpm manually");
  });

  it("returns EACCES hint for global update permission failures", async () => {
    const result = makeResult(
      "global update",
      "npm ERR! code EACCES\nnpm ERR! Error: EACCES: permission denied",
    );
    const hints = await inferUpdateFailureHints(result);
    expect(hints.join("\n")).toContain("EACCES");
    expect(hints.join("\n")).toContain("npm config set prefix ~/.local");
  });

  it("returns native optional dependency hint for node-gyp failures", async () => {
    const result = makeResult("global update", "node-pre-gyp ERR!\nnode-gyp rebuild failed");
    const hints = await inferUpdateFailureHints(result);
    expect(hints.join("\n")).toContain("--omit=optional");
  });

  it("does not return npm hints for non-npm install modes", async () => {
    const result = makeResult(
      "global update",
      "npm ERR! code EACCES\nnpm ERR! Error: EACCES: permission denied",
      "pnpm",
    );
    expect(await inferUpdateFailureHints(result)).toEqual([]);
  });

  // npm 11's output from the `kaijibot update` that failed on 2026-12-09: a process had the
  // install folder as its working directory, and the raw npm lines said nothing about that.
  it("explains an install folder that another program keeps as its working directory", async () => {
    const result = makeResult("global update", NPM_INSTALL_DIR_IN_USE_OUTPUT);
    const hints = await inferUpdateFailureHints(result);
    expect(hints.join("\n")).toContain("a program has it open as its current directory");
    expect(hints.join("\n")).toContain("The installed version was not changed.");
    expect(hints.join("\n")).not.toContain("This command is itself");
  });

  it("explains an open file or subfolder inside the install folder", async () => {
    const result = makeResult(
      "global update",
      NPM_INSTALL_DIR_IN_USE_OUTPUT.replaceAll("EBUSY", "EPERM").replace(
        "resource busy or locked",
        "operation not permitted",
      ),
    );
    const hints = await inferUpdateFailureHints(result);
    expect(hints.join("\n")).toContain("a file or a subfolder inside it is open");
  });

  it("adds that this command itself runs inside the folder when its working directory is there", async () => {
    const result = makeResult(
      "global update",
      NPM_INSTALL_DIR_IN_USE_OUTPUT,
      "npm",
      `${NPM_INSTALL_DIR_IN_USE_ROOT}\\dist`,
    );
    const hints = await inferUpdateFailureHints(result);
    expect(hints.join("\n")).toContain("This command is itself running inside that folder");
    expect(hints.join("\n")).toContain(`${NPM_INSTALL_DIR_IN_USE_ROOT}\\dist`);
    expect(hints.join("\n")).toContain("The installed version was not changed.");
  });

  it("tells this command from another program however the folder is spelled", async () => {
    const output = NPM_INSTALL_DIR_IN_USE_OUTPUT.replaceAll(
      NPM_INSTALL_DIR_IN_USE_ROOT,
      NPM_INSTALL_DIR_IN_USE_ROOT.toUpperCase(),
    );
    const inside = makeResult("global update", output, "npm", `${NPM_INSTALL_DIR_IN_USE_ROOT}\\`);
    expect((await inferUpdateFailureHints(inside)).join("\n")).toContain(
      "This command is itself running inside that folder",
    );

    const elsewhere = makeResult(
      "global update",
      NPM_INSTALL_DIR_IN_USE_OUTPUT,
      "npm",
      "C:\\Windows",
    );
    expect((await inferUpdateFailureHints(elsewhere)).join("\n")).not.toContain(
      "This command is itself running inside that folder",
    );
  });

  it("falls back to the run's root when the output does not name the folder", async () => {
    const result = makeResult(
      "global update",
      NPM_INSTALL_DIR_IN_USE_OUTPUT.replace(/^npm error path .+$/m, ""),
      "npm",
      `${NPM_INSTALL_DIR_IN_USE_ROOT}\\dist`,
    );
    result.root = NPM_INSTALL_DIR_IN_USE_ROOT;
    const hints = await inferUpdateFailureHints(result);
    expect(hints.join("\n")).toContain("This command is itself running inside that folder");
  });

  // The run goes on after a failed install (the 2026-12-09 reproduction: the --omit=optional
  // retry and the verify step failed after it), so the install is not the step that failed
  // last.
  it("explains the install failure when later steps failed after it", async () => {
    const result = makeResult("global update", NPM_INSTALL_DIR_IN_USE_OUTPUT);
    result.reason = "global update (omit optional)";
    result.steps.push(
      {
        name: "global update (omit optional)",
        command: "npm i -g kaijibot@latest --omit=optional",
        cwd: "/tmp",
        durationMs: 1,
        exitCode: 1,
        stderrTail: NPM_INSTALL_DIR_IN_USE_OUTPUT,
      },
      {
        name: "global install verify",
        command: `verify ${NPM_INSTALL_DIR_IN_USE_ROOT}`,
        cwd: NPM_INSTALL_DIR_IN_USE_ROOT,
        durationMs: 0,
        exitCode: 1,
        stderrTail: "missing bundled runtime sidecar dist/extensions/zai/runtime-api.js",
      },
    );

    const hints = await inferUpdateFailureHints(result);

    expect(hints.join("\n")).toContain("a program has it open as its current directory");
    expect(hints.join("\n")).toContain("The installed version was not changed.");
  });

  it("explains a permission failure when the verify step failed after it", async () => {
    const result = makeResult(
      "global update",
      "npm ERR! code EACCES\nnpm ERR! Error: EACCES: permission denied",
    );
    result.steps.push({
      name: "global install verify",
      command: "verify /opt/kaijibot",
      cwd: "/opt/kaijibot",
      durationMs: 0,
      exitCode: 1,
      stderrTail: "expected installed version 2026.12.9, found 2026.12.7",
    });

    const hints = await inferUpdateFailureHints(result);

    expect(hints.join("\n")).toContain("npm config set prefix ~/.local");
  });

  it("does not blame the install folder for a rename failure below it", async () => {
    const result = makeResult(
      "global update",
      [
        "npm error code EBUSY",
        "npm error syscall rename",
        "npm error path C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot\\node_modules\\sharp",
        "npm error EBUSY: resource busy or locked, rename 'C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot\\node_modules\\sharp' -> 'C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot\\node_modules\\.sharp-abc123'",
      ].join("\n"),
    );
    expect(await inferUpdateFailureHints(result)).toEqual([]);
  });
});

describe("describeRegistryLookupError", () => {
  it("names what went wrong in words", () => {
    expect(describeRegistryLookupError("HTTP 404")).toBe("the registry has no such version");
    expect(describeRegistryLookupError("HTTP 503")).toBe("the registry answered HTTP 503");
    expect(describeRegistryLookupError("AbortError: This operation was aborted")).toBe(
      "the registry did not answer in time",
    );
    expect(describeRegistryLookupError("TimeoutError: timed out")).toBe(
      "the registry did not answer in time",
    );
    expect(describeRegistryLookupError("TypeError: fetch failed")).toBe(
      "the registry could not be reached",
    );
    expect(describeRegistryLookupError("SyntaxError: Unexpected token < in JSON")).toBe(
      "the registry did not send a package record",
    );
    expect(describeRegistryLookupError(null)).toBe("the version could not be looked up");
    expect(describeRegistryLookupError("")).toBe("the version could not be looked up");
  });
});

describe("resolveUpdateTargetNotice", () => {
  it("asks to confirm a known downgrade with the wording it always had", () => {
    expect(
      resolveUpdateTargetNotice({
        currentVersion: "2.0.0",
        targetVersion: "1.9.0",
        targetSpec: "kaijibot@latest",
        lookupError: null,
      }),
    ).toEqual({
      kind: "downgrade",
      prompt: "Downgrading from 2.0.0 to 1.9.0 can break configuration. Continue?",
      nonInteractive: [
        "Downgrade confirmation required.",
        "Downgrading can break configuration. Re-run in a TTY to confirm.",
      ],
    });
  });

  // 2026-12-09: the registry was too slow to answer, and the update flow asked
  // "Downgrading from 2026.12.7 to latest (unknown) can break configuration. Continue?"
  // for what was an upgrade.
  it("says the target is unknown instead of calling it a downgrade", () => {
    expect(
      resolveUpdateTargetNotice({
        currentVersion: "2026.12.7",
        targetVersion: null,
        targetSpec: "kaijibot@latest",
        lookupError: "AbortError: This operation was aborted",
      }),
    ).toEqual({
      kind: "unknown",
      prompt:
        "The version that kaijibot@latest installs could not be determined: the registry did not answer in time. It may be a downgrade. Install it anyway?",
      nonInteractive: [
        "Confirmation required.",
        "The version that kaijibot@latest installs could not be determined (the registry did not answer in time), so it may be a downgrade. Re-run in a TTY to confirm.",
      ],
      note: "The version that kaijibot@latest installs could not be determined (the registry did not answer in time); a real run asks to confirm installing it.",
    });
  });

  it("names a version the registry does not have", () => {
    const notice = resolveUpdateTargetNotice({
      currentVersion: "2026.12.7",
      targetVersion: null,
      targetSpec: "kaijibot@2026.12.9",
      lookupError: "HTTP 404",
    });

    expect(notice.kind).toBe("unknown");
    expect(JSON.stringify(notice)).toContain("the registry has no such version");
    expect(JSON.stringify(notice)).toContain("kaijibot@2026.12.9");
  });

  it("asks nothing when there is no current version to compare with", () => {
    expect(
      resolveUpdateTargetNotice({
        currentVersion: null,
        targetVersion: null,
        targetSpec: "kaijibot@latest",
        lookupError: "HTTP 404",
      }),
    ).toEqual({ kind: "none" });
  });

  it("says nothing when the target is the same version or newer", () => {
    for (const targetVersion of ["2.0.0", "2.0.1"]) {
      expect(
        resolveUpdateTargetNotice({
          currentVersion: "2.0.0",
          targetVersion,
          targetSpec: "kaijibot@latest",
          lookupError: null,
        }),
      ).toEqual({ kind: "none" });
    }
  });
});
