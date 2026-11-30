/** The two loops under comparison. `pi` is the default loop; `native` is `agents.defaults.nativeLoop: true`. */

export type Engine = "pi" | "native";

export const ENGINES: readonly Engine[] = ["pi", "native"];
