import fs from "node:fs/promises";
import path from "node:path";
import { runCommandWithTimeout } from "../process/exec.js";
import { fetchWithTimeout } from "../utils/fetch-timeout.js";
import { detectPackageManager as detectPackageManagerImpl } from "./detect-package-manager.js";
import {
  normalizeNpmRegistryUrl,
  resolveNpmLookupTimeoutMs,
  resolveNpmRegistry,
} from "./npm-registry-config.js";
import { compareComparableSemver, parseComparableSemver } from "./semver-compare.js";
import { channelToNpmTag, type UpdateChannel } from "./update-channels.js";

export type PackageManager = "pnpm" | "bun" | "npm" | "unknown";

export type GitUpdateStatus = {
  root: string;
  sha: string | null;
  tag: string | null;
  branch: string | null;
  upstream: string | null;
  dirty: boolean | null;
  ahead: number | null;
  behind: number | null;
  fetchOk: boolean | null;
  error?: string;
};

export type DepsStatus = {
  manager: PackageManager;
  status: "ok" | "missing" | "stale" | "unknown";
  lockfilePath: string | null;
  markerPath: string | null;
  reason?: string;
};

export type RegistryStatus = {
  latestVersion: string | null;
  error?: string;
};

export type NpmTagStatus = {
  tag: string;
  version: string | null;
  error?: string;
};

export type NpmPackageTargetStatus = {
  target: string;
  version: string | null;
  nodeEngine: string | null;
  error?: string;
};

export type UpdateCheckResult = {
  root: string | null;
  installKind: "git" | "package" | "unknown";
  packageManager: PackageManager;
  git?: GitUpdateStatus;
  deps?: DepsStatus;
  registry?: RegistryStatus;
};

export function formatGitInstallLabel(update: UpdateCheckResult): string | null {
  if (update.installKind !== "git") {
    return null;
  }
  const shortSha = update.git?.sha ? update.git.sha.slice(0, 8) : null;
  const branch = update.git?.branch && update.git.branch !== "HEAD" ? update.git.branch : null;
  const tag = update.git?.tag ?? null;
  const parts = [
    branch ?? (tag ? "detached" : "git"),
    tag ? `tag ${tag}` : null,
    shortSha ? `@ ${shortSha}` : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function detectPackageManager(root: string): Promise<PackageManager> {
  return (await detectPackageManagerImpl(root)) ?? "unknown";
}

async function detectGitRoot(root: string): Promise<string | null> {
  const res = await runCommandWithTimeout(["git", "-C", root, "rev-parse", "--show-toplevel"], {
    timeoutMs: 4000,
  }).catch(() => null);
  if (!res || res.code !== 0) {
    return null;
  }
  const top = res.stdout.trim();
  return top ? path.resolve(top) : null;
}

export async function checkGitUpdateStatus(params: {
  root: string;
  timeoutMs?: number;
  fetch?: boolean;
}): Promise<GitUpdateStatus> {
  const timeoutMs = params.timeoutMs ?? 6000;
  const root = path.resolve(params.root);

  const base: GitUpdateStatus = {
    root,
    sha: null,
    tag: null,
    branch: null,
    upstream: null,
    dirty: null,
    ahead: null,
    behind: null,
    fetchOk: null,
  };

  const [branchRes, shaRes, tagRes, upstreamRes, dirtyRes] = await Promise.all([
    runCommandWithTimeout(["git", "-C", root, "rev-parse", "--abbrev-ref", "HEAD"], {
      timeoutMs,
    }).catch(() => null),
    runCommandWithTimeout(["git", "-C", root, "rev-parse", "HEAD"], {
      timeoutMs,
    }).catch(() => null),
    runCommandWithTimeout(["git", "-C", root, "describe", "--tags", "--exact-match"], {
      timeoutMs,
    }).catch(() => null),
    runCommandWithTimeout(["git", "-C", root, "rev-parse", "--abbrev-ref", "@{upstream}"], {
      timeoutMs,
    }).catch(() => null),
    runCommandWithTimeout(
      ["git", "-C", root, "status", "--porcelain", "--", ":!dist/control-ui/"],
      {
        timeoutMs,
      },
    ).catch(() => null),
  ]);
  if (!branchRes || branchRes.code !== 0) {
    return { ...base, error: branchRes?.stderr?.trim() || "git unavailable" };
  }
  const branch = branchRes.stdout.trim() || null;

  const sha = shaRes && shaRes.code === 0 ? shaRes.stdout.trim() : null;

  const tag = tagRes && tagRes.code === 0 ? tagRes.stdout.trim() : null;

  const upstream = upstreamRes && upstreamRes.code === 0 ? upstreamRes.stdout.trim() : null;

  const dirty = dirtyRes && dirtyRes.code === 0 ? dirtyRes.stdout.trim().length > 0 : null;

  const fetchOk = params.fetch
    ? await runCommandWithTimeout(["git", "-C", root, "fetch", "--quiet", "--prune"], { timeoutMs })
        .then((r) => r.code === 0)
        .catch(() => false)
    : null;

  const counts =
    upstream && upstream.length > 0
      ? await runCommandWithTimeout(
          ["git", "-C", root, "rev-list", "--left-right", "--count", `HEAD...${upstream}`],
          { timeoutMs },
        ).catch(() => null)
      : null;

  const parseCounts = (raw: string): { ahead: number; behind: number } | null => {
    const parts = raw.trim().split(/\s+/);
    if (parts.length < 2) {
      return null;
    }
    const ahead = Number.parseInt(parts[0] ?? "", 10);
    const behind = Number.parseInt(parts[1] ?? "", 10);
    if (!Number.isFinite(ahead) || !Number.isFinite(behind)) {
      return null;
    }
    return { ahead, behind };
  };
  const parsed = counts && counts.code === 0 ? parseCounts(counts.stdout) : null;

  return {
    root,
    sha,
    tag,
    branch,
    upstream,
    dirty,
    ahead: parsed?.ahead ?? null,
    behind: parsed?.behind ?? null,
    fetchOk,
  };
}

async function statMtimeMs(p: string): Promise<number | null> {
  try {
    const st = await fs.stat(p);
    return st.mtimeMs;
  } catch {
    return null;
  }
}

function resolveDepsMarker(params: { root: string; manager: PackageManager }): {
  lockfilePath: string | null;
  markerPath: string | null;
} {
  const root = params.root;
  if (params.manager === "pnpm") {
    return {
      lockfilePath: path.join(root, "pnpm-lock.yaml"),
      markerPath: path.join(root, "node_modules", ".modules.yaml"),
    };
  }
  if (params.manager === "bun") {
    return {
      lockfilePath: path.join(root, "bun.lockb"),
      markerPath: path.join(root, "node_modules"),
    };
  }
  if (params.manager === "npm") {
    return {
      lockfilePath: path.join(root, "package-lock.json"),
      markerPath: path.join(root, "node_modules"),
    };
  }
  return { lockfilePath: null, markerPath: null };
}

export async function checkDepsStatus(params: {
  root: string;
  manager: PackageManager;
}): Promise<DepsStatus> {
  const root = path.resolve(params.root);
  const { lockfilePath, markerPath } = resolveDepsMarker({
    root,
    manager: params.manager,
  });

  if (!lockfilePath || !markerPath) {
    return {
      manager: params.manager,
      status: "unknown",
      lockfilePath,
      markerPath,
      reason: "unknown package manager",
    };
  }

  const lockExists = await exists(lockfilePath);
  const markerExists = await exists(markerPath);
  if (!lockExists) {
    return {
      manager: params.manager,
      status: "unknown",
      lockfilePath,
      markerPath,
      reason: "lockfile missing",
    };
  }
  if (!markerExists) {
    return {
      manager: params.manager,
      status: "missing",
      lockfilePath,
      markerPath,
      reason: "node_modules marker missing",
    };
  }

  const lockMtime = await statMtimeMs(lockfilePath);
  const markerMtime = await statMtimeMs(markerPath);
  if (!lockMtime || !markerMtime) {
    return {
      manager: params.manager,
      status: "unknown",
      lockfilePath,
      markerPath,
    };
  }
  if (lockMtime > markerMtime + 1000) {
    return {
      manager: params.manager,
      status: "stale",
      lockfilePath,
      markerPath,
      reason: "lockfile newer than install marker",
    };
  }
  return {
    manager: params.manager,
    status: "ok",
    lockfilePath,
    markerPath,
  };
}

export async function fetchNpmLatestVersion(params?: {
  timeoutMs?: number;
  registry?: string;
}): Promise<RegistryStatus> {
  const res = await fetchNpmTagVersion({
    tag: "latest",
    timeoutMs: params?.timeoutMs,
    registry: params?.registry,
  });
  return {
    latestVersion: res.version,
    error: res.error,
  };
}

export async function fetchNpmPackageTargetStatus(params: {
  target: string;
  timeoutMs?: number;
  /** Registry base URL; defaults to the one npm is configured with, when that is known. */
  registry?: string;
}): Promise<NpmPackageTargetStatus> {
  const timeoutMs = resolveNpmLookupTimeoutMs(params.timeoutMs);
  // The registry as the caller named it, without its trailing slash; npm's own when none is.
  const registry =
    (params.registry ? normalizeNpmRegistryUrl(params.registry) : null) ?? resolveNpmRegistry();
  const target = params.target;
  try {
    const res = await fetchWithTimeout(
      `${registry}/kaijibot/${encodeURIComponent(target)}`,
      {},
      timeoutMs,
    );
    if (!res.ok) {
      return { target, version: null, nodeEngine: null, error: `HTTP ${res.status}` };
    }
    const json = (await res.json()) as {
      version?: unknown;
      engines?: { node?: unknown };
    };
    const version = typeof json?.version === "string" ? json.version : null;
    const nodeEngine = typeof json?.engines?.node === "string" ? json.engines.node : null;
    return { target, version, nodeEngine };
  } catch (err) {
    return { target, version: null, nodeEngine: null, error: String(err) };
  }
}

export async function fetchNpmTagVersion(params: {
  tag: string;
  timeoutMs?: number;
  registry?: string;
}): Promise<NpmTagStatus> {
  const res = await fetchNpmPackageTargetStatus({
    target: params.tag,
    timeoutMs: params.timeoutMs,
    registry: params.registry,
  });
  return {
    tag: params.tag,
    version: res.version,
    error: res.error,
  };
}

export async function resolveNpmChannelTag(params: {
  channel: UpdateChannel;
  timeoutMs?: number;
  registry?: string;
}): Promise<{ tag: string; version: string | null; error?: string }> {
  const channelTag = channelToNpmTag(params.channel);
  const lookup = { timeoutMs: params.timeoutMs, registry: params.registry };
  const channelStatus = await fetchNpmTagVersion({ tag: channelTag, ...lookup });
  if (params.channel !== "beta") {
    return withLookupError({ tag: channelTag, version: channelStatus.version }, channelStatus);
  }

  const latestStatus = await fetchNpmTagVersion({ tag: "latest", ...lookup });
  if (!latestStatus.version) {
    return withLookupError({ tag: channelTag, version: channelStatus.version }, channelStatus);
  }
  if (!channelStatus.version) {
    return { tag: "latest", version: latestStatus.version };
  }
  const cmp = compareSemverStrings(channelStatus.version, latestStatus.version);
  if (cmp != null && cmp < 0) {
    return { tag: "latest", version: latestStatus.version };
  }
  return { tag: channelTag, version: channelStatus.version };
}

// `error` is what tells a caller why `version` is null (no such tag, no answer in time), so it
// is only present when there is one: the successful shape stays `{ tag, version }`.
function withLookupError(
  resolved: { tag: string; version: string | null },
  status: NpmTagStatus,
): { tag: string; version: string | null; error?: string } {
  return status.error ? { ...resolved, error: status.error } : resolved;
}

export type UpdateTargetRisk = {
  /** The registry did not say which version the target is. */
  targetUnknown: boolean;
  /** The target is a known version older than the current one. */
  downgradeRisk: boolean;
};

/**
 * What installing `targetVersion` over `currentVersion` needs confirmed. An unknown target is
 * not a downgrade: `update` used to report it as one ("Downgrading from 2026.12.7 to latest
 * (unknown) can break configuration", 2026-12-09, for what was an upgrade it could not name).
 */
export function resolveUpdateTargetRisk(params: {
  currentVersion: string | null;
  targetVersion: string | null;
}): UpdateTargetRisk {
  if (params.currentVersion == null) {
    return { targetUnknown: false, downgradeRisk: false };
  }
  if (params.targetVersion == null) {
    return { targetUnknown: true, downgradeRisk: false };
  }
  const comparison = compareSemverStrings(params.currentVersion, params.targetVersion);
  return {
    targetUnknown: false,
    downgradeRisk: comparison != null && comparison > 0,
  };
}

// KaijiBot numbers a second release of the same date with `-N`: 2026.12.6-1 came out after
// 2026.12.6. Semver reads that the other way round, a numeric prerelease sorting below the
// release it belongs to, so by semver every such fix was a downgrade of the release it fixed.
// Measured 2026-12-06: a host on 2026.12.6 refused to install 2026.12.6-1 without a downgrade
// confirmation. The update flow needs the order the releases came out in, which is what this
// compares: a prerelease (-beta.1), then the release, then its same-day re-releases.
export function compareSemverStrings(a: string | null, b: string | null): number | null {
  const parsedA = parseComparableSemver(a, { normalizeLegacyDotBeta: true });
  const parsedB = parseComparableSemver(b, { normalizeLegacyDotBeta: true });
  if (!parsedA || !parsedB) {
    return null;
  }
  const base = compareComparableSemver(
    { ...parsedA, prerelease: null },
    { ...parsedB, prerelease: null },
  );
  if (base !== 0) {
    return base;
  }
  const rereleaseA = sameDayRereleaseNumber(parsedA.prerelease);
  const rereleaseB = sameDayRereleaseNumber(parsedB.prerelease);
  if (rereleaseA != null && rereleaseB != null) {
    return rereleaseA === rereleaseB ? 0 : rereleaseA < rereleaseB ? -1 : 1;
  }
  if (rereleaseA != null) {
    return 1;
  }
  if (rereleaseB != null) {
    return -1;
  }
  // Both are the release itself, or at least one is a prerelease: semver's order applies.
  return compareComparableSemver(parsedA, parsedB);
}

// 0 for the release of that date, N for its Nth re-release (`-N`), null for a prerelease.
function sameDayRereleaseNumber(prerelease: string[] | null): number | null {
  if (!prerelease) {
    return 0;
  }
  const [only] = prerelease;
  return prerelease.length === 1 && only != null && /^[0-9]+$/.test(only)
    ? Number.parseInt(only, 10)
    : null;
}

export async function checkUpdateStatus(params: {
  root: string | null;
  timeoutMs?: number;
  fetchGit?: boolean;
  includeRegistry?: boolean;
}): Promise<UpdateCheckResult> {
  const timeoutMs = params.timeoutMs ?? 6000;
  const root = params.root ? path.resolve(params.root) : null;
  if (!root) {
    return {
      root: null,
      installKind: "unknown",
      packageManager: "unknown",
      registry: params.includeRegistry ? await fetchNpmLatestVersion({ timeoutMs }) : undefined,
    };
  }

  const [pm, gitRoot, registry] = await Promise.all([
    detectPackageManager(root),
    detectGitRoot(root),
    params.includeRegistry ? fetchNpmLatestVersion({ timeoutMs }) : Promise.resolve(undefined),
  ]);
  const isGit = gitRoot && path.resolve(gitRoot) === root;

  const installKind: UpdateCheckResult["installKind"] = isGit ? "git" : "package";
  const [git, deps] = await Promise.all([
    isGit
      ? checkGitUpdateStatus({
          root,
          timeoutMs,
          fetch: Boolean(params.fetchGit),
        })
      : Promise.resolve(undefined),
    checkDepsStatus({ root, manager: pm }),
  ]);

  return {
    root,
    installKind,
    packageManager: pm,
    git,
    deps,
    registry,
  };
}
