import { normalizeDeviceAuthRole, normalizeDeviceAuthScopes } from "./device-auth.js";

export type DeviceBootstrapProfile = {
  roles: string[];
  scopes: string[];
};

export type DeviceBootstrapProfileInput = {
  roles?: readonly string[];
  scopes?: readonly string[];
};

export const BOOTSTRAP_HANDOFF_OPERATOR_SCOPES = [
  "operator.approvals",
  "operator.read",
  "operator.talk.secrets",
  "operator.write",
] as const;

const BOOTSTRAP_HANDOFF_OPERATOR_SCOPE_SET = new Set<string>(BOOTSTRAP_HANDOFF_OPERATOR_SCOPES);

export const PAIRING_SETUP_BOOTSTRAP_PROFILE: DeviceBootstrapProfile = {
  roles: ["node", "operator"],
  scopes: [...BOOTSTRAP_HANDOFF_OPERATOR_SCOPES],
};

/**
 * Operator scopes the Android Launcher connects with — exactly the Control UI set
 * (CONTROL_UI_OPERATOR_SCOPES in ui/src/gateway/gateway.ts). Only `kaijibot qr --full-scopes`
 * issues a bootstrap token with this profile, so the launcher can be approved for
 * operator.admin + operator.pairing; the in-app Control UI refuses to connect with less.
 * The silent node handoff stays bounded either way (see boundBootstrapProfileForHandoff).
 */
export const LAUNCHER_PAIRING_OPERATOR_SCOPES = [
  "operator.admin",
  "operator.approvals",
  "operator.pairing",
  "operator.read",
  "operator.write",
] as const;

export const LAUNCHER_PAIRING_BOOTSTRAP_PROFILE: DeviceBootstrapProfile = {
  roles: ["node", "operator"],
  scopes: [...LAUNCHER_PAIRING_OPERATOR_SCOPES],
};

export function resolvePairingSetupBootstrapProfile(fullScopes: boolean): DeviceBootstrapProfile {
  return fullScopes ? LAUNCHER_PAIRING_BOOTSTRAP_PROFILE : PAIRING_SETUP_BOOTSTRAP_PROFILE;
}

/**
 * The silent node handoff never grants more than the bounded operator allowlist,
 * whatever profile issued the token. Without this a `--full-scopes` token could be
 * redeemed as a node first and come back as an unapproved admin/pairing operator.
 */
export function boundBootstrapProfileForHandoff(
  profile: DeviceBootstrapProfile,
): DeviceBootstrapProfile {
  return {
    roles: [...profile.roles],
    scopes: profile.scopes.filter(
      (scope) => !scope.startsWith("operator.") || BOOTSTRAP_HANDOFF_OPERATOR_SCOPE_SET.has(scope),
    ),
  };
}

export function resolveBootstrapProfileScopesForRole(
  role: string,
  scopes: readonly string[],
): string[] {
  const normalizedRole = normalizeDeviceAuthRole(role);
  const normalizedScopes = normalizeDeviceAuthScopes(Array.from(scopes));
  if (normalizedRole === "operator") {
    return normalizedScopes.filter((scope) => BOOTSTRAP_HANDOFF_OPERATOR_SCOPE_SET.has(scope));
  }
  return [];
}

function normalizeBootstrapRoles(roles: readonly string[] | undefined): string[] {
  if (!Array.isArray(roles)) {
    return [];
  }
  const out = new Set<string>();
  for (const role of roles) {
    const normalized = normalizeDeviceAuthRole(role);
    if (normalized) {
      out.add(normalized);
    }
  }
  return [...out].toSorted();
}

export function normalizeDeviceBootstrapProfile(
  input: DeviceBootstrapProfileInput | undefined,
): DeviceBootstrapProfile {
  return {
    roles: normalizeBootstrapRoles(input?.roles),
    scopes: normalizeDeviceAuthScopes(input?.scopes ? [...input.scopes] : []),
  };
}
