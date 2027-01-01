/** The antigravity plugin's settings, as its manifest declares them. */
export type AntigravityPluginConfig = {
  /** Where `agy` is, when it is not on PATH or in its install directories. */
  command?: string;
  /** Full access: agy is launched with its permission checks skipped. Off unless the operator turns it on. */
  fullAccess: boolean;
};

export function resolveAntigravityPluginConfig(input: unknown): AntigravityPluginConfig {
  const source = (typeof input === "object" && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const command = typeof source.command === "string" ? source.command.trim() : "";
  return {
    ...(command ? { command } : {}),
    fullAccess: source.fullAccess === true,
  };
}
