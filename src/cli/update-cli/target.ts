import type { UpdateChannel } from "../../infra/update-channels.js";
import { resolveNpmChannelTag } from "../../infra/update-check.js";
import {
  canResolveRegistryVersionForPackageTarget,
  resolveGlobalInstallSpec,
} from "../../infra/update-global.js";
import { resolveUpdateTargetNotice, type UpdateTargetNotice } from "./progress.js";
import { DEFAULT_PACKAGE_NAME, readPackageVersion, resolveTargetVersion } from "./shared.js";

export type PackageUpdateTarget = {
  /** The tag the install spec is built from: the channel's, or `latest` for a beta tag that gave no version. */
  tag: string;
  currentVersion: string | null;
  targetVersion: string | null;
  fallbackToLatest: boolean;
  packageInstallSpec: string;
  /** What has to be confirmed before installing, when anything does. */
  notice: UpdateTargetNotice;
};

/**
 * The version an npm-channel update installs, and what has to be confirmed for it. It is
 * looked up in the registry npm itself is configured with, which is where the install
 * comes from (see `resolveNpmInstallRegistry`).
 */
export async function resolvePackageUpdateTarget(params: {
  tag: string;
  explicitTag: boolean;
  channel: UpdateChannel;
  switchToPackage: boolean;
  root: string;
  timeoutMs: number | undefined;
  registry: string;
}): Promise<PackageUpdateTarget> {
  const currentVersion = params.switchToPackage ? null : await readPackageVersion(params.root);
  let tag = params.tag;
  let targetVersion: string | null = null;
  let lookupError: string | null = null;
  let fallbackToLatest = false;
  if (params.explicitTag) {
    const resolved = await resolveTargetVersion(tag, params.timeoutMs, params.registry);
    targetVersion = resolved.version;
    lookupError = resolved.error ?? null;
  } else {
    const resolved = await resolveNpmChannelTag({
      channel: params.channel,
      timeoutMs: params.timeoutMs,
      registry: params.registry,
    });
    tag = resolved.tag;
    fallbackToLatest = params.channel === "beta" && resolved.tag === "latest";
    targetVersion = resolved.version;
    lookupError = resolved.error ?? null;
  }
  const packageInstallSpec = resolveGlobalInstallSpec({
    packageName: DEFAULT_PACKAGE_NAME,
    tag,
    env: process.env,
  });
  let notice: UpdateTargetNotice = { kind: "none" };
  if (canResolveRegistryVersionForPackageTarget(tag) && !fallbackToLatest) {
    notice = resolveUpdateTargetNotice({
      currentVersion,
      targetVersion,
      targetSpec: packageInstallSpec,
      lookupError,
    });
  }
  return { tag, currentVersion, targetVersion, fallbackToLatest, packageInstallSpec, notice };
}
