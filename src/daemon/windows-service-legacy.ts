// Kill switch for the Windows gateway service behavior (PowerShell task registration,
// locale-independent Startup-folder fallback, verified task start, process-tree restart).
// Set KAIJIBOT_WINDOWS_SERVICE_LEGACY=1 to get the pre-fix behavior back on a machine
// where the new path misbehaves. Output parsing fixes stay on in legacy mode.
export const WINDOWS_SERVICE_LEGACY_ENV = "KAIJIBOT_WINDOWS_SERVICE_LEGACY";

export function isWindowsServiceLegacyMode(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[WINDOWS_SERVICE_LEGACY_ENV]?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}
