/**
 * Temp-home options of every parity scenario. The case number is zero-padded
 * so that every home of the process gets a path of the same length: the system
 * prompt embeds the workspace path and the run result reports the prompt's
 * size, so a cross-engine comparison must not see one engine's path grow by a
 * digit (measured 2026-11-29: S15's two runs fell on `case-99` and `case-100`
 * and their reports differed by 15 characters).
 */
export const PARITY_HOME_OPTIONS = {
  prefix: "kaijibot-engine-parity-",
  caseIdWidth: 6,
} as const;
