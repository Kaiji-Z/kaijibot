/** The two loops under comparison, each named in its copy's config: `agents.defaults.nativeLoop` is `true` for `native`, `false` for `pi`. */

export type Engine = "pi" | "native";

export const ENGINES: readonly Engine[] = ["pi", "native"];
