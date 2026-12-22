// Capability probe from the hello frame (spec 9.7). `features.methods` lists the methods the
// gateway serves, so a gateway older than the attention/coordination additions is recognised at
// connect time.

export type GatewayCapabilities = {
  /** `attention.list` — the “needs you” registry. */
  attention: boolean;
  /** `coordination.get` — the rooms. */
  coordination: boolean;
};

export const ATTENTION_LIST_METHOD = "attention.list";
export const COORDINATION_GET_METHOD = "coordination.get";

export function detectCapabilities(
  methods: ReadonlyArray<string> | null | undefined,
): GatewayCapabilities {
  const available = new Set(methods ?? []);
  return {
    attention: available.has(ATTENTION_LIST_METHOD),
    coordination: available.has(COORDINATION_GET_METHOD),
  };
}
