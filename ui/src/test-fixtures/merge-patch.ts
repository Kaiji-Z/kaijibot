// The gateway's config.patch merge, as a test fixture: config.patch applies
// applyMergePatch (src/gateway/server-methods/config.ts) — objects merge recursively, an
// explicit null DELETES the key, everything else replaces. The `mergeObjectArraysById`
// nuance (arrays of id-keyed objects) does not matter for the shapes under test; arrays
// replace here. Any test that asserts post-patch CONFIG STATE must answer config.patch
// through this, not by replacing the config with the raw — the raw is a PATCH, not a file.

export function mergePatch(target: unknown, patch: unknown): unknown {
  if (patch === null) {
    return undefined;
  }
  if (patch !== null && typeof patch === "object" && !Array.isArray(patch)) {
    const base =
      target !== null && typeof target === "object" && !Array.isArray(target)
        ? { ...(target as Record<string, unknown>) }
        : {};
    for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
      const merged = mergePatch(base[key], value);
      if (merged === undefined) {
        delete base[key];
      } else {
        base[key] = merged;
      }
    }
    return base;
  }
  return patch;
}
