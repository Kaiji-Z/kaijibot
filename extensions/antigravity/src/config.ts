/** The antigravity plugin's settings, as its manifest declares them. */
export type AntigravityPluginConfig = {
  /** Where `agy` is, when it is not on PATH or in its install directories. */
  command?: string;
  /**
   * Where agy keeps its sign-in and settings — its `--gemini-dir` — when that is not `~/.gemini`
   * under the home KaijiBot runs in. Absolute. agy's own `login --status` and `usage` take no
   * such flag; for a folder named `.gemini` they are run with that folder's home.
   */
  geminiDir?: string;
  /** Full access: agy is launched with its permission checks skipped. Off unless the operator turns it on. */
  fullAccess: boolean;
};

export function resolveAntigravityPluginConfig(input: unknown): AntigravityPluginConfig {
  const source = (typeof input === "object" && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const command = typeof source.command === "string" ? source.command.trim() : "";
  const geminiDir = typeof source.geminiDir === "string" ? source.geminiDir.trim() : "";
  return {
    ...(command ? { command } : {}),
    ...(geminiDir ? { geminiDir } : {}),
    fullAccess: source.fullAccess === true,
  };
}
