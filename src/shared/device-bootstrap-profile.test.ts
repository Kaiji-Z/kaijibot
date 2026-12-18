import { describe, expect, test } from "vitest";
import {
  BOOTSTRAP_HANDOFF_OPERATOR_SCOPES,
  boundBootstrapProfileForHandoff,
  LAUNCHER_PAIRING_BOOTSTRAP_PROFILE,
  PAIRING_SETUP_BOOTSTRAP_PROFILE,
  resolveBootstrapProfileScopesForRole,
  resolvePairingSetupBootstrapProfile,
} from "./device-bootstrap-profile.js";

describe("device bootstrap profile", () => {
  test("bounds bootstrap handoff scopes by role", () => {
    expect(
      resolveBootstrapProfileScopesForRole("operator", [
        "node.exec",
        "operator.admin",
        "operator.approvals",
        "operator.pairing",
        "operator.read",
        "operator.write",
      ]),
    ).toEqual(["operator.approvals", "operator.read", "operator.write"]);

    expect(resolveBootstrapProfileScopesForRole("node", ["node.exec", "operator.admin"])).toEqual(
      [],
    );
  });

  test("bootstrap handoff operator allowlist stays aligned with pairing setup profile", () => {
    expect([...BOOTSTRAP_HANDOFF_OPERATOR_SCOPES]).toEqual([
      "operator.approvals",
      "operator.read",
      "operator.talk.secrets",
      "operator.write",
    ]);
  });

  test("launcher pairing profile carries exactly the Control UI operator scopes", () => {
    expect([...LAUNCHER_PAIRING_BOOTSTRAP_PROFILE.scopes]).toEqual([
      "operator.admin",
      "operator.approvals",
      "operator.pairing",
      "operator.read",
      "operator.write",
    ]);
    expect(LAUNCHER_PAIRING_BOOTSTRAP_PROFILE.roles).toEqual(["node", "operator"]);
  });

  test("setup code resolution keeps the default profile unless full scopes are requested", () => {
    expect(resolvePairingSetupBootstrapProfile(false)).toBe(PAIRING_SETUP_BOOTSTRAP_PROFILE);
    expect(resolvePairingSetupBootstrapProfile(true)).toBe(LAUNCHER_PAIRING_BOOTSTRAP_PROFILE);
  });

  test("the silent handoff stays bounded even for a full-scope token", () => {
    const bounded = boundBootstrapProfileForHandoff(LAUNCHER_PAIRING_BOOTSTRAP_PROFILE);
    expect(bounded.roles).toEqual(["node", "operator"]);
    // Bounding is an intersection with the handoff allowlist: the launcher profile
    // has no operator.talk.secrets, so the bounded result is the other three.
    expect(bounded.scopes).toEqual(["operator.approvals", "operator.read", "operator.write"]);
    expect(BOOTSTRAP_HANDOFF_OPERATOR_SCOPES).toEqual(expect.arrayContaining(bounded.scopes));
    expect(boundBootstrapProfileForHandoff(PAIRING_SETUP_BOOTSTRAP_PROFILE)).toEqual(
      PAIRING_SETUP_BOOTSTRAP_PROFILE,
    );
  });
});
