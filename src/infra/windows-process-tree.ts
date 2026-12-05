import { spawnSync } from "node:child_process";
import path from "node:path";
import { getWindowsInstallRoots } from "./windows-install-roots.js";

const GRACE_MS = 1_500;
const FORCE_WAIT_MS = 5_000;
const POLL_MS = 100;

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitForPidExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return !isPidAlive(pid);
}

// `taskkill /T` asks the whole tree to close; console Node processes do not answer that, so
// after the grace period the tree is force-killed. Used by the task stop path and by the
// unmanaged restart on Windows.
export async function terminateWindowsProcessTree(pid: number): Promise<void> {
  const taskkillPath = path.join(getWindowsInstallRoots().systemRoot, "System32", "taskkill.exe");
  spawnSync(taskkillPath, ["/T", "/PID", String(pid)], {
    stdio: "ignore",
    timeout: 5_000,
    windowsHide: true,
  });
  if (await waitForPidExit(pid, GRACE_MS)) {
    return;
  }
  spawnSync(taskkillPath, ["/F", "/T", "/PID", String(pid)], {
    stdio: "ignore",
    timeout: 5_000,
    windowsHide: true,
  });
  await waitForPidExit(pid, FORCE_WAIT_MS);
}
