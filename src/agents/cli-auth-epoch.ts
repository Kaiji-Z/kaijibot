import crypto from "node:crypto";
import { normalizeOptionalString } from "../shared/string-coerce.js";
import { loadAuthProfileStoreForRuntime } from "./auth-profiles/store.js";
import type { AuthProfileCredential, AuthProfileStore } from "./auth-profiles/types.js";

// The auth epoch of a CLI backend run: a hash of the auth profile the run uses, so a changed
// profile (a rotated key, another login) does not reuse the session state the old one prepared.
// Until 2027-01-02 it also hashed the login a vendor's own CLI held in its credential files;
// that part is gone with the credential sync — a vendor's own agent is driven through its
// supported interface, and what it keeps to log in is not read here.

type CliAuthEpochDeps = {
  loadAuthProfileStoreForRuntime: typeof loadAuthProfileStoreForRuntime;
};

const defaultCliAuthEpochDeps: CliAuthEpochDeps = {
  loadAuthProfileStoreForRuntime,
};

const cliAuthEpochDeps: CliAuthEpochDeps = { ...defaultCliAuthEpochDeps };

export function setCliAuthEpochTestDeps(overrides: Partial<CliAuthEpochDeps>): void {
  Object.assign(cliAuthEpochDeps, overrides);
}

export function resetCliAuthEpochTestDeps(): void {
  Object.assign(cliAuthEpochDeps, defaultCliAuthEpochDeps);
}

function hashCliAuthEpochPart(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function encodeUnknown(value: unknown): string {
  return JSON.stringify(value ?? null);
}

function encodeAuthProfileCredential(credential: AuthProfileCredential): string {
  switch (credential.type) {
    case "api_key":
      return JSON.stringify([
        "api_key",
        credential.provider,
        credential.key ?? null,
        encodeUnknown(credential.keyRef),
        credential.email ?? null,
        credential.displayName ?? null,
        encodeUnknown(credential.metadata),
      ]);
    case "token":
      return JSON.stringify([
        "token",
        credential.provider,
        credential.token ?? null,
        encodeUnknown(credential.tokenRef),
        credential.expires ?? null,
        credential.email ?? null,
        credential.displayName ?? null,
      ]);
    case "oauth":
      return JSON.stringify([
        "oauth",
        credential.provider,
        credential.access,
        credential.refresh,
        credential.expires,
        credential.clientId ?? null,
        credential.email ?? null,
        credential.displayName ?? null,
        credential.enterpriseUrl ?? null,
        credential.projectId ?? null,
        credential.accountId ?? null,
        credential.managedBy ?? null,
      ]);
  }
}

function getAuthProfileCredential(
  store: AuthProfileStore,
  authProfileId: string | undefined,
): AuthProfileCredential | undefined {
  if (!authProfileId) {
    return undefined;
  }
  return store.profiles[authProfileId];
}

/** The epoch of a run's auth profile; undefined when the run has none. */
export async function resolveCliAuthEpoch(params: {
  authProfileId?: string;
}): Promise<string | undefined> {
  const authProfileId = normalizeOptionalString(params.authProfileId);
  if (!authProfileId) {
    return undefined;
  }
  const store = cliAuthEpochDeps.loadAuthProfileStoreForRuntime(undefined, {
    readOnly: true,
    allowKeychainPrompt: false,
  });
  const credential = getAuthProfileCredential(store, authProfileId);
  if (!credential) {
    return undefined;
  }
  return hashCliAuthEpochPart(
    `profile:${authProfileId}:${hashCliAuthEpochPart(encodeAuthProfileCredential(credential))}`,
  );
}
