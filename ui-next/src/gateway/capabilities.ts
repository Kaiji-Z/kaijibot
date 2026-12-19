// Capability probe from the hello frame (spec 9.7). `features.methods` lists the methods the
// gateway serves, so a gateway older than the coordination additions is recognised at connect time.

export type GatewayCapabilities = {
  /** `attention.list` — the “needs you” registry. */
  attention: boolean;
  /** `coordination.get` — rooms and handoff records. */
  coordination: boolean;
  /** `bots.handoff` — the handoff method. */
  handoff: boolean;
};

export const ATTENTION_LIST_METHOD = "attention.list";
export const COORDINATION_GET_METHOD = "coordination.get";
export const BOTS_HANDOFF_METHOD = "bots.handoff";

export function detectCapabilities(
  methods: ReadonlyArray<string> | null | undefined,
): GatewayCapabilities {
  const available = new Set(methods ?? []);
  return {
    attention: available.has(ATTENTION_LIST_METHOD),
    coordination: available.has(COORDINATION_GET_METHOD),
    handoff: available.has(BOTS_HANDOFF_METHOD),
  };
}
